import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree, forceParsing, syntaxTree } from '@codemirror/language';
import { editorExtensions } from '../editor/setup';
import type { SpellLang } from '../ipc';
import { misspellingAt, refreshSpelling, spellExtension, spellPass, type SpellConfig, type SpellLookup } from './spellExtension';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));

// The fake engine: these words fail, every other word passes.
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
    const answer = words.map((word) => !WRONG[lang].has(word));
    if (holding) await new Promise<void>((resolve) => held.push(resolve));
    return answer;
  },
  ignored: () => ignored,
  onError: (err) => errors.push(err),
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
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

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
    await wait(1000);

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
    const v = mount('---\nlang: en-GB\n---\nthe color\n\n' + LONG + 'the colour');
    await wait(0);
    expect(marked()).toEqual(['color']);
    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length) });
    await wait(1000);
    expect(marked()).toEqual(['color']);

    v.dispatch({ changes: { from: 13, to: 15, insert: 'US' } });
    await wait(300);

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
