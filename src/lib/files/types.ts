// What Rust's folders.rs and folder_watch.rs send, as serde names the fields.

import type { UiError } from '../i18n/uiError';

export type EntryKind = 'file' | 'folder';

export interface FolderEntry {
  name: string;
  /** The listed folder's path joined with `name`. */
  path: string;
  kind: EntryKind;
  /** A symlink to a Markdown file. */
  link: boolean;
}

export interface FolderListing {
  entries: FolderEntry[];
  truncated: boolean;
}

/** 'unknown': the disk did not answer in time. */
export type PathKind = 'file' | 'folder' | 'missing' | 'unknown';

export interface MarkdownCount {
  count: number;
  /** False when the count stopped at its budget. */
  complete: boolean;
}

export interface PathMove {
  from: string;
  to: string;
}

export interface PathsMoved {
  moves: PathMove[];
}

/** Rust's folder-watch-failed payload. */
export interface FolderWatchFailed {
  root: string;
  error: UiError;
}

export interface FolderChange {
  root: string;
  /** At most 500. */
  paths: string[];
  /** Re-list every listed folder. */
  rescan: boolean;
  rootGone: boolean;
}
