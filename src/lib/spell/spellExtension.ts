import { forceParsing, syntaxTree } from '@codemirror/language';
import { ChangeSet, Facet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { SpellLang } from '../ipc';
import { resolveSpellLang, yamlLangOf } from './language';
import { frontMatterBlock, wordsToCheck, type Word } from './words';

/** Whether each word is spelt right, in the same order. */
export type SpellLookup = (words: string[]) => Promise<boolean[]>;

/** What a view's spelling reads from outside the editor. */
export interface SpellConfig {
  enabled(): boolean;
  language(): 'auto' | SpellLang;
  lookup(lang: SpellLang): SpellLookup;
  ignored(): ReadonlySet<string>;
  onError(err: unknown): void;
  // What the card and the right-click menu do (Ruling 66).
  suggest(lang: SpellLang, word: string): Promise<string[]>;
  addWord(word: string): Promise<void>;
  ignore(word: string): void;
}

/** A misspelt word and where it is. */
export type Misspelling = { from: number; to: number; word: string };

/** One check: the whole lines it covered, how far the parse let it go, and the misspelt words. */
export interface SpellPassResult {
  from: number;
  to: number;
  parsedTo: number;
  misspelt: Word[];
}

/** What findNextMisspelling ended with. */
export type NextMisspelling =
  | { kind: 'found'; from: number; to: number; word: string }
  // Nothing misspelt.
  | { kind: 'none' }
  // Spelling is switched off, or this editor has no spelling.
  | { kind: 'off' }
  // The text kept changing under the search.
  | { kind: 'busy' }
  // The spell checker did not answer.
  | { kind: 'failed' }
  // The parser could not reach the rest of the document.
  | { kind: 'unfinished' };

export const NO_WORDS: ReadonlySet<string> = new Set();

/** Checks the view's visible text again now, dropping marks outside it. */
export const refreshSpelling = StateEffect.define<null>();

// Spec item 1: about 300 ms after typing stops or a scroll.
const DELAY_MS = 300;
// Characters checked either side of the visible text.
const MARGIN = 2000;
// Characters checked per lookup by findNextMisspelling, which parses a chunk at a time.
const SEARCH_CHUNK = 20_000;
// forceParsing stops after its timeout but keeps its place, so it is called again.
const PARSE_MS = 100;
const PARSE_TRIES = 10;
// Searches started again after an edit or a refresh, before giving up as busy.
const SEARCH_TRIES = 3;
const POSSESSIVE = /['’]s$/u;
// The engine gives at most 5 too (Ruling 5).
const MAX_SUGGESTIONS = 5;

/**
 * Checks the prose words in `from`..`to` with one call to `lookup`. A word ending in 's or ’s
 * passes if its stem does, so the stem is asked in the same call (Ruling 42).
 */
export async function spellPass(
  state: EditorState,
  from: number,
  to: number,
  lookup: SpellLookup,
  ignored: ReadonlySet<string> = NO_WORDS,
): Promise<SpellPassResult> {
  const { words, parsedTo } = wordsToCheck(state, from, to);
  const stems = words.map(({ word }) => stemOf(word));
  const ask = new Set<string>();
  words.forEach(({ word }, i) => {
    const stem = stems[i];
    if (ignored.has(word) || (stem !== null && ignored.has(stem))) return;
    ask.add(word);
    if (stem !== null) ask.add(stem);
  });
  const asked = [...ask];
  const answers = asked.length === 0 ? [] : await lookup(asked);
  if (!Array.isArray(answers) || answers.length !== asked.length) {
    throw new Error(`The spell checker answered for ${answers?.length} of ${asked.length} words`);
  }
  const right = new Set(asked.filter((_, i) => answers[i] === true));
  const passes = (word: string | null) => word !== null && (ignored.has(word) || right.has(word));
  return {
    ...covered(state, from, parsedTo),
    parsedTo,
    misspelt: words.filter(({ word }, i) => !passes(word) && !passes(stems[i])),
  };
}

/** The misspelt word marked at `pos`, ends included, or null. */
export function misspellingAt(state: EditorState, pos: number): Misspelling | null {
  const marks = state.field(spellMarks, false);
  let found: Misspelling | null = null;
  marks?.between(pos, pos, (from, to) => {
    found = { from, to, word: state.sliceDoc(from, to) };
    return false;
  });
  return found;
}

/** At most 5 suggestions for `word`; none when the engine fails (Ruling 40). */
export async function spellingSuggestions(state: EditorState, word: string): Promise<string[]> {
  const config = state.facet(spellConfig);
  if (!config) return [];
  try {
    const found = await config.suggest(langOf(state, config.language()), word);
    return Array.isArray(found) ? found.slice(0, MAX_SUGGESTIONS) : [];
  } catch (err) {
    config.onError(err);
    return [];
  }
}

/** Saves `word`, or a possessive's stem, to the personal word list. A failure leaves it marked (Ruling 73). */
export async function addToDictionary(state: EditorState, word: string): Promise<void> {
  const config = state.facet(spellConfig);
  try {
    await config?.addWord(stemOf(word) ?? word);
  } catch (err) {
    config?.onError(err);
  }
}

/** Stops marking `word`, or a possessive's stem, in this document while it is open. */
export function ignoreWord(state: EditorState, word: string): void {
  state.facet(spellConfig)?.ignore(stemOf(word) ?? word);
}

/**
 * Follows a marked word through edits. `current` gives it where it is now, or null once its
 * mark has gone, its text has changed (Ruling 79), `stop` was called or the editor closed.
 */
export function followMisspelling(view: EditorView, at: Misspelling): { current(): Misspelling | null; stop(): void } {
  const checker = view.plugin(spellChecker);
  const watch: SearchWatch = { changes: ChangeSet.empty(view.state.doc.length), refreshed: false };
  checker?.searches.add(watch);
  return {
    current: () => {
      if (!checker?.searches.has(watch) || watch.changes.touchesRange(at.from, at.to)) return null;
      const from = watch.changes.mapPos(at.from, 1);
      const found = misspellingAt(view.state, from);
      return found?.from === from && found.word === at.word ? found : null;
    },
    stop: () => checker?.searches.delete(watch),
  };
}

/**
 * Replaces `at` with `replacement` as one Undo step of its own (Ruling 71). False when the
 * word has changed since or the editor is locked.
 */
export function replaceMisspelling(view: EditorView, at: Misspelling, replacement: string): boolean {
  const { state } = view;
  if (state.readOnly || at.to > state.doc.length || state.sliceDoc(at.from, at.to) !== at.word) return false;
  view.dispatch({
    changes: { from: at.from, to: at.to, insert: replacement },
    selection: { anchor: at.from + replacement.length },
    // Without both, the replace joins the typing before or after it in one Undo step.
    userEvent: 'input.replace',
    annotations: isolateHistory.of('full'),
  });
  return true;
}

/**
 * The first misspelt word starting at or after `from`, wrapping to the start. It parses and
 * checks text as it goes and marks what it checked (spec item 9).
 */
export async function findNextMisspelling(view: EditorView, from: number): Promise<NextMisspelling> {
  const checker = view.plugin(spellChecker);
  if (!checker) return OFF;
  const watch: SearchWatch = { changes: ChangeSet.empty(view.state.doc.length), refreshed: false };
  checker.searches.add(watch);
  try {
    for (let i = 0; i < SEARCH_TRIES; i++) {
      if (!checker.config.enabled()) return OFF;
      const start = watch.changes.mapPos(Math.max(0, Math.min(from, watch.changes.length)));
      watch.changes = ChangeSet.empty(view.state.doc.length);
      watch.refreshed = false;
      const result = await search(view, checker.config, start, watch);
      if (result !== AGAIN) return result;
      from = start;
    }
    return { kind: 'busy' };
  } finally {
    checker.searches.delete(watch);
  }
}

/** Spelling marks for one editor: a field holding them and a plugin that checks the text. */
export function spellExtension(config: SpellConfig): Extension {
  return [spellMarks, spellConfig.of(config), spellChecker];
}

const spellConfig = Facet.define<SpellConfig, SpellConfig | null>({ combine: (configs) => configs[0] ?? null });
const NONE: NextMisspelling = { kind: 'none' };
const OFF: NextMisspelling = { kind: 'off' };
const AGAIN = Symbol('again');

// Edits and refreshes since the search last looked, gathered by the plugin.
interface SearchWatch {
  changes: ChangeSet;
  refreshed: boolean;
}

async function search(
  view: EditorView,
  config: SpellConfig,
  from: number,
  watch: SearchWatch,
): Promise<NextMisspelling | typeof AGAIN> {
  const doc = view.state.doc;
  const lookup = config.lookup(langOf(view.state, config.language()));
  const ignored = config.ignored();
  const checked: { from: number; to: number }[] = [];
  // By `from`: a word cut by a chunk's end comes back in the next chunk, and the wrap
  // checks the word holding `from` again (Ruling 51).
  const misspelt = new Map<number, Word>();
  const legs = [
    { from, to: doc.length, hit: (word: Word) => word.from >= from },
    { from: 0, to: from, hit: (word: Word) => word.from < from },
  ];
  let found: Word | null = null;
  let stalled = false;
  let changes = ChangeSet.empty(doc.length);
  try {
    for (const leg of legs) {
      for (let pos = leg.from; pos < leg.to && !found; ) {
        const end = Math.min(pos + SEARCH_CHUNK, leg.to);
        // Cached answers come back without a task, so without this a long search blocks the editor.
        if (checked.length > 0) await nextTask();
        await parseTo(view, end);
        if (!watch.changes.empty || watch.refreshed) return AGAIN;
        const result = await spellPass(view.state, pos, end, lookup, ignored);
        if (watch.refreshed || !config.enabled()) return AGAIN;
        checked.push(result);
        for (const word of result.misspelt) misspelt.set(word.from, word);
        found = result.misspelt.find(leg.hit) ?? null;
        if (!watch.changes.empty) {
          // A word found and left alone by the edit still stands; anything else is stale.
          if (!found || watch.changes.touchesRange(found.from, found.to)) return AGAIN;
          changes = watch.changes;
          break;
        }
        // Wrapping now would skip the text the parser could not reach.
        if (result.parsedTo <= pos) {
          stalled = true;
          break;
        }
        pos = result.parsedTo;
      }
      if (found || stalled) break;
    }
  } catch (err) {
    config.onError(err);
    return { kind: 'failed' };
  }
  publishMarks(view, checked, [...misspelt.values()], changes);
  if (found) return { kind: 'found', ...movedWord(found, changes)[0] };
  return stalled ? { kind: 'unfinished' } : NONE;
}

// Marks what a search checked, moved through `changes`, the edits made since.
function publishMarks(
  view: EditorView,
  checked: { from: number; to: number }[],
  misspelt: Word[],
  changes: ChangeSet,
): void {
  // Each update drops the marks in its range, so each re-adds every word found there.
  const words = misspelt.flatMap((word) => movedWord(word, changes));
  const effects = checked.map((range) => {
    const { from, to } = mapRange(range, changes);
    return setMarks.of({ from, to, misspelt: words.filter((w) => w.to > from && w.from < to), all: false });
  });
  if (effects.length > 0) view.dispatch({ effects });
}

// The word where it is now, or none if an edit touched it.
function movedWord(word: Word, changes: ChangeSet): Word[] {
  return changes.touchesRange(word.from, word.to)
    ? []
    : [{ ...word, from: changes.mapPos(word.from), to: changes.mapPos(word.to) }];
}

// forceParsing stops after its timeout but keeps its place; the search yields between tries and between chunks.
async function parseTo(view: EditorView, upto: number): Promise<void> {
  for (let i = 0; i < PARSE_TRIES; i++) {
    if (i > 0) await nextTask();
    if (forceParsing(view, upto, PARSE_MS)) return;
  }
}

// A possessive is marked only when its stem fails too, so the stem is what to add or ignore (Ruling 76).
function stemOf(word: string): string | null {
  return POSSESSIVE.test(word) && word.length > 2 ? word.slice(0, -2) : null;
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Only from..parsedTo: wordsToCheck widens to whole lines but returns only the words in range,
// so a wider update would drop marks it never checked (Ruling 58).
function covered(state: EditorState, from: number, parsedTo: number): { from: number; to: number } {
  const start = Math.min(from, state.doc.length);
  return { from: start, to: Math.max(start, parsedTo) };
}

interface MarksUpdate {
  from: number;
  to: number;
  misspelt: readonly Word[];
  // Replaces every mark, not only those in from..to.
  all: boolean;
}

const setMarks = StateEffect.define<MarksUpdate>();
const mark = Decoration.mark({ class: 'cm-spellError' });

// In state, not the plugin, so misspellingAt can read them from an EditorState (Ruling 39).
const spellMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    if (tr.docChanged) marks = withoutEdited(marks.map(tr.changes), tr.changes);
    for (const effect of tr.effects) if (effect.is(setMarks)) marks = withUpdate(marks, effect.value);
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// A word being typed loses its mark until the next check, typed at either end too.
function withoutEdited(marks: DecorationSet, changes: ChangeSet): DecorationSet {
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    marks = marks.update({ filterFrom: fromB, filterTo: toB, filter: (from, to) => to < fromB || from > toB });
  });
  return marks;
}

function withUpdate(marks: DecorationSet, { from, to, misspelt, all }: MarksUpdate): DecorationSet {
  const add = misspelt.map((word) => mark.range(word.from, word.to));
  if (all) return Decoration.set(add, true);
  return marks.update({ filterFrom: from, filterTo: to, filter: (f, t) => t <= from || f >= to, add, sort: true });
}

class SpellChecker {
  readonly config: SpellConfig;
  readonly searches = new Set<SearchWatch>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private refreshDue = true;
  // Bumped by each check, so a slower earlier answer is dropped, and by destroy.
  private run = 0;
  // Edits made since the check in flight read the text, to move its answer onto the text now.
  private since: ChangeSet | null = null;
  private checked: { from: number; to: number } | null = null;
  private parsedTo = 0;
  private lang: SpellLang | null = null;

  constructor(private readonly view: EditorView) {
    this.config = view.state.facet(spellConfig)!;
    this.schedule(0, true);
  }

  update(update: ViewUpdate): void {
    const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshSpelling)));
    for (const watch of this.searches) {
      watch.changes = watch.changes.compose(update.changes);
      watch.refreshed ||= refreshed;
    }
    if (update.docChanged) {
      if (this.since) this.since = this.since.compose(update.changes);
      if (this.checked) this.checked = mapRange(this.checked, update.changes);
      // Text typed at the parse's end is parsed with it.
      this.parsedTo = update.changes.mapPos(this.parsedTo, 1);
    }
    if (refreshed) this.schedule(0, true);
    else if (update.docChanged || this.uncheckedShows(update.state)) this.schedule(DELAY_MS, false);
  }

  destroy(): void {
    this.run++;
    this.searches.clear();
    if (this.timer !== null) clearTimeout(this.timer);
  }

  // Scrolled past the checked text, or the parser has reached text the last check could not.
  private uncheckedShows(state: EditorState): boolean {
    const checked = this.checked;
    // Nothing checked yet, as after a failed first check: try again, unless a check is in flight.
    if (!checked) return this.since === null && this.config.enabled();
    const span = visibleSpan(this.view);
    if (span.from < checked.from || span.to > checked.to) return true;
    return this.parsedTo < checked.to && syntaxTree(state).length > this.parsedTo;
  }

  private schedule(delay: number, refresh: boolean): void {
    // A refresh due checks everything anyway; typing must not push it back.
    if (this.timer !== null && this.refreshDue && !refresh) return;
    this.refreshDue ||= refresh;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check();
    }, delay);
  }

  private async check(): Promise<void> {
    const run = ++this.run;
    // Cleared only once a refresh's answer is used: a later check may replace this one.
    const refresh = this.refreshDue;
    const state = this.view.state;
    if (!this.config.enabled()) {
      this.refreshDue = false;
      this.since = null;
      this.checked = null;
      this.lang = null;
      if (state.field(spellMarks).size > 0) this.send({ from: 0, to: 0, misspelt: [], all: true });
      return;
    }
    const lang = langOf(state, this.config.language());
    const span = visibleSpan(this.view);
    this.since = ChangeSet.empty(state.doc.length);
    let result: SpellPassResult;
    try {
      result = await spellPass(state, span.from, span.to, this.config.lookup(lang), this.config.ignored());
    } catch (err) {
      if (run === this.run) this.since = null;
      this.config.onError(err);
      return;
    }
    if (run !== this.run || !this.since) return;
    const since = this.since;
    this.since = null;
    if (refresh) this.refreshDue = false;
    const all = refresh || lang !== this.lang;
    this.lang = lang;
    this.checked = mapRange(span, since);
    this.parsedTo = since.mapPos(result.parsedTo);
    const misspelt = result.misspelt
      .filter((word) => !since.touchesRange(word.from, word.to))
      .map((word) => ({ ...word, from: since.mapPos(word.from, 1), to: since.mapPos(word.to, -1) }));
    this.send({ ...mapRange(result, since), misspelt, all });
  }

  private send(update: MarksUpdate): void {
    this.view.dispatch({ effects: setMarks.of(update) });
  }
}

const spellChecker = ViewPlugin.define((view) => new SpellChecker(view));

function mapRange(range: { from: number; to: number }, changes: ChangeSet): { from: number; to: number } {
  return { from: changes.mapPos(range.from, -1), to: changes.mapPos(range.to, 1) };
}

// Hidden editors have no visible ranges; their viewport stands in.
function visibleSpan(view: EditorView): { from: number; to: number } {
  const ranges = view.visibleRanges.length > 0 ? view.visibleRanges : [view.viewport];
  return {
    from: Math.max(0, ranges[0].from - MARGIN),
    to: Math.min(view.state.doc.length, ranges[ranges.length - 1].to + MARGIN),
  };
}

function langOf(state: EditorState, setting: 'auto' | SpellLang): SpellLang {
  const block = frontMatterBlock(state.doc);
  const docLang = block === null ? null : yamlLangOf(state.doc.sliceString(block.yamlFrom, block.yamlTo));
  return resolveSpellLang(setting, docLang, navigator.language).lang;
}
