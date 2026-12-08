import { Menu, MenuItem, PredefinedMenuItem } from '@tauri-apps/api/menu';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { message } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { docs, type DocState } from '../docs/store.svelte';
import { popupMenu } from '../ipc';
import { docIdOfPanel } from '../editor/views';
import { untilButtonsReleased } from '../os/buttonRelease';
import { currentPlatform, type Platform } from '../os/platform';
import { openDocInNewWindow, tooLargeToMove } from '../os/windows';
import { t } from '../i18n/index.svelte';
import { rejectionText } from '../i18n/uiError';
import type { Workspace } from './workspace';

export interface TabMenuItem {
  id: string;
  label: string;
  enabled: boolean;
}

export type TabActions = Pick<
  Workspace,
  'closeView' | 'closeOthers' | 'closeToSide' | 'panelIdsToSide' | 'closeAll' | 'setPinned' | 'split'
>;

/** The tab menu items the Window menu repeats for the active tab (spec item 8). */
export type TabActionId =
  | 'tab-pin'
  | 'tab-close-others'
  | 'tab-close-right'
  | 'tab-close-all'
  | 'tab-new-window'
  | 'tab-copy-path'
  | 'tab-reveal';

type TabMenuId = TabActionId | 'tab-close' | 'tab-close-left' | 'tab-copy-contents' | 'tab-split-right' | 'tab-split-down';

/** What decides whether a tab item is on, in the tab menu and the Window menu alike. */
export interface TabFacts {
  hasPath: boolean;
  hasLeft: boolean;
  hasRight: boolean;
  tooLarge: boolean;
}

export interface TabMenuState {
  hasTab: boolean;
  hasPath: boolean;
  pinned: boolean;
  hasRight: boolean;
  tooLarge: boolean;
}

/** Whether the tab has any tab to its left and to its right in its group. */
export interface TabsBeside {
  left: boolean;
  right: boolean;
}

/** The Window menu's tab items, or the tab's own menu: each has its own keys (Ruling 41). */
export type TabItemsIn = 'windowMenu' | 'tabMenu';

const LABELS = {
  windowMenu: {
    pin: 'menu.pinTab',
    unpin: 'menu.unpinTab',
    newWindow: 'menu.openInNewWindow',
    newWindowTooLarge: 'menu.openInNewWindowTooLarge',
    macos: 'menu.revealMacos',
    windows: 'menu.revealWindows',
    linux: 'menu.revealLinux',
  },
  tabMenu: {
    pin: 'menu.tab.pin',
    unpin: 'menu.tab.unpin',
    newWindow: 'menu.tab.openInNewWindow',
    newWindowTooLarge: 'menu.tab.openInNewWindowTooLarge',
    macos: 'menu.tab.revealMacos',
    windows: 'menu.tab.revealWindows',
    linux: 'menu.tab.revealLinux',
  },
} as const;

export function revealLabel(platform: Platform, menu: TabItemsIn): string {
  return t(LABELS[menu][platform]);
}

export function pinLabel(pinned: boolean, menu: TabItemsIn): string {
  return t(pinned ? LABELS[menu].unpin : LABELS[menu].pin);
}

export function newWindowLabel(tooLarge: boolean, menu: TabItemsIn): string {
  return t(tooLarge ? LABELS[menu].newWindowTooLarge : LABELS[menu].newWindow);
}

/** Whether a tab item is on. Both menus use this, so they always agree (Ruling 82). */
export function tabItemEnabled(id: TabMenuId, tab: TabFacts): boolean {
  switch (id) {
    case 'tab-close-left':
      return tab.hasLeft;
    case 'tab-close-right':
      return tab.hasRight;
    case 'tab-copy-path':
    case 'tab-reveal':
      return tab.hasPath;
    case 'tab-new-window':
      return !tab.tooLarge;
    default:
      return true;
  }
}

