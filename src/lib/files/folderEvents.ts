import { listen } from '@tauri-apps/api/event';
import { uiErrorText } from '../i18n/uiError';
import { applyFolderChange, folderTree, type FolderTree } from './tree.svelte';
import type { FolderChange, FolderWatchFailed } from './types';

export const FOLDER_CHANGED = 'lintel://folder-changed';
export const FOLDER_WATCH_FAILED = 'lintel://folder-watch-failed';

let showNotice: (text: string) => void = () => {};

// The trees whose failure was shown: one notice per folder opened (spec item 9).
const noticed = new WeakSet<FolderTree>();

/**
 * Rust sends each window the events for its own folder. `notice` shows a status-bar notice
 * (Ruling 87). Returns the stop.
 */
export function listenForFolderChanges(label: string, notice: (text: string) => void): () => void {
  showNotice = notice;
  const options = { target: { kind: 'WebviewWindow' as const, label } };
  const listening = Promise.all([
    listen<FolderChange>(FOLDER_CHANGED, ({ payload }) => void applyFolderChange(payload), options),
    listen<FolderWatchFailed>(FOLDER_WATCH_FAILED, ({ payload }) => folderWatchFailed(payload), options),
  ]);
  listening.catch((err) => console.error('Could not listen for folder changes:', err));
  return () => {
    if (showNotice === notice) showNotice = () => {};
    void listening.then((stops) => stops.forEach((stop) => stop())).catch(() => {});
  };
}

/**
 * From now on the window lists its folders again each time it gains focus. A failure for a
 * folder no longer open is ignored (Ruling 86).
 */
export function folderWatchFailed({ root, error }: FolderWatchFailed): void {
  const tree = folderTree.current;
  if (tree === null || tree.root !== root) return;
  tree.watchFallback = true;
  if (noticed.has(tree)) return;
  noticed.add(tree);
  showNotice(uiErrorText(error));
}
