import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree, forceParsing, syntaxTree } from '@codemirror/language';
import { editorExtensions } from '../editor/setup';
import type { SpellLang } from '../ipc';
import {
  findNextMisspelling,
  followMisspelling,
  misspellingAt,
  refreshSpelling,
  replaceMisspelling,
  spellExtension,
  spellingSuggestions,
  spellPass,
  type SpellConfig,
  type NextMisspelling,
  type SpellLookup,
} from './spellExtension';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));

// forceParsing reports a timeout this many more times, to stand in for a slow or stalled parse.
const parsing = vi.hoisted(() => ({ fails: 0 }));
vi.mock('@codemirror/language', async (importOriginal) => {
  const real = await importOriginal<typeof import('@codemirror/language')>();
  return {
    ...real,
    forceParsing: (...args: Parameters<typeof real.forceParsing>) => (parsing.fails-- > 0 ? false : real.forceParsing(...args)),
  };
});

// The fake engine: these words fail, and so does any word ending 's (no possessives, so only
// the stem rule passes them); every other word passes.
const WRONG: Record<SpellLang, Set<string>> = {
  'en-GB': new Set(['color', 'teh', 'wrold', 'releese', 'zebar']),
  'en-US': new Set(['colour', 'teh', 'wrold', 'releese', 'zebar']),
};

const asked: { lang: SpellLang; words: string[] }[] = [];
const errors: unknown[] = [];
let enabled = true;
let language: 'auto' | SpellLang = 'en-GB';
let ignored = new Set<string>();
// While holding, each answer waits in `held` until the test releases it.
let holding = false;
const held: (() => void)[] = [];
let failing = false;

