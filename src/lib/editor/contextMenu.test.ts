import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { history, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState, StateEffect, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Menu } from '@tauri-apps/api/menu';
import { t } from '../i18n/index.svelte';
import type { SpellLang } from '../ipc';
import type { SpellConfig } from '../spell/spellExtension';
import { lockExtension } from './setup';

// Models Tauri: one app-wide id -> handler map; a later item with the same id replaces
// the handler, and closing a menu removes its ids whoever owns them now.
const tauri = vi.hoisted(() => ({
  channels: new Map<string, (id: string) => void>(),
  menus: [] as { rid: number; popup: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[],
  popupMenu: vi.fn(async (_rid: number) => {}),
}));

type Item = { id?: string; text?: string; item?: string; enabled?: boolean; action?: (id: string) => void };

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: {
    new: vi.fn(async ({ items }: { items: Item[] }) => {
      for (const item of items) {
        if (item.id && item.action) tauri.channels.set(item.id, item.action);
      }
      const menu = {
        rid: 70 + tauri.menus.length,
        // Must never be called (v0.2 Ruling 56).
        popup: vi.fn(async () => {}),
        close: vi.fn(async () => {
          for (const item of items) if (item.id) tauri.channels.delete(item.id);
        }),
      };
      tauri.menus.push(menu);
      return menu;
    }),
  },
}));
vi.mock('../ipc', () => ({ popupMenu: tauri.popupMenu }));

let attachEditorContextMenu: typeof import('./contextMenu').attachEditorContextMenu;
const views: EditorView[] = [];

function editor(text: string): EditorView {
  const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: text }) });
  view.dispatch({ selection: { anchor: 0, head: text.length } });
  views.push(view);
  return view;
}

/** An editor with history whose last edit added "!" to "alpha". */
function edited(extensions: Extension[] = []): EditorView {
  const state = EditorState.create({ doc: 'alpha', extensions: [history()] });
  const view = new EditorView({ parent: document.body, state });
  view.dispatch({ changes: { from: 5, insert: '!' } });
  view.dispatch({ effects: StateEffect.appendConfig.of(extensions) });
  views.push(view);
  return view;
}

