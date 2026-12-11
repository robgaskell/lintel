import { uiLanguage } from '../i18n/index.svelte';
import { isUiError, uiErrorText, type UiError } from '../i18n/uiError';
import { classifyPaths, listFolder } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import { isNetworkPath, parentPath } from './paths';
import type { FolderChange, FolderEntry, FolderListing } from './types';

export interface TreeNode {
  entry: FolderEntry;
  children: TreeNode[] | null; // null: not listed yet
  expanded: boolean;
  truncated: boolean; // the listing hit the 5,000 cap
  error: UiError | null; // shown as a row with Try Again, in place of the children
}

export interface FolderTree {
  root: string; // = sidebar.folder
  top: TreeNode[] | null; // null: not listed yet
  truncated: boolean; // the root's listing hit the cap (Ruling 42)
  rootError: UiError | null;
  rootGone: boolean;
  madeHere: Set<string>; // folders made with New Folder (M3.1), listed even with no Markdown
  watchFallback: boolean; // re-list on focus (M2.7)
}

interface RowPlace {
  level: number;
  setSize: number;
  posInSet: number;
  parent: TreeNode | null;
}

/**
 * A row as drawn and walked by keys; built from the tree each time, never stored.
 * 'error' stands in for a folder's children when its listing failed; 'more' ends a capped listing.
 */
export type TreeRow =
  | (RowPlace & { kind: 'entry'; node: TreeNode })
  | (RowPlace & { kind: 'error'; error: UiError; parent: TreeNode })
  | (RowPlace & { kind: 'more' });

/** This window's tree. Each window has its own webview, so module state is per window. */
export const folderTree: { current: FolderTree | null } = $state({ current: null });

/** The active tab's file, the tree's one selected row; null when it has no row. */
export const selectedPath: { current: string | null } = $state({ current: null });

/** The name field New File and New Folder show as the first row of a folder's children (spec item 11). */
export interface NewField {
  kind: 'file' | 'folder';
  parent: TreeNode | null; // null: the root
  problem: string | null; // why the name is refused, shown under the field
  busy: boolean; // a create is under way
}

export const newField: { current: NewField | null } = $state({ current: null });

/** The field Rename shows in place of a row's name (spec item 10). Only one of the two fields is ever open. */
export interface RenameField {
  node: TreeNode;
  path: string; // the node's path when the field opened
  problem: string | null;
  busy: boolean; // a rename is under way
}

export const renameField: { current: RenameField | null } = $state({ current: null });

/** A row to focus once drawn; `count` tells a request for the same path again. */
export const rowFocus = $state({ path: null as string | null, count: 0 });

export function focusRow(path: string): void {
  rowFocus.path = path;
  rowFocus.count++;
}

/** Counts the reveals that found their row, so FileTree scrolls to it even when the path is unchanged. */
export const reveals = $state({ count: 0 });

// Every listed node by its path, kept with the listings, so findNode never walks the tree.
let byPath = new Map<string, TreeNode>();

// The newest listing asked of each folder (or of the tree, for its root). A listing whose
// number is no longer here answers too late and is dropped (Ruling 41).
const asked = new WeakMap<object, number>();
let lastAsk = 0;

// The newest listing still under way for each folder (or the tree, for its root), so a
// reveal can wait for it instead of asking again.
const underWay = new WeakMap<object, Promise<void>>();
let lastReveal = 0;

/** False for no tree, or one whose folder is gone or cannot be read: nothing can be made or changed in it (Ruling 93). */
export function treeWritable(tree: FolderTree | null): tree is FolderTree {
  return tree !== null && !tree.rootGone && tree.rootError === null;
}

/** Replaces the tree with one for `root`, and lists its top level. */
export function setTreeRoot(root: string | null): void {
  byPath = new Map();
  newField.current = null;
  renameField.current = null;
  folderTree.current =
    root === null
      ? null
      : {
          root,
          top: null,
          truncated: false,
          rootError: null,
          rootGone: false,
          madeHere: new Set(),
          watchFallback: isNetworkPath(root),
        };
  if (root !== null) void listChildren(null);
}

/**
 * Lists `node`'s folder one level deep, or the root for null. A failure is kept as the error,
 * never thrown, and the last listing stays so its open sub-folders come back after Try Again.
 */
export function listChildren(node: TreeNode | null): Promise<void> {
  const tree = folderTree.current;
  if (tree === null) return Promise.resolve();
  const key: object = node ?? tree;
  const listing = listOnce(tree, node, key);
  underWay.set(key, listing);
  void listing.then(() => {
    if (underWay.get(key) === listing) underWay.delete(key);
  });
  return listing;
}

