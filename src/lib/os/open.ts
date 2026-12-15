import { SvelteSet } from 'svelte/reactivity';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow, Window } from '@tauri-apps/api/window';
import { message } from '@tauri-apps/plugin-dialog';
import {
  claimPath,
  classifyPaths,
  frontendReady,
  normalizePath,
  readTextFile,
  releasePath,
  type OpenFilesEvent,
  type ReadResult,
} from '../ipc';
import { openFolder } from '../files/folder';
import { createDoc, docs, findByPath, isLargeFile, opening, setTabShower } from '../docs/store.svelte';
import { imageReference, insertImageReferences, isImagePath } from '../editor/imageDrop';
import { editorsLocked } from '../editor/setup';
import { activePanelId, docIdOfPanel, viewForPanel } from '../editor/views';
import type { Workspace } from '../layout/workspace';
import { settings } from '../settings/settings.svelte';
import { currentPlatform, type Platform } from './platform';
import { plural, t } from '../i18n/index.svelte';
import { rejectionText, uiErrorArgs, uiErrorText } from '../i18n/uiError';
import { recordRecent } from './recent';

type DocOpener = Pick<Workspace, 'openDoc' | 'activateDoc' | 'closeDoc' | 'activePanelId'>;

/** Sent by Rust with files and a folder opened from Finder, the `lintel` command or launch arguments. */
export const OPEN_FILES = 'lintel://open-files';

export interface OpenOptions {
  /**
   * Opened from outside Lintel: no window is brought forward (Ruling 229), and files that
   * fail are named in a status-bar notice, never a dialog (Ruling 238).
   */
  fromOutside?: boolean;
  /** A new doc opens in a new group right of the active group. An open doc is only activated. */
  side?: 'right';
}

/** A status-bar notice: `text` names what failed; `details`, if any, says why each did. */
export interface OpenNotice {
  text: string;
  details: string | null;
}

/** Drops of more files open only this many (Ruling 242). */
export const MAX_DROPPED_FILES = 100;

interface Failure {
  given: string;
  /** As Rust rejected, put in words when shown (Ruling 73). */
  error: unknown;
}

let showNotice: (notice: OpenNotice) => void = () => {};
// Set once this window listens for opened files.
let reportReady: (() => void) | null = null;

// The whole Workspace, as the session and quit code read its layout and tab order (Ruling 207).
let workspace: Workspace | null = null;

/** Docs opened in Edit because they are large; DocPane shows the notice while an id is here. */
export const largeFileNotices: Set<string> = new SvelteSet<string>();

// An owner that does not answer in time is taken to show the file.
const REVEAL_ANSWER_MS = 1000;
const revealWaits = new Map<string, (shown: boolean) => void>();

/** Passes on the owner's answer to a reveal this window asked for (Ruling 199). */
export function revealAnswered(path: string, shown: boolean): void {
  revealWaits.get(path)?.(shown);
}

/** Where this window shows notices about files from outside that did not open. */
export function setOpenNoticeShower(show: (notice: OpenNotice) => void): void {
  showNotice = show;
}

export function setWorkspace(target: Workspace): void {
  workspace = target;
  setTabShower((id) => target.activateDoc(id));
}

/**
 * Every route that opens files ends here. Paths are normalised first, so an already-open
 * file is activated, not reopened, whichever spelling reaches it (Ruling 44). A file open
 * in another window is shown there instead (Ruling 185).
 */
export async function openPaths(paths: string[], options: OpenOptions = {}): Promise<void> {
  if (!options.fromOutside) {
    await openEach(paths, false, (failure) => showOpenError(failureText(failure)), options.side);
    return;
  }
  const failures = await openEach(paths, true, null, options.side);
  if (failures.length > 0) showNotice(noticeFor(failures));
}

