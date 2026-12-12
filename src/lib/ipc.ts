import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import type { FolderListing, MarkdownCount, PathKind } from './files/types';
import { t } from './i18n/index.svelte';
import type { UiError } from './i18n/uiError';

export interface ReadResult {
  text: string;
  hash: string;
}

export function readTextFile(path: string): Promise<ReadResult> {
  return invoke<ReadResult>('read_text_file', { path });
}

/** A fresh read-only copy of the bundled third-party notices, in the cache folder (Ruling 332). */
export function copyNotices(): Promise<string> {
  return invoke<string>('copy_notices');
}

/**
 * Resolves to the sha-256 hex of the bytes written. With `expectedHash`, a file on disk with
 * other bytes is left alone and the call rejects with the code CHANGED_ON_DISK (Ruling 357).
 */
export function writeTextFile(
  path: string,
  text: string,
  expectedHash: string | null = null,
): Promise<string> {
  return invoke<string>('write_text_file', { path, text, expectedHash });
}

/** Writes `base64`'s bytes atomically, as Save does; for exports such as .docx (Ruling 314). */
export function writeBinaryFile(path: string, base64: string): Promise<void> {
  return invoke<void>('write_binary_file', { path, base64 });
}

/** The canonical path of an existing file (symlinks and `.` resolved). Rejects if it is missing. */
export function normalizePath(path: string): Promise<string> {
  return invoke<string>('normalize_path', { path });
}

/** Whether each path is an existing file, in the same order. Never rejects for a missing path. */
export function pathsExist(paths: string[]): Promise<boolean[]> {
  return invoke<boolean[]>('paths_exist', { paths });
}

/**
 * One level of a folder: its Markdown files, and the sub-folders that hold one at some depth.
 * Rejects with a UiError (folders.*) when the folder cannot be listed.
 */
export function listFolder(path: string): Promise<FolderListing> {
  return invoke<FolderListing>('list_folder', { path });
}

/** What each path is, in the same order. Never rejects. */
export function classifyPaths(paths: string[]): Promise<PathKind[]> {
  return invoke<PathKind[]>('classify_paths', { paths });
}

/**
 * Makes an empty Markdown file in `folder`, adding `.md` to a name with no extension, and
 * returns its path. Rejects with a UiError (names.*, files.createFailed, folders.outsideFolder);
 * never replaces a file.
 */
export function createFile(folder: string, name: string): Promise<string> {
  return invoke<string>('create_file', { folder, name });
}

/**
 * Makes a folder in `folder` and returns its path. Rejects with a UiError (names.*,
 * files.createFailed, folders.outsideFolder).
 */
export function createFolder(folder: string, name: string): Promise<string> {
  return invoke<string>('create_folder', { folder, name });
}

/**
 * Renames the file or folder at `path` in its folder and returns the new path. Rust moves the
 * claims and watches and tells each window concerned (PathsMoved). Rejects with a UiError
 * (names.*, files.renameFailed, files.openInTab, folders.outsideFolder); a name already taken is
 * refused, not replaced.
 */
export function renameEntry(path: string, newName: string): Promise<string> {
  return invoke<string>('rename_entry', { path, newName });
}

/**
 * How many Markdown files the folder holds; `complete` is false when Rust could not look at all
 * of it. Rejects with a UiError (folders.timedOut, folders.unreadable, folders.outsideFolder).
 */
export function countMarkdown(path: string): Promise<MarkdownCount> {
  return invoke<MarkdownCount>('count_markdown', { path });
}

/**
 * Moves the file or folder at `path` to the Trash or Recycle Bin; never deletes it. Rejects
 * with a UiError (trash.failed, folders.outsideFolder).
 */
export function trashEntry(path: string): Promise<void> {
  return invoke<void>('trash_entry', { path });
}

/**
 * Watches `path` for this window, in place of its last folder. It answers at once; a watch
 * that cannot start is reported later by the folder-watch-failed event.
 */
export function watchFolder(path: string): Promise<void> {
  return invoke<void>('watch_folder', { path });
}

export function unwatchFolder(): Promise<void> {
  return invoke<void>('unwatch_folder');
}

/** A local png, jpg, gif, webp or svg (10 MB at most) as a `data:` URI. Rejects with a message otherwise. */
export function readImageAsDataUri(path: string): Promise<string> {
  return invoke<string>('read_image_as_data_uri', { path });
}

