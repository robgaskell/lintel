import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorExtensions } from '../editor/setup';
import { nextMisspelling, setSpellNoticeShower } from './nextMisspelling';
import { findNextMisspelling, spellExtension, type SpellConfig } from './spellExtension';
import { t } from '../i18n/index.svelte';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));
vi.mock('./spellExtension', async (importOriginal) => {
  const real = await importOriginal<typeof import('./spellExtension')>();
  return { ...real, findNextMisspelling: vi.fn(real.findNextMisspelling) };
});

const WRONG = new Set(['teh', 'wrold', 'zebar']);
let enabled = true;
// Milliseconds each lookup takes, so a test can act while a search runs.
let delay = 0;
const config: SpellConfig = {
  enabled: () => enabled,
  language: () => 'en-GB',
  lookup: () => async (words) => {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    return words.map((word) => !WRONG.has(word));
  },
  ignored: () => new Set(),
  onError: () => {},
  suggest: async () => [],
  addWord: async () => {},
  ignore: () => {},
};

const PROSE = 'The quick brown fox jumps over the lazy dog and keeps running far away. ';
const LONG = (PROSE.repeat(10) + '\n\n').repeat(400);

let view: EditorView | null = null;
const notices: string[] = [];

function mount(doc: string, cursor = 0): EditorView {
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: cursor },
      extensions: [editorExtensions(() => {}), spellExtension(config)],
    }),
    parent: document.body,
  });
  return view;
}

const selected = (v: EditorView) => v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
const cardText = () => document.querySelector('.cm-lintCard-keyboard')?.textContent ?? null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  enabled = true;
  delay = 0;
  vi.mocked(findNextMisspelling).mockClear();
  notices.length = 0;
  setSpellNoticeShower((text) => notices.push(text));
});

afterEach(() => {
  view?.destroy();
  document.querySelectorAll('.cm-editor').forEach((el) => el.remove());
  view = null;
  setSpellNoticeShower(() => {});
});