async function listOnce(tree: FolderTree, node: TreeNode | null, key: object): Promise<void> {
  const ask = ++lastAsk;
  asked.set(key, ask);

  let listing: FolderListing | null = null;
  let failure: UiError | null = null;
  const folder = node?.entry.path ?? tree.root;
  let made: FolderEntry[] = [];
  try {
    listing = await listFolder(folder);
    made = await madeFoldersLeftOut(tree, folder, listing.entries);
  } catch (err) {
    failure = asUiError(err);
  }
  // A listing from a replaced tree still passes the ask check, so the tree check drops it.
  if (folderTree.current !== tree || asked.get(key) !== ask) return;

  const holder = node ?? tree;
  if (listing) {
    const entries = [...listing.entries, ...made];
    if (node) node.children = relist(node.children, entries);
    else tree.top = relist(tree.top, entries);
    // Read back: storing made each new node a $state proxy, and the index must hold that.
    for (const child of (node ? node.children : tree.top) ?? []) byPath.set(child.entry.path, child);
    holder.truncated = listing.truncated;
  }
  if (node) {
    node.error = failure;
  } else {
    tree.rootGone = failure?.code === 'folders.notFound';
    tree.rootError = tree.rootGone ? null : failure;
  }
}

// Rust leaves out a folder with no Markdown, so the folders made here in `folder` that the
// listing lacks are added back while they are still on disk (spec item 7, Ruling 96b).
async function madeFoldersLeftOut(tree: FolderTree, folder: string, listed: readonly FolderEntry[]): Promise<FolderEntry[]> {
  const have = new Set(listed.map((entry) => entry.path));
  const paths = [...tree.madeHere].filter((path) => !have.has(path) && isChildOf(folder, path));
  if (paths.length === 0) return [];
  // It never rejects; should it, each made folder stays.
  const kinds = await classifyPaths(paths).catch(() => paths.map(() => 'unknown' as const));
  const kept: FolderEntry[] = [];
  paths.forEach((path, i) => {
    if (kinds[i] === 'missing' || kinds[i] === 'file') tree.madeHere.delete(path);
    else kept.push({ name: folderName(path), path, kind: 'folder', link: false });
  });
  return kept;
}

/** Closes an open folder, or opens a closed one and lists it again: collapse and expand refreshes it. */
export async function toggleFolder(node: TreeNode): Promise<void> {
  if (node.entry.kind !== 'folder') return;
  if (node.expanded) {
    node.expanded = false;
    asked.delete(node);
    const parent = newField.current?.parent;
    const renamed = renameField.current?.node;
    // The folder's own row stays in sight, so its rename field stays open.
    if ((parent && isInside(node, parent)) || (renamed && renamed !== node && isInside(node, renamed))) closeFieldFor(node.entry.path);
    return;
  }
  node.expanded = true;
  await listChildren(node);
}

/**
 * Lists again what a change outside Lintel touched: for each path, the deepest listed folder
 * holding it, the root counting. A change to a folder no longer open is ignored (Ruling 86).
 */
export async function applyFolderChange(change: FolderChange): Promise<void> {
  const tree = folderTree.current;
  if (tree === null || tree.root !== change.root) return;
  if (change.rootGone) {
    // A root listing asked before the delete must not land after it (Ruling 90).
    asked.delete(tree);
    tree.rootGone = true;
    tree.rootError = null;
    return;
  }
  if (change.rescan) return relistAll();
  const holders = new Set(change.paths.map((path) => deepestListed(tree.root, path)));
  await Promise.all([...holders].map((node) => listAgain(tree, node)));
}

/** Lists the root and every listed folder again: for a rescan, and on focus when the folder is not watched. */
export async function relistAll(): Promise<void> {
  const tree = folderTree.current;
  if (tree === null) return;
  const listed = [...byPath.values()].filter((node) => node.children !== null);
  await Promise.all([listAgain(tree, null), ...listed.map((node) => listAgain(tree, node))]);
}

/**
 * Lists `node`'s folder, or the root for null, in a listing that starts after any under way.
 * Does nothing once `tree` is no longer this window's tree.
 */
export function listFresh(tree: FolderTree, node: TreeNode | null): Promise<void> {
  return folderTree.current === tree ? listAgain(tree, node) : Promise.resolve();
}

// The listing of each folder (or the tree, for its root) waiting for the one under way.
const queued = new WeakMap<object, Promise<void>>();

// At most one listing under way and one waiting per folder, so a burst of changes, as from a
// build writing many files, costs two listings (Ruling 90).
function listAgain(tree: FolderTree, node: TreeNode | null): Promise<void> {
  const key: object = node ?? tree;
  const waiting = queued.get(key);
  if (waiting) return waiting;
  const running = underWay.get(key);
  if (!running) return listChildren(node);
  const next = running.then(() => {
    queued.delete(key);
    return folderTree.current === tree ? listChildren(node) : undefined;
  });
  queued.set(key, next);
  return next;
}

