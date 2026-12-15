import { open } from '@tauri-apps/plugin-dialog';
import { docs } from '../docs/store.svelte';
import { activeDocId } from '../editor/views';
import { t } from '../i18n/index.svelte';
import { uiErrorText, type UiError } from '../i18n/uiError';
import { classifyPaths, normalizePath, unwatchFolder, watchFolder } from '../ipc';
import { revealSidebar, showSidebar, sidebar } from '../layout/sidebar.svelte';
import type { Platform } from '../os/platform';
import { forgetRecentFolder, recordRecentFolder } from '../os/recent';
import { folderWatchFailed } from './folderEvents';
import { isGone, lastSeparator } from './paths';
import { folderName, setTreeRoot } from './tree.svelte';
import type { PathKind } from './types';

// App saves the session when sidebar.folder changes; importing session.ts here would make a cycle (Ruling 58).

// Every open and close takes the next number; an open that is no longer the newest changes nothing (D4, Ruling 82).
let generation = 0;

/** Changes with every open and close, so a restore can tell one began meanwhile (Ruling 82). */
export function folderGeneration(): number {
  return generation;
}

/**
 * Makes `path` this window's folder, in place of any other (D4), and lists it afresh. Unless
 * `keepView`, shows Files and records a recent folder. With `keepView` (session restore) the
 * path is taken as saved: normalize_path can block on a dead mount (Ruling 57). With
 * `fromOutside` (argv, Finder, a drop) focus stays where it is (Ruling 79).
 */
export async function openFolder(
  path: string,
  opts: { keepView?: boolean; fromOutside?: boolean } = {},
): Promise<void> {
  const mine = ++generation;
  if (opts.keepView) return showFolder(path, 'keep');
  const folder = await normalizePath(path);
  // normalize_path accepts a file too (Ruling 74).
  const kind = await kindOf(folder);
  if (mine !== generation) return;
  if (kind === 'file') throw folderError('file', folder);
  await showFolder(folder, opts.fromOutside ? 'show' : 'reveal');
}

/**
 * Opens a recent folder as recorded, since it was normalised then: normalize_path can block on
 * a dead mount, which the tree's listing reports instead. One now gone is dropped (Ruling 74).
 */
export async function openRecentFolder(path: string): Promise<void> {
  const mine = ++generation;
  const kind = await kindOf(path);
  if (isGone(kind)) {
    await forgetRecentFolder(path);
    throw folderError(kind, path);
  }
  if (mine !== generation) return;
  await showFolder(path, 'reveal');
}

// 'reveal' also moves focus into Files; 'keep' leaves the sidebar and recent folders alone.
async function showFolder(folder: string, view: 'keep' | 'show' | 'reveal'): Promise<void> {
  sidebar.folder = folder;
  setTreeRoot(folder);
  watch(folder);
  if (view === 'keep') return;
  if (view === 'reveal') revealSidebar('files');
  else showSidebar('files');
  await recordRecentFolder(folder);
}

/** A failed check is taken as one that ran out of time: listing the folder reports the problem. */
export async function kindOf(path: string, onFailure: (err: unknown) => void = () => {}): Promise<PathKind> {
  try {
    const [kind] = await classifyPaths([path]);
    return kind ?? 'unknown';
  } catch (err) {
    onFailure(err);
    return 'unknown';
  }
}

// As Rust's list_folder words them.
function folderError(kind: 'missing' | 'file', path: string): UiError {
  const name = folderName(path);
  return kind === 'file'
    ? { code: 'folders.notAFolder', args: { name }, message: t('errors.folders.notAFolder', { name }) }
    : { code: 'folders.notFound', args: { name }, message: t('errors.folders.notFound', { name }) };
}

// Rust answers at once; a watch that cannot start is reported by an event (spec item 9).
function watch(folder: string): void {
  watchFolder(folder).catch((err) => {
    const reason = uiErrorText(err);
    const error = { code: 'folders.watchFailed', args: { reason }, message: t('errors.folders.watchFailed', { reason }) };
    folderWatchFailed({ root: folder, error });
  });
}

/** Tabs stay open. */
export function closeFolder(): void {
  generation++;
  sidebar.folder = null;
  setTreeRoot(null);
  unwatchFolder().catch((err) => console.error('Could not stop watching the folder:', err));
}

/** `path` with the home folder as `~` on macOS and Linux; Windows shows paths as they are (spec item 5). */
export function shortHome(path: string, home: string, platform: Platform): string {
  if (platform === 'windows') return path;
  const base = home.replace(/\/+$/, '');
  if (base === '') return path;
  if (path === base) return '~';
  return path.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path;
}

/** The native folder picker, starting in the window's folder, else the active tab's. */
export async function chooseFolder(): Promise<void> {
  const chosen = await open({ directory: true, multiple: false, defaultPath: startFolder() });
  if (typeof chosen === 'string') await openFolder(chosen);
}

function startFolder(): string | undefined {
  if (sidebar.folder !== null) return sidebar.folder;
  const id = activeDocId();
  const path = id === null ? null : (docs.get(id)?.path ?? null);
  return path === null ? undefined : parentFolder(path);
}

// A drive or `/` keeps its separator, so C:\a.md starts in C:\, not C:.
function parentFolder(path: string): string | undefined {
  const cut = lastSeparator(path);
  if (cut < 0) return undefined;
  const root = cut === 0 || (cut === 2 && path[1] === ':');
  return path.slice(0, root ? cut + 1 : cut);
}
