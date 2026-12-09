// New File and New Folder from the Files tree (spec item 11).

import { tick } from 'svelte';
import { uiErrorText } from '../i18n/uiError';
import { createFile, createFolder } from '../ipc';
import { openPaths } from '../os/open';
import { currentPlatform } from '../os/platform';
import { nameProblem, nameProblemText, withMarkdownExtension } from './names';
import { findNode, folderTree, listChildren, listFresh, newField, revealPath, type TreeNode } from './tree.svelte';

// What had focus when the field opened; Escape gives focus back to it (Ruling 95).
let starter: HTMLElement | null = null;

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
 * there to select (Ruling 95). A new file opens in a tab; a new folder's row takes focus. A
 * refused name keeps the field open with the reason under it.
 */
export async function commitNew(name: string): Promise<void> {
  const field = newField.current;
  const tree = folderTree.current;
  if (field === null || field.busy || tree === null) return;
  const problem = newNameProblem(name);
  if (problem !== null) {
    field.problem = problem;
    return;
  }

  field.busy = true;
  const folder = field.parent?.entry.path ?? tree.root;
  let path: string;
  try {
    path = field.kind === 'file' ? await createFile(folder, name) : await createFolder(folder, name);
  } catch (err) {
    field.busy = false;
    field.problem = uiErrorText(err);
    return;
  }
  if (field.kind === 'folder') tree.madeHere.add(path);
  await listFresh(field.parent);
  if (newField.current === field) newField.current = null;
  starter = null;
  if (folderTree.current !== tree) return;

  if (field.kind === 'file') await openPaths([path]);
  const node = await revealPath(path);
  if (field.kind === 'folder' && node !== null) {
    await tick();
    document.querySelector<HTMLElement>('[role="tree"] [role="treeitem"][aria-selected="true"]')?.focus();
  }
}

/** Closes the field without making anything; `giveBackFocus` returns focus to what opened it. */
export function cancelNew(giveBackFocus: boolean): void {
  const from = starter;
  newField.current = null;
  starter = null;
  if (giveBackFocus && from?.isConnected) from.focus();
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