/**
 * An http(s) png, jpg, gif, webp or svg (10 MB at most) as a `data:` URI, fetched by Rust so
 * the webview never reaches the network (Ruling 113). Rejects with a message otherwise.
 */
export function fetchRemoteImage(url: string): Promise<string> {
  return invoke<string>('fetch_remote_image', { url });
}

/**
 * Claims `path` for this window. Resolves to the label of another window that already has
 * it open (Rust then shows it there, unless `reveal` is false), or null once this window owns it.
 */
export function claimPath(path: string, { reveal = true } = {}): Promise<string | null> {
  return invoke<string | null>('claim_path', reveal ? { path } : { path, reveal });
}

/** Drops this window's claim on `path`. */
export function releasePath(path: string): Promise<void> {
  return invoke<void>('release_path', { path });
}

/** Sent by Rust to each window that watches a file whose bytes changed on disk. */
export const FILE_CHANGED = 'lintel://file-changed';
/** Sent by Rust to each window that watches a file that is gone from disk. */
export const FILE_REMOVED = 'lintel://file-removed';

/** Sent by Rust to each window watching a file whose folder it could not watch (Ruling 358). */
export const WATCH_FAILED = 'lintel://watch-failed';

/** Why the folder was not watched. */
export type WatchFailedEvent = UiError;

export interface FileChangedEvent {
  path: string;
  hash: string;
}

export interface FileRemovedEvent {
  path: string;
}

/**
 * Adds a watch of `path` for this window; each needs its own unwatchPath (Ruling 283).
 * `knownHash` is the hash of the text this window has; a file that differs is reported at once.
 */
export function watchPath(path: string, knownHash: string): Promise<void> {
  return invoke<void>('watch_path', { path, knownHash });
}

/** Removes one of this window's watches of `path`; other windows' watches stay. */
export function unwatchPath(path: string): Promise<void> {
  return invoke<void>('unwatch_path', { path });
}

export interface LintConfigResult {
  path: string;
  format: 'json' | 'jsonc' | 'yaml';
  text: string;
  hash: string;
}

/** Why find_lint_config failed; `path` is the config file it could not read, if any. */
export interface LintConfigError {
  path: string | null;
  message: UiError;
  timedOut: boolean;
}

/**
 * The nearest markdownlint config file at or above the doc's folder, or null (Ruling 285).
 * Rejects with a LintConfigError.
 */
export function findLintConfig(docPath: string): Promise<LintConfigResult | null> {
  return invoke<LintConfigResult | null>('find_lint_config', { docPath });
}

/**
 * Sets the native appearance of every window on macOS: "light", "dark", or null to follow
 * the system. A no-op elsewhere (Ruling 195).
 */
export function setWindowAppearance(theme: 'light' | 'dark' | null): Promise<void> {
  return invoke<void>('set_window_appearance', { theme });
}

/**
 * Starts handing this window's doc, and its `path` if any, to the window `toLabel`.
 * Resolves to the hand-over id; the path stays here until the hand-over completes.
 */
export function transferPath(path: string | null, toLabel: string): Promise<number> {
  return invoke<number>('transfer_path', { path, toLabel });
}

/** For the new window: true when it may take the doc in, false when the opener kept it. */
export function completeHandoff(id: number): Promise<boolean> {
  return invoke<boolean>('complete_handoff', { id });
}

/** For the opener: true when it keeps the doc, false when the new window already took it. */
export function cancelHandoff(id: number): Promise<boolean> {
  return invoke<boolean>('cancel_handoff', { id });
}

/** The document window under a drop point, or null, and the point it looked at. */
export interface WindowAt {
  label: string | null;
  x: number;
  y: number;
}

/**
 * Finds the document window under a screen point; null over another app's window, the
 * desktop or Settings. Off macOS the point is in physical pixels. macOS reads the cursor
 * instead and gives it back in points from the primary screen's top-left (Ruling 50).
 */
export function windowAt(x: number, y: number): Promise<WindowAt> {
  return invoke<WindowAt>('window_at', { x, y });
}

/**
 * Shows the native menu `rid` on this window at the mouse. Resolves once the menu has closed.
 * Use it, never Menu.popup: Tauri's popup holds a lock that hangs the app on Windows if a
 * menu call lands while the menu is open (v0.2 Ruling 56).
 */
export function popupMenu(rid: number): Promise<void> {
  return invoke<void>('popup_menu', { rid });
}

