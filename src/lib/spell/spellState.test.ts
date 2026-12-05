import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createDoc, removeDoc } from '../docs/store.svelte';
import { editorExtensions } from '../editor/setup';
import {
  onSpellingWordsChanged,
  spellAddWord,
  spellCheck,
  spellSuggest,
  type SpellLang,
  type SpellingWordsChange,
} from '../ipc';
import { DEFAULT_SETTINGS, settings } from '../settings/settings.svelte';
import { addToDictionary, ignoreWord, spellingSuggestions } from './spellExtension';
import { attachSpelling, cachedLookup, ignoredWordsOf, ignoreWordInDoc, SPELL_CACHE_LIMIT } from './spellState.svelte';

const engine = vi.hoisted(() => {
  const wrong = { 'en-GB': new Set<string>(), 'en-US': new Set<string>() } as Record<string, Set<string>>;
  return {
    wrong,
    check: async (lang: string, words: string[]) => words.map((word) => !wrong[lang].has(word)),
    listeners: [] as ((change: { added: string[]; removed: string[] }) => void)[],
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  spellCheck: vi.fn(engine.check),
  spellSuggest: vi.fn(async () => ['the', 'ten']),
  spellAddWord: vi.fn(async () => {}),
  onSpellingWordsChanged: vi.fn(async (cb: (change: { added: string[]; removed: string[] }) => void) => {
    engine.listeners.push(cb);
    return () => engine.listeners.splice(engine.listeners.indexOf(cb), 1);
  }),
}));

const BASE_WRONG: Record<SpellLang, string[]> = {
  'en-GB': ['color', 'teh', 'wrold'],
  'en-US': ['colour', 'teh', 'wrold'],
};

const detach: (() => void)[] = [];
const views: EditorView[] = [];

function attached(docId: string, doc: string): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: editorExtensions(() => {}) }),
    parent: document.body,
  });
  views.push(view);
  detach.push(attachSpelling(docId, view));
  return view;
}

function marked(v: EditorView): string[] {
  const out: string[] = [];
  for (const source of v.state.facet(EditorView.decorations)) {
    const set = typeof source === 'function' ? source(v) : source;
    set.between(0, v.state.doc.length, (from, to, value) => {
      if (value.spec.class === 'cm-spellError') out.push(v.state.sliceDoc(from, to));
    });
  }
  return out;
}

async function wait(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function wordsChanged(change: SpellingWordsChange): void {
  for (const listener of [...engine.listeners]) listener(change);
}

// Every word sent to the engine, call by call.
function sent(): string[][] {
  return vi.mocked(spellCheck).mock.calls.map(([, words]) => words);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  for (const lang of ['en-GB', 'en-US'] as const) engine.wrong[lang] = new Set(BASE_WRONG[lang]);
  settings.spelling = { enabled: true, language: 'en-GB' };
  settings.lint = structuredClone(DEFAULT_SETTINGS.lint);
  vi.mocked(spellCheck).mockReset().mockImplementation(engine.check);
  // Answers last for the window's life, so each test starts by dropping the words it uses.
  wordsChanged({ added: [], removed: ['teh', 'cat', 'color', 'colour', 'the', 'and', 'dog', 'a', 'said', 'wrold'] });
});