const config: SpellConfig = {
  enabled: () => enabled,
  language: () => language,
  lookup: (lang) => async (words) => {
    asked.push({ lang, words });
    if (failing) throw new Error('no engine');
    const answer = words.map((word) => !WRONG[lang].has(word) && !/['’]s$/.test(word));
    if (holding) await new Promise<void>((resolve) => held.push(resolve));
    return answer;
  },
  ignored: () => ignored,
  onError: (err) => errors.push(err),
  suggest: async (_lang, word) => (word === 'teh' ? ['the', 'ten', 'tea', 'tee', 'tech', 'thee'] : []),
  addWord: async () => {},
  ignore: () => {},
};

let view: EditorView | null = null;

function mount(doc: string): EditorView {
  view = new EditorView({
    state: EditorState.create({ doc, extensions: [editorExtensions(() => {}), spellExtension(config)] }),
    parent: document.body,
  });
  return view;
}

// The marked words, in document order, read from the editor's decorations.
function marked(v: EditorView = view!): string[] {
  const out: string[] = [];
  for (const source of v.state.facet(EditorView.decorations)) {
    const set = typeof source === 'function' ? source(v) : source;
    set.between(0, v.state.doc.length, (from, to, value) => {
      if (value.spec.class === 'cm-spellError') out.push(v.state.sliceDoc(from, to));
    });
  }
  return out;
}

function type(v: EditorView, at: number, text: string): void {
  v.dispatch({ changes: { from: at, insert: text }, userEvent: 'input.type' });
}

async function wait(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

// A scroll waits for a real animation frame and for parse slices timed by the real clock,
// so a slow CI runner needs more turns than a laptop.
async function waitForMarks(expected: string[]): Promise<void> {
  for (let i = 0; i < 100 && JSON.stringify(marked()) !== JSON.stringify(expected); i++) {
    await wait(100);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Runs a search to its end, letting the tasks it waits for between chunks run.
async function find(v: EditorView, from: number): Promise<NextMisspelling> {
  let result: NextMisspelling | null = null;
  void findNextMisspelling(v, from).then((r) => (result = r));
  for (let i = 0; i < 100 && result === null; i++) await wait(1);
  return result!;
}

// Answers every held lookup, including those asked by a search that started again.
async function release(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    while (held.length > 0) held.shift()!();
    await wait(0);
  }
}

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
// Shared CI runners are often 2-3x slower than a laptop.
const slower = env?.CI ? 3 : 1;

const PROSE = 'The quick brown fox jumps over the lazy dog and keeps running far away. ';
// Long single-line paragraphs, so the view shows far less than the whole document.
const LONG = (PROSE.repeat(10) + '\n\n').repeat(400);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  asked.length = 0;
  errors.length = 0;
  enabled = true;
  language = 'en-GB';
  ignored = new Set();
  holding = false;
  held.length = 0;
  failing = false;
  parsing.fails = 0;
});

afterEach(() => {
  view?.destroy();
  view = null;
  vi.useRealTimers();
});

describe('spellPass', () => {
  const lookup = () => {
    const calls: string[][] = [];
    // Like an engine with no possessives: only the stem rule can pass `release's`.
    const fn: SpellLookup = async (words) => {
      calls.push(words);
      return words.map((word) => !WRONG['en-GB'].has(word) && !/['’]s$/.test(word));
    };
    return { calls, fn };
  };
  const stateOf = (doc: string) => {
    const state = EditorState.create({ doc, extensions: editorExtensions(() => {}) });
    ensureSyntaxTree(state, doc.length);
    return state;
  };

  it('asks once, with each distinct word once, and returns the misspelt words', async () => {
    const state = stateOf('the cat and teh cat sat on teh mat');
    const { calls, fn } = lookup();

    const result = await spellPass(state, 0, state.doc.length, fn);

    expect(calls).toHaveLength(1);
    expect([...calls[0]].sort()).toEqual(['and', 'cat', 'mat', 'on', 'sat', 'teh', 'the']);
    expect(result.misspelt.map((w) => [w.from, w.to, w.word])).toEqual([
      [12, 15, 'teh'],
      [27, 30, 'teh'],
    ]);
  });

  it("passes a word ending 's or ’s when its stem passes, asking for the stem in the same call (Ruling 42)", async () => {
    const state = stateOf("the release's notes, the release’s date, the releese's bug");
    const { calls, fn } = lookup();

    const result = await spellPass(state, 0, state.doc.length, fn);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(expect.arrayContaining(["release's", 'release', 'release’s', "releese's", 'releese']));
    expect(result.misspelt.map((w) => w.word)).toEqual(["releese's"]);
  });

  it('passes an ignored word without asking for it', async () => {
    const state = stateOf('teh cat');
    const { calls, fn } = lookup();

    const result = await spellPass(state, 0, state.doc.length, fn, new Set(['teh']));

    expect(calls).toEqual([['cat']]);
    expect(result.misspelt).toEqual([]);
  });

  it('asks nothing for text with no words', async () => {
    const { calls, fn } = lookup();

    const codeOnly = stateOf('```\ncode only\n```\n');
    expect((await spellPass(codeOnly, 0, codeOnly.doc.length, fn)).misspelt).toEqual([]);
    expect(calls).toEqual([]);
    const withProse = stateOf('teh\n\n```\ncode only\n```\n');
    expect((await spellPass(withProse, 0, withProse.doc.length, fn)).misspelt.map((w) => w.word)).toEqual(['teh']);
    expect(calls).toEqual([['teh']]);
  });

  it('stops at the end of the parsed text and says where that is', async () => {
    const doc = LONG + 'teh end';
    const state = EditorState.create({ doc, extensions: editorExtensions(() => {}) });
    const parsed = syntaxTree(state).length;
    expect(parsed).toBeLessThan(doc.length);
    const { fn } = lookup();

    const result = await spellPass(state, 0, doc.length, fn);

    expect(result.parsedTo).toBe(parsed);
    expect(result.misspelt).toEqual([]);
  });

  it('covers only from..parsedTo, so it never drops marks it did not check (Ruling 58)', async () => {
    const state = stateOf('teh cat and wrold here\nnext line');
    const { fn } = lookup();

    const result = await spellPass(state, 5, 13, fn);

    expect([result.from, result.to, result.parsedTo]).toEqual([5, 13, 13]);
    expect(result.misspelt.map((w) => w.word)).toEqual(['wrold']);
  });

  it('checks a whole 11,000-word document in under 50 ms (spec item 12)', async () => {
    // Distinct words to the end, so a pass that stops early cannot have asked for them all.
    const name = (i: number) => [...i.toString(26).padStart(4, '0')].map((d) => String.fromCharCode(97 + parseInt(d, 26))).join('');
    const words = Array.from({ length: 11_000 }, (_, i) => name(i));
    const lines = Array.from({ length: 110 }, (_, i) => words.slice(i * 100, i * 100 + 100).join(' '));
    const doc = lines.join('\n\n') + '\n';
    let state = EditorState.create({ doc, extensions: editorExtensions(() => {}) });
    ensureSyntaxTree(state, doc.length, 5000);
    // The parse is kept in the state's parse context; a new state takes its tree.
    state = state.update({}).state;
    expect(syntaxTree(state).length).toBe(doc.length);
    const heard = new Set<string>();
    const fn: SpellLookup = async (asked) => {
      for (const word of asked) heard.add(word);
      return asked.map(() => true);
    };
    // A small pass first, so the time is the work and not the segmenter's first-call set-up.
    await spellPass(stateOf('warm up the words'), 0, 17, fn);
    heard.clear();

    const start = performance.now();
    const result = await spellPass(state, 0, doc.length, fn);
    const took = performance.now() - start;

    expect(heard.has(words.at(-1)!)).toBe(true);
    expect(heard.size).toBe(11_000);
    expect(result.misspelt).toEqual([]);
    expect(took).toBeLessThan(50 * slower);
  });
});

describe('spelling marks', () => {
  it('marks a misspelt word when the document opens, without an edit', async () => {
    mount('the color and the colour');
    await wait(0);

    expect(marked()).toEqual(['color']);
  });

  it('marks a typed word 300 ms after typing stops, and not before', async () => {
    const v = mount('the ');
    await wait(0);
    expect(marked()).toEqual([]);

    type(v, 4, 'teh');
    await wait(150);
    type(v, 7, ' x');
    await wait(299);
    expect(marked()).toEqual([]);

    await wait(1);
    expect(marked()).toEqual(['teh']);
  });

  it('returns from an edit before the check it starts has answered', async () => {
    const v = mount('the ');
    await wait(0);
    holding = true;

    type(v, 4, 'teh');
    await wait(300);
    expect(asked.at(-1)!.words).toContain('teh');
    type(v, 0, 'so ');
    expect(marked()).toEqual([]);

    held.shift()!();
    await wait(0);
    expect(marked()).toEqual(['teh']);
  });

  it('makes one lookup per pass', async () => {
    mount('the color and teh cat');
    await wait(0);

    expect(asked).toHaveLength(1);
  });

  it('moves marks through edits made while the engine answers', async () => {
    holding = true;
    const v = mount('a teh cat and wrold');
    await wait(0);
    expect(asked).toHaveLength(1);

    type(v, 0, 'big ');
    type(v, 20, 'X');
    held.shift()!();
    await wait(0);

    // `wrold` was edited while waiting, so its answer no longer applies.
    expect(marked()).toEqual(['teh']);
    expect(misspellingAt(v.state, 7)).toEqual({ from: 6, to: 9, word: 'teh' });
  });

  it('drops the answer to a check that a later check replaced', async () => {
    holding = true;
    const v = mount('the color and the colour');
    await wait(0);
    language = 'en-US';
    v.dispatch({ effects: refreshSpelling.of(null) });
    await wait(0);
    expect(held).toHaveLength(2);

    held[0]();
    await wait(0);
    expect(marked()).toEqual([]);

    held[1]();
    await wait(0);
    expect(marked()).toEqual(['colour']);
  });

  it('checks only the visible text and a margin', async () => {
    // One letters-only word per paragraph, so each asked word names its place.
    const mark = (i: number) => 'zz' + [...i.toString(26)].map((d) => String.fromCharCode(97 + parseInt(d, 26))).join('');
    const doc = Array.from({ length: 400 }, (_, i) => PROSE.repeat(10) + mark(i)).join('\n\n');
    const v = mount(doc);
    forceParsing(v, doc.length, 5000);
    expect(syntaxTree(v.state).length).toBe(doc.length);
    v.dispatch({ effects: refreshSpelling.of(null) });
    await wait(0);

    const at = asked.at(-1)!.words.filter((w) => w.startsWith('zz')).map((w) => doc.indexOf(w + '\n'));
    const visibleTo = v.visibleRanges.at(-1)!.to;
    expect(Math.max(...at)).toBeGreaterThan(visibleTo);
    expect(Math.max(...at)).toBeLessThanOrEqual(v.state.doc.lineAt(Math.min(doc.length, visibleTo + 2000)).to);
    expect(visibleTo).toBeLessThan(doc.length - 10000);
  });

  it('checks text scrolled into view', async () => {
    const v = mount(LONG + 'zebar');
    await wait(0);
    expect(marked()).toEqual([]);

    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length) });
    await waitForMarks(['zebar']);

    expect(marked()).toEqual(['zebar']);
  });

  it('checks text the parser reaches later, without an edit', async () => {
    const v = mount('teh start\n\n' + PROSE.repeat(80) + '\n\nwrold\n\n' + LONG);
    await wait(0);
    expect(syntaxTree(v.state).length).toBeLessThan(v.state.doc.toString().indexOf('wrold'));
    expect(marked()).toEqual(['teh']);

    await wait(2000);

    expect(marked()).toEqual(['teh', 'wrold']);
  });

  it('re-checks at once on refreshSpelling, in the language now in force', async () => {
    const v = mount('the color and the colour');
    await wait(0);

    language = 'en-US';
    v.dispatch({ effects: refreshSpelling.of(null) });
    await wait(0);

    expect(marked()).toEqual(['colour']);
  });

  it("follows the document's lang key when the front matter changes", async () => {
    const v = mount('---\ntitle: x\n---\nthe color and the colour');
    await wait(0);
    expect(marked()).toEqual(['color']);

    type(v, 4, 'lang: en-US\n');
    await wait(300);

    expect(marked()).toEqual(['colour']);
  });

  it('removes every mark when turned off, and marks again when turned on', async () => {
    const v = mount('teh color');
    await wait(0);
    expect(marked()).toEqual(['teh', 'color']);

    enabled = false;
    v.dispatch({ effects: refreshSpelling.of(null) });
    await wait(0);
    expect(marked()).toEqual([]);

    enabled = true;
    v.dispatch({ effects: refreshSpelling.of(null) });
    await wait(0);
    expect(marked()).toEqual(['teh', 'color']);
  });

  it('clears marks out of view when the language changes without a refresh (Ruling 52)', async () => {
    // A parse gets 20 ms of real time; on a busy runner the rest, and so the check of the
    // view, waits for the parse worker's next slice.
    const v = mount('---\nlang: en-GB\n---\nthe color\n\n' + LONG + 'the colour');
    await waitForMarks(['color']);
    expect(marked()).toEqual(['color']);
    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length) });
    await wait(1000);
    expect(marked()).toEqual(['color']);

    v.dispatch({ changes: { from: 13, to: 15, insert: 'US' } });
    await waitForMarks(['colour']);

    expect(marked()).toEqual(['colour']);
  });

  it('sends nothing to an editor that closed while the engine answered (Ruling 52)', async () => {
    holding = true;
    const v = mount('teh cat');
    await wait(0);
    v.destroy();
    view = null;
    const dispatch = vi.spyOn(v, 'dispatch');

    held.shift()!();
    await wait(0);

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not let typing put off a refresh that is due (Ruling 52)', async () => {
    const v = mount('the color and the colour');
    await wait(0);

    language = 'en-US';
    v.dispatch({ effects: refreshSpelling.of(null) });
    type(v, v.state.doc.length, ' x');
    await wait(0);

    expect(marked()).toEqual(['colour']);
  });

  it('keeps a refresh owed when typing replaces the refresh check in flight', async () => {
    const v = mount('teh\n\n' + LONG + 'wrold');
    await wait(0);
    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length) });
    await waitForMarks(['teh', 'wrold']);
    expect(marked()).toEqual(['teh', 'wrold']);

    holding = true;
    ignored = new Set(['teh']);
    v.dispatch({ effects: refreshSpelling.of(null) });
    await wait(0);
    type(v, v.state.doc.length, ' x');
    await wait(300);
    await release();

    expect(marked()).toEqual(['wrold']);
  });

  it('is not put off by updates that change no text after typing (Ruling 52)', async () => {
    const v = mount('the ');
    await wait(0);

    type(v, 4, 'teh');
    await wait(200);
    v.dispatch({ selection: { anchor: 2 } });
    await wait(100);

    expect(marked()).toEqual(['teh']);
  });

  it('drops a mark at once when its word is edited', async () => {
    const v = mount('teh cat');
    await wait(0);
    expect(marked()).toEqual(['teh']);

    type(v, 1, 'h');

    expect(marked()).toEqual([]);
  });

  it('drops a mark at once when text is typed at either end of its word', async () => {
    const v = mount('teh and wrold');
    await wait(0);
    expect(marked()).toEqual(['teh', 'wrold']);

    type(v, 3, 'n');
    expect(marked()).toEqual(['wrold']);

    type(v, 9, 'x');
    expect(marked()).toEqual([]);
  });

  it('shows no marks and throws nothing when the engine fails', async () => {
    failing = true;
    const v = mount('teh cat');
    await wait(0);
    type(v, 0, 'a ');
    await wait(300);

    expect(asked.length).toBeGreaterThan(0);
    expect(marked()).toEqual([]);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('checks again on a scroll after the first check failed', async () => {
    failing = true;
    const v = mount('teh\n\n' + LONG + 'zebar');
    await wait(0);
    expect(errors).toHaveLength(1);

    failing = false;
    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length) });
    await waitForMarks(['zebar']);

    expect(marked()).toEqual(['zebar']);
  });

  it('tries once per update, not in a loop, while the engine keeps failing', async () => {
    failing = true;
    const v = mount('teh cat');
    await wait(0);
    expect(asked).toHaveLength(1);

    await wait(5000);
    expect(asked).toHaveLength(1);

    v.dispatch({ selection: { anchor: 2 } });
    await wait(5000);
    expect(asked).toHaveLength(2);
  });
});

