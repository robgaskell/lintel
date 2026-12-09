import { uiLanguage } from '../i18n/index.svelte';
import { isUiError, uiErrorText, type UiError } from '../i18n/uiError';
import { listFolder } from '../ipc';
import type { FolderEntry, FolderListing } from './types';

export interface TreeNode {
  entry: FolderEntry;
  children: TreeNode[] | null; // null: not listed yet
  expanded: boolean;
  truncated: boolean; // the listing hit the 5,000 cap
  error: UiError | null; // shown inline with Try Again
}

export interface FolderTree {
  root: string; // = sidebar.folder
  top: TreeNode[] | null; // null: not listed yet
  truncated: boolean; // the root's listing hit the cap
  rootError: UiError | null;
  rootGone: boolean;
  madeHere: Set<string>; // folders made with New Folder (M3.1), listed even with no Markdown
  watchFallback: boolean; // re-list on focus (M2.7)
}

/** A row as drawn and walked by keys; built from the tree each time, never stored. */
export interface TreeRow {
  node: TreeNode;
  level: number;
  setSize: number;
  posInSet: number;
  parent: TreeNode | null;
}

/** This window's tree. Each window has its own webview, so module state is per window. */
export const folderTree: { current: FolderTree | null } = $state({ current: null });

// The newest listing asked of each folder (or of the tree, for its root). A listing whose
// number is no longer here answers too late and is dropped (Ruling 41).
let asked = new WeakMap<object, number>();
let lastAsk = 0;

/** Replaces the tree with one for `root`, and lists its top level. */
export function setTreeRoot(root: string | null): void {
  asked = new WeakMap();
  folderTree.current =
    root === null
      ? null
      : { root, top: null, truncated: false, rootError: null, rootGone: false, madeHere: new Set(), watchFallback: false };
  if (root !== null) void listChildren(null);
}

/** Lists `node`'s folder one level deep, or the root for null. A failure is kept, never thrown. */
export async function listChildren(node: TreeNode | null): Promise<void> {
  const tree = folderTree.current;
  if (tree === null) return;
  const key: object = node ?? tree;
  const ask = ++lastAsk;
  asked.set(key, ask);

  let listing: FolderListing | null = null;
  let failure: UiError | null = null;
  try {
    listing = await listFolder(node?.entry.path ?? tree.root);
  } catch (err) {
    failure = asUiError(err);
  }
  if (folderTree.current !== tree || asked.get(key) !== ask) return;
  asked.delete(key);

  if (node === null) {
    tree.top = listing && merge(tree.top, listing.entries);
    tree.truncated = listing?.truncated ?? false;
    tree.rootGone = failure?.code === 'folders.notFound';
    tree.rootError = tree.rootGone ? null : failure;
  } else {
    node.children = listing && merge(node.children, listing.entries);
    node.truncated = listing?.truncated ?? false;
    node.error = failure;
  }
}

/** Closes an open folder, or opens a closed one and lists it again: collapse and expand refreshes it. */
export async function toggleFolder(node: TreeNode): Promise<void> {
  if (node.entry.kind !== 'folder') return;
  if (node.expanded) {
    node.expanded = false;
    asked.delete(node);
    return;
  }
  node.expanded = true;
  await listChildren(node);
}

export function collapseAll(): void {
  walk((node) => {
    node.expanded = false;
    asked.delete(node);
  });
}

/** The listed node at `path`, or null when no listed folder holds it. */
export function findNode(path: string): TreeNode | null {
  let found: TreeNode | null = null;
  walk((node) => {
    if (found === null && node.entry.path === path) found = node;
  });
  return found;
}

const collators = new Map<string, Intl.Collator>();

/** Natural order ignoring case, then UTF-16 code units, so equal names always sort the same way. */
export function compareNames(a: string, b: string, tag: string): number {
  let collator = collators.get(tag);
  if (!collator) {
    collator = new Intl.Collator(tag, { numeric: true, sensitivity: 'base' });
    collators.set(tag, collator);
  }
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Folders first, then files, each in compareNames order. Rust sends entries in no set order. */
export function sortEntries(entries: readonly FolderEntry[], tag: string): FolderEntry[] {
  return [...entries].sort((a, b) => (a.kind === b.kind ? compareNames(a.name, b.name, tag) : a.kind === 'folder' ? -1 : 1));
}

/** The rows a user can see: every listed node whose ancestors are all open. */
export function visibleRows(tree: FolderTree): TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (nodes: readonly TreeNode[], level: number, parent: TreeNode | null) => {
    nodes.forEach((node, i) => {
      rows.push({ node, level, setSize: nodes.length, posInSet: i + 1, parent });
      if (node.expanded && node.error === null && node.children) add(node.children, level + 1, node);
    });
  };
  add(tree.top ?? [], 1, null);
  return rows;
}

/** A folder's own name: the last part of its path, or the path itself for a drive or `/`. */
export function folderName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop();
  return name === undefined || /^[A-Za-z]:$/.test(name) ? path : name;
}

// A sub-folder listed before keeps its node, so its open state and children survive a re-list.
function merge(old: readonly TreeNode[] | null, entries: readonly FolderEntry[]): TreeNode[] {
  const kept = new Map((old ?? []).map((node) => [node.entry.path, node]));
  return sortEntries(entries, uiLanguage.tag).map((entry) => {
    const node = kept.get(entry.path);
    if (node && node.entry.kind === entry.kind) {
      node.entry = entry;
      return node;
    }
    return { entry, children: null, expanded: false, truncated: false, error: null };
  });
}

function walk(visit: (node: TreeNode) => void): void {
  const visitAll = (nodes: readonly TreeNode[] | null) => {
    for (const node of nodes ?? []) {
      visit(node);
      visitAll(node.children);
    }
  };
  visitAll(folderTree.current?.top ?? null);
}

// Rust rejects with a UiError; anything else still needs text to show.
function asUiError(err: unknown): UiError {
  return isUiError(err) ? err : { code: '', args: {}, message: uiErrorText(err) };
}
