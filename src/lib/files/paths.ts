// Path helpers that import nothing at run time, so any module can use them without a cycle.

import type { Platform } from '../os/platform';
import type { PathKind } from './types';

/** True for `target` and every path inside it. Exact case, as Rust spells both; on macOS and Linux a backslash is part of a name. */
export function isAtOrUnder(path: string, target: string, platform: Platform): boolean {
  if (path === target) return true;
  if (!path.startsWith(target)) return false;
  const next = path[target.length];
  return next === '/' || (next === '\\' && platform === 'windows');
}

/** True for a path that is no longer a folder: missing, or now a file. */
export function isGone(kind: PathKind | null | undefined): kind is 'missing' | 'file' {
  return kind === 'missing' || kind === 'file';
}

/** Where the last `/` or `\` is, or -1. */
export function lastSeparator(path: string): number {
  return Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
}

export function parentPath(path: string): string {
  return path.slice(0, lastSeparator(path));
}

/**
 * Two leading separators in any mix, as files.rs's is_network_path: UNC, \\?\ or \\.\ on
 * Windows. Such a folder is never watched (spec item 7), and a link to one is never opened, as
 * opening it connects to another host and can leak the user's password hash (Ruling 94).
 */
export function isNetworkPath(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

/** `path` with the home folder as `~` on macOS and Linux; Windows shows paths as they are (spec item 5). */
export function shortHome(path: string, home: string, platform: Platform): string {
  if (platform === 'windows') return path;
  const base = home.replace(/\/+$/, '');
  if (base === '') return path;
  if (path === base) return '~';
  return path.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path;
}