export function activeTabState(doc: DocState | undefined, hasRight: boolean, tooLarge: boolean): TabMenuState {
  if (!doc) return { hasTab: false, hasPath: false, pinned: false, hasRight: false, tooLarge: false };
  return { hasTab: true, hasPath: doc.path !== null, pinned: doc.pinned, hasRight, tooLarge };
}

/** The tab menu's items for `doc`, in order. Separators exist only in the native menu. */
export function tabMenuItems(
  doc: DocState,
  platform: Platform,
  beside: TabsBeside = { left: true, right: true },
): TabMenuItem[] {
  const facts: TabFacts = {
    hasPath: doc.path !== null,
    hasLeft: beside.left,
    hasRight: beside.right,
    tooLarge: tooLargeToMove(doc),
  };
  const item = (id: TabMenuId, label: string): TabMenuItem => ({ id, label, enabled: tabItemEnabled(id, facts) });
  return [
    item('tab-close', t('menu.tab.close')),
    item('tab-close-others', t('menu.tab.closeOthers')),
    item('tab-close-left', t('menu.tab.closeToLeft')),
    item('tab-close-right', t('menu.tab.closeToRight')),
    item('tab-close-all', t('menu.tab.closeAll')),
    item('tab-copy-contents', t('menu.tab.copyContents')),
    item('tab-copy-path', t('menu.tab.copyPath')),
    // On for a lone tab too: Split opens a second view of the doc (spec item 11).
    item('tab-split-right', t('menu.tab.splitRight')),
    item('tab-split-down', t('menu.tab.splitDown')),
    item('tab-new-window', newWindowLabel(facts.tooLarge, 'tabMenu')),
    item('tab-pin', pinLabel(doc.pinned, 'tabMenu')),
    item('tab-reveal', revealLabel(platform, 'tabMenu')),
  ];
}

/** The tab menu and the Window menu both run their items through here. */
export function runTabAction(id: TabMenuId, tabs: TabActions, doc: DocState, panelId: string): unknown {
  return ACTIONS[id](tabs, doc, panelId);
}

// `panelId` is the clicked tab; doc-level items use `doc` instead.
const ACTIONS: Record<TabMenuId, (tabs: TabActions, doc: DocState, panelId: string) => unknown> = {
  'tab-close': (tabs, _, panelId) => tabs.closeView(panelId),
  'tab-close-others': (tabs, _, panelId) => tabs.closeOthers(panelId),
  'tab-close-left': (tabs, _, panelId) => tabs.closeToSide(panelId, 'left'),
  'tab-close-right': (tabs, _, panelId) => tabs.closeToSide(panelId, 'right'),
  'tab-close-all': (tabs, _, panelId) => tabs.closeAll(panelId),
  // The live buffer, so unsaved edits are copied too.
  'tab-copy-contents': (_, doc) => writeText(doc.text),
  'tab-copy-path': (_, doc) => doc.path !== null && writeText(doc.path),
  'tab-split-right': (tabs, _, panelId) => tabs.split(panelId, 'right'),
  'tab-split-down': (tabs, _, panelId) => tabs.split(panelId, 'below'),
  'tab-new-window': (_, doc) => openDocInNewWindow(doc.id),
  'tab-pin': (tabs, doc) => tabs.setPinned(doc.id, !doc.pinned),
  'tab-reveal': (_, doc) => doc.path !== null && revealItemInDir(doc.path),
};

// As in the TabMenu artboard.
const SEPARATOR_AFTER = new Set(['tab-close-all', 'tab-copy-path', 'tab-new-window']);
// Hints only for shortcuts that are really bound (Ruling 164).
const ACCELERATOR: Record<string, string> = {
  'tab-close': 'CmdOrCtrl+W',
  'tab-split-right': 'CmdOrCtrl+\\',
};

interface SharedMenu {
  menu: Menu;
  items: Map<string, MenuItem>;
}

// One menu for every tab of this window. Tauri keys clicks by id across the app, so ids are
// stable within a window and carry its label (Rulings 56, 57, 164, 188).
let shared: Promise<SharedMenu> | null = null;
let tabs: TabActions | null = null;
// The panel id of the tab the menu is for.
let targetId: string | null = null;
// True from a right-click until its menu closes; a second right-click meanwhile would
// relabel the first menu and retarget its actions (Ruling 175).
let showing = false;