async function rightClick(view: EditorView): Promise<MouseEvent> {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  await vi.waitFor(() => expect(Menu.new).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
  return event;
}

function click(id: string): void {
  tauri.channels.get(id)?.(id);
}

// The id of a shared menu item, which carries the window's own part (Ruling 65).
function sharedId(name: string): string {
  const items = vi.mocked(Menu.new).mock.calls.at(-1)![0]!.items as { id?: string }[];
  return items.find((item) => item.id === name || (item.id?.startsWith('editor-') && item.id.endsWith(`-${name}`)))!.id!;
}

beforeEach(async () => {
  // The menu is app-wide, so each test needs a fresh module.
  vi.resetModules();
  vi.mocked(Menu.new).mockClear();
  tauri.channels.clear();
  tauri.menus.length = 0;
  tauri.popupMenu.mockClear();
  ({ attachEditorContextMenu } = await import('./contextMenu'));
});

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

describe('editor context menu', () => {
  it('acts on the editor that was right-clicked last', async () => {
    const a = editor('alpha');
    const b = editor('beta');
    attachEditorContextMenu(a);
    attachEditorContextMenu(b);

    await rightClick(b);
    await rightClick(a);
    await rightClick(b);
    click(sharedId('bold'));

    expect(b.state.doc.toString()).toBe('**beta**');
    expect(a.state.doc.toString()).toBe('alpha');
  });

  it('keeps working in one editor after another is detached', async () => {
    const a = editor('alpha');
    const b = editor('beta');
    const detachA = attachEditorContextMenu(a);
    attachEditorContextMenu(b);

    await rightClick(a);
    await rightClick(b);
    detachA();
    await rightClick(b);
    click(sharedId('italic'));

    expect(b.state.doc.toString()).toBe('*beta*');
  });

  // Spec end state 6: undo and redo work from the context menu too.
  it('undoes and redoes the last edit in the right-clicked editor', async () => {
    const view = edited();
    attachEditorContextMenu(view);

    await rightClick(view);
    click(sharedId('undo'));
    expect(view.state.doc.toString()).toBe('alpha');
    click(sharedId('redo'));
    expect(view.state.doc.toString()).toBe('alpha!');
  });

  it("undoes and redoes the doc's one history from either of its views (M4.2, Ruling 31 h)", async () => {
    // Fresh modules, as contextMenu's: the history route is a facet of this setup module.
    const { followDoc, closeFollower } = await import('./docState');
    const { editorExtensions } = await import('./setup');
    const { createDoc } = await import('../docs/store.svelte');
    const doc = createDoc({ path: null, raw: 'alpha', hash: '', mode: 'edit' });
    const one = followDoc(doc, document.body, editorExtensions());
    const two = followDoc(doc, document.body, editorExtensions());
    attachEditorContextMenu(two);
    one.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input.type' });

    await rightClick(two);
    click(sharedId('undo'));
    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(['alpha', 'alpha', 'alpha']);
    click(sharedId('redo'));
    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(['alpha!', 'alpha!', 'alpha!']);
    [one, two].forEach(closeFollower);
  });

  it('lists Undo and Redo first, then the clipboard items', async () => {
    attachEditorContextMenu(editor('alpha'));

    await rightClick(views[0]);

    const items = vi.mocked(Menu.new).mock.calls[0][0]!.items as { text?: string; item?: string }[];
    const names = items.map((i) => i.text ?? i.item);
    expect(names.slice(0, 4)).toEqual(['Undo', 'Redo', 'Separator', 'Cu&t']);
  });

  it('undoes nothing while the editor is locked for an update', async () => {
    const view = edited([lockExtension(true)]);
    attachEditorContextMenu(view);

    await rightClick(view);
    click(sharedId('undo'));

    expect(view.state.doc.toString()).toBe('alpha!');
  });

  it('builds one native menu and replaces the webview menu', async () => {
    const a = editor('alpha');
    const b = editor('beta');
    attachEditorContextMenu(a);
    attachEditorContextMenu(b);

    const first = await rightClick(a);
    await rightClick(b);

    expect(first.defaultPrevented).toBe(true);
    expect(Menu.new).toHaveBeenCalledOnce();
  });

  it('opens the menu at the mouse through popup_menu, never Menu.popup (v0.2 Ruling 56)', async () => {
    attachEditorContextMenu(editor('alpha'));

    await rightClick(views[0]);

    expect(tauri.popupMenu).toHaveBeenCalledOnce();
    expect(tauri.popupMenu).toHaveBeenCalledWith(tauri.menus[0].rid);
    expect(tauri.menus[0].popup).not.toHaveBeenCalled();
  });

  // The menu would take the release, and WebKit would lose the next click (v0.2 Ruling 61).
  it('opens the menu only once the right button is released', async () => {
    const view = editor('alpha');
    attachEditorContextMenu(view);

    view.contentDOM.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2 }),
    );
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tauri.popupMenu).not.toHaveBeenCalled();
    window.dispatchEvent(new MouseEvent('pointerup', { button: 2, buttons: 0 }));

    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledWith(tauri.menus[0].rid));
  });

  it('shows no menu if the window loses focus before the release', async () => {
    const view = editor('alpha');
    attachEditorContextMenu(view);

    view.contentDOM.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2 }),
    );
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalled());
    window.dispatchEvent(new Event('blur'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    window.dispatchEvent(new MouseEvent('pointerup', { button: 2, buttons: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(tauri.popupMenu).not.toHaveBeenCalled();
    await rightClick(view);
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledOnce());
  });
});

describe('editor context menus in two windows (Ruling 65)', () => {
  it("runs an item in the window whose menu it is, though the other window's menu was built later", async () => {
    const a = editor('alpha');
    attachEditorContextMenu(a);
    await rightClick(a);
    const boldInA = sharedId('bold');

    vi.resetModules(); // the second window's own copy of the module
    const other = await import('./contextMenu');
    const b = editor('beta');
    other.attachEditorContextMenu(b);
    b.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledTimes(2));

    expect(sharedId('bold')).not.toBe(boldInA);
    click(boldInA);
    expect([a.state.doc.toString(), b.state.doc.toString()]).toEqual(['**alpha**', 'beta']);
  });
});