// Each failure goes to `report` as it happens or, with no `report`, comes back at the end.
async function openEach(
  paths: string[],
  fromOutside: boolean,
  report: ((failure: Failure) => Promise<unknown>) | null,
  side?: 'right',
): Promise<Failure[]> {
  const target = requireWorkspace();
  const failures: Failure[] = [];
  for (const given of paths) {
    let path = given;
    let failed: { error: unknown } | null;
    try {
      failed = await openOne(
        target,
        given,
        fromOutside,
        (normalised) => {
          path = normalised;
          opening.add(path);
        },
        side,
      );
    } finally {
      opening.delete(path);
    }
    if (failed === null) continue;
    const failure = { given, error: failed.error };
    if (report) await report(failure);
    else failures.push(failure);
  }
  return failures;
}

function noticeFor(failures: Failure[]): OpenNotice {
  const n = failures.length;
  const names = failures.map(({ given }) => given.split(/[\\/]/).pop() || given);
  return {
    text: plural('notice.couldNotOpenFiles', n, { names: names.join(', ') }),
    details: failures.map(failureText).join('\n'),
  };
}

/**
 * Opens the files Rust sends to this window. Listens before it reports ready, so no file
 * sent in between is lost (Ruling 230).
 */
export function listenForOpenFiles(): void {
  const label = getCurrentWindow().label;
  const open = (event: OpenFilesEvent) =>
    openFromOutside(event).catch((err) => console.error('Could not open files:', err));
  const ready = () =>
    frontendReady()
      .then(open)
      .catch((err) => console.error('Could not take files opened from outside:', err));
  listen<OpenFilesEvent>(OPEN_FILES, ({ payload }) => void open(payload), {
    target: { kind: 'WebviewWindow', label },
  })
    .then(() => {
      reportReady = () => void ready();
      return ready();
    })
    .catch((err) => console.error('Could not listen for files opened from outside:', err));
}

// One status-bar notice covers the folder, the files and the folders not opened (Rulings 238, 80).
async function openFromOutside({ paths, folder, folders_not_opened }: OpenFilesEvent): Promise<void> {
  const folderFailed = folder === null ? null : await openFolderHere(folder);
  const failures = await openEach(paths, true, null);
  // The list of files goes last: it has no full stop.
  const notice = joinNotices([
    folderFailed,
    notOpenedNotice(folders_not_opened),
    failures.length > 0 ? noticeFor(failures) : null,
  ]);
  if (notice) showNotice(notice);
}

// Focus stays put, and a failure is noted in the status bar, never a dialog (Ruling 79).
async function openFolderHere(folder: string): Promise<OpenNotice | null> {
  try {
    await openFolder(folder, { fromOutside: true });
    return null;
  } catch (error) {
    return { text: failureText({ given: folder, error }), details: null };
  }
}

function notOpenedNotice(n: number): OpenNotice | null {
  return n > 0 ? { text: plural('notice.foldersNotOpened', n), details: null } : null;
}

function joinNotices(notices: (OpenNotice | null)[]): OpenNotice | null {
  const shown = notices.filter((notice) => notice !== null);
  if (shown.length === 0) return null;
  const details = shown.flatMap(({ details }) => (details === null ? [] : [details]));
  return { text: shown.map(({ text }) => text).join(' '), details: details.length > 0 ? details.join('\n') : null };
}

/**
 * For a window whose close was cancelled: Rust sends no files to a window asked to close
 * until it reports ready again (Ruling 242).
 */
export function readyForOpenFilesAgain(): void {
  reportReady?.();
}

/**
 * Takes files dropped on this window: images go into the document under the drop, other
 * files open. Returns a function that stops listening.
 */
export function listenForDrops(): () => void {
  const stop = getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type === 'drop') void takeDrop(payload.paths, payload.position);
  });
  stop.catch((err) => console.error('Could not listen for dropped files:', err));
  return () => void stop.then((unlisten) => unlisten()).catch(() => {});
}

/** The scale factor, the webview's height in logical pixels and the page's in CSS pixels. */
export interface WindowFrame {
  scale: number;
  innerHeight: number;
  viewportHeight: number;
}

/**
 * A drop position as page (CSS) pixels. macOS gives points from the top of the webview,
 * which runs up under the title bar, so the part above the page comes off (Rulings 47, 68);
 * Windows gives physical pixels; Linux gives logical pixels (Ruling 44 a). Windows and
 * Linux are unchecked until the smoke test.
 */
