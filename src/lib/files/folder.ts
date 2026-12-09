import { open } from '@tauri-apps/plugin-dialog';
import { docs } from '../docs/store.svelte';
import { activeDocId } from '../editor/views';
import { normalizePath } from '../ipc';
import { revealSidebar, sidebar } from '../layout/sidebar.svelte';
import type { Platform } from '../os/platform';
import { recordRecentFolder } from '../os/recent';
import { setTreeRoot } from './tree.svelte';

// App saves the session when sidebar.folder changes; importing session.ts here would make a cycle (Ruling 58).

/**
 * Makes `path` this window's folder, in place of any other (D4), and lists it afresh. Unless
 * `keepView`, shows Files and records a recent folder. With `keepView` (session restore) the
 * path is taken as saved: normalize_path can block on a dead mount (Ruling 57).
 */
export async function openFolder(path: string, opts: { keepView?: boolean } = {}): Promise<void> {
  const folder = opts.keepView ? path : await normalizePath(path);
  sidebar.folder = folder;
  setTreeRoot(folder);
  if (opts.keepView) return;
  revealSidebar('files');
  await recordRecentFolder(folder);
}

/** Tabs stay open. M2.7 stops the folder's watch here. */
export function closeFolder(): void {
  sidebar.folder = null;
  setTreeRoot(null);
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
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (cut < 0) return undefined;
  const root = cut === 0 || (cut === 2 && path[1] === ':');
  return path.slice(0, root ? cut + 1 : cut);
}