/** Where hand-overs stand app-wide; `since` is the `completed` count from an earlier call. */
export interface HandoffStatus {
  pending: number;
  completed: number;
  adopters: string[];
}

export function handoffStatus(since: number): Promise<HandoffStatus> {
  return invoke<HandoffStatus>('handoff_status', { since });
}

/** Files and a folder opened from outside Lintel: argv, a second launch, Finder. */
export interface OpenFilesEvent {
  paths: string[];
  folder: string | null;
  /** Folders after the first; a window opens one (sidebar spec item 6). */
  folders_not_opened: number;
}

/** Marks this window ready for files opened from outside; resolves to what was sent before any was. */
export function frontendReady(): Promise<OpenFilesEvent> {
  return invoke<OpenFilesEvent>('frontend_ready');
}

export const SPELL_LANGS = ['en-GB', 'en-US'] as const;
export type SpellLang = (typeof SPELL_LANGS)[number];

/** Whether each word is spelt right, in the same order. Send a whole pass in one call. */
export function spellCheck(lang: SpellLang, words: string[]): Promise<boolean[]> {
  return invoke<boolean[]>('spell_check', { lang, words });
}

/** Up to five spellings for `word`, best first. */
export function spellSuggest(lang: SpellLang, word: string): Promise<string[]> {
  return invoke<string[]>('spell_suggest', { lang, word });
}

/** Saves `word` to the personal word list, for every language and window. */
export function spellAddWord(word: string): Promise<void> {
  return invoke<void>('spell_add_word', { word });
}

export function spellRemoveWord(word: string): Promise<void> {
  return invoke<void>('spell_remove_word', { word });
}

export function spellWords(): Promise<string[]> {
  return invoke<string[]>('spell_words');
}

/** Sent by Rust to every window after a word is saved or removed. */
export const SPELLING_WORDS_CHANGED = 'lintel://spelling-words-changed';

export interface SpellingWordsChange {
  added: string[];
  removed: string[];
}

export function onSpellingWordsChanged(
  cb: (change: SpellingWordsChange) => void,
): Promise<() => void> {
  return listen<SpellingWordsChange>(SPELLING_WORDS_CHANGED, ({ payload }) => cb(payload));
}

// Settings has no app commands for these (Ruling 160), so it asks Rust by event (Ruling 245).
export const OS_ACTION = 'lintel://os-action';
export const OS_ACTION_RESULT = 'lintel://os-action-result';
const OS_ACTION_TIMEOUT_MS = 30_000;

export interface OsActionEvent {
  action: 'install-cli' | 'make-default';
  requestId: string;
}

/** Rust words a success as well as a failure (Ruling 78). */
export interface OsActionResultEvent extends UiError {
  requestId: string;
  ok: boolean;
}

/** Rust did not answer in time (Ruling 80). */
export class NoAnswerError extends Error {
  override name = 'NoAnswerError';

  // Read when shown, not when thrown, so it follows a change of language.
  override get message(): string {
    return t('settings.files.noAnswer');
  }
}

/** Installs the `lintel` command. Resolves to Rust's words naming its path, with a PATH hint if needed. */
export function installCli(): Promise<UiError> {
  return runOsAction('install-cli');
}

/** Makes Lintel the default for Markdown files; on Windows it opens Default apps instead. */
export async function makeDefaultHandler(): Promise<void> {
  await runOsAction('make-default');
}

// Rejects with Rust's UiError, so the catalog can word it.
async function runOsAction(action: OsActionEvent['action']): Promise<UiError> {
  const requestId = crypto.randomUUID();
  let resolve: (outcome: UiError) => void = () => {};
  let reject: (err: UiError | NoAnswerError) => void = () => {};
  const answer = new Promise<UiError>((res, rej) => ((resolve = res), (reject = rej)));
  // Listens before asking, so a quick answer cannot be missed.
  const stop = await listen<OsActionResultEvent>(OS_ACTION_RESULT, ({ payload }) => {
    if (payload.requestId !== requestId) return;
    const { code, args, message } = payload;
    if (payload.ok) resolve({ code, args, message });
    else reject({ code, args, message });
  });
  const timer = setTimeout(() => reject(new NoAnswerError()), OS_ACTION_TIMEOUT_MS);
  try {
    await emit(OS_ACTION, { action, requestId } satisfies OsActionEvent);
    return await answer;
  } finally {
    clearTimeout(timer);
    stop();
  }
}