describe('editor context menu language (Rulings 31, 52)', () => {
  const FIXTURE = {
    'contextMenu.undo': 'xx Undo',
    'contextMenu.redo': 'xx Redo',
    'contextMenu.cut': 'xx Cut',
    'contextMenu.copy': 'xx Copy',
    'contextMenu.paste': 'xx Paste',
    'contextMenu.selectAll': 'xx Select All',
    'contextMenu.bold': 'xx Bold',
    'contextMenu.italic': 'xx Italic',
    'contextMenu.link': 'xx Link',
  } as Record<string, string>;
  // contextMenu is a fresh module in each test, so it reads a fresh i18n module too.
  let i18n: typeof import('../i18n/index.svelte');
  beforeEach(async () => {
    i18n = await import('../i18n/index.svelte');
    i18n.registerLanguage({ tag: 'xx', nativeName: 'xx', messages: FIXTURE });
  });
  afterEach(() => i18n.setUiLanguage('en'));

  const names = (call: number) =>
    (vi.mocked(Menu.new).mock.calls[call]![0]!.items as { text?: string; item?: string }[]).map((i) => i.text ?? i.item);

  it("gives the native clipboard items muda's own English, access keys included", async () => {
    attachEditorContextMenu(editor('alpha'));

    await rightClick(views[0]);

    expect(names(0)).toEqual([
      'Undo',
      'Redo',
      'Separator',
      'Cu&t',
      '&Copy',
      '&Paste',
      'Select &All',
      'Separator',
      'Bold',
      'Italic',
      'Link',
    ]);
  });

  it('names every item in the UI language, the native ones too', async () => {
    i18n.setUiLanguage('xx');
    attachEditorContextMenu(editor('alpha'));

    await rightClick(views[0]);

    expect(names(0)).toEqual([
      'xx Undo',
      'xx Redo',
      'Separator',
      'xx Cut',
      'xx Copy',
      'xx Paste',
      'xx Select All',
      'Separator',
      'xx Bold',
      'xx Italic',
      'xx Link',
    ]);
  });

  it('builds the shared menu again after a language change, and its items still work', async () => {
    const view = editor('alpha');
    attachEditorContextMenu(view);
    await rightClick(view);

    // In Tauri, close and build are two IPC calls, so a slow close must still finish first.
    const old = tauri.menus[0]!;
    const closeNow = old.close.getMockImplementation() as () => Promise<void>;
    old.close.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await closeNow();
    });

    i18n.setUiLanguage('xx');
    view.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledTimes(2));

    expect(Menu.new).toHaveBeenCalledTimes(2);
    expect(names(1)[0]).toBe('xx Undo');
    expect(tauri.menus[0]!.close).toHaveBeenCalled();
    expect(tauri.popupMenu).toHaveBeenLastCalledWith(tauri.menus[1]!.rid);
    // The old menu shares the new one's ids, so closing it after the build would unhook them.
    click(sharedId('bold'));
    expect(view.state.doc.toString()).toBe('**alpha**');
  });
});

