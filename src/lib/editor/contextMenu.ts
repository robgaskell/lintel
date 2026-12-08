import { Menu, type MenuItemOptions, type PredefinedMenuItemOptions } from '@tauri-apps/api/menu';
import { redo, undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { popupMenu } from '../ipc';
import { untilButtonsReleased } from '../os/buttonRelease';
import {
  addToDictionary,
  followMisspelling,
  ignoreWord,
  misspellingAt,
  replaceMisspelling,
  spellingSuggestions,
  type Misspelling,
} from '../spell/spellExtension';
import { insertLink, toggleBold, toggleItalic } from './commands';
import { runHistoryCommand } from './setup';
import { t, uiLanguage } from '../i18n/index.svelte';

type MenuEntry = MenuItemOptions | PredefinedMenuItemOptions;
type Command = (view: EditorView) => boolean;
type SpellingMenu = { menu: Menu; stopFollowing: () => void };

// Tauri routes menu clicks through one app-wide map keyed by item id, so per-editor
// menus with the same ids would steal each other's clicks. One menu serves every editor
// in this window; its ids carry WINDOW_PART, so another window's menu cannot take them (Ruling 65).
let menu: Promise<Menu> | null = null;
let menuLanguage = '';
let menuClosed: Promise<unknown> = Promise.resolve();
let target: EditorView | null = null;

// The menu built for the last right-click on a misspelt word. It is closed when the next is
// built or the window unloads, not when it closes: that could lose its click (Ruling 63).
let spellingMenu: SpellingMenu | null = null;
// Counts right-clicks, and numbers each spelling menu's ids. A spelling menu for an older one
// is dropped, so at most one shows and the latest always gets its menu (Rulings 81, 82).
let rightClicks = 0;
let closesOnUnload = false;
// Menu ids are app-wide, so each carries this window's own random part.
const WINDOW_PART = Math.random().toString(36).slice(2, 10);
// The engine answers in a few ms; a stuck one must not hold the menu back (Ruling 75).
const SUGGEST_LIMIT_MS = 800;

/** Replaces the webview's right-click menu on `view` with the shared native one. */
export function attachEditorContextMenu(view: EditorView): () => void {
  const onContextMenu = (event: MouseEvent) => {
    // Before any await, or Windows and Linux show the webview's own menu too.
    event.preventDefault();
    const word = misspellingAtMouse(view, event);
    const released = untilButtonsReleased(event);
    const click = ++rightClicks;
    if (!word) target = view;
    const shown = word ? showSpellingMenu(view, word, released, click) : showSharedMenu(released);
    shown.catch((err) => console.error('Context menu failed', err));
  };

  view.dom.addEventListener('contextmenu', onContextMenu);
  return () => {
    view.dom.removeEventListener('contextmenu', onContextMenu);
    if (target === view) target = null;
  };
}

// A right-click does not move the cursor, so the word comes from the mouse. posAtCoords
// gives the nearest place, so a click past a line's end would find its last word.
function misspellingAtMouse(view: EditorView, event: MouseEvent): Misspelling | null {
  if (openedByKeyboard(event)) return misspellingAt(view.state, view.state.selection.main.head);
  const { clientX: x, clientY: y } = event;
  const pos = view.posAtCoords({ x, y });
  const word = pos === null ? null : misspellingAt(view.state, pos);
  return word && insideWord(view, word, x, y) ? word : null;
}

// Menu key or Shift+F10. Pointer Events give it pointerId -1; an engine without them may give
// no position, and a real click at 0, 0 would be on the window's edge, not the text.
function openedByKeyboard(event: MouseEvent): boolean {
  if ((event as Partial<PointerEvent>).pointerId === -1) return true;
  return event.clientX === 0 && event.clientY === 0;
}

// A word can wrap: only its first line has a left edge, and only its last a right edge.
function insideWord(view: EditorView, at: Misspelling, x: number, y: number): boolean {
  const start = view.coordsAtPos(at.from, 1);
  const end = view.coordsAtPos(at.to, -1);
  if (!start || !end || y < start.top || y > end.bottom) return false;
  return (y >= start.bottom || x >= start.left) && (y < end.top || x <= end.right);
}

async function showSharedMenu(released: Promise<boolean>): Promise<void> {
  const m = await sharedMenu();
  if (await released) await popupMenu(m.rid);
}

function sharedMenu(): Promise<Menu> {
  if (menu && menuLanguage !== uiLanguage.tag) {
    // Closed before the new one is built: closing drops the click handlers of its ids, which the new one reuses.
    menuClosed = menu.then((old) => old.close()).catch((err) => console.error('Could not close the editor menu', err));
    menu = null;
  }
  menuLanguage = uiLanguage.tag;
  menu ??= menuClosed
    .then(() => Menu.new({ items: usualItems(`editor-${WINDOW_PART}-`, onTarget) }))
    .catch((err) => {
      menu = null; // let the next right-click try again
      throw err;
    });
  return menu;
}

// Built fresh for each click, so no item is added to or removed from an open menu.
async function showSpellingMenu(
  view: EditorView,
  at: Misspelling,
  released: Promise<boolean>,
  click: number,
): Promise<void> {
  const before = view.state;
  const suggestions = await withinLimit(spellingSuggestions(before, at.word));
  const moved = view.state.doc !== before.doc || !view.state.selection.eq(before.selection);
  if (moved || click !== rightClicks) return;
  const built = await buildSpellingMenu(view, at, suggestions, click);
  if (click !== rightClicks) {
    closeSpellingMenu(built);
    return;
  }
  const previous = spellingMenu;
  spellingMenu = built;
  closeOnUnload();
  closeSpellingMenu(previous);
  if (await released) await popupMenu(built.menu.rid);
}

// Null when the engine took too long: then no suggestion items show at all.
async function withinLimit(found: Promise<string[]>): Promise<string[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), SUGGEST_LIMIT_MS)));
  try {
    return await Promise.race([found, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function buildSpellingMenu(
  view: EditorView,
  at: Misspelling,
  suggestions: string[] | null,
  click: number,
): Promise<SpellingMenu> {
  const id = `spelling-${WINDOW_PART}-${click}-`;
  const followed = followMisspelling(view, at);
  // Each item finds the word again when clicked, as edits can move or change it (Ruling 79).
  // Following stops once an item has run; closing the menu here could lose a click (Ruling 63).
  const onWord = (act: (word: Misspelling) => void) => () => {
    const word = followed.current();
    followed.stop();
    if (word) act(word);
  };
  const onView = (command: Command) => {
    followed.stop();
    runAndFocus(view, command);
  };
  // A locked document takes no edits, so its suggestions are greyed out (Ruling 72).
  const locked = view.state.readOnly;
  const offered: MenuEntry[] =
    suggestions?.length === 0
      ? [{ id: `${id}none`, text: t('spell.noSuggestions'), enabled: false }]
      : (suggestions ?? []).map((suggestion, i) => ({
          id: `${id}suggestion-${i}`,
          text: suggestion,
          enabled: !locked,
          action: onWord((word) => onView((v) => replaceMisspelling(v, word, suggestion))),
        }));
  try {
    const menu = await Menu.new({
      items: [
        { id: `${id}heading`, text: t('spell.menuHeading', { word: at.word }), enabled: false },
        ...offered,
        {
          id: `${id}add`,
          text: t('spell.addToDictionary'),
          action: onWord((word) => void addToDictionary(view.state, word.word)),
        },
        { id: `${id}ignore`, text: t('spell.ignore'), action: onWord((word) => ignoreWord(view.state, word.word)) },
        { item: 'Separator' },
        ...usualItems(id, onView),
      ],
    });
    return { menu, stopFollowing: followed.stop };
  } catch (err) {
    followed.stop();
    throw err;
  }
}

function closeSpellingMenu(built: SpellingMenu | null): void {
  built?.stopFollowing();
  built?.menu.close().catch((err) => console.error('Could not close the spelling menu', err));
}

function closeOnUnload(): void {
  if (closesOnUnload) return;
  closesOnUnload = true;
  window.addEventListener('pagehide', () => {
    closeSpellingMenu(spellingMenu);
    spellingMenu = null;
  });
}

function usualItems(idPrefix: string, run: (command: Command) => void): MenuEntry[] {
  return [
    // The document's history: a native Undo item would not reach it on every OS.
    { id: `${idPrefix}undo`, text: t('contextMenu.undo'), action: () => run((view) => runHistoryCommand(view, undo)) },
    { id: `${idPrefix}redo`, text: t('contextMenu.redo'), action: () => run((view) => runHistoryCommand(view, redo)) },
    { item: 'Separator' },
    { item: 'Cut', text: t('contextMenu.cut') },
    { item: 'Copy', text: t('contextMenu.copy') },
    { item: 'Paste', text: t('contextMenu.paste') },
    { item: 'SelectAll', text: t('contextMenu.selectAll') },
    { item: 'Separator' },
    { id: `${idPrefix}bold`, text: t('contextMenu.bold'), action: () => run(toggleBold) },
    { id: `${idPrefix}italic`, text: t('contextMenu.italic'), action: () => run(toggleItalic) },
    { id: `${idPrefix}link`, text: t('contextMenu.link'), action: () => run(insertLink) },
  ];
}

function onTarget(command: Command): void {
  if (target) runAndFocus(target, command);
}

function runAndFocus(view: EditorView, command: Command): void {
  command(view);
  view.focus();
}
