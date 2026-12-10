import { listen } from '@tauri-apps/api/event';
import { docs, followPath } from '../docs/store.svelte';
import { sidebar } from '../layout/sidebar.svelte';
import { currentPlatform } from '../os/platform';
import { openFolder } from './folder';
import type { PathMove, PathsMoved } from './types';

/** folders.rs's PATHS_MOVED, sent after a rename in Lintel. */
export const PATHS_MOVED = 'lintel://paths-moved';

/** Rust sends each window the moves of the paths it holds. Returns the stop. */
export function listenForPathsMoved(label: string): () => void {
  const options = { target: { kind: 'WebviewWindow' as const, label } };
  const listening = listen<PathsMoved>(PATHS_MOVED, ({ payload }) => applyPathsMoved(payload), options);
  listening.catch((err) => console.error('Could not listen for renamed files:', err));
  return () => void listening.then((stop) => stop()).catch(() => {});
}

/**
 * Each doc and the window's folder at or under a move's `from` follow it to its `to`. Rust
 * has already moved the claims and watches. The recent lists are left alone.
 */
export function applyPathsMoved({ moves }: PathsMoved): void {
  for (const doc of [...docs.values()]) {
    if (doc.path === null) continue;
    const moved = followed(doc.path, moves);
    if (moved !== null) followPath(doc, doc.path, moved);
  }
  const root = sidebar.folder === null ? null : followed(sidebar.folder, moves);
  if (root === null) return;
  openFolder(root, { keepView: true }).catch((err) => console.error('Could not open the renamed folder:', err));
}

// As Rust's `followed`: the first move covering the path as it was, so moves never chain.
function followed(path: string, moves: PathMove[]): string | null {
  const move = moves.find(({ from }) => isAtOrUnder(path, from));
  return move ? move.to + path.slice(move.from.length) : null;
}

// Exact case, as Rust spells both. On macOS and Linux a backslash is part of a name.
function isAtOrUnder(path: string, from: string): boolean {
  if (path === from) return true;
  if (!path.startsWith(from)) return false;
  const next = path[from.length];
  return next === '/' || (next === '\\' && currentPlatform() === 'windows');
}
