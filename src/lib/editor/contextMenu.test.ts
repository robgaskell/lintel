import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { history } from '@codemirror/commands';
import { EditorState, StateEffect, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Menu } from '@tauri-apps/api/menu';
import { lockExtension } from './setup';

// Models Tauri: one app-wide id -> handler map; a later item with the same id replaces
// the handler, and closing a menu removes its ids whoever owns them now.
const tauri = vi.hoisted(() => ({
  channels: new Map<string, (id: string) => void>(),
  menus: [] as { rid: number; popup: ReturnType<typeof vi.fn> }[],
  popupMenu: vi.fn(async (_rid: number) => {}),
}));

type Item = { id?: string; action?: (id: string) => void };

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
    click('bold');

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
    click('italic');

    expect(b.state.doc.toString()).toBe('*beta*');
  });

  // Spec end state 6: undo and redo work from the context menu too.
  it('undoes and redoes the last edit in the right-clicked editor', async () => {
    const view = edited();
    attachEditorContextMenu(view);

    await rightClick(view);
    click('undo');
    expect(view.state.doc.toString()).toBe('alpha');
    click('redo');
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
    click('undo');
    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(['alpha', 'alpha', 'alpha']);
    click('redo');
    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(['alpha!', 'alpha!', 'alpha!']);
    [one, two].forEach(closeFollower);
  });

  it('lists Undo and Redo first, then the clipboard items', async () => {
    attachEditorContextMenu(editor('alpha'));

    await rightClick(views[0]);

    const items = vi.mocked(Menu.new).mock.calls[0][0]!.items as { text?: string; item?: string }[];
    const names = items.map((i) => i.text ?? i.item);
    expect(names.slice(0, 4)).toEqual(['Undo', 'Redo', 'Separator', 'Cut']);
  });

  it('undoes nothing while the editor is locked for an update', async () => {
    const view = edited([lockExtension(true)]);
    attachEditorContextMenu(view);

    await rightClick(view);
    click('undo');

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