describe('nextMisspelling', () => {
  it('selects the next misspelt word and opens its card; the next press moves on, then wraps (Ruling 60)', async () => {
    const v = mount('teh cat wrold');

    expect(await nextMisspelling(v)).toBe(true);
    expect(v.state.selection.main).toMatchObject({ from: 0, to: 3 });
    expect(cardText()).toContain(t('spell.cardMessage', { word: 'teh' }));

    expect(await nextMisspelling(v)).toBe(true);
    expect(v.state.selection.main).toMatchObject({ from: 8, to: 13 });
    expect(cardText()).toContain(t('spell.cardMessage', { word: 'wrold' }));

    expect(await nextMisspelling(v)).toBe(true);
    expect(selected(v)).toBe('teh');
    expect(notices).toEqual([]);
  });

  it('pressed again from inside its card, leaves focus in the new card (Ruling 184)', async () => {
    const v = mount('teh cat wrold');
    v.focus();
    await nextMisspelling(v);
    const card = () => document.querySelector('.cm-lintCard-keyboard')!;
    expect(card().contains(document.activeElement)).toBe(true);

    expect(await nextMisspelling(v)).toBe(true);
    for (let i = 0; i < 50; i++) await Promise.resolve();

    expect(selected(v)).toBe('wrold');
    expect(card().contains(document.activeElement)).toBe(true);
  });

  it('starts after the cursor', async () => {
    const v = mount('teh cat wrold', 4);

    expect(await nextMisspelling(v)).toBe(true);
    expect(selected(v)).toBe('wrold');
  });

  it('reaches a word far below the visible text', async () => {
    const doc = 'the start\n\n' + LONG + 'zebar here';
    const v = mount(doc);
    expect(v.visibleRanges.at(-1)!.to).toBeLessThan(doc.indexOf('zebar'));

    expect(await nextMisspelling(v)).toBe(true);
    expect(v.state.selection.main).toMatchObject({ from: doc.indexOf('zebar'), to: doc.indexOf('zebar') + 5 });
    expect(cardText()).toContain(t('spell.cardMessage', { word: 'zebar' }));
  });

  it('leaves the cursor and says so when nothing is misspelt', async () => {
    const v = mount('the cat sat', 4);

    expect(await nextMisspelling(v)).toBe(false);
    expect(v.state.selection.main).toMatchObject({ from: 4, to: 4 });
    expect(cardText()).toBeNull();
    expect(notices).toEqual([t('spell.noMoreMisspellings')]);
    expect(t('spell.noMoreMisspellings')).toBe('No more misspelt words');
  });

  it('says spelling is off rather than that nothing is misspelt (Ruling 89)', async () => {
    enabled = false;
    const v = mount('teh cat', 4);

    expect(await nextMisspelling(v)).toBe(false);
    expect(v.state.selection.main.head).toBe(4);
    expect(notices).toEqual([t('spell.spellingOff')]);
    expect(t('spell.spellingOff')).toBe('Spelling is off');
  });

  it('says spelling is off in an editor without spelling', async () => {
    view = new EditorView({ doc: 'teh cat', parent: document.body });

    expect(await nextMisspelling(view)).toBe(false);
    expect(notices).toEqual([t('spell.spellingOff')]);
  });

  it.each([
    ['off', 'spellingOff'],
    ['busy', 'searchBusy'],
    ['failed', 'searchFailed'],
    ['unfinished', 'searchUnfinished'],
  ] as const)('shows its own sentence when the search ends %s (Ruling 59)', async (kind, key) => {
    const v = mount('teh cat', 4);
    vi.mocked(findNextMisspelling).mockResolvedValueOnce({ kind });

    expect(await nextMisspelling(v)).toBe(false);
    expect(v.state.selection.main.head).toBe(4);
    expect(notices).toEqual([t(`spell.${key}`)]);
    expect(t(`spell.${key}`)).toMatch(/^[A-Z].*[a-z]$/);
  });

  it('searches from the end of the selection', async () => {
    const v = mount('teh cat wrold');
    v.dispatch({ selection: { anchor: 9, head: 2 } });

    await nextMisspelling(v);

    expect(findNextMisspelling).toHaveBeenLastCalledWith(v, 9);
  });

  it('guard: scrolls the found word into view (spec item 9)', async () => {
    const doc = 'the start\n\n' + LONG + 'zebar here';
    const scrolled: string[] = [];
    view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          editorExtensions(() => {}),
          spellExtension(config),
          EditorView.updateListener.of((update) => {
            for (const tr of update.transactions) {
              const { from, to } = tr.state.selection.main;
              if (tr.scrollIntoView) scrolled.push(tr.state.sliceDoc(from, to));
            }
          }),
        ],
      }),
      parent: document.body,
    });

    expect(await nextMisspelling(view)).toBe(true);
    expect(scrolled).toEqual(['zebar']);
  });

  it('drops the result when the cursor moved during the search (Ruling 90)', async () => {
    delay = 50;
    const v = mount('teh cat sat on the mat and more words here');

    const search = nextMisspelling(v);
    await sleep(10);
    v.dispatch({ selection: { anchor: 30 } });

    expect(await search).toBe(false);
    expect(v.state.selection.main).toMatchObject({ from: 30, to: 30 });
    expect(cardText()).toBeNull();
    expect(notices).toEqual([]);
  });

  it('drops the result when the user clicked elsewhere and then typed during the search (Ruling 94)', async () => {
    delay = 50;
    const v = mount('teh cat sat on the mat and more words here');

    const search = nextMisspelling(v);
    await sleep(10);
    v.dispatch({ selection: { anchor: 30 }, userEvent: 'select.pointer' });
    v.dispatch({ changes: { from: 30, insert: 'x' }, selection: { anchor: 31 }, userEvent: 'input.type' });

    expect(await search).toBe(false);
    expect(v.state.selection.main).toMatchObject({ from: 31, to: 31 });
    expect(cardText()).toBeNull();
  });

  it('drops the result after a selection change with no edit, even one put back later', async () => {
    delay = 50;
    const v = mount('teh cat sat on the mat', 4);

    const search = nextMisspelling(v);
    await sleep(10);
    v.dispatch({ selection: { anchor: 9 } });
    v.dispatch({ selection: { anchor: 4 } });

    expect(await search).toBe(false);
    expect(v.state.selection.main.head).toBe(4);
  });

  it('guard: keeps the result when the text changed under the search, which maps it', async () => {
    delay = 50;
    const v = mount('teh cat wrold', 4);

    const search = nextMisspelling(v);
    await sleep(10);
    v.dispatch({ changes: { from: 0, insert: 'so ' } });

    expect(await search).toBe(true);
    expect(selected(v)).toBe('wrold');
  });

  it('drops a press while a search runs, so two quick presses move once (Ruling 90)', async () => {
    delay = 20;
    const v = mount('teh cat wrold');

    const first = nextMisspelling(v);
    const second = nextMisspelling(v);
    expect(await second).toBe(false);
    expect(await first).toBe(true);
    expect(findNextMisspelling).toHaveBeenCalledOnce();
    expect(selected(v)).toBe('teh');
    expect(document.querySelectorAll('.cm-lintCard-keyboard')).toHaveLength(1);

    expect(await nextMisspelling(v)).toBe(true);
    expect(selected(v)).toBe('wrold');
    expect(notices).toEqual([]);
  });

  it('guard: searches each editor on its own', async () => {
    delay = 20;
    const a = mount('teh cat');
    const b = new EditorView({
      state: EditorState.create({ doc: 'a wrold', extensions: [editorExtensions(() => {}), spellExtension(config)] }),
      parent: document.body,
    });

    const [inA, inB] = await Promise.all([nextMisspelling(a), nextMisspelling(b)]);
    expect([inA, inB]).toEqual([true, true]);
    expect([selected(a), selected(b)]).toEqual(['teh', 'wrold']);
    b.destroy();
  });

  it('drops the result when the editor was hidden during the search (Ruling 90)', async () => {
    const v = mount('teh cat', 4);

    expect(await nextMisspelling(v, () => false)).toBe(false);
    expect(v.state.selection.main.head).toBe(4);
    expect(cardText()).toBeNull();

    v.destroy();
    mount('the cat');
    expect(await nextMisspelling(view!, () => false)).toBe(false);
    expect(notices).toEqual([]);
  });

  it('drops the result, throwing nothing, when the editor closed during the search', async () => {
    delay = 30;
    const v = mount('teh cat');

    const search = nextMisspelling(v);
    await sleep(5);
    v.destroy();

    expect(await search).toBe(false);
    expect(cardText()).toBeNull();
    expect(notices).toEqual([]);
  });
});
