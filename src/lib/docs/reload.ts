import { isolateHistory } from '@codemirror/commands';
import type { EditorState, Text } from '@codemirror/state';
import { listen } from '@tauri-apps/api/event';
import { message } from '@tauri-apps/plugin-dialog';
import {
  FILE_CHANGED,
  FILE_REMOVED,
  pathsExist,
  readTextFile,
  WATCH_FAILED,
  type FileChangedEvent,
  type FileRemovedEvent,
  type WatchFailedEvent,
} from '../ipc';
import { lockExempt } from '../editor/setup';
import { dispatchToDoc, mainStateFor } from '../editor/docState';
import { activeDocId, docIdOfPanel, viewFor, viewsOf } from '../editor/views';
import { handleConfigFileEvent } from '../lint/config';
import type { Workspace } from '../layout/workspace';
import { docs, findByPath, hasUnsavedEdits, type DocState } from './store.svelte';
import { detectLineEnding, toBuffer, type LineEnding } from './text';
import { t } from '../i18n/index.svelte';
import { hasCatalogText, isUiError, rejectionText, uiErrorText } from '../i18n/uiError';

let showNotice: (text: string) => void = () => {};
let reloadOffShown = false;

/** Each window sets its shower once, so the "Live reload is off" notice starts unshown. */
export function setReloadNoticeShower(show: (text: string) => void): void {
  showNotice = show;
  reloadOffShown = false;
}

/** Says once per window that files no longer reload, with the first reason. */
export function reportLiveReloadOff(err: unknown): void {
  console.error('Live reload is off:', err);
  if (reloadOffShown) return;
  reloadOffShown = true;
  showNotice(liveReloadOffText(err));
}

// Rust's causes are whole sentences in the catalog (Ruling 73); anything else is the reason.
function liveReloadOffText(err: unknown): string {
  const whole = isUiError(err) && err.code.startsWith('watch.') && hasCatalogText(err);
  return whole ? uiErrorText(err) : t('notice.liveReloadOff', { reason: uiErrorText(err) });
}

// Until a workspace is followed, only the active tab counts as shown.
let isShown: (id: string) => boolean = (id) => activeDocId() === id;

/**
 * A clean doc takes the disk version: quietly where a group shows it, marked "Updated"
 * where none does. A dirty doc keeps the user's text and holds the disk version for the
 * banner.
 */
export async function handleFileChanged(e: FileChangedEvent): Promise<void> {
  // A save or an edit during the read makes it stale; the event is then looked at again.
  for (let attempt = 0; attempt < 2; attempt++) {
    const doc = findByPath(e.path);
    if (!doc || (e.hash === doc.diskHash && doc.external !== 'deleted')) return;
    if ((await reloadFromDisk(doc, e.path)) !== 'stale') return;
  }
}

async function reloadFromDisk(doc: DocState, path: string): Promise<'done' | 'stale'> {
  const before = {
    diskHash: doc.diskHash,
    savedText: doc.savedText,
    dirty: hasUnsavedEdits(doc),
    external: doc.external,
  };
  let read;
  try {
    read = await readTextFile(path);
  } catch (err) {
    console.error(`Could not reload ${path}:`, err);
    return 'done';
  }
  if (docs.get(doc.id) !== doc || doc.path !== path) return 'done';
  // A save, an edit or a removal that landed meanwhile.
  const changed =
    doc.diskHash !== before.diskHash ||
    doc.savedText !== before.savedText ||
    hasUnsavedEdits(doc) !== before.dirty ||
    doc.external !== before.external;
  if (changed) return 'stale';
  if (read.hash === doc.diskHash) {
    if (doc.external === 'deleted') doc.external = 'none';
    return 'done';
  }
  if (hasUnsavedEdits(doc)) {
    doc.external = 'conflict';
    doc.diskText = toBuffer(read.text);
    // Kept by keepMine, so this disk version is not reported again.
    doc.diskHash = read.hash;
    return 'done';
  }
  showDiskVersion(doc, toBuffer(read.text), detectLineEnding(read.text), read.hash);
  doc.external = isShown(doc.id) ? 'none' : 'updated';
  showNotice(t('notice.reloaded', { title: doc.title }));
  return 'done';
}

/**
 * The tab keeps its text, marked "Deleted on disk"; a save writes the file again. A save
 * that put the file back since the event leaves the doc alone.
 */
export async function handleFileRemoved(e: FileRemovedEvent): Promise<void> {
  if (!findByPath(e.path)) return;
  let exists;
  try {
    [exists] = await pathsExist([e.path]);
  } catch (err) {
    console.error(`Could not check ${e.path}:`, err);
    return;
  }
  const doc = findByPath(e.path);
  if (!doc || exists) return;
  doc.external = 'deleted';
  doc.diskText = null;
}

