import { forceParsing, syntaxTree } from '@codemirror/language';
import { ChangeSet, Facet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { SpellLang } from '../ipc';
import { docLangOf, resolveSpellLang } from './language';
import { frontMatterEnd, wordsToCheck, type Word } from './words';

/** Whether each word is spelt right, in the same order. */
export type SpellLookup = (words: string[]) => Promise<boolean[]>;

/** What a view's spelling reads from outside the editor. */
export interface SpellConfig {
  enabled(): boolean;
  language(): 'auto' | SpellLang;
  lookup(lang: SpellLang): SpellLookup;
  ignored(): ReadonlySet<string>;
  onError(err: unknown): void;
}

/** One check: the whole lines it covered, how far the parse let it go, and the misspelt words. */
export interface SpellPassResult {
  from: number;
  to: number;
  parsedTo: number;
  misspelt: Word[];
}

/** Checks the view's visible text again now, dropping marks outside it. */
export const refreshSpelling = StateEffect.define<null>();

// Spec item 1: about 300 ms after typing stops or a scroll.
const DELAY_MS = 300;
// Characters checked either side of the visible text.
const MARGIN = 2000;
const NO_WORDS: ReadonlySet<string> = new Set();
// Characters checked per lookup by findNextMisspelling, which parses a chunk at a time.
const SEARCH_CHUNK = 20_000;
// forceParsing stops after its timeout but keeps its place, so it is called again.
const PARSE_MS = 100;
const PARSE_TRIES = 10;
// Searches started again when the text keeps changing under them.
const SEARCH_TRIES = 3;
const POSSESSIVE = /['’]s$/u;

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
  const stems = words.map(({ word }) => (POSSESSIVE.test(word) && word.length > 2 ? word.slice(0, -2) : null));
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
export function misspellingAt(state: EditorState, pos: number): { from: number; to: number; word: string } | null {
  const marks = state.field(spellMarks, false);
  let found: { from: number; to: number; word: string } | null = null;
  marks?.between(pos, pos, (from, to) => {
    found = { from, to, word: state.sliceDoc(from, to) };
    return false;
  });
  return found;
}

/**
 * The first misspelt word starting at or after `from`, wrapping to the start, or null. It
 * parses and checks text as it goes and marks what it checked (spec item 9).
 */
export async function findNextMisspelling(
  view: EditorView,
  from: number,
): Promise<{ from: number; to: number; word: string } | null> {
  const config = view.state.facet(spellConfig);
  if (!config?.enabled()) return null;
  // After an edit the search starts again from the same offset, which may have moved a little.
  for (let i = 0; i < SEARCH_TRIES; i++) {
    const found = await search(view, config, Math.max(0, Math.min(from, view.state.doc.length)));
    if (found !== EDITED) return found;
  }
  return null;
}

/** Spelling marks for one editor: a field holding them and a plugin that checks the text. */
export function spellExtension(config: SpellConfig): Extension {
  return [spellMarks, spellConfig.of(config), ViewPlugin.define((view) => new SpellChecker(view, config))];
}

const spellConfig = Facet.define<SpellConfig, SpellConfig | null>({ combine: (configs) => configs[0] ?? null });
const EDITED = Symbol('edited');

// Positions found before an edit would point at the wrong text, so an edit ends the search.
async function search(view: EditorView, config: SpellConfig, from: number): Promise<Word | null | typeof EDITED> {
  const doc = view.state.doc;
  const lookup = config.lookup(langOf(view.state, config.language()));
  const ignored = config.ignored();
  const checked: { from: number; to: number }[] = [];
  // By `from`: neighbouring chunks share a line, and the wrap checks the cursor's line again (Ruling 51).
  const misspelt = new Map<number, Word>();
  // Whole lines, or marks before `from` on its line would be dropped unchecked.
  const legs = [
    { from: doc.lineAt(from).from, to: doc.length, hit: (word: Word) => word.from >= from },
    { from: 0, to: from, hit: (word: Word) => word.from < from },
  ];
  let found: Word | null = null;
  try {
    for (const leg of legs) {
      for (let pos = leg.from; pos < leg.to && !found; ) {
        const end = Math.min(pos + SEARCH_CHUNK, leg.to);
        parseTo(view, end);
        const result = await spellPass(view.state, pos, end, lookup, ignored);
        if (view.state.doc !== doc) return EDITED;
        checked.push(result);
        for (const word of result.misspelt) misspelt.set(word.from, word);
        found = result.misspelt.find(leg.hit) ?? null;
        // The parser stalled: stop rather than loop.
        if (result.parsedTo <= pos) break;
        pos = result.parsedTo;
      }
      if (found) break;
    }
  } catch (err) {
    config.onError(err);
    return null;
  }
  // Each update drops the marks in its range, so each re-adds every word found there.
  const words = [...misspelt.values()];
  const effects = checked.map((range) =>
    setMarks.of({ ...range, misspelt: words.filter((w) => w.from >= range.from && w.from < range.to), all: false }),
  );
  if (effects.length > 0) view.dispatch({ effects });
  return found && { from: found.from, to: found.to, word: found.word };
}

function parseTo(view: EditorView, upto: number): void {
  for (let i = 0; i < PARSE_TRIES; i++) if (forceParsing(view, upto, PARSE_MS)) return;
}

// As wordsToCheck widens its range: whole lines, never past the parsed tree.
function covered(state: EditorState, from: number, parsedTo: number): { from: number; to: number } {
  const doc = state.doc;
  const start = Math.min(from, doc.length);
  if (start >= parsedTo) return { from: start, to: start };
  return { from: doc.lineAt(start).from, to: Math.min(doc.lineAt(parsedTo).to, syntaxTree(state).length) };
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

// A word being typed loses its mark until the next check.
function withoutEdited(marks: DecorationSet, changes: ChangeSet): DecorationSet {
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    marks = marks.update({ filterFrom: fromB, filterTo: toB, filter: (from, to) => to <= fromB || from >= toB });
  });
  return marks;
}

function withUpdate(marks: DecorationSet, { from, to, misspelt, all }: MarksUpdate): DecorationSet {
  const add = misspelt.map((word) => mark.range(word.from, word.to));
  if (all) return Decoration.set(add, true);
  return marks.update({ filterFrom: from, filterTo: to, filter: (f, t) => t <= from || f >= to, add, sort: true });
}

class SpellChecker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private refreshDue = true;
  // Bumped by each check, so a slower earlier answer is dropped.
  private run = 0;
  // Edits made since the check in flight read the text, to move its answer onto the text now.
  private since: ChangeSet | null = null;
  private checked: { from: number; to: number } | null = null;
  private parsedTo = 0;
  private lang: SpellLang | null = null;
  private destroyed = false;

  constructor(
    private readonly view: EditorView,
    private readonly config: SpellConfig,
  ) {
    this.schedule(0, true);
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) {
      if (this.since) this.since = this.since.compose(update.changes);
      if (this.checked) this.checked = mapRange(this.checked, update.changes);
      // Text typed at the parse's end is parsed with it.
      this.parsedTo = update.changes.mapPos(this.parsedTo, 1);
    }
    if (update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshSpelling)))) this.schedule(0, true);
    else if (update.docChanged || this.uncheckedShows(update.state)) this.schedule(DELAY_MS, false);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer !== null) clearTimeout(this.timer);
  }

  // Scrolled past the checked text, or the parser has reached text the last check could not.
  private uncheckedShows(state: EditorState): boolean {
    const checked = this.checked;
    if (!checked) return false;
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
    const refresh = this.refreshDue;
    this.refreshDue = false;
    const state = this.view.state;
    if (!this.config.enabled()) {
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
    if (run !== this.run || this.destroyed || !this.since) return;
    const since = this.since;
    this.since = null;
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
  const end = frontMatterEnd(state.doc);
  const docLang = end === 0 ? null : docLangOf(state.doc.sliceString(0, end));
  return resolveSpellLang(setting, docLang, navigator.language).lang;
}
