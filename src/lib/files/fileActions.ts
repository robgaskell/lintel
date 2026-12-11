// New File, New Folder and Rename from the Files tree (spec items 10 and 11).

import { tick } from 'svelte';
import { docs, hasUnsavedEdits, removeDoc, type DocState } from '../docs/store.svelte';
import { plural, t } from '../i18n/index.svelte';
import { uiErrorText } from '../i18n/uiError';
import { countMarkdown, createFile, createFolder, renameEntry, trashEntry } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import { openPaths, requireWorkspace } from '../os/open';
import { currentPlatform, type Platform } from '../os/platform';
import { replaceRecentPaths } from '../os/recent';
import { announce } from '../ui/announce';
import { isAtOrUnder, nameProblem, nameProblemText, withMarkdownExtension } from './names';
import {
  findNode,
  focusRow,
  folderName,
  folderTree,
  followRename,
  forgetTrashed,
  listChildren,
  listFresh,
  newField,
  renameField,
  revealPath,
  visibleRows,
  type FolderTree,
  type NewField,
  type RenameField,
  type TreeNode,
} from './tree.svelte';
import { askInPage, type PromptText } from './trashPrompt.svelte';
import type { MarkdownCount } from './types';

// What had focus when the field opened; Escape gives focus back to it (Ruling 95).
let starter: HTMLElement | null = null;
// No rename field opens until a rename under way is done, so no field acts on a moving row (Ruling 122 F1).
let renaming = false;
// No second trash starts while one asks or runs (Ruling 136).
let trashing = false;
let showNotice: (text: string) => void = () => {};

/**
 * Opens the name field as the first row of a folder's children: `where` itself when it is a
 * folder, which then opens; a file's own folder; or the root for null.
 */
export function startNew(kind: 'file' | 'folder', where: TreeNode | null, from: HTMLElement | null = focused()): void {
  const tree = folderTree.current;
  if (trashing || tree === null || tree.rootGone || tree.rootError) return;
  const parent = where === null || where.entry.kind === 'folder' ? where : folderOf(where);
  if (parent && !parent.expanded) {
    parent.expanded = true;
    void listChildren(parent);
  }
  starter = from;
  renameField.current = null;
  newField.current = { kind, parent, problem: null, busy: false };
}

/**
 * Makes the item the field names, then waits for a fresh listing of its folder so its row is
 * there to select (Ruling 95). A new file opens in a tab. After Enter, a new folder's row takes
 * focus and a refused name keeps the field open with the reason under it, read out once. After
 * a blur, focus stays where the user put it and a refusal from the disk goes to the status bar
 * (Ruling 99).
 */
export async function commitNew(name: string, how: 'enter' | 'blur' = 'enter'): Promise<void> {
  const field = newField.current;
  const tree = folderTree.current;
  if (field === null || field.busy || tree === null) return;
  const problem = newNameProblem(name);
  if (problem !== null) {
    field.problem = problem;
    if (how === 'enter') announce(problem);
    return;
  }

  field.busy = true;
  const folder = field.parent?.entry.path ?? tree.root;
  let path: string;
  try {
    path = field.kind === 'file' ? await createFile(folder, name) : await createFolder(folder, name);
  } catch (err) {
    refused(field, uiErrorText(err), how);
    return;
  }
  if (newField.current === field) {
    newField.current = null;
    starter = null;
  }
  // The parent node belongs to this tree; listing it in another would mix their paths.
  if (folderTree.current !== tree) return;
  if (field.kind === 'folder') tree.madeHere.add(path);
  await listFresh(field.parent);
  if (folderTree.current !== tree) return;

  if (field.kind === 'file') await openPaths([path]);
  const node = await revealPath(path);
  if (field.kind === 'folder' && node !== null && how === 'enter') focusRow(path);
}

/** Closes the field without making anything; `giveBackFocus` returns focus to what opened it. */
export function cancelNew(giveBackFocus: boolean): void {
  const from = starter;
  newField.current = null;
  starter = null;
  if (giveBackFocus && from?.isConnected) from.focus();
}

/**
 * True while `field` is the open field and Files shows it. A blur from the field's removal
 * comes after the change that removed it, so this tells it apart from a user's blur (Ruling 99).
 */
export function fieldShown(field: NewField | RenameField): boolean {
  const tree = folderTree.current;
  return (
    isOpen(field) &&
    sidebar.visible &&
    !sidebar.folded &&
    sidebar.mode === 'files' &&
    tree?.root === sidebar.folder &&
    !tree.rootGone &&
    tree.rootError === null
  );
}

/** Where this window shows a refusal that has no field left to show it in. */
export function setFileActionNoticeShower(show: (text: string) => void): void {
  showNotice = show;
}