describe('spelling menu (spec item 8, Ruling 63)', () => {
  const WRONG = new Set(['teh', 'wrold', 'Lintel', "Lintel's", 'Lintel’s']);
  const SHARED_NAMES = ['undo', 'redo', 'bold', 'italic', 'link'];
  let spell: typeof import('../spell/spellExtension');
  let suggestions: Promise<string[]>;
  const config = {
    enabled: () => true,
    language: () => 'en-GB' as const,
    lookup: () => async (words: string[]) => words.map((word) => !WRONG.has(word)),
    ignored: () => new Set<string>(),
    onError: vi.fn(),
    suggest: vi.fn((_lang: SpellLang, _word: string) => suggestions),
    addWord: vi.fn(async (_word: string) => {}),
    ignore: vi.fn((_word: string) => {}),
  } satisfies SpellConfig;

  beforeEach(async () => {
    spell = await import('../spell/spellExtension');
    suggestions = Promise.resolve(['the', 'ten', 'tech']);
    for (const fn of [config.onError, config.suggest, config.addWord, config.ignore]) fn.mockClear();
    config.suggest.mockImplementation(() => suggestions);
  });

  async function spelt(text: string, extensions: Extension = []): Promise<EditorView> {
    const state = EditorState.create({ doc: text, extensions: [history(), markdown(), extensions, spell.spellExtension(config)] });
    const view = new EditorView({ parent: document.body, state });
    views.push(view);
    await vi.waitFor(() => expect(view.contentDOM.querySelector('.cm-spellError')).not.toBeNull());
    attachEditorContextMenu(view);
    return view;
  }

  // jsdom has no layout: every position's box is 0-100 by 0-20, so a click at (5, 5) is inside the word.
  function mouseAt(view: EditorView, pos: number, box = { left: 0, right: 100, top: 0, bottom: 20 }): void {
    vi.spyOn(view, 'posAtCoords').mockReturnValue(pos);
    vi.spyOn(view, 'coordsAtPos').mockReturnValue(box);
  }

  // Right-clicks the text at `pos`; resolves once the menu has been shown.
  async function rightClickAt(view: EditorView, pos: number): Promise<MouseEvent> {
    mouseAt(view, pos);
    const shown = tauri.popupMenu.mock.calls.length;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    view.contentDOM.dispatchEvent(event);
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledTimes(shown + 1));
    return event;
  }

  const items = (call = -1): Item[] => vi.mocked(Menu.new).mock.calls.at(call)![0]!.items as Item[];
  const names = (call = -1) => items(call).map((i) => i.text ?? i.item);
  const itemNamed = (text: string, call = -1) => items(call).find((i) => i.text === text)!;

  it('builds a fresh menu for a marked word: spelling first, then the usual items', async () => {
    const view = await spelt('a teh b');

    await rightClickAt(view, 3);

    expect(names()).toEqual([
      t('spell.menuHeading', { word: 'teh' }),
      'the',
      'ten',
      'tech',
      t('spell.addToDictionary'),
      t('spell.ignore'),
      'Separator',
      'Undo',
      'Redo',
      'Separator',
      'Cu&t',
      '&Copy',
      '&Paste',
      'Select &All',
      'Separator',
      'Bold',
      'Italic',
      'Link',
    ]);
    expect(items()[0].enabled).toBe(false);
    expect(config.suggest).toHaveBeenCalledWith('en-GB', 'teh');
    expect(tauri.popupMenu).toHaveBeenCalledWith(tauri.menus.at(-1)!.rid);
  });

  it('guard: replaces the webview menu before asking for suggestions', async () => {
    let answer!: (words: string[]) => void;
    suggestions = new Promise((resolve) => (answer = resolve));
    const view = await spelt('a teh b');
    mouseAt(view, 3);

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    view.contentDOM.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    answer([]);
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledOnce());
  });

  it('finds the word from the click, not the cursor, and replaces it as one Undo step (Ruling 71)', async () => {
    const view = await spelt('teh and wrold');
    view.dispatch({ selection: { anchor: 1 } });

    await rightClickAt(view, 10);
    click(itemNamed('the').id!);

    expect(config.suggest).toHaveBeenCalledWith('en-GB', 'wrold');
    expect(view.state.doc.toString()).toBe('teh and the');
    undo(view);
    expect(view.state.doc.toString()).toBe('teh and wrold');
  });

  it('keeps the replace apart from typing just before it', async () => {
    const view = await spelt('wrold a  b');
    view.dispatch({ changes: { from: 8, insert: 'teh' }, userEvent: 'input.type' });
    await vi.waitFor(() => expect(spell.misspellingAt(view.state, 9)).not.toBeNull());

    await rightClickAt(view, 9);
    click(itemNamed('the').id!);
    undo(view);

    expect(view.state.doc.toString()).toBe('wrold a teh b');
  });

  it('Add to Dictionary saves the clicked word, and Ignore ignores it', async () => {
    const view = await spelt('teh and wrold');

    await rightClickAt(view, 10);
    click(itemNamed(t('spell.addToDictionary')).id!);
    await rightClickAt(view, 1);
    click(itemNamed(t('spell.ignore')).id!);

    expect(config.addWord).toHaveBeenCalledWith('wrold');
    expect(config.ignore).toHaveBeenCalledWith('teh');
  });

  it('gives each click its own ids, so the shared menu keeps its channels (Ruling 63)', async () => {
    const view = await spelt('teh beta');

    await rightClickAt(view, 6);
    const shared = SHARED_NAMES.map(sharedId);
    await rightClickAt(view, 1);
    const first = items().flatMap((i) => (i.id ? [i.id] : []));
    await rightClickAt(view, 1);
    const second = items().flatMap((i) => (i.id ? [i.id] : []));

    expect(first.length).toBe(items().filter((i) => !i.item).length);
    expect(new Set([...first, ...second]).size).toBe(first.length + second.length);
    expect(first.filter((id) => shared.includes(id))).toEqual([]);
    expect(shared.every((id) => tauri.channels.has(id))).toBe(true);
  });

  it('closes the last spelling menu when the next is built or the window unloads, never as it closes', async () => {
    const view = await spelt('teh beta');

    await rightClickAt(view, 1);
    const first = tauri.menus.at(-1)!;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(first.close).not.toHaveBeenCalled();
    await rightClickAt(view, 1);
    const second = tauri.menus.at(-1)!;

    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pagehide'));
    expect(second.close).toHaveBeenCalledOnce();
  });

  it('guard: keeps the shared menu for a word spelt right', async () => {
    const view = await spelt('teh beta gamma');

    const event = await rightClickAt(view, 6);
    await rightClickAt(view, 11);

    expect(event.defaultPrevented).toBe(true);
    expect(Menu.new).toHaveBeenCalledOnce();
    expect(names(0)[0]).toBe('Undo');
  });

  it('greys out the suggestions while the document is locked; Add and Ignore stay (Ruling 72)', async () => {
    const view = await spelt('a teh b', lockExtension(true));

    await rightClickAt(view, 3);
    click(itemNamed('the').id!);

    expect(['the', 'ten', 'tech'].map((s) => itemNamed(s).enabled)).toEqual([false, false, false]);
    expect(view.state.doc.toString()).toBe('a teh b');
    expect([t('spell.addToDictionary'), t('spell.ignore')].map((s) => itemNamed(s).enabled !== false)).toEqual([true, true]);
  });

  function deferredSuggestions(): (words: string[]) => void {
    let answer!: (words: string[]) => void;
    suggestions = new Promise((resolve) => (answer = resolve));
    return (words) => answer(words);
  }

  function contextMenuAt(view: EditorView, clientX = 5): void {
    view.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY: 5 }));
  }

  const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

  it('shows one spelling menu, the latest, for two quick right-clicks (Rulings 75, 82)', async () => {
    const answer = deferredSuggestions();
    const view = await spelt('a teh b');
    mouseAt(view, 3);

    contextMenuAt(view);
    contextMenuAt(view);
    answer(['the']);
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalled());
    await settle(20);

    expect(Menu.new).toHaveBeenCalledOnce();
    expect(tauri.popupMenu).toHaveBeenCalledOnce();
    expect(tauri.menus[0].close).not.toHaveBeenCalled();
    await rightClickAt(view, 3);
    expect(Menu.new).toHaveBeenCalledTimes(2);
  });

  it('drops a spelling menu once a later right-click has shown the usual menu (Ruling 81)', async () => {
    const answer = deferredSuggestions();
    const view = await spelt('a teh good');
    mouseAt(view, 3);
    contextMenuAt(view);

    await rightClickAt(view, 8);
    answer(['the']);
    await settle(20);

    expect(tauri.popupMenu).toHaveBeenCalledOnce();
    expect(names(0)[0]).toBe('Undo');
    expect(Menu.new).toHaveBeenCalledOnce();
  });

  it('gives the last right-click its spelling menu after misspelt, spelt right, misspelt (Ruling 82)', async () => {
    const answers: ((words: string[]) => void)[] = [];
    config.suggest.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const view = await spelt('a teh good wrold');
    mouseAt(view, 3);
    contextMenuAt(view);
    await rightClickAt(view, 8);
    mouseAt(view, 13);
    contextMenuAt(view);

    for (const answer of answers) answer(['the']);
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledTimes(2));
    await settle(20);

    expect(tauri.popupMenu).toHaveBeenCalledTimes(2);
    expect(names(0)[0]).toBe('Undo');
    expect(names()[0]).toBe(t('spell.menuHeading', { word: 'wrold' }));
    expect(tauri.popupMenu).toHaveBeenLastCalledWith(tauri.menus.at(-1)!.rid);
    expect(Menu.new).toHaveBeenCalledTimes(2);
  });

  it('drops a spelling menu that a right-click overtakes while it is built (Ruling 82)', async () => {
    const real = vi.mocked(Menu.new).getMockImplementation()!;
    let build!: () => void;
    const built = new Promise<void>((resolve) => (build = resolve));
    vi.mocked(Menu.new).mockImplementationOnce(async (options) => {
      await built;
      return real(options);
    });
    const view = await spelt('a teh good');
    mouseAt(view, 3);
    contextMenuAt(view);
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());

    await rightClickAt(view, 8);
    build();
    await settle(20);

    expect(tauri.popupMenu).toHaveBeenCalledOnce();
    // The usual menu was built first, while the spelling menu waited.
    expect(tauri.popupMenu).toHaveBeenCalledWith(tauri.menus[0].rid);
    expect(tauri.menus[1].close).toHaveBeenCalledOnce();
  });

  it('shows the menu without suggestions when the engine takes over 800 ms (Ruling 75)', async () => {
    deferredSuggestions();
    const view = await spelt('a teh b');
    mouseAt(view, 3);

    contextMenuAt(view);
    await settle(700);
    expect(tauri.popupMenu).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledOnce(), { timeout: 1000 });

    expect(names().slice(0, 4)).toEqual([t('spell.menuHeading', { word: 'teh' }), t('spell.addToDictionary'), t('spell.ignore'), 'Separator']);
  });

  it('shows no menu when the text or the cursor changes while it waits for suggestions (Ruling 75)', async () => {
    for (const change of [{ changes: { from: 7, insert: '!' } }, { selection: { anchor: 1 } }]) {
      const answer = deferredSuggestions();
      const view = await spelt('a teh b');
      mouseAt(view, 3);

      contextMenuAt(view);
      view.dispatch(change);
      answer(['the']);
      await settle(20);

      expect(Menu.new).not.toHaveBeenCalled();
      expect(tauri.popupMenu).not.toHaveBeenCalled();
    }
  });

  // WebKit on macOS selects the word under a right-click; CodeMirror sees it after the event.
  it('still shows the menu when the right-click selects the word or puts the cursor in it', async () => {
    for (const selection of [{ anchor: 2, head: 5 }, { anchor: 5 }]) {
      vi.mocked(Menu.new).mockClear();
      tauri.popupMenu.mockClear();
      const answer = deferredSuggestions();
      const view = await spelt('a teh b');
      mouseAt(view, 3);

      contextMenuAt(view);
      view.dispatch({ selection });
      answer(['the']);

      await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledOnce());
      expect(names()[0]).toBe(t('spell.menuHeading', { word: 'teh' }));
    }
  });

  it('adds and ignores the stem of a possessive, with either apostrophe (Ruling 76)', async () => {
    for (const word of ["Lintel's", 'Lintel’s']) {
      config.addWord.mockClear();
      config.ignore.mockClear();
      const view = await spelt(`a ${word} b`);

      await rightClickAt(view, 4);
      expect(items()[0].text).toBe(t('spell.menuHeading', { word }));
      click(itemNamed(t('spell.addToDictionary')).id!);
      await rightClickAt(view, 4);
      click(itemNamed(t('spell.ignore')).id!);

      expect(config.addWord).toHaveBeenCalledWith('Lintel');
      expect(config.ignore).toHaveBeenCalledWith('Lintel');
    }
  });

  it('acts on the word where edits have moved it, and not at all once it is changed (Ruling 79)', async () => {
    const view = await spelt('a teh wrold');

    await rightClickAt(view, 3);
    view.dispatch({ changes: { from: 0, insert: 'xx ' } });
    click(itemNamed('the').id!);
    expect(view.state.doc.toString()).toBe('xx a the wrold');

    await rightClickAt(view, 10);
    view.dispatch({ changes: { from: 11, insert: 'h' } });
    click(itemNamed('ten').id!);
    click(itemNamed(t('spell.addToDictionary')).id!);
    click(itemNamed(t('spell.ignore')).id!);

    expect(view.state.doc.toString()).toBe('xx a the wrhold');
    expect(config.addWord).not.toHaveBeenCalled();
    expect(config.ignore).not.toHaveBeenCalled();
  });

  it('stops following its word once one of its items has run', async () => {
    const view = await spelt('a teh b');

    await rightClickAt(view, 3);
    click(itemNamed(t('spell.ignore')).id!);
    click(itemNamed(t('spell.addToDictionary')).id!);

    expect(config.ignore).toHaveBeenCalledWith('teh');
    expect(config.addWord).not.toHaveBeenCalled();
  });

  it('gives two windows different ids, so neither takes the other\'s clicks (Ruling 80)', async () => {
    const one = await spelt('a teh b');
    await rightClickAt(one, 3);
    const first = items().flatMap((i) => (i.id ? [i.id] : []));
    // A second window has its own copy of the module.
    vi.resetModules();
    ({ attachEditorContextMenu } = await import('./contextMenu'));
    spell = await import('../spell/spellExtension');
    const two = await spelt('a wrold b');
    await rightClickAt(two, 4);
    const second = items().flatMap((i) => (i.id ? [i.id] : []));

    expect(first.filter((id) => second.includes(id))).toEqual([]);
    click(itemNamed(t('spell.addToDictionary'), 0).id!);
    expect(config.addWord).toHaveBeenCalledWith('teh');
  });

  it('takes the word at the cursor for a menu opened from the keyboard (Menu key, Shift+F10)', async () => {
    const keyboard = [
      // Pointer Events mark a menu not opened by a pointing device with pointerId -1.
      () => new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerId: -1, clientX: 5, clientY: 5 }),
      // An engine that gives such a menu no position at all.
      () => new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    ];
    for (const [i, event] of keyboard.entries()) {
      const view = await spelt('a teh b');
      view.dispatch({ selection: { anchor: 3 } });
      // The mouse is over `a`, spelt right, nowhere near the word.
      mouseAt(view, 0);

      view.contentDOM.dispatchEvent(event());
      await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledTimes(i + 1));

      expect(names()[0]).toBe(t('spell.menuHeading', { word: 'teh' }));
    }
  });

  it('opens the usual menu for a click past the end of a line ending in a misspelt word (Ruling 80)', async () => {
    const view = await spelt('a teh');
    mouseAt(view, 5, { left: 10, right: 40, top: 0, bottom: 20 });

    contextMenuAt(view, 80);
    await vi.waitFor(() => expect(tauri.popupMenu).toHaveBeenCalledOnce());

    expect(names()[0]).toBe('Undo');
    expect(config.suggest).not.toHaveBeenCalled();
  });

  it('still opens with Add and Ignore when the suggestions fail, and throws nothing (Rulings 40, 73)', async () => {
    config.suggest.mockRejectedValueOnce(new Error('engine down'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = await spelt('a teh b');

    await rightClickAt(view, 3);

    expect(names().slice(0, 4)).toEqual([t('spell.menuHeading', { word: 'teh' }), t('spell.noSuggestions'), t('spell.addToDictionary'), t('spell.ignore')]);
    expect(itemNamed(t('spell.noSuggestions')).enabled).toBe(false);
    expect(config.onError).toHaveBeenCalledOnce();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