export function collapseAll(): void {
  for (const node of byPath.values()) {
    node.expanded = false;
    asked.delete(node);
  }
  const root = folderTree.current?.root ?? '';
  const parent = newField.current?.parent;
  if (parent) closeFieldFor(foldersBetween(root, parent.entry.path)?.[0] ?? parent.entry.path);
  // A renamed top-level row stays in sight, so its field stays open.
  const top = foldersBetween(root, renameField.current?.node.entry.path ?? '')?.[0];
  if (top !== undefined) closeFieldFor(top);
}

// The field's folder was closed: focus in the field moves to the row now shown (Ruling 99).
function closeFieldFor(rowPath: string): void {
  const hadFocus = document.activeElement instanceof HTMLInputElement && document.activeElement.closest('[role="tree"]') !== null;
  newField.current = null;
  renameField.current = null;
  if (hadFocus) focusRow(rowPath);
}

/**
 * Moves the listed nodes at and under `from` to `to` before their folder is listed again, so a
 * renamed folder keeps its open state and listings (Ruling 118).
 */
export function followRename(from: string, to: string): void {
  const tree = folderTree.current;
  if (tree === null) return;
  // A listing of the folder asked before the rename would drop the moved node (Ruling 122 F3).
  asked.delete(findNode(parentPath(from)) ?? tree);
  const moved = (path: string) => (path === from || foldersBetween(from, path) !== null ? to + path.slice(from.length) : null);
  const askAgain: TreeNode[] = [];
  for (const [path, node] of [...byPath]) {
    const now = moved(path);
    if (now === null) continue;
    byPath.delete(path);
    byPath.set(now, node);
    node.entry = { ...node.entry, path: now, name: path === from ? folderName(now) : node.entry.name };
    if (underWay.has(node)) askAgain.push(node);
  }
  for (const path of [...tree.madeHere]) {
    const now = moved(path);
    if (now === null) continue;
    tree.madeHere.delete(path);
    tree.madeHere.add(now);
  }
  // A listing under way asked for the old path; a newer one replaces it.
  for (const node of askAgain) void listChildren(node);
}

/**
 * Drops the listed nodes at and under a trashed `path`, with their open state and the folders
 * made there, so an item put back from the Trash comes back closed (Ruling 137).
 */
export function forgetTrashed(path: string): void {
  const tree = folderTree.current;
  if (tree === null) return;
  const parent = findNode(parentPath(path));
  // A listing of its folder asked before the trash would bring the row back.
  asked.delete(parent ?? tree);
  const node = findNode(path);
  if (node !== null) {
    if (parent?.children) parent.children = parent.children.filter((child) => child !== node);
    else if (tree.top) tree.top = tree.top.filter((child) => child !== node);
    forget(node);
  }
  for (const made of [...tree.madeHere]) if (made === path || foldersBetween(path, made) !== null) tree.madeHere.delete(made);
}

/**
 * Selects the file at `path` and lists and opens each folder above it, making the tree for
 * the open folder first if there is none (Ruling 46). Null when the path is not under the
 * root or no listing holds it; a reveal overtaken by a newer one changes nothing more.
 */
export async function revealPath(path: string): Promise<TreeNode | null> {
  const reveal = ++lastReveal;
  const root = sidebar.folder;
  const folders = root === null ? null : foldersBetween(root, path);
  if (root === null || folders === null) {
    selectedPath.current = null;
    return null;
  }
  selectedPath.current = path;
  if (folderTree.current?.root !== root) setTreeRoot(root);
  await listingsDone(folderTree.current!);

  for (const folder of folders) {
    if (reveal !== lastReveal) return null;
    const node = findNode(folder);
    if (node === null || node.entry.kind !== 'folder') break;
    // An open folder is never toggled: that would close it, and re-list it for nothing.
    if (!node.expanded) {
      node.expanded = true;
      void listChildren(node);
    } else if (node.children === null && node.error === null && !underWay.has(node)) {
      void listChildren(node);
    }
    await listingsDone(node);
  }
  if (reveal !== lastReveal) return null;

  const found = findNode(path);
  if (found === null) {
    selectedPath.current = null;
    return null;
  }
  reveals.count++;
  return found;
}

/** Selects nothing, and stops a reveal under way from opening more folders. */
export function clearSelection(): void {
  lastReveal++;
  selectedPath.current = null;
}

// Waits until no listing of `key` is under way, including any asked while it waited (Ruling 54).
async function listingsDone(key: object): Promise<void> {
  for (let listing = underWay.get(key); listing; listing = underWay.get(key)) await listing;
}

