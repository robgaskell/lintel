import { open } from '@tauri-apps/plugin-dialog';
import { docs } from '../docs/store.svelte';
import { activeDocId } from '../editor/views';
import { normalizePath } from '../ipc';
import { revealSidebar, sidebar } from '../layout/sidebar.svelte';
import { setTreeRoot } from './tree.svelte';

// App saves the session when sidebar.folder changes; importing session.ts here would make a cycle (Ruling 58).

/**
 * Makes `path` this window's folder, in place of any other (D4), and lists it afresh. Shows
 * Files unless `keepView`. With `keepView` the path is taken as saved: normalize_path can block
 * on a dead mount, and session restore must not (Ruling 57).
 */
export async function openFolder(path: string, opts: { keepView?: boolean } = {}): Promise<void> {
  const folder = opts.keepView ? path : await normalizePath(path);
  sidebar.folder = folder;
  setTreeRoot(folder);
  if (!opts.keepView) revealSidebar('files');
}

/** Tabs stay open. M2.7 stops the folder's watch here. */
export function closeFolder(): void {
  sidebar.folder = null;
  setTreeRoot(null);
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