// After Enter the field still has focus, so the reason goes under it; after a blur it has
// none, so the field closes and the status bar says why.
function refused(field: NewField | RenameField, reason: string, how: 'enter' | 'blur'): void {
  field.busy = false;
  if (!isOpen(field)) {
    // Escape closed the field while it ran, so the reason has nowhere else to go (Rulings 122 F6, 123).
    showNotice(reason);
    return;
  }
  if (how === 'enter') {
    field.problem = reason;
    announce(reason);
  } else {
    if (field === newField.current) cancelNew(false);
    else cancelRename(false);
    showNotice(reason);
  }
}

function isOpen(field: NewField | RenameField): boolean {
  return newField.current === field || renameField.current === field;
}

/** Why the field's name is refused, as shown under it, or null. */
export function newNameProblem(name: string): string | null {
  const field = newField.current;
  const tree = folderTree.current;
  if (field === null || tree === null) return null;
  const siblings = ((field.parent ? field.parent.children : tree.top) ?? []).map((node) => node.entry.name);
  const problem = nameProblem(name, field.kind, siblings, null, currentPlatform());
  if (problem === null) return null;
  return nameProblemText(problem, field.kind === 'file' ? withMarkdownExtension(name) : name);
}

// The listed folder holding `node`, or null for the root.
function folderOf(node: TreeNode): TreeNode | null {
  const path = node.entry.path;
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const parent = cut > 0 ? findNode(path.slice(0, cut)) : null;
  return parent?.entry.kind === 'folder' ? parent : null;
}

/** Opens the rename field in `node`'s row; the open folder itself has no row, so it is never renamed. */
export function startRename(node: TreeNode): void {
  const tree = folderTree.current;
  if (renaming || trashing || tree === null || tree.rootGone || tree.rootError) return;
  newField.current = null;
  starter = null;
  renameField.current = { node, path: node.entry.path, problem: null, busy: false };
}

/**
 * Renames the field's item, then lists its folder again with the item's listed subtree moved,
 * and selects its row, focused after Enter (Ruling 118). Refusals are shown as for New.
 */
export async function commitRename(name: string, how: 'enter' | 'blur' = 'enter'): Promise<void> {
  const field = renameField.current;
  const tree = folderTree.current;
  if (field === null || field.busy || tree === null) return;
  const problem = renameNameProblem(name);
  if (problem !== null) {
    field.problem = problem;
    if (how === 'enter') announce(problem);
    return;
  }
  if (renameUnchanged(name)) {
    cancelRename(how === 'enter');
    return;
  }

  field.busy = true;
  renaming = true;
  try {
    await rename(field, name, how, tree);
  } finally {
    renaming = false;
  }
}

// The field stays open, read-only and focused, until the new row is there to take focus (Ruling 122 F7).
async function rename(field: RenameField, name: string, how: 'enter' | 'blur', tree: FolderTree): Promise<void> {
  const from = field.path;
  const parent = folderOf(field.node);
  let to: string;
  try {
    to = await renameEntry(from, name);
  } catch (err) {
    refused(field, uiErrorText(err), how);
    return;
  }
  announce(t('notice.renamed', { name: folderName(to) }));
  // Other windows hear the move through PathsMoved but leave the shared list alone.
  void replaceRecentPaths(from, to);

  // A folder no longer listed has nothing left to show.
  if (folderTree.current === tree && (parent === null || findNode(parent.entry.path) === parent)) {
    followRename(from, to);
    await listFresh(parent);
    if (folderTree.current === tree) await revealPath(to);
  }
  const ours = renameField.current === field;
  if (ours) renameField.current = null;
  // Escape or a re-list may have closed the field, leaving focus on a row the rename removed.
  if (how === 'enter' && (ours || focusLost())) focusRow(to);
}

/** Closes the rename field without renaming; `giveBackFocus` returns focus to its row. */
export function cancelRename(giveBackFocus: boolean): void {
  const path = renameField.current?.node.entry.path;
  renameField.current = null;
  if (giveBackFocus && path !== undefined) focusRow(path);
}

/** Why the rename field's name is refused, as shown under it, or null. */
export function renameNameProblem(name: string): string | null {
  const field = renameField.current;
  const tree = folderTree.current;
  if (field === null || tree === null) return null;
  const { kind, name: self } = field.node.entry;
  const parent = folderOf(field.node);
  const siblings = ((parent ? parent.children : tree.top) ?? []).map((node) => node.entry.name);
  const problem = nameProblem(name, kind, siblings, self, currentPlatform());
  if (problem === null) return null;
  return nameProblemText(problem, kind === 'file' ? withMarkdownExtension(name) : name);
}