describe('misspellingAt', () => {
  it('finds the marked word at a position, ends included', async () => {
    const v = mount('a teh cat');
    await wait(0);

    expect(misspellingAt(v.state, 2)).toEqual({ from: 2, to: 5, word: 'teh' });
    expect(misspellingAt(v.state, 5)).toEqual({ from: 2, to: 5, word: 'teh' });
    expect(misspellingAt(v.state, 7)).toBeNull();
    expect(misspellingAt(EditorState.create({ doc: 'teh' }), 1)).toBeNull();
  });
});

describe('spellingSuggestions', () => {
  it('gives at most 5, and none without spelling', async () => {
    expect(await spellingSuggestions(mount('a teh cat').state, 'teh')).toEqual(['the', 'ten', 'tea', 'tee', 'tech']);
    expect(await spellingSuggestions(EditorState.create({ doc: 'teh' }), 'teh')).toEqual([]);
  });
});

describe('replaceMisspelling', () => {
  it('replaces the word only while it is still there and the editor takes edits', async () => {
    const v = mount('a teh cat');

    expect(replaceMisspelling(v, { from: 2, to: 5, word: 'tex' }, 'the')).toBe(false);
    expect(replaceMisspelling(v, { from: 2, to: 5, word: 'teh' }, 'the')).toBe(true);

    expect(v.state.doc.toString()).toBe('a the cat');
    expect(v.state.selection.main.head).toBe(5);
  });
});