/** Replaces the webview's right-click menu on the tabs inside `el` with the tab menu. */
export function attachTabMenu(el: HTMLElement, workspace: TabActions): () => void {
  tabs = workspace;
  const onContextMenu = (event: MouseEvent) => {
    const id = tabPanelId(event.target);
    if (!id) return;
    event.preventDefault();
    showTabMenu(id, untilButtonsReleased(event)).catch((err) =>
      message(t('dialog.tabMenuFailed', { error: rejectionText(err) }), { title: 'Lintel', kind: 'error' }),
    );
  };
  el.addEventListener('contextmenu', onContextMenu);
  return () => {
    el.removeEventListener('contextmenu', onContextMenu);
    if (tabs === workspace) tabs = null;
  };
}

/**
 * Shows the tab menu for the tab of `panelId` at the mouse once `released` is true; nothing
 * when it is false. Resolves once the menu has closed; does nothing while another tab menu
 * is opening or open.
 */
export async function showTabMenu(panelId: string, released: Promise<boolean> = Promise.resolve(true)): Promise<void> {
  const doc = docs.get(docIdOfPanel(panelId));
  if (!doc || showing) return;
  showing = true;
  try {
    targetId = panelId;
    const wanted = tabMenuItems(doc, currentPlatform(), tabsBeside(panelId));
    const { menu, items } = await sharedMenu(wanted);
    await Promise.all(
      wanted.map(async ({ id, label, enabled }) => {
        const item = items.get(id);
        await item?.setText(label);
        await item?.setEnabled(enabled);
      }),
    );
    if (!(await released)) return;
    // Answers only after the menu closes (macOS and Windows run it modally).
    await popupMenu(menu.rid);
  } finally {
    showing = false;
  }
}

/** The panel id of the tab that `target` is in, if any. */
export function tabPanelId(target: EventTarget | null): string | undefined {
  const tab = target instanceof Element ? target.closest('.dv-tab') : null;
  return tab?.querySelector<HTMLElement>('.lintel-tab')?.dataset.panelId;
}

// No workspace to ask: leave both on, like every other item.
function tabsBeside(panelId: string): TabsBeside {
  if (!tabs) return { left: true, right: true };
  return {
    left: tabs.panelIdsToSide(panelId, 'left').length > 0,
    right: tabs.panelIdsToSide(panelId, 'right').length > 0,
  };
}

function sharedMenu(first: TabMenuItem[]): Promise<SharedMenu> {
  shared ??= buildMenu(first).catch((err) => {
    shared = null; // let the next right-click try again
    throw err;
  });
  return shared;
}

async function buildMenu(first: TabMenuItem[]): Promise<SharedMenu> {
  const items = new Map<string, MenuItem>();
  const entries: (MenuItem | PredefinedMenuItem)[] = [];
  const window = getCurrentWindow().label;
  for (const { id, label, enabled } of first) {
    const item = await MenuItem.new({
      id: `${id}@${window}`,
      text: label,
      enabled,
      accelerator: ACCELERATOR[id],
      action: () => runAction(id),
    });
    items.set(id, item);
    entries.push(item);
    if (SEPARATOR_AFTER.has(id)) entries.push(await PredefinedMenuItem.new({ item: 'Separator' }));
  }
  return { menu: await Menu.new({ items: entries }), items };
}

function runAction(id: string): void {
  const panelId = targetId;
  const doc = panelId === null ? undefined : docs.get(docIdOfPanel(panelId));
  if (panelId === null || !doc || !tabs || !isTabMenuId(id)) return;
  const target = tabs;
  Promise.resolve()
    .then(() => runTabAction(id, target, doc, panelId))
    .catch((err) => message(rejectionText(err), { title: 'Lintel', kind: 'error' }));
}

function isTabMenuId(id: string): id is TabMenuId {
  return Object.hasOwn(ACTIONS, id);
}