export function dropPointInPage(raw: Point, platform: Platform, frame: WindowFrame): Point {
  if (platform === 'macos') return { x: raw.x, y: raw.y - (frame.innerHeight - frame.viewportHeight) };
  if (platform === 'windows') return { x: raw.x / frame.scale, y: raw.y / frame.scale };
  return { x: raw.x, y: raw.y };
}

interface Point {
  x: number;
  y: number;
}

/** The document pane a drop goes to; `point` is set when it fell on the pane's editor. */
interface DropTarget {
  panelId: string;
  point: Point | null;
}

// On macOS innerSize is the webview's frame, the one wry measures drops in. Under
// fullSizeContentView that is the whole window, so outer minus inner is 0. A full-screen
// window has no title bar, so the offset is measured, never assumed.
async function windowFrame(): Promise<WindowFrame> {
  const win = getCurrentWindow();
  const [scale, inner] = await Promise.all([win.scaleFactor(), win.innerSize()]);
  return { scale, innerHeight: inner.height / scale, viewportHeight: window.innerHeight };
}

// Read before any dropped file opens, as a new tab changes what is under the point. Off
// every pane (tab strip, outline, status bar) the active view takes it (Ruling 64).
async function dropTarget(position: Point): Promise<DropTarget | null> {
  const point = dropPointInPage(position, currentPlatform(), await windowFrame());
  const hit = document.elementFromPoint(point.x, point.y);
  const panelId = hit?.closest<HTMLElement>('[data-doc-pane]')?.dataset.docPane;
  if (hit && panelId) return { panelId, point: hit.closest('.editor-host') ? point : null };
  const active = activePanelId();
  return active ? { panelId: active, point: null } : null;
}

// The first folder opens in this window and the status bar counts the rest (Rulings 79, 80).
// Any file that is not an image opens as File > Open's "All files" would, and one dialog
// reports every failure (Rulings 232, 44 b).
async function takeDrop(paths: string[], position: Point): Promise<void> {
  if (paths.length === 0) return;
  try {
    const target = await dropTarget(position).catch((err) => {
      console.error('Could not find where the files were dropped:', err);
      return null;
    });
    const kinds = await classifyPaths(paths);
    // A path that could not be checked is tried as a file, so opening it says what is wrong.
    const files = paths.filter((_, i) => kinds[i] === 'file' || kinds[i] === 'unknown');
    const folders = paths.filter((_, i) => kinds[i] === 'folder');
    if (folders.length > 0) {
      const notice = joinNotices([await openFolderHere(folders[0]), notOpenedNotice(folders.length - 1)]);
      if (notice) showNotice(notice);
    }
    const taken = files.slice(0, MAX_DROPPED_FILES);
    const failures = await insertImages(taken.filter(isImagePath), target);
    const opened = await openEach(taken.filter((path) => !isImagePath(path)), false, null);
    failures.push(...opened.map(failureText));
    const lines = failures.slice();
    if (files.length > MAX_DROPPED_FILES) {
      lines.push(plural('dialog.droppedTooMany', files.length, { max: MAX_DROPPED_FILES }));
    }
    if (lines.length === 0) return;
    await message(lines.join('\n\n'), { title: 'Lintel', kind: failures.length > 0 ? 'error' : 'info' });
  } catch (err) {
    console.error('Could not open the dropped files:', err);
  }
}

/**
 * At the drop point in the target pane's editor, else at that view's cursor. Resolves to an
 * error for each image when no document is under the drop or an update is installing.
 */
async function insertImages(images: string[], target: DropTarget | null): Promise<string[]> {
  if (images.length === 0) return [];
  // A path that fails to normalise is still the file classifyPaths found.
  const normalised = await Promise.all(images.map((path) => normalizePath(path).catch(() => path)));
  const view = target && viewForPanel(target.panelId);
  const doc = target && docs.get(docIdOfPanel(target.panelId));
  if (!target || !view || !doc || editorsLocked()) {
    // As Rust says for any file that is not text; images never reach it (Ruling 44 b).
    return images.map((path) => t('dialog.couldNotOpen', { path, reason: t('dialog.notUtf8') }));
  }
  const platform = currentPlatform();
  const refs = normalised.map((path) => imageReference(doc.path, path, platform));
  const at = target.point ? view.posAtCoords(target.point, false) : view.state.selection.main.head;
  insertImageReferences(view, refs, at);
  return [];
}