/** The listed node at `path`, or null when no listing holds it. */
export function findNode(path: string): TreeNode | null {
  return byPath.get(path) ?? null;
}

/** Puts every listing in the order of `tag`, for a new UI language. */
export function sortTree(tag: string): void {
  const tree = folderTree.current;
  if (tree === null) return;
  tree.top = sortedNodes(tree.top, tag);
  for (const node of byPath.values()) node.children = sortedNodes(node.children, tag);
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
  return [...entries].sort(byKindThenName(tag));
}

/** The rows a user can see: every listed node whose ancestors are all open, with error and cap rows. */
export function visibleRows(tree: FolderTree): TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (nodes: readonly TreeNode[], truncated: boolean, level: number, parent: TreeNode | null) => {
    const setSize = nodes.length + (truncated ? 1 : 0);
    nodes.forEach((node, i) => {
      rows.push({ kind: 'entry', node, level, setSize, posInSet: i + 1, parent });
      if (!node.expanded) return;
      if (node.error) rows.push({ kind: 'error', error: node.error, level: level + 1, setSize: 1, posInSet: 1, parent: node });
      else if (node.children) add(node.children, node.truncated, level + 1, node);
    });
    if (truncated) rows.push({ kind: 'more', level, setSize, posInSet: setSize, parent });
  };
  add(tree.top ?? [], tree.truncated, 1, null);
  return rows;
}

/** A folder's own name: the last part of its path, or the path itself for a drive or `/`. */
export function folderName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop();
  return name === undefined || /^[A-Za-z]:$/.test(name) ? path : name;
}

// The folders from just under `root` down to `path`'s own folder; null when `path` is not under `root`.
function foldersBetween(root: string, path: string): string[] | null {
  if (path.length <= root.length || !path.startsWith(root)) return null;
  const isSep = (char: string | undefined) => char === '/' || char === '\\';
  // A drive or `/` ends in its separator; any other root needs one next, so /notes2 is not under /notes.
  if (!isSep(root.at(-1)) && !isSep(path[root.length])) return null;
  const folders: string[] = [];
  for (let i = root.length + 1; i < path.length; i++) if (isSep(path[i])) folders.push(path.slice(0, i));
  return folders;
}

// True when `node` is `folder` or lies under it.
function isInside(folder: TreeNode, node: TreeNode): boolean {
  return node === folder || foldersBetween(folder.entry.path, node.entry.path) !== null;
}

function isChildOf(folder: string, path: string): boolean {
  const folders = foldersBetween(folder, path);
  return folders !== null && folders.length === 0;
}

// Null for the root, which holds every path not under a listed folder.
function deepestListed(root: string, path: string): TreeNode | null {
  for (const folder of (foldersBetween(root, path) ?? []).reverse()) {
    const node = findNode(folder);
    if (node?.entry.kind === 'folder' && node.children !== null) return node;
  }
  return null;
}

function byKindThenName(tag: string) {
  return (a: FolderEntry, b: FolderEntry) => (a.kind === b.kind ? compareNames(a.name, b.name, tag) : a.kind === 'folder' ? -1 : 1);
}

// A sub-folder listed before keeps its node, so its open state and children survive a re-list.
// What the listing dropped leaves the index, with everything under it.
function relist(old: readonly TreeNode[] | null, entries: readonly FolderEntry[]): TreeNode[] {
  const kept = new Map((old ?? []).map((node) => [node.entry.path, node]));
  const now = sortEntries(entries, uiLanguage.tag).map((entry): TreeNode => {
    const node = kept.get(entry.path);
    if (node && node.entry.kind === entry.kind) {
      kept.delete(entry.path);
      node.entry = entry;
      return node;
    }
    return { entry, children: null, expanded: false, truncated: false, error: null };
  });
  for (const gone of kept.values()) forget(gone);
  return now;
}

// A field on a node no longer listed closes without acting, so its blur on removal makes nothing (Ruling 101).
function forget(node: TreeNode): void {
  byPath.delete(node.entry.path);
  if (newField.current?.parent === node) newField.current = null;
  if (renameField.current?.node === node) renameField.current = null;
  for (const child of node.children ?? []) forget(child);
}

function sortedNodes(nodes: TreeNode[] | null, tag: string): TreeNode[] | null {
  if (nodes === null) return null;
  const order = byKindThenName(tag);
  const sorted = [...nodes].sort((a, b) => order(a.entry, b.entry));
  return sorted.every((node, i) => node === nodes[i]) ? nodes : sorted;
}

// Rust rejects with a UiError; anything else still needs text to show.
function asUiError(err: unknown): UiError {
  return isUiError(err) ? err : { code: '', args: {}, message: uiErrorText(err) };
}
