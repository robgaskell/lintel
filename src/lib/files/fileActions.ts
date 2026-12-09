// New File and New Folder from the Files tree (spec item 11).

import { uiErrorText } from '../i18n/uiError';
import { createFile, createFolder } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import { openPaths } from '../os/open';
import { currentPlatform } from '../os/platform';
import { announce } from '../ui/announce';
import { nameProblem, nameProblemText, withMarkdownExtension } from './names';
import { findNode, focusRow, folderTree, listChildren, listFresh, newField, revealPath, type NewField, type TreeNode } from './tree.svelte';

// What had focus when the field opened; Escape gives focus back to it (Ruling 95).
let starter: HTMLElement | null = null;
let showNotice: (text: string) => void = () => {};

/**
 * Opens the name field as the first row of a folder's children: `where` itself when it is a
 * folder, which then opens; a file's own folder; or the root for null.
 */
export function startNew(kind: 'file' | 'folder', where: TreeNode | null, from: HTMLElement | null = focused()): void {
  const tree = folderTree.current;
  if (tree === null || tree.rootGone || tree.rootError) return;
  const parent = where === null || where.entry.kind === 'folder' ? where : folderOf(where);
  if (parent && !parent.expanded) {
    parent.expanded = true;
    void listChildren(parent);
  }
  starter = from;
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
export function fieldShown(field: NewField): boolean {
  const tree = folderTree.current;
  return (
    newField.current === field &&
    sidebar.visible &&
    !sidebar.folded &&
    sidebar.mode === 'files' &&
    tree !== null &&
    tree.root === sidebar.folder &&
    !tree.rootGone &&
    tree.rootError === null &&
    (field.parent === null || field.parent.expanded)
  );
}

/** Where this window shows a refusal that has no field left to show it in. */
export function setFileActionNoticeShower(show: (text: string) => void): void {
  showNotice = show;
}

// After Enter the field still has focus, so the reason goes under it; after a blur it has
// none, so the field closes and the status bar says why.
function refused(field: NewField, reason: string, how: 'enter' | 'blur'): void {
  field.busy = false;
  if (newField.current !== field) return;
  if (how === 'enter') {
    field.problem = reason;
    announce(reason);
  } else {
    cancelNew(false);
    showNotice(reason);
  }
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

function focused(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
}
