import { PhysicalPosition } from '@tauri-apps/api/dpi';
import { emit, emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getAllWebviewWindows, WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { availableMonitors, currentMonitor, cursorPosition, getCurrentWindow } from '@tauri-apps/api/window';
import { message } from '@tauri-apps/plugin-dialog';
import { get } from 'svelte/store';
import { cursorOf, setStartCursor, type Cursor } from '../docs/cursor.svelte';
import {
  adoptDoc,
  docs,
  findByPath,
  opening,
  removeDoc,
  saveSettled,
  trackHandoff,
  type DocState,
} from '../docs/store.svelte';
import { cancelHandoff, claimPath, completeHandoff, releasePath, transferPath, windowAt } from '../ipc';
import { docIdOfPanel, lastFocusedPanel } from '../editor/views';
import type { ScreenPoint, Workspace } from '../layout/workspace';
import { SETTINGS_LABEL } from '../../settings/settingsWindow';
import { settings } from '../settings/settings.svelte';
import { resolvedTheme } from '../theme/theme';
import { largeFileNotices, requireWorkspace, revealAnswered } from './open';
import { ignoredWordsOf, ignoreWordInDoc } from '../spell/spellState.svelte';
import { isMac } from './platform';
import { t } from '../i18n/index.svelte';
import { rejectionText } from '../i18n/uiError';

/** Sent by a document window once its Workspace is mounted and it listens for adoption. */
export const WINDOW_READY = 'lintel://window-ready';
/** Sent to a new window with the document it takes over. */
export const ADOPT_DOC = 'lintel://adopt-doc';
/** Sent back by the new window once the document shows there. */
export const DOC_ADOPTED = 'lintel://doc-adopted';
/** Sent back by a closing window instead: the doc goes back at once (Ruling 50). */
export const DOC_REFUSED = 'lintel://doc-refused';
/** Sent by Rust to the window that owns a path another window tried to open. */
export const REVEAL_DOC = 'lintel://reveal-doc';
/** The owner's answer to a reveal: whether it shows the file (Ruling 199). */
export const REVEAL_ANSWER = 'lintel://reveal-answer';

/** Docs larger than this stay in their window: an event carries the whole buffer (Ruling 187). */
export const MOVE_LIMIT_BYTES = 10_000_000;

// Thrown and caught inside a hand-over, never shown; matched by identity.
const REFUSED = Symbol('refused');

// Each step of a hand-over that takes longer counts as failed, and the doc stays put.
const STEP_TIMEOUT_MS = 10_000;
const DEFAULT_SIZE = { width: 1200, height: 800 };
const CASCADE_PX = 28;

/** A screen point in the units `windowAt` takes: points on macOS, physical pixels elsewhere (Ruling 42). */
export interface DropPoint {
  x: number;
  y: number;
}

/** An open document window, or a new one with its top-left at a drop point. */
export type MoveTarget = { label: string } | { at: DropPoint };

interface Size {
  width: number;
  height: number;
}

export interface WindowReadyEvent {
  label: string;
}

/** A doc with the per-window state that travels with it (Rulings 186, 201). */
interface MovingDoc {
  doc: DocState;
  largeFileNotice: boolean;
  cursor: Cursor | null;
  // Ignore lasts while the document is open, wherever it is (spec item 10).
  ignoredWords: string[];
}

/** The doc travels whole; `handoff` is the id Rust decides the hand-over by (Ruling 213). */
export interface AdoptDocEvent extends MovingDoc {
  handoff: number;
}

export interface DocAdoptedEvent {
  label: string;
  docId: string;
}

export interface RevealDocEvent {
  path: string;
}

export interface RevealAnswerEvent {
  path: string;
  shown: boolean;
}

// Set from the close request on, so a doc arriving while the window closes is not lost with it.
let refusing = false;

let adopted: () => void = () => {};
let hasAdopted = false;
const firstAdoption = new Promise<void>((resolve) => (adopted = resolve));

// A window restoring its session holds claims for docs it has not made yet (Ruling 205).
let restoring = false;
let hasRestored = false;

// Paths this window is handing to another; their claims are right though no tab shows them.
const movingPaths = new Set<string>();

/**
 * Opens a document window, hidden and already in the app's theme until its page shows it
 * (Ruling 184), at this window's size: cascaded from it (Ruling 201), or at the drop point `at`.
 */
export async function createAppWindow(label: string, at?: DropPoint): Promise<WebviewWindow> {
  const placed = at === undefined ? null : await placeAt(at);
  let geometry: { x?: number; y?: number; width: number; height: number };
  if (placed === null) geometry = (await cascadeFromThisWindow()) ?? DEFAULT_SIZE;
  else if (placed.physical) geometry = { width: placed.width, height: placed.height };
  // Not `placed` itself: create_webview_window refuses any key it does not know (Ruling 59).
  else geometry = { x: placed.x, y: placed.y, width: placed.width, height: placed.height };
  const win = new WebviewWindow(label, {
    url: '/',
    title: 'Lintel',
    ...geometry,
    minWidth: 480,
    minHeight: 320,
    visible: false,
    theme: settings.theme === 'system' ? undefined : settings.theme,
    backgroundColor: settings.palettes[get(resolvedTheme)].background,
  });
  await new Promise<void>((resolve, reject) => {
    void win.once('tauri://created', () => resolve());
    void win.once('tauri://error', (event) => reject(event.payload));
  });
  // A logical x, y would be read with the scale of a screen tao guesses (Ruling 50). The window
  // is still hidden, so it shows where it is put.
  if (placed?.physical) {
    try {
      await win.setPosition(new PhysicalPosition(Math.round(placed.x), Math.round(placed.y)));
    } catch (err) {
      console.error('Could not place the window at the drop point:', err);
    }
  }
  return win;
}

export function tooLargeToMove(doc: DocState): boolean {
  return tooLargeByLength(doc.text.length) ?? new TextEncoder().encode(doc.text).length > MOVE_LIMIT_BYTES;
}

/** tooLargeToMove from the length alone, or null when only encoding the text can tell. */
export function tooLargeByLength(length: number): boolean | null {
  // UTF-8 takes one to three bytes per UTF-16 unit.
  if (length > MOVE_LIMIT_BYTES) return true;
  if (length * 3 <= MOVE_LIMIT_BYTES) return false;
  return null;
}

/**
 * Moves a doc, unsaved edits included, to a new window. Once the window is ready and no
 * save of the doc is running, the doc leaves this window at once. Rust then decides, by
 * hand-over id, whether the new window takes it or it comes back here; never both
 * (Rulings 197, 213).
 */
export function openDocInNewWindow(docId: string): Promise<void> {
  return startMove(docId, () => moveToNewWindow(docId));
}

/**
 * As openDocInNewWindow, to the open window `label` or to a new window at the point `at`.
 * A failure never closes a window that was open before.
 */
export function openDocInWindow(docId: string, target: MoveTarget, fromPanel?: string): Promise<void> {
  return startMove(docId, () =>
    'label' in target
      ? moveToWindow(docId, target.label, fromPanel)
      : moveToNewWindow(docId, target.at, fromPanel),
  );
}

/**
 * Moves each tab dragged out of this window into the Lintel window under the release, or into
 * a new window there. A release over this window's own frame does nothing.
 */
export function listenForDragOut(ws: Pick<Workspace, 'onDragOutside'>): () => void {
  return ws.onDragOutside((panelId, screen) => {
    const moving = dropOutside(panelId, screen);
    // Counted from the drop, as the window lookup comes before the move starts (Ruling 216).
    trackHandoff(moving);
    moving.catch((err) => message(rejectionText(err), { title: 'Lintel', kind: 'error' }));
  });
}

function startMove(docId: string, move: () => Promise<void>): Promise<void> {
  const doc = docs.get(docId);
  if (!doc || tooLargeToMove(doc)) return Promise.resolve();
  // Counted from the start: a close or quit meanwhile waits rather than asking about a doc
  // that is about to leave (Ruling 216).
  const moving = move();
  trackHandoff(moving);
  return moving;
}

async function dropOutside(panelId: string, screen: ScreenPoint): Promise<void> {
  const docId = docIdOfPanel(panelId);
  const doc = docs.get(docId);
  if (!doc) return;
  if (tooLargeToMove(doc)) {
    // Rulings 187, 196.
    await message(t('dialog.tooLargeToMove'), { title: 'Lintel', kind: 'info' });
    return;
  }
  const given = await dropPoint(screen);
  // Wayland gives no cursor position, so the doc opens as Open in New Window would (Ruling 42).
  if (given === null) return openDocInNewWindow(docId);
  const { label, x, y } = await windowAt(given.x, given.y);
  if (label === getCurrentWindow().label) return;
  return openDocInWindow(docId, label === null ? { at: { x, y } } : { label }, panelId);
}

// macOS: Rust reads the cursor itself. Elsewhere the OS cursor, in physical pixels.
async function dropPoint(screen: ScreenPoint): Promise<DropPoint | null> {
  if (isMac()) return screen;
  const { x, y } = await cursorPosition();
  return x === 0 && y === 0 ? null : { x, y };
}

async function moveToNewWindow(docId: string, at?: DropPoint, fromPanel?: string): Promise<void> {
  const label = `w-${crypto.randomUUID()}`;
  const ready = await waitFor<WindowReadyEvent>(WINDOW_READY, (e) => e.label === label);
  let win: WebviewWindow | null = null;
  try {
    win = await createAppWindow(label, at);
    await ready.promise;
    // A save finishing after the hand-over would update a doc that is no longer here.
    await saveSettled(docId);
  } catch (err) {
    ready.stop();
    void win?.destroy().catch(() => {});
    throw err;
  }
  const handover = takeOut(docId, fromPanel);
  // The tab closed while the window was starting.
  if (!handover) {
    await win.destroy();
    return;
  }
  await handOver(win, label, handover);
}

// The window is already open and listening for docs, so there is no ready signal to wait for.
async function moveToWindow(docId: string, label: string, fromPanel?: string): Promise<void> {
  // A save finishing after the hand-over would update a doc that is no longer here.
  await saveSettled(docId);
  const handover = takeOut(docId, fromPanel);
  if (!handover) return;
  if (!(await handOver(null, label, handover))) return;
  try {
    await (await WebviewWindow.getByLabel(label))?.setFocus();
  } catch (err) {
    console.error('Could not bring the window forward:', err);
  }
}

/**
 * Takes in docs handed over by other windows, then tells them this window is ready, once
 * `alsoReady` (the file listeners) has settled too. Returns a function that stops listening.
 */
export function listenForAdoption(alsoReady: Promise<void> = Promise.resolve()): () => void {
  const label = getCurrentWindow().label;
  const stop = listenHere<AdoptDocEvent>(label, ADOPT_DOC, (event) => {
    // Counted as a hand-over, so a quit round waits until the doc is in (Ruling 235).
    trackHandoff(adopt(label, event).catch((err) => console.error('Could not take in the document:', err)));
  });
  void Promise.all([stop.ready, alsoReady])
    .then(() => emit(WINDOW_READY, { label } satisfies WindowReadyEvent))
    .catch((err) => console.error('Could not announce the window:', err));
  return stop.stop;
}

/** From a close request on, docs handed to this window go back to their window at once. */
export function refuseAdoptions(on: boolean): void {
  refusing = on;
}

/** Resolves once this window has taken in its first handed-over doc. */
export function whenAdopted(): Promise<void> {
  return firstAdoption;
}

/** Set while this window restores its session; once done, it holds its docs like an adopter. */
export function setRestoring(on: boolean): void {
  restoring = on;
  if (!on) hasRestored = true;
}

/** Labels of the open document windows; the Settings window is not one (Ruling 147). */
export async function docWindowLabels(): Promise<string[]> {
  const all = await getAllWebviewWindows();
  return all.map((win) => win.label).filter((label) => label !== SETTINGS_LABEL);
}

/**
 * Shows the doc Rust names in this window and answers the window that asked. The window is
 * not brought forward here: an open from outside Lintel must not take focus (Ruling 229).
 * Also passes on other windows' answers to this one's requests.
 */
export function listenForReveal(ws: Pick<Workspace, 'activateDoc'>): () => void {
  const label = getCurrentWindow().label;
  const reveals = listenHere<RevealDocEvent>(label, REVEAL_DOC, ({ path }) => void reveal(ws, path));
  const answers = listenHere<RevealAnswerEvent>(null, REVEAL_ANSWER, ({ path, shown }) =>
    revealAnswered(path, shown),
  );
  return () => {
    reveals.stop();
    answers.stop();
  };
}

// Synchronous from the snapshot to the removal, so no edit typed in between is lost.
function takeOut(docId: string, fromPanel?: string): MovingDoc | null {
  const doc = docs.get(docId);
  if (!doc) return null;
  // A doc moves with one view: the one dragged, else the one the user was in last.
  const panelId = fromPanel ?? lastFocusedPanel(docId);
  const cursor = panelId === null ? undefined : cursorOf(panelId);
  const event: MovingDoc = {
    doc: { ...doc },
    largeFileNotice: largeFileNotices.has(docId),
    cursor: cursor ? { ...cursor } : null,
    ignoredWords: ignoredWordsOf(docId),
  };
  removeDoc(docId, { keepClaim: true });
  void requireWorkspace().closeDoc(docId);
  return event;
}

// `win` is the new window to close on failure; null for a window that was open before, which
// has docs of its own.
// Resolves true once the other window has the doc, false when it refused it and the doc is back.
async function handOver(win: WebviewWindow | null, label: string, moving: MovingDoc): Promise<boolean> {
  const path = moving.doc.path;
  if (path !== null) movingPaths.add(path);
  const answers = (e: DocAdoptedEvent) => e.label === label && e.docId === moving.doc.id;
  let handoff: number | null = null;
  let taken: { promise: Promise<void>; stop: () => void } | null = null;
  let refused: { promise: Promise<void>; stop: () => void } | null = null;
  try {
    taken = await waitFor<DocAdoptedEvent>(
      DOC_ADOPTED,
      answers,
      win === null ? t('dialog.otherWindowDidNotTake') : undefined,
    );
    refused = await waitFor<DocAdoptedEvent>(DOC_REFUSED, answers, null);
    handoff = await transferPath(path, label);
    await emitTo(label, ADOPT_DOC, { ...moving, handoff } satisfies AdoptDocEvent);
    const wasRefused = await Promise.race([taken.promise.then(() => false), refused.promise.then(() => true)]);
    if (wasRefused) throw REFUSED;
    return true;
  } catch (err) {
    taken?.stop();
    // The new window may have taken the doc just now; then it stays there.
    if (handoff !== null && !(await keepHere(handoff))) return true;
    await win?.destroy().catch(() => {});
    await bringBack(moving);
    if (err === REFUSED) return false;
    throw err;
  } finally {
    refused?.stop();
    if (path !== null) movingPaths.delete(path);
  }
}

// A failed answer counts as kept: two copies of the doc are better than none.
async function keepHere(handoff: number): Promise<boolean> {
  try {
    return await cancelHandoff(handoff);
  } catch (err) {
    console.error('Could not cancel the hand-over:', err);
    return true;
  }
}

async function bringBack(moving: MovingDoc): Promise<void> {
  const path = moving.doc.path;
  let owner: string | null = null;
  if (path !== null) {
    try {
      owner = await claimPath(path);
    } catch (err) {
      console.error(`Could not claim ${path} again:`, err);
    }
  }
  place(owner === null ? moving : movedBack(moving));
}

// Another window has the file now, so the text comes back as an unsaved copy (Ruling 213).
function movedBack(moving: MovingDoc): MovingDoc {
  const { doc } = moving;
  return {
    ...moving,
    doc: { ...doc, path: null, name: { kind: 'movedBack', from: doc.name }, savedText: '' },
  };
}

async function adopt(label: string, event: AdoptDocEvent): Promise<void> {
  if (refusing) {
    await emit(DOC_REFUSED, { label, docId: event.doc.id } satisfies DocAdoptedEvent);
    return;
  }
  // Rust decides, so a doc the opener has taken back is never shown here as well.
  if (!(await completeHandoff(event.handoff))) return;
  const path = event.doc.path;
  if (path !== null) {
    // The doc must not be lost whatever the answer, so a failed claim only logs.
    try {
      const owner = await claimPath(path);
      if (owner !== null) console.error(`${path} is also open in window ${owner}`);
    } catch (err) {
      console.error(`Could not claim ${path}:`, err);
    }
  }
  place(event);
  hasAdopted = true;
  adopted();
  await emit(DOC_ADOPTED, { label, docId: event.doc.id } satisfies DocAdoptedEvent);
}

function place({ doc: state, largeFileNotice, cursor, ignoredWords }: MovingDoc): void {
  const doc = adoptDoc(state);
  if (largeFileNotice) largeFileNotices.add(doc.id);
  if (cursor !== null) setStartCursor(doc.id, cursor);
  for (const word of ignoredWords) ignoreWordInDoc(doc.id, word);
  requireWorkspace().openDoc(doc);
}

async function reveal(ws: Pick<Workspace, 'activateDoc'>, path: string): Promise<void> {
  // Mid-restore the answer is unknown: the claim stays and the hidden window stays hidden.
  if (restoring) return answer(path, true);
  const doc = findByPath(path);
  if (!doc) {
    // A doc on its way out, a file being opened or saved here, or a doc this new window is
    // about to take in, keeps its claim (Ruling 213).
    const arriving = getCurrentWindow().label.startsWith('w-') && !hasAdopted && !hasRestored;
    if (movingPaths.has(path) || opening.has(path) || arriving) return answer(path, true);
    // A stale claim: nothing here shows the file, so the window that asked opens it.
    try {
      await releasePath(path);
    } catch (err) {
      console.error(`Could not release ${path}:`, err);
    }
    return answer(path, false);
  }
  ws.activateDoc(doc.id);
  await answer(path, true);
}

async function answer(path: string, shown: boolean): Promise<void> {
  try {
    await emit(REVEAL_ANSWER, { path, shown } satisfies RevealAnswerEvent);
  } catch (err) {
    console.error('Could not answer a reveal:', err);
  }
}

// Logical pixels. Null when this window's frame cannot be read; the OS then places it.
async function cascadeFromThisWindow(): Promise<{
  x: number;
  y: number;
  width: number;
  height: number;
} | null> {
  try {
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    const inner = (await win.innerSize()).toLogical(scale);
    const outer = (await win.outerSize()).toLogical(scale);
    const at = (await win.outerPosition()).toLogical(scale);
    let x = at.x + CASCADE_PX;
    let y = at.y + CASCADE_PX;
    const monitor = await currentMonitor();
    if (monitor) {
      const area = monitor.workArea;
      const left = area.position.x / monitor.scaleFactor;
      const top = area.position.y / monitor.scaleFactor;
      // Past the edge of the screen, the cascade starts again from its corner.
      if (x + outer.width > left + area.size.width / monitor.scaleFactor) x = left;
      if (y + outer.height > top + area.size.height / monitor.scaleFactor) y = top;
    }
    return { x, y, width: inner.width, height: inner.height };
  } catch (err) {
    console.error('Could not read the window frame:', err);
    return null;
  }
}

/**
 * This window's size, in logical pixels, with the frame's top-left at `at`, moved in to fit
 * the work area of the screen under it (Ruling 42). x and y are in the drop point's units:
 * physical pixels off macOS, set once the window exists (Ruling 50).
 */
async function placeAt(
  at: DropPoint,
): Promise<{ x: number; y: number; width: number; height: number; physical: boolean }> {
  let inner: Size = DEFAULT_SIZE;
  let outer: Size = DEFAULT_SIZE;
  try {
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    inner = (await win.innerSize()).toLogical(scale);
    outer = (await win.outerSize()).toLogical(scale);
  } catch (err) {
    console.error('Could not read the window frame:', err);
  }
  const physical = !isMac();
  return { ...(await positionAt(at, outer)), width: inner.width, height: inner.height, physical };
}

async function positionAt(at: DropPoint, outer: Size): Promise<{ x: number; y: number }> {
  const mac = isMac();
  let monitors: Awaited<ReturnType<typeof availableMonitors>> = [];
  try {
    monitors = await availableMonitors();
  } catch (err) {
    console.error('Could not read the screens:', err);
  }
  for (const monitor of monitors) {
    // tao gives each macOS screen in its own pixels, points times its scale. Elsewhere the
    // window's logical size takes `scaleFactor` physical pixels per pixel on this screen.
    const unit = mac ? 1 : monitor.scaleFactor;
    const toDrop = mac ? 1 / monitor.scaleFactor : 1;
    const { position, size } = monitor;
    const left = position.x * toDrop;
    const top = position.y * toDrop;
    if (at.x < left || at.y < top || at.x >= left + size.width * toDrop || at.y >= top + size.height * toDrop) {
      continue;
    }
    const area = monitor.workArea;
    const areaLeft = area.position.x * toDrop;
    const areaTop = area.position.y * toDrop;
    const x = Math.max(areaLeft, Math.min(at.x, areaLeft + area.size.width * toDrop - outer.width * unit));
    const y = Math.max(areaTop, Math.min(at.y, areaTop + area.size.height * toDrop - outer.height * unit));
    return { x, y };
  }
  // No screen Lintel can read holds the point: the point as it is.
  return { x: at.x, y: at.y };
}

// A plain listen would also hear events sent to other windows; null hears every event.
function listenHere<T>(
  label: string | null,
  event: string,
  handler: (payload: T) => void,
): { ready: Promise<void>; stop: () => void } {
  let unlisten: UnlistenFn | null = null;
  let stopped = false;
  const options = label === null ? undefined : { target: { kind: 'WebviewWindow' as const, label } };
  const ready = listen<T>(event, ({ payload }) => handler(payload), options).then((fn) => {
    if (stopped) fn();
    else unlisten = fn;
  });
  ready.catch((err) => console.error(`Could not listen for ${event}:`, err));
  return {
    ready,
    stop: () => {
      stopped = true;
      unlisten?.();
    },
  };
}

// Listens before the step that causes the event, so a quick answer cannot be missed. A null
// message waits with no time limit. It fails with the bare message, as Rust's errors do, so a
// dialog shows no English "Error: " before it.
async function waitFor<T>(
  event: string,
  matches: (payload: T) => boolean,
  timeoutMessage: string | null = t('dialog.newWindowDidNotStart'),
): Promise<{ promise: Promise<void>; stop: () => void }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done: () => void = () => {};
  let fail: (reason: string) => void = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  const unlisten = await listen<T>(event, ({ payload }) => {
    if (matches(payload)) done();
  });
  const stop = () => {
    clearTimeout(timer);
    unlisten();
  };
  if (timeoutMessage !== null) timer = setTimeout(() => fail(timeoutMessage), STEP_TIMEOUT_MS);
  void promise.then(stop, stop);
  return { promise, stop };
}