/** True when `name`, with .md added for a file, is the item's name now: no rename (Ruling 116). */
export function renameUnchanged(name: string): boolean {
  const entry = renameField.current?.node.entry;
  if (entry === undefined) return false;
  return (entry.kind === 'file' ? withMarkdownExtension(name) : name) === entry.name;
}

function focusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}

function focused(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
}

export function trashPrompt(node: TreeNode, count: MarkdownCount | null, unsaved: number, platform: Platform): PromptText {
  const windows = platform === 'windows';
  const lines: string[] = [];
  if (node.entry.kind === 'folder') {
    if (count !== null) lines.push(plural(count.complete ? 'dialog.trashFolderCount' : 'dialog.trashFolderAtLeast', count.count));
    if (unsaved > 0) lines.push(plural('dialog.trashFolderUnsaved', unsaved));
  } else if (unsaved > 0) {
    lines.push(t('dialog.trashUnsaved'));
  }
  return {
    title: t(windows ? 'dialog.trashTitleWindows' : 'dialog.trashTitle', { name: node.entry.name }),
    message: lines.join(' '),
    confirm: t(windows ? 'dialog.trashConfirmWindows' : 'dialog.trashConfirm'),
  };
}

export function confirmTrash(prompt: PromptText): Promise<boolean> {
  return askInPage(prompt);
}

/**
 * Asks, then moves the item to the Trash, closes this window's tabs of it or inside it with no
 * Save prompt, and lists its folder again (Ruling 135). A failed move closes no tab. Does
 * nothing while a field is open or another trash is under way (Ruling 136).
 */
export async function trashItem(node: TreeNode): Promise<void> {
  const tree = folderTree.current;
  if (trashing || renaming || tree === null || tree.rootGone || tree.rootError) return;
  if (newField.current !== null || renameField.current !== null || node.entry.path === tree.root) return;
  trashing = true;
  try {
    await trash(node, tree);
  } finally {
    trashing = false;
  }
}

async function trash(node: TreeNode, tree: FolderTree): Promise<void> {
  const path = node.entry.path;
  const platform = currentPlatform();
  // With no count the prompt still asks; the count only informs.
  const count = node.entry.kind === 'folder' ? await countMarkdown(path).catch(() => null) : null;
  const unsaved = docsAtOrUnder(path, platform).filter((doc) => hasUnsavedEdits(doc)).length;
  const confirmed = await confirmTrash(trashPrompt(node, count, unsaved, platform));
  // The inert window took focus from the row; it goes back while the move runs.
  focusRow(path);
  if (!confirmed) return;

  try {
    await trashEntry(path);
  } catch (err) {
    showNotice(uiErrorText(err));
    return;
  }
  announce(t(platform === 'windows' ? 'notice.movedToRecycleBin' : 'notice.movedToTrash', { name: node.entry.name }));
  const workspace = requireWorkspace();
  for (const doc of docsAtOrUnder(path, platform)) {
    // Removed first, so closeDoc drops the tabs without asking to save.
    removeDoc(doc.id);
    void workspace.closeDoc(doc.id);
  }
  if (folderTree.current !== tree) return;

  const next = rowAfter(tree, node);
  const parent = folderOf(node);
  forgetTrashed(path);
  if (parent === null || findNode(parent.entry.path) === parent) await listFresh(parent);
  if (folderTree.current !== tree || !focusOnTreeOrLost()) return;
  if (next !== null && findNode(next) !== null) focusRow(next);
  else await focusFilesHeader();
}

function docsAtOrUnder(path: string, platform: Platform): DocState[] {
  return [...docs.values()].filter((doc) => doc.path !== null && isAtOrUnder(doc.path, path, platform));
}

// The next sibling row, else the previous visible row, which is the parent's row for a first child (Ruling 134).
function rowAfter(tree: FolderTree, node: TreeNode): string | null {
  const rows = visibleRows(tree);
  const at = rows.findIndex((row) => row.kind === 'entry' && row.node === node);
  if (at < 0) return null;
  const { level, parent } = rows[at]!;
  // Rows deeper than the item are inside it; a shallower one is past its folder.
  for (let i = at + 1; i < rows.length && rows[i]!.level >= level; i++) {
    const row = rows[i]!;
    if (row.kind === 'entry' && row.parent === parent) return row.node.entry.path;
  }
  for (let i = at - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.kind === 'entry') return row.node.entry.path;
  }
  return null;
}

// The tree is gone with its last row; New File is the next control in Files.
async function focusFilesHeader(): Promise<void> {
  await tick();
  document.querySelector<HTMLElement>('.files .head button:not(:disabled)')?.focus();
}

// A removed row may still hold focus in a web view that does not move it on removal.
function focusOnTreeOrLost(): boolean {
  const active = document.activeElement;
  return focusLost() || !active!.isConnected || active!.closest('[role="tree"]') !== null;
}