describe('followMisspelling', () => {
  it('gives nothing once stopped, or once its editor is closed', async () => {
    for (const end of ['stop', 'destroy'] as const) {
      const v = mount('a teh b');
      await wait(0);
      const followed = followMisspelling(v, misspellingAt(v.state, 3)!);
      expect(followed.current()).toEqual({ from: 2, to: 5, word: 'teh' });

      if (end === 'stop') followed.stop();
      else v.destroy();

      expect(followed.current(), end).toBeNull();
      v.destroy();
    }
  });
});

describe('findNextMisspelling', () => {
  it('finds a word beyond the visible text and the first parse, and marks it', async () => {
    const doc = 'the start\n\n' + LONG + 'zebar here';
    const v = mount(doc);
    // The editor's first check, a refresh, would otherwise drop marks out of view.
    await wait(0);
    const at = doc.indexOf('zebar');
    expect(syntaxTree(v.state).length).toBeLessThan(at);
    expect(v.visibleRanges.at(-1)!.to).toBeLessThan(at);

    const found = await find(v, 0);

    expect(found).toEqual({ kind: 'found', from: at, to: at + 5, word: 'zebar' });
    expect(misspellingAt(v.state, at)).toEqual({ from: at, to: at + 5, word: 'zebar' });
  });

  it('takes the first misspelt word starting at or after `from`', async () => {
    const v = mount('teh cat\nand wrold');

    expect(await findNextMisspelling(v, 0)).toEqual({ kind: 'found', from: 0, to: 3, word: 'teh' });
    expect(await findNextMisspelling(v, 1)).toEqual({ kind: 'found', from: 12, to: 17, word: 'wrold' });
    expect(await findNextMisspelling(v, 3)).toEqual({ kind: 'found', from: 12, to: 17, word: 'wrold' });
    expect(await findNextMisspelling(v, 12)).toEqual({ kind: 'found', from: 12, to: 17, word: 'wrold' });
  });

  it('wraps to the start when nothing is misspelt after `from`', async () => {
    const doc = 'a teh cat\n\n' + LONG + 'the end';
    const v = mount(doc);

    expect(await find(v, doc.length - 3)).toEqual({ kind: 'found', from: 2, to: 5, word: 'teh' });
    expect(await find(v, doc.length)).toEqual({ kind: 'found', from: 2, to: 5, word: 'teh' });
  });

  it('wraps to a word that holds `from`, marking it once though both legs check it (Ruling 51)', async () => {
    const v = mount('so wrold is it');

    expect(await find(v, 5)).toEqual({ kind: 'found', from: 3, to: 8, word: 'wrold' });
    expect(marked()).toEqual(['wrold']);
  });

  it('keeps the mark on the word holding `from` when it finds a later word', async () => {
    const v = mount('so wrold is teh');
    await wait(0);
    expect(marked()).toEqual(['wrold', 'teh']);

    expect(await findNextMisspelling(v, 5)).toEqual({ kind: 'found', from: 12, to: 15, word: 'teh' });
    expect(marked()).toEqual(['wrold', 'teh']);
  });

  it('keeps the marks before `from` on its line', async () => {
    const v = mount('teh cat wrold');
    await wait(0);
    expect(marked()).toEqual(['teh', 'wrold']);

    expect(await findNextMisspelling(v, 5)).toEqual({ kind: 'found', from: 8, to: 13, word: 'wrold' });
    expect(marked()).toEqual(['teh', 'wrold']);
  });

  it('keeps a mark before `from` on a line longer than one chunk (Ruling 58)', async () => {
    const doc = 'teh ' + PROSE.repeat(400) + 'wrold';
    const v = mount(doc);
    await wait(0);
    expect(marked()).toEqual(['teh']);

    expect(await find(v, 4)).toEqual({ kind: 'found', from: doc.length - 5, to: doc.length, word: 'wrold' });
    expect(marked()).toEqual(['teh', 'wrold']);
  });

  it('finds none in an empty or all-correct document', async () => {
    expect(await findNextMisspelling(mount(''), 0)).toEqual({ kind: 'none' });
    view!.destroy();
    const v = mount('the start\n\n' + LONG + 'the end');
    expect(await find(v, 100)).toEqual({ kind: 'none' });
    expect(marked()).toEqual([]);
  });

  it('skips ignored words, and passes a possessive whose stem passes', async () => {
    ignored = new Set(['teh']);
    const v = mount("teh release's notes and the releese's bug");

    expect(await findNextMisspelling(v, 0)).toEqual({ kind: 'found', from: 28, to: 37, word: "releese's" });
  });

  it("asks in the document's language", async () => {
    const v = mount('---\nlang: en-US\n---\nthe color and the colour');

    expect(await findNextMisspelling(v, 0)).toMatchObject({ kind: 'found', word: 'colour' });
    expect(asked.every((call) => call.lang === 'en-US')).toBe(true);
  });

  it('says spelling is off and asks nothing when it is off', async () => {
    enabled = false;
    const v = mount('teh cat');

    expect(await findNextMisspelling(v, 0)).toEqual({ kind: 'off' });
    expect(asked).toEqual([]);
  });

  it('says it failed, throwing nothing, when the engine fails', async () => {
    failing = true;
    const v = mount('teh cat');

    expect(await findNextMisspelling(v, 0)).toEqual({ kind: 'failed' });
    expect(errors).toHaveLength(1);
  });

  it('says spelling is off in an editor without spelling', async () => {
    view = new EditorView({ state: EditorState.create({ doc: 'teh' }), parent: document.body });

    expect(await findNextMisspelling(view, 0)).toEqual({ kind: 'off' });
  });

  it('maps a found word through an edit made while the engine answers, without asking again (Ruling 59)', async () => {
    holding = true;
    const v = mount('a cat and teh dog');
    const search = findNextMisspelling(v, 0);
    await flush();
    expect(held).toHaveLength(1);

    // Long enough to move `teh` past the end of the text as it was checked.
    type(v, 0, 'so then, ');
    held.shift()!();
    await flush();

    expect(await search).toEqual({ kind: 'found', from: 19, to: 22, word: 'teh' });
    expect(asked).toHaveLength(1);
    expect(marked()).toEqual(['teh']);
  });

  it('starts again when an edit changes the word it found (Ruling 59)', async () => {
    holding = true;
    const v = mount('a cat and teh dog');
    const search = findNextMisspelling(v, 0);
    await flush();

    v.dispatch({ changes: { from: 10, to: 13, insert: 'wrold' } });
    await release();

    expect(await search).toEqual({ kind: 'found', from: 10, to: 15, word: 'wrold' });
  });

  it('starts again from `from` moved by the edits, after a refresh during the search (Ruling 59)', async () => {
    holding = true;
    const v = mount('cat teh dog wrold');
    const search = findNextMisspelling(v, 8);
    await flush();
    expect(held).toHaveLength(1);

    type(v, 0, 'abcdef ');
    v.dispatch({ effects: refreshSpelling.of(null) });
    await release();

    // `teh` now starts at 11, which is past the old `from` but still before the cursor.
    expect(await search).toEqual({ kind: 'found', from: 19, to: 24, word: 'wrold' });
  });

  it('gives the place after an edit made while it waits for the parser (Ruling 59)', async () => {
    const v = mount('a cat and teh dog');
    parsing.fails = 1;
    let result: unknown = null;
    void findNextMisspelling(v, 0).then((r) => (result = r));
    await flush();
    expect(result).toBeNull();

    type(v, 0, 'so ');
    for (let i = 0; i < 10 && result === null; i++) await wait(1);

    expect(result).toEqual({ kind: 'found', from: 13, to: 16, word: 'teh' });
  });

  it('says it is busy when the text keeps changing under it (Ruling 59)', async () => {
    holding = true;
    const v = mount('a cat and a dog');
    const search = findNextMisspelling(v, 0);

    for (let i = 0; i < 5; i++) {
      type(v, v.state.doc.length, ' x');
      while (held.length > 0) held.shift()!();
      await flush();
    }

    expect(await search).toEqual({ kind: 'busy' });
    expect(marked()).toEqual([]);
  });

  it('stops, leaving no marks, when spelling is turned off during the search (Ruling 57)', async () => {
    const v = mount('teh cat and wrold');
    await wait(0);
    holding = true;
    const search = findNextMisspelling(v, 0);
    await flush();
    expect(held).toHaveLength(1);

    enabled = false;
    v.dispatch({ effects: refreshSpelling.of(null) });
    await release();

    expect(await search).toEqual({ kind: 'off' });
    expect(marked()).toEqual([]);
  });

  it('stops when spelling is off by the time the engine answers, before any refresh (Ruling 57)', async () => {
    holding = true;
    const v = mount('teh cat');
    const search = findNextMisspelling(v, 0);
    await flush();

    enabled = false;
    held.shift()!();
    await flush();

    expect(await search).toEqual({ kind: 'off' });
    expect(marked()).toEqual([]);
  });

  it('does not return a word ignored during the search (Ruling 57)', async () => {
    holding = true;
    const v = mount('teh cat and wrold');
    const search = findNextMisspelling(v, 0);
    await flush();
    expect(held).toHaveLength(1);

    ignored = new Set(['teh']);
    v.dispatch({ effects: refreshSpelling.of(null) });
    await release();

    expect(await search).toEqual({ kind: 'found', from: 12, to: 17, word: 'wrold' });
  });

  it('lets other tasks run between chunks when every answer is ready at once', async () => {
    vi.useRealTimers();
    const doc = PROSE.repeat(1000) + 'zebar';
    const v = mount(doc);
    forceParsing(v, doc.length, 5000);
    expect(syntaxTree(v.state).length).toBe(doc.length);
    let ran = false;
    setTimeout(() => (ran = true), 0);

    expect(await findNextMisspelling(v, 0)).toMatchObject({ kind: 'found', word: 'zebar' });
    expect(ran).toBe(true);
  });

  it('says it is unfinished when the parse stalls, rather than wrapping (Ruling 56)', async () => {
    const doc = 'teh start\n\n' + LONG + 'zebar';
    const v = mount(doc);
    parsing.fails = Infinity;
    let result: unknown = null;
    void findNextMisspelling(v, 20).then((r) => (result = r));

    // It waits a task between parse tries, so microtasks alone do not finish it.
    await flush();
    expect(result).toBeNull();
    for (let i = 0; i < 50 && result === null; i++) await wait(1);

    expect(result).toEqual({ kind: 'unfinished' });
  });

  it('tries the parse again after a task when it runs out of time (Ruling 56)', async () => {
    const doc = 'the start\n\n' + LONG + 'zebar';
    const v = mount(doc);
    parsing.fails = 3;
    let result: unknown = null;
    void findNextMisspelling(v, 0).then((r) => (result = r));

    for (let i = 0; i < 50 && result === null; i++) await wait(1);

    expect(result).toEqual({ kind: 'found', from: doc.length - 5, to: doc.length, word: 'zebar' });
  });

  it('keeps a mark past the end of a chunk on the line the chunk ends in (Ruling 58)', async () => {
    let doc = 'teh start\n\n';
    while (doc.length < 19_000) doc += PROSE + '\n\n';
    doc += PROSE.repeat(20) + 'zebar ' + PROSE.repeat(10) + '\n\nthe end\n';
    const at = doc.indexOf('zebar');
    expect(at).toBeGreaterThan(20_000);
    const v = mount(doc);
    await findNextMisspelling(v, at - 1);
    expect(marked()).toEqual(['zebar']);

    expect(await findNextMisspelling(v, 0)).toEqual({ kind: 'found', from: 0, to: 3, word: 'teh' });
    expect(marked()).toEqual(['teh', 'zebar']);
  });
});
