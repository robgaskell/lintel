import { Menu, type MenuItemOptions, type PredefinedMenuItemOptions } from '@tauri-apps/api/menu';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { message } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { findByPath } from '../docs/store.svelte';
import { t } from '../i18n/index.svelte';
import { rejectionText } from '../i18n/uiError';
import { normalizePath, popupMenu } from '../ipc';
import { revealLabel, type TabMenuItem } from '../layout/tabMenu';
import { untilButtonsReleased } from '../os/buttonRelease';
import { openPaths, requireWorkspace } from '../os/open';
import { currentPlatform, type Platform } from '../os/platform';
import { startNew, startRename, trashItem } from './fileActions';
import { pendingTrashPrompt } from './trashPrompt.svelte';
import { collapseAll, findNode, folderTree, type TreeNode } from './tree.svelte';

/** A file or folder row, or the header and the space below the rows. */
export type TreeMenuTarget = { kind: 'row'; node: TreeNode } | { kind: 'header' };

export type TreeMenuItem = TabMenuItem & { accelerator?: string; separatorAfter?: boolean };

// Hints only (Ruling 142): Windows and Linux never run a popup item from its key; the tree's keys do.
const SHOW_HINTS = true;

// Counts the menus built, and numbers each one's ids: Tauri keys clicks by id across the app.
let built = 0;
// Closed when the next is built, not when it closes: that could lose its click (Ruling 63).
let lastMenu: Menu | null = null;

/** The items of the menu for `target`, in frame 5's order (spec item 15). */
export function treeMenuItems(target: TreeMenuTarget, platform: Platform, hints: boolean): TreeMenuItem[] {
  const tree = folderTree.current;
  // As the header's buttons: nothing can be made in a folder that is gone or cannot be read.
  const canMake = tree !== null && !tree.rootGone && tree.rootError === null;
  const row = target.kind === 'row';
  const make: TreeMenuItem[] = [
    { id: 'tree-new-file', label: t('menu.tree.newFile'), enabled: canMake },
    { id: 'tree-new-folder', label: t('menu.tree.newFolder'), enabled: canMake, separatorAfter: row },
  ];
  if (!row) return [...make, { id: 'tree-collapse-all', label: t('menu.tree.collapseAll'), enabled: true }];
  const file = target.node.entry.kind === 'file';
  return [
    { id: 'tree-open', label: t('menu.tree.open'), enabled: file },
    { id: 'tree-open-side', label: t('menu.tree.openToSide'), enabled: file, separatorAfter: true },
    ...make,
    { id: 'tree-rename', label: t('menu.tree.rename'), enabled: true, ...(hints && { accelerator: 'F2' }) },
    {
      id: 'tree-trash',
      label: t(platform === 'windows' ? 'menu.tree.trashWindows' : 'menu.tree.trash'),
      enabled: true,
      separatorAfter: true,
      ...(hints && { accelerator: platform === 'macos' ? 'Cmd+Backspace' : 'Delete' }),
    },
    { id: 'tree-reveal', label: revealLabel(platform, 'tabMenu'), enabled: true },
    { id: 'tree-copy-path', label: t('menu.tab.copyPath'), enabled: true },
  ];
}

/** Shows the menu for a right-click, Shift+F10 or the Menu key, in place of the browser's. */
export function openTreeMenu(event: MouseEvent, target: TreeMenuTarget): void {
  event.preventDefault();
  showTreeMenu(target, untilButtonsReleased(event)).catch((err) => console.error('Files menu failed', err));
}

/**
 * Shows the menu for `target` at the mouse once `released` is true. Each show builds a fresh
 * menu, as the row and header menus have different items and no item may change on an open menu.
 */
export async function showTreeMenu(target: TreeMenuTarget, released: Promise<boolean> = Promise.resolve(true)): Promise<void> {
  // The prompt makes the window inert; this stops any right-click that still gets through (Ruling 143).
  if (pendingTrashPrompt.current !== null) return;
  const n = ++built;
  const menu = await buildMenu(treeMenuItems(target, currentPlatform(), SHOW_HINTS), target, n);
  // A newer right-click has its own menu.
  if (n !== built) {
    closeMenu(menu);
    return;
  }
  closeMenu(lastMenu);
  lastMenu = menu;
  if (await released) await popupMenu(menu.rid);
}

export function runTreeAction(id: string, target: TreeMenuTarget): unknown {
  // The row may have left the tree while its menu was open; a stale node would wedge the fields.
  if (target.kind === 'row' && findNode(target.node.entry.path) !== target.node) return;
  if (id === 'tree-new-file' || id === 'tree-new-folder') {
    return startNew(id === 'tree-new-file' ? 'file' : 'folder', target.kind === 'row' ? target.node : null);
  }
  if (id === 'tree-collapse-all') return collapseAll();
  if (target.kind !== 'row') return;
  const { node } = target;
  const { path, kind } = node.entry;
  switch (id) {
    case 'tree-open':
      return kind === 'file' && openPaths([path]);
    case 'tree-open-side':
      return kind === 'file' && openToSide(path);
    case 'tree-rename':
      return startRename(node);
    case 'tree-trash':
      return trashItem(node);
    case 'tree-reveal':
      return revealItemInDir(path);
    case 'tree-copy-path':
      return writeText(path);
  }
}

// A file open here gets a second view; openPaths would only activate it. Docs keep the
// normalised path, so a symlink or another spelling must be normalised to find one.
async function openToSide(path: string): Promise<unknown> {
  const doc = findByPath(await normalizePath(path).catch(() => path));
  if (!doc) return openPaths([path], { side: 'right' });
  const workspace = requireWorkspace();
  const active = workspace.activePanelId();
  return active !== null && workspace.openView(doc.id, { referenceId: active, direction: 'right', ownTopLine: true });
}

function buildMenu(items: TreeMenuItem[], target: TreeMenuTarget, n: number): Promise<Menu> {
  const prefix = `tree-${getCurrentWindow().label}-${n}-`;
  const entries: (MenuItemOptions | PredefinedMenuItemOptions)[] = [];
  for (const { id, label, enabled, accelerator, separatorAfter } of items) {
    entries.push({ id: prefix + id, text: label, enabled, ...(accelerator && { accelerator }), action: () => runChosen(id, target) });
    if (separatorAfter) entries.push({ item: 'Separator' });
  }
  return Menu.new({ items: entries });
}

function runChosen(id: string, target: TreeMenuTarget): void {
  Promise.resolve()
    .then(() => runTreeAction(id, target))
    .catch((err) => message(rejectionText(err), { title: 'Lintel', kind: 'error' }));
}

function closeMenu(menu: Menu | null): void {
  menu?.close().catch((err) => console.error('Could not close the Files menu', err));
}