afterEach(() => {
  for (const stop of detach.splice(0)) stop();
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('attachSpelling when the engine cannot be reached (Ruling 40)', () => {
  it('shows no marks, throws nothing and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(spellCheck).mockRejectedValue(new Error('no engine'));
    vi.mocked(onSpellingWordsChanged).mockRejectedValueOnce(new Error('no events'));

    const v = attached('doc-fail', 'teh cat');
    await wait(0);
    v.dispatch({ changes: { from: 0, insert: 'wrold ' } });
    await wait(300);

    expect(spellCheck).toHaveBeenCalled();
    expect(marked(v)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('attachSpelling', () => {
  it('marks `the color` in English (UK) when the document opens', async () => {
    const v = attached('doc-a', 'the color');
    await wait(0);

    expect(marked(v)).toEqual(['color']);
  });

  it('follows a change of language in settings at once', async () => {
    const v = attached('doc-a', 'the color and the colour');
    await wait(0);

    settings.spelling.language = 'en-US';
    await wait(0);

    expect(marked(v)).toEqual(['colour']);
  });

  it('follows the system language when set to Automatic', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-AU');
    settings.spelling.language = 'auto';
    const v = attached('doc-a', 'the color and the colour');
    await wait(0);

    expect(marked(v)).toEqual(['color']);
  });

  it('still marks words with lint turned off', async () => {
    settings.lint.enabled = false;
    const v = attached('doc-a', 'the color');
    await wait(0);

    expect(marked(v)).toEqual(['color']);
  });

  it('removes every mark when the setting is turned off, and marks again when on', async () => {
    const v = attached('doc-a', 'teh color');
    await wait(0);

    settings.spelling.enabled = false;
    await wait(0);
    expect(marked(v)).toEqual([]);

    settings.spelling.enabled = true;
    await wait(0);
    expect(marked(v)).toEqual(['teh', 'color']);
  });

  it('sends only words it has no answer for yet, in one call', async () => {
    const v = attached('doc-a', 'teh cat');
    await wait(0);
    v.dispatch({ changes: { from: 7, insert: ' and dog cat' } });
    await wait(300);

    expect(sent().at(-1)!.sort()).toEqual(['and', 'dog']);
    expect(marked(v)).toEqual(['teh']);
  });

  it('keeps its answers when the last view goes, as in a pane move (Ruling 53)', async () => {
    attached('doc-a', 'teh cat');
    await wait(0);
    detach.pop()!();

    const moved = attached('doc-a', 'teh cat');
    await wait(0);

    expect(sent()).toHaveLength(1);
    expect(marked(moved)).toEqual(['teh']);
  });

  it('keeps at most SPELL_CACHE_LIMIT answers per language, dropping the oldest (Ruling 53)', async () => {
    const words = Array.from({ length: SPELL_CACHE_LIMIT + 1 }, (_, i) => `w${i}`);
    const lookup = cachedLookup('en-US');
    await lookup(words);
    vi.mocked(spellCheck).mockClear();

    await lookup([words[0], words[1], words.at(-1)!]);

    expect(sent()).toEqual([[words[0]]]);
  });

  it('keeps answers per language', async () => {
    const v = attached('doc-a', 'the colour');
    await wait(0);
    settings.spelling.language = 'en-US';
    await wait(0);

    expect(vi.mocked(spellCheck).mock.calls.at(-1)![0]).toBe('en-US');
    expect(marked(v)).toEqual(['colour']);
  });
});

describe('words added or removed (spec item 10)', () => {
  it('drops the cached answer for each word, so marks follow the list in every view', async () => {
    const a = attached('doc-a', 'teh cat');
    const b = attached('doc-b', 'a cat and teh');
    await wait(0);
    expect(marked(a)).toEqual(['teh']);

    engine.wrong['en-GB'].delete('teh');
    engine.wrong['en-GB'].add('cat');
    wordsChanged({ added: ['teh'], removed: ['cat'] });
    await wait(0);

    expect(marked(a)).toEqual(['cat']);
    expect(marked(b)).toEqual(['cat']);
  });

  it('keeps no answer the engine gave before the list changed', async () => {
    let answer: () => void = () => {};
    vi.mocked(spellCheck).mockImplementationOnce(async (lang, words) => {
      const before = await engine.check(lang, words);
      await new Promise<void>((resolve) => (answer = resolve));
      return before;
    });
    const v = attached('doc-a', 'teh');
    await wait(0);

    engine.wrong['en-GB'].delete('teh');
    wordsChanged({ added: ['teh'], removed: [] });
    await wait(0);
    answer();
    await wait(0);
    v.dispatch({ changes: { from: 3, insert: ' cat' } });
    await wait(300);

    expect(marked(v)).toEqual([]);
  });

  it('listens for the word list once per window, however many editors open', async () => {
    attached('doc-a', 'cat');
    await wait(0);
    vi.mocked(onSpellingWordsChanged).mockClear();

    attached('doc-b', 'cat');
    attached('doc-c', 'cat');
    await wait(0);

    expect(onSpellingWordsChanged).not.toHaveBeenCalled();
    expect(engine.listeners).toHaveLength(1);
  });

  it('drops the Title and ALL-CAPS answers of a lowercase word', async () => {
    const v = attached('doc-a', 'Teh said');
    engine.wrong['en-GB'].add('Teh');
    await wait(0);
    expect(marked(v)).toEqual(['Teh']);

    engine.wrong['en-GB'].delete('Teh');
    wordsChanged({ added: ['teh'], removed: [] });
    await wait(0);

    expect(marked(v)).toEqual([]);
  });
});

describe('ignoreWordInDoc', () => {
  it('hides the word in every view of the document and in no other', async () => {
    const a1 = attached('doc-a', 'teh cat');
    const a2 = attached('doc-a', 'teh cat');
    const b = attached('doc-b', 'teh cat');
    await wait(0);

    ignoreWordInDoc('doc-a', 'teh');
    await wait(0);

    expect(marked(a1)).toEqual([]);
    expect(marked(a2)).toEqual([]);
    expect(marked(b)).toEqual(['teh']);
    expect(ignoredWordsOf('doc-a')).toEqual(['teh']);
    expect(ignoredWordsOf('doc-b')).toEqual([]);
  });

  it('lasts while the document stays open, and ends when it closes', async () => {
    const doc = createDoc({ path: null, raw: 'teh', hash: '', mode: 'edit' });
    attached(doc.id, 'teh');
    await wait(0);
    ignoreWordInDoc(doc.id, 'teh');
    await wait(0);

    // A pane move: the last view goes while the document stays open.
    detach.pop()!();
    const moved = attached(doc.id, 'teh');
    await wait(0);
    expect(marked(moved)).toEqual([]);

    removeDoc(doc.id);
    detach.pop()!();
    const reopened = attached(doc.id, 'teh');
    await wait(0);
    expect(marked(reopened)).toEqual(['teh']);
  });
});

describe('the card and menu actions attachSpelling gives (Ruling 66)', () => {
  it('asks the engine for suggestions in the language in force, saves words, and ignores in this document only', async () => {
    settings.spelling = { enabled: true, language: 'en-US' };
    const a = attached('doc-actions-a', 'teh cat');
    const b = attached('doc-actions-b', 'teh cat');
    await wait(0);

    expect(await spellingSuggestions(a.state, 'teh')).toEqual(['the', 'ten']);
    await addToDictionary(a.state, 'teh');
    ignoreWord(a.state, 'teh');
    await wait(0);

    expect(spellSuggest).toHaveBeenCalledWith('en-US', 'teh');
    expect(spellAddWord).toHaveBeenCalledWith('teh');
    expect(marked(a)).toEqual([]);
    expect(marked(b)).toEqual(['teh']);
  });

  it('warns once and throws nothing when suggestions and Add to Dictionary fail (Rulings 40, 73)', async () => {
    // A fresh module, as the window warns only once in its life.
    vi.resetModules();
    const fresh = await import('./spellState.svelte');
    const freshSpell = await import('./spellExtension');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(spellSuggest).mockRejectedValueOnce(new Error('no engine'));
    vi.mocked(spellAddWord).mockRejectedValueOnce(new Error('dictionary.txt unreadable'));
    const v = new EditorView({ state: EditorState.create({ doc: 'teh cat' }), parent: document.body });
    views.push(v);
    detach.push(fresh.attachSpelling('doc-actions-fail', v));

    expect(await freshSpell.spellingSuggestions(v.state, 'teh')).toEqual([]);
    await freshSpell.addToDictionary(v.state, 'teh');

    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][1]).toEqual(new Error('no engine'));
  });
});