// `claiming` names the path before it is claimed, so the claim stays while no tab has it.
// Resolves to the error when the file could not be opened.
async function openOne(
  target: DocOpener,
  given: string,
  fromOutside: boolean,
  claiming: (path: string) => void,
  side?: 'right',
): Promise<{ error: unknown } | null> {
  let path = given;
  let claimed = false;
  let result: ReadResult;
  try {
    path = await normalizePath(given);
    const open = findByPath(path);
    if (open) {
      target.activateDoc(open.id);
      void recordRecent(path);
      return null;
    }
    claiming(path);
    const owner = await claimHere(path);
    if (owner !== null) {
      if (!fromOutside) void bringForward(owner);
      void recordRecent(path);
      return null;
    }
    claimed = true;
    result = await readTextFile(path);
  } catch (err) {
    if (claimed) void releaseQuietly(path);
    return { error: err };
  }
  // Another openPaths call may have opened it while this read was in flight.
  const raced = findByPath(path);
  if (raced) {
    target.activateDoc(raced.id);
  } else {
    const { text: raw, hash } = result;
    const large = isLargeFile(raw);
    const doc = createDoc({ path, raw, hash, mode: large ? 'edit' : settings.defaultMode });
    if (large) largeFileNotices.add(doc.id);
    if (side) target.openDoc(doc, { referenceId: target.activePanelId() ?? undefined, direction: side });
    else target.openDoc(doc);
  }
  // Not awaited: a slow store must not hold up the next file (Ruling 71).
  void recordRecent(path);
  return null;
}

/**
 * Claims `path` for this window: null once it does, else the label of the window that
 * shows the file, as Rust has asked it to. A window that had the claim but no tab lets go,
 * and then this one claims it.
 */
async function claimHere(path: string): Promise<string | null> {
  // Waiting starts before the claim, as the answer can arrive before the claim returns.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), REVEAL_ANSWER_MS);
    revealWaits.set(path, resolve);
  });
  try {
    const owner = await claimPath(path);
    if (owner === null) return null;
    if (await answer) return owner;
    return await claimPath(path);
  } finally {
    clearTimeout(timer);
    revealWaits.delete(path);
  }
}

// A hidden window is restoring its session and stays hidden (Ruling 205).
async function bringForward(label: string): Promise<void> {
  try {
    const win = await Window.getByLabel(label);
    if (!win) return;
    if (await win.isMinimized()) await win.unminimize();
    else if (!(await win.isVisible())) return;
    await win.setFocus();
  } catch (err) {
    console.error('Could not bring the window forward:', err);
  }
}

function showOpenError(text: string): Promise<unknown> {
  return message(text, { title: 'Lintel', kind: 'error' });
}

export function newUntitled(): void {
  const doc = createDoc({ path: null, raw: '', hash: '', mode: settings.defaultMode });
  requireWorkspace().openDoc(doc);
}

/** This window's Workspace. Throws before App has mounted it. */
export function requireWorkspace(): Workspace {
  if (!workspace) throw new Error('openPaths called before setWorkspace');
  return workspace;
}

// A failed release only leaves the file claimed by this window until it closes.
async function releaseQuietly(path: string): Promise<void> {
  try {
    await releasePath(path);
  } catch (err) {
    console.error(`Could not release ${path}:`, err);
  }
}

// Most of Rust's errors name the path; it is added only when their args lack it (Ruling 71).
function failureText({ given, error }: Failure): string {
  if (Object.hasOwn(uiErrorArgs(error), 'path')) return uiErrorText(error);
  return t('dialog.couldNotOpen', { path: given, reason: rejectionText(error) });
}
