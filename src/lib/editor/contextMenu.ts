import { Menu, type MenuItemOptions, type PredefinedMenuItemOptions } from '@tauri-apps/api/menu';
import { redo, undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { popupMenu } from '../ipc';
import { untilButtonsReleased } from '../os/buttonRelease';
import {
  addToDictionary,
  ignoreWord,
  misspellingAt,
  replaceMisspelling,
  spellingSuggestions,
  type Misspelling,
} from '../spell/spellExtension';
import { spellStrings } from '../spell/strings';
import { insertLink, toggleBold, toggleItalic } from './commands';
import { runHistoryCommand } from './setup';

type MenuEntry = MenuItemOptions | PredefinedMenuItemOptions;
type Command = (view: EditorView) => boolean;

// Tauri routes menu clicks through one app-wide map keyed by item id, so per-editor
// menus with the same ids would steal each other's clicks. One menu serves every editor.
let menu: Promise<Menu> | null = null;
let target: EditorView | null = null;

// The menu built for the last right-click on a misspelt word. It is closed when the next is
// built or the window unloads, not when it closes: that could lose its click (Ruling 63).
let spellingMenu: Menu | null = null;
let spellingMenus = 0;
let closesOnUnload = false;
// Spelling menu ids are app-wide too, so they carry this window's own random part.
const WINDOW_PART = Math.random().toString(36).slice(2, 10);

/** Replaces the webview's right-click menu on `view` with the shared native one. */
export function attachEditorContextMenu(view: EditorView): () => void {
  const onContextMenu = (event: MouseEvent) => {
    // Before any await, or Windows and Linux show the webview's own menu too.
    event.preventDefault();
    const released = untilButtonsReleased(event);
    const word = misspellingAtMouse(view, event);
    if (!word) target = view;
    const shown = word ? showSpellingMenu(view, word, released) : showSharedMenu(released);
    shown.catch((err) => console.error('Context menu failed', err));
  };

  view.dom.addEventListener('contextmenu', onContextMenu);
  return () => {
    view.dom.removeEventListener('contextmenu', onContextMenu);
    if (target === view) target = null;
  };
}

// A right-click does not move the cursor, so the word comes from the mouse.
function misspellingAtMouse(view: EditorView, event: MouseEvent): Misspelling | null {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  return pos === null ? null : misspellingAt(view.state, pos);
}

async function showSharedMenu(released: Promise<boolean>): Promise<void> {
  const m = await sharedMenu();
  if (await released) await popupMenu(m.rid);
}

function sharedMenu(): Promise<Menu> {
  menu ??= Menu.new({ items: usualItems('', onTarget) }).catch((err) => {
    menu = null; // let the next right-click try again
    throw err;
  });
  return menu;
}

// Built fresh for each click, so no item is added to or removed from an open menu.
async function showSpellingMenu(view: EditorView, at: Misspelling, released: Promise<boolean>): Promise<void> {
  const suggestions = await spellingSuggestions(view.state, at.word);
  const id = `spelling-${WINDOW_PART}-${++spellingMenus}-`;
  const onView = (command: Command) => {
    command(view);
    view.focus();
  };
  // A locked document takes no edits, so its suggestions are greyed out (Ruling 72).
  const locked = view.state.readOnly;
  const offered: MenuEntry[] =
    suggestions.length === 0
      ? [{ id: `${id}none`, text: spellStrings.noSuggestions, enabled: false }]
      : suggestions.map((suggestion, i) => ({
          id: `${id}suggestion-${i}`,
          text: suggestion,
          enabled: !locked,
          action: () => onView((v) => replaceMisspelling(v, at, suggestion)),
        }));
  const built = await Menu.new({
    items: [
      { id: `${id}heading`, text: spellStrings.menuHeading(at.word), enabled: false },
      ...offered,
      { id: `${id}add`, text: spellStrings.addToDictionary, action: () => void addToDictionary(view.state, at.word) },
      { id: `${id}ignore`, text: spellStrings.ignore, action: () => ignoreWord(view.state, at.word) },
      { item: 'Separator' },
      ...usualItems(id, onView),
    ],
  });
  const previous = spellingMenu;
  spellingMenu = built;
  closeOnUnload();
  previous?.close().catch((err) => console.error('Could not close the spelling menu', err));
  if (await released) await popupMenu(built.rid);
}

function closeOnUnload(): void {
  if (closesOnUnload) return;
  closesOnUnload = true;
  window.addEventListener('pagehide', () => {
    spellingMenu?.close().catch((err) => console.error('Could not close the spelling menu', err));
    spellingMenu = null;
  });
}

function usualItems(idPrefix: string, run: (command: Command) => void): MenuEntry[] {
  return [
    // The document's history: a native Undo item would not reach it on every OS.
    { id: `${idPrefix}undo`, text: 'Undo', action: () => run((view) => runHistoryCommand(view, undo)) },
    { id: `${idPrefix}redo`, text: 'Redo', action: () => run((view) => runHistoryCommand(view, redo)) },
    { item: 'Separator' },
    { item: 'Cut' },
    { item: 'Copy' },
    { item: 'Paste' },
    { item: 'SelectAll' },
    { item: 'Separator' },
    { id: `${idPrefix}bold`, text: 'Bold', action: () => run(toggleBold) },
    { id: `${idPrefix}italic`, text: 'Italic', action: () => run(toggleItalic) },
    { id: `${idPrefix}link`, text: 'Link', action: () => run(insertLink) },
  ];
}

function onTarget(command: Command): void {
  if (!target) return;
  command(target);
  target.focus();
}