/** Keeps the user's text; it stays unsaved against the newer file on disk. */
export function keepMine(id: string): void {
  const doc = docs.get(id);
  if (!doc || doc.external !== 'conflict') return;
  if (doc.diskText !== null) doc.savedText = doc.diskText;
  doc.diskText = null;
  doc.external = 'none';
}

/**
 * Replaces the user's text with the file as it is now, as one undoable edit (Ruling 258).
 * The file is read again, so its line ending and hash are current. A failed read keeps the
 * banner.
 */
export async function loadDisk(id: string): Promise<void> {
  const doc = docs.get(id);
  if (!doc || doc.external !== 'conflict' || doc.path === null) return;
  let read;
  try {
    read = await readTextFile(doc.path);
  } catch (err) {
    await message(rejectionText(err), { title: 'Lintel', kind: 'error' });
    return;
  }
  if (docs.get(id) !== doc || doc.external !== 'conflict') return;
  showDiskVersion(doc, toBuffer(read.text), detectLineEnding(read.text), read.hash);
  doc.external = 'none';
}

/** A tab the user opens has shown its update. */
export function markSeen(id: string | null): void {
  const doc = id === null ? undefined : docs.get(id);
  if (doc?.external === 'updated') doc.external = 'none';
}

/** Clears "Updated" on the tab that becomes active, and asks `ws` which docs a group shows. */
export function followWorkspace(ws: Pick<Workspace, 'onActiveChange' | 'isVisible'>): () => void {
  isShown = (id) => ws.isVisible(id);
  const stop = ws.onActiveChange((panelId) => markSeen(panelId === null ? null : docIdOfPanel(panelId)));
  return () => {
    stop();
    isShown = (id) => activeDocId() === id;
  };
}

/**
 * Rust sends each change to the windows that watch the file only. The file may be an open
 * doc, a lint config in use, or both. A folder Rust could not watch turns live reload off.
 */
export function listenForFileEvents(label: string): { ready: Promise<void>; stop: () => void } {
  const options = { target: { kind: 'WebviewWindow' as const, label } };
  const listening = Promise.all([
    listen<FileChangedEvent>(
      FILE_CHANGED,
      ({ payload }) => {
        void handleFileChanged(payload);
        handleConfigFileEvent(payload.path);
      },
      options,
    ),
    listen<FileRemovedEvent>(
      FILE_REMOVED,
      ({ payload }) => {
        void handleFileRemoved(payload);
        handleConfigFileEvent(payload.path);
      },
      options,
    ),
    listen<WatchFailedEvent>(WATCH_FAILED, ({ payload }) => reportLiveReloadOff(payload), options),
  ]);
  return {
    // Settles either way: without the listeners, docs still open but never reload.
    ready: listening.then(() => {}, reportLiveReloadOff),
    stop: () => void listening.then((stops) => stops.forEach((stop) => stop())).catch(() => {}),
  };
}

function showDiskVersion(doc: DocState, text: string, lineEnding: LineEnding, hash: string): void {
  replaceKeepingCursorLines(doc.id, text);
  doc.text = text;
  doc.savedText = text;
  doc.lineEnding = lineEnding;
  doc.diskHash = hash;
  doc.diskText = null;
}

/**
 * One change to the document, kept apart from the edits around it in the undo history, and
 * shown in each of its views. Only the differing middle is replaced, so no view jumps; each
 * view's cursor stays on its line.
 */
function replaceKeepingCursorLines(docId: string, text: string): void {
  const main = mainStateFor(docId);
  const old = main.doc.toString();
  if (old === text) return;
  let start = 0;
  while (start < old.length && start < text.length && old[start] === text[start]) start++;
  let end = 0;
  while (
    end < old.length - start &&
    end < text.length - start &&
    old[old.length - 1 - end] === text[text.length - 1 - end]
  ) {
    end++;
  }
  const acting = viewFor(docId);
  const others = viewsOf(docId).filter((view) => view !== acting);
  const places = others.map((view) => cursorPlace(view.state));
  const next = main.toText(text);
  dispatchToDoc(
    docId,
    {
      changes: { from: start, to: old.length - end, insert: text.slice(start, text.length - end) },
      selection: acting ? cursorOnLine(next, cursorPlace(acting.state)) : undefined,
      // The file's own text, which a locked editor still takes.
      annotations: [isolateHistory.of('full'), lockExempt.of(true)],
    },
    acting ?? undefined,
  );
  others.forEach((view, i) => view.dispatch({ selection: cursorOnLine(view.state.doc, places[i]) }));
}

function cursorPlace(state: EditorState): { line: number; column: number } {
  const head = state.doc.lineAt(state.selection.main.head);
  return { line: head.number, column: state.selection.main.head - head.from };
}

function cursorOnLine(doc: Text, place: { line: number; column: number }): { anchor: number } {
  const line = doc.line(Math.min(place.line, doc.lines));
  return { anchor: line.from + Math.min(place.column, line.length) };
}
