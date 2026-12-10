import { load, type Store } from '@tauri-apps/plugin-store';
import { classifyPaths, pathsExist } from '../ipc';
import { currentPlatform } from './platform';

/** Persisted in recent.json. */
export interface RecentFiles {
  version: 1;
  paths: string[]; // newest first, no duplicates, at most 20
  folders?: string[]; // newest first, no duplicates, at most 5; absent before the sidebar
}

type ListKey = 'paths' | 'folders';

const FILE = 'recent.json';
const MAX_STORED = 20;
const MAX_FOLDERS = 5;

/**
 * Moves `path` to the top of the list. Never rejects: the open or save that called it
 * has already succeeded, so a store failure is only logged (Ruling 49).
 */
export async function recordRecent(path: string): Promise<void> {
  try {
    await moveToTop('paths', path, MAX_STORED);
    notify();
  } catch (err) {
    console.error(`Could not add ${path} to Open Recent:`, err);
  }
}

/** As recordRecent, for a folder opened in a window. */
export async function recordRecentFolder(path: string): Promise<void> {
  try {
    await moveToTop('folders', path, MAX_FOLDERS);
    notify();
  } catch (err) {
    console.error(`Could not add ${path} to the recent folders:`, err);
  }
}

/** The newest `limit` paths whose files still exist. Missing ones are dropped for good. */
export async function getRecent(limit: number): Promise<string[]> {
  if (limit <= 0) return [];
  return oneAtATime(async () => {
    const paths = await readList('paths');
    const found = await pathsExist(paths);
    const present = paths.filter((_, i) => found[i]);
    if (present.length < paths.length) await writeLists({ paths: present });
    return present.slice(0, limit);
  });
}

/**
 * The newest `limit` recent folders. One now missing, or now a file, is dropped for good; one
 * the check could not answer in time stays (spec item 13). pathsExist is false for any folder.
 */
export async function getRecentFolders(limit: number): Promise<string[]> {
  if (limit <= 0) return [];
  const { kept, dropped } = await dropGoneFolders();
  if (dropped) notify();
  return kept.slice(0, limit);
}

/**
 * Drops recent folders now gone, then has the menu and the Files list read the list again.
 * Run in the background at start and on focus, so a gone folder leaves the menu even while
 * another folder is open (Ruling 74). Never rejects.
 */
export async function refreshRecentFolders(): Promise<void> {
  try {
    await dropGoneFolders();
  } catch (err) {
    console.error('Could not check the recent folders:', err);
  }
  notify();
}

/** Removes `path` from the recent folders, as when opening it found it gone. Never rejects. */
export async function forgetRecentFolder(path: string): Promise<void> {
  try {
    await oneAtATime(async () => writeLists({ folders: (await readList('folders')).filter((p) => p !== path) }));
    notify();
  } catch (err) {
    console.error(`Could not remove ${path} from the recent folders:`, err);
  }
}

// Not in oneAtATime: the check can take its whole 1 s budget, and records must not wait (Ruling 67).
async function dropGoneFolders(): Promise<{ kept: string[]; dropped: boolean }> {
  const folders = await readList('folders');
  if (folders.length === 0) return { kept: [], dropped: false };
  const kinds = await classifyPaths(folders);
  const gone = new Set(folders.filter((_, i) => kinds[i] === 'missing' || kinds[i] === 'file'));
  if (gone.size > 0) {
    await oneAtATime(async () => writeLists({ folders: (await readList('folders')).filter((p) => !gone.has(p)) }));
  }
  return { kept: folders.filter((p) => !gone.has(p)), dropped: gone.size > 0 };
}

/** The newest `limit` stored paths, unchecked. Never waits on the disk, so it cannot hang. */
export async function knownRecent(limit: number): Promise<string[]> {
  if (limit <= 0) return [];
  return (await readList('paths')).slice(0, limit);
}

/** As knownRecent, for folders; the menu shows these (Ruling 67). */
export async function knownRecentFolders(limit: number): Promise<string[]> {
  if (limit <= 0) return [];
  return (await readList('folders')).slice(0, limit);
}

/** Empties the recent files and the recent folders. */
export async function clearRecent(): Promise<void> {
  await oneAtATime(() => writeLists({ paths: [], folders: [] }));
  notify();
}

/**
 * After a rename in this window, each recent file and folder at or under `from` moves under
 * `to`, keeping its place. A path then listed twice keeps its earlier place (Ruling 121).
 * Never rejects, as recordRecent.
 */
export async function replaceRecentPaths(from: string, to: string): Promise<void> {
  const replaced = (list: string[]) => [...new Set(list.map((p) => (isAtOrUnder(p, from) ? to + p.slice(from.length) : p)))];
  try {
    await oneAtATime(async () => {
      const paths = await readList('paths');
      const folders = await readList('folders');
      if (![...paths, ...folders].some((p) => isAtOrUnder(p, from))) return;
      await writeLists({ paths: replaced(paths), folders: replaced(folders) });
    });
    notify();
  } catch (err) {
    console.error(`Could not move ${from} in the recent lists:`, err);
  }
}

// Exact case, as Rust spells both paths. On macOS and Linux a backslash is part of a name.
// Not shared with pathsMoved.ts: importing it here would make a cycle.
function isAtOrUnder(path: string, from: string): boolean {
  if (path === from) return true;
  if (!path.startsWith(from)) return false;
  const next = path[from.length];
  return next === '/' || (next === '\\' && currentPlatform() === 'windows');
}

const listeners = new Set<() => void>();

/** Calls `cb` after each change to the list. Returns an unsubscribe. */
export function onRecentChanged(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Asks listeners to read the list again, e.g. after a listed file failed to open. */
export function recentMayHaveChanged(): void {
  notify();
}

function notify(): void {
  for (const cb of listeners) cb();
}

let queue: Promise<unknown> = Promise.resolve();

// Each change reads, then writes the list; overlapping ones would drop each other's paths.
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

function moveToTop(key: ListKey, path: string, max: number): Promise<void> {
  return oneAtATime(async () => {
    const list = await readList(key);
    await writeLists({ [key]: [path, ...list.filter((p) => p !== path)].slice(0, max) });
  });
}

// A file from before the sidebar has no folders, which reads as none.
async function readList(key: ListKey): Promise<string[]> {
  const store = await recentStore();
  if ((await store.get('version')) !== 1) return [];
  const list = await store.get<unknown>(key);
  return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
}

// Only the lists given are written; the store keeps the other.
async function writeLists(lists: Partial<Record<ListKey, string[]>>): Promise<void> {
  const store = await recentStore();
  await store.set('version', 1);
  for (const [key, list] of Object.entries(lists)) await store.set(key, list);
  await store.save();
}

let opened: Promise<Store> | null = null;

// One store instance per file is shared by every window, so it is never closed.
function recentStore(): Promise<Store> {
  opened ??= load(FILE, { autoSave: false }).catch((err) => {
    opened = null;
    throw err;
  });
  return opened;
}
