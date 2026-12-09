import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { load, type Store } from '@tauri-apps/plugin-store';
import { setStartTopLine, topLineOf } from '../docs/cursor.svelte';
import { docs, restoreDoc, type ViewMode } from '../docs/store.svelte';
import { docIdOfPanel } from '../editor/views';
import { closeFolder, folderGeneration, openFolder } from '../files/folder';
import { folderName } from '../files/tree.svelte';
import type { PathKind } from '../files/types';
import { classifyPaths, pathsExist } from '../ipc';
import {
  restoreSidebarMode,
  restoreSidebarWidth,
  sidebar,
  type SidebarMode,
  type SidebarState,
} from '../layout/sidebar.svelte';
import type { Workspace } from '../layout/workspace';
import { SETTINGS_LABEL } from '../../settings/settingsWindow';
import { largeFileNotices, requireWorkspace } from './open';
import { createAppWindow, docWindowLabels, setRestoring } from './windows';
import { plural, t } from '../i18n/index.svelte';

/**
 * Persisted in session.json. The store holds key "version" (= 1) and one key per window,
 * "window:<label>", whose value is a WindowSession. Each window writes only its own key.
 */
export interface SessionState {
  version: 1;
  windows: Record<string, WindowSession>;
}

export interface WindowSession {
  label: string;
  layout: unknown; // dockview toJSON() output, stored as-is
  tabs: Record<string, PersistedTab>; // keyed by panel id (a doc's first view: its DocState.id)
  // Up to v0.3.0 these were outlineVisible, outlineCollapsed and outlineWidth; readSession still reads them.
  sidebarVisible: boolean;
  sidebarFolded: boolean; // missing in a v0.1.0 session = false
  sidebarWidth: number; // px, integer 160-480; missing or out of range = 210
  sidebarMode: SidebarMode; // missing or unknown = 'outline'
  folder: string | null; // the open folder; missing in an older session = null
}

/** What restoreWindow brought back. `missingFolder` is the saved folder when it was gone. */
export interface RestoreResult {
  restored: number;
  missing: string[];
  missingFolder?: string;
}

export interface PersistedTab {
  path: string; // untitled docs are not persisted
  pinned: boolean;
  mode: ViewMode;
  topLine: number; // first visible source line, 1-based
  docId?: string; // the DocState.id, on every view whose panel id is not the doc id
}

const FILE = 'session.json';
const VERSION = 1;
const KEY_PREFIX = 'window:';
const MAIN = 'main';
const SAVE_DELAY_MS = 1000;
const MODES: readonly ViewMode[] = ['edit', 'split', 'read'];

/** This window's session as it stands: one tab per view, each with its own line. Untitled docs are left out. */
export function toWindowSession(
  ws: Pick<Workspace, 'toJSON' | 'panelIdsInOrder'>,
  side: SidebarState,
  label: string = getCurrentWindow().label,
): WindowSession {
  const tabs: Record<string, PersistedTab> = {};
  for (const panelId of ws.panelIdsInOrder()) {
    const doc = docs.get(docIdOfPanel(panelId));
    if (!doc || doc.path === null) continue;
    const tab: PersistedTab = { path: doc.path, pinned: doc.pinned, mode: doc.mode, topLine: topLineOf(panelId) };
    if (panelId !== doc.id) tab.docId = doc.id;
    tabs[panelId] = tab;
  }
  return {
    label,
    layout: ws.toJSON(),
    tabs,
    sidebarVisible: side.visible,
    sidebarFolded: side.folded,
    sidebarWidth: side.width,
    sidebarMode: side.mode,
    folder: side.folder,
  };
}

/** "1 file from last session was not found", for the status bar (Ruling 212). */
export function missingNotice(count: number): string {
  return plural('notice.missingFromSession', count);
}

/** "The folder notes from last session was not found.", for the status bar. */
export function missingFolderNotice(path: string): string {
  return t('notice.folderMissing', { name: folderName(path) });
}

let pending: ReturnType<typeof setTimeout> | undefined;
let pendingLabel: string | null = null;
// Until a window's restore is done, its stored key is the truth and saves skip. After a
// failed restore the key stays until the user changes something (Ruling 222).
const restoreState = new Map<string, 'done' | 'failed'>();
// A forgotten window is closing; a late save must not bring its key back.
const forgotten = new Set<string>();

/** Saves this window's session once nothing has changed for 1 s (Ruling 209). */
export function scheduleWindowSave(label: string): void {
  if (forgotten.has(label)) return;
  if (restoreState.get(label) === 'failed') restoreState.set(label, 'done');
  cancelPendingSave();
  pendingLabel = label;
  pending = setTimeout(() => {
    pending = undefined;
    saveWindowSession(label).catch((err) => console.error('Could not save the session:', err));
  }, SAVE_DELAY_MS);
}

/**
 * Writes only the key `window:<label>`, at once; any pending save is folded in. A window
 * other than main with no saved tabs and no folder is removed instead, so it does not come back empty.
 */
export function saveWindowSession(label: string): Promise<void> {
  cancelPendingSave();
  return oneAtATime(async () => {
    if (restoreState.get(label) !== 'done' || forgotten.has(label)) return;
    const session = toWindowSession(requireWorkspace(), sidebar, label);
    const store = await sessionStore();
    // A session of another version was ignored at launch; the first save starts over (Ruling 210).
    if ((await store.get('version')) !== VERSION) {
      await store.clear();
      await store.set('version', VERSION);
    }
    const empty = Object.keys(session.tabs).length === 0 && session.folder === null;
    if (label !== MAIN && empty) await store.delete(KEY_PREFIX + label);
    else await store.set(KEY_PREFIX + label, session);
    await store.save();
  });
}

/** Deletes the key `window:<label>` now. */
export function forgetWindowSession(label: string): Promise<void> {
  if (pendingLabel === label) cancelPendingSave();
  forgotten.add(label);
  return oneAtATime(async () => {
    const store = await sessionStore();
    await store.delete(KEY_PREFIX + label);
    await store.save();
  });
}

/** Sent by a window closing while others stay open; they forget its key 2 s on. */
export const FORGET_WINDOW = 'lintel://forget-window';
const FORGET_DELAY_MS = 2000;

export interface ForgetWindowEvent {
  label: string;
}

/**
 * Asks the other windows to forget `label`'s key in 2 s. A window that closes or quits
 * meanwhile takes its timer with it, so closing every window at once keeps the session,
 * as a quit does (Ruling 220).
 */
export async function forgetWindowSessionLater(label: string): Promise<void> {
  await emit(FORGET_WINDOW, { label } satisfies ForgetWindowEvent);
}

/** Forgets the keys of windows closed while this one stays open. Returns the stop. */
export function listenForForgets(label: string): () => void {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const stop = listen<ForgetWindowEvent>(FORGET_WINDOW, ({ payload }) => {
    if (payload.label === label) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      forgetWindowSession(payload.label).catch((err) => console.error('Could not forget a window:', err));
    }, FORGET_DELAY_MS);
    timers.add(timer);
  });
  stop.catch((err) => console.error('Could not listen for closed windows:', err));
  return () => {
    for (const timer of timers) clearTimeout(timer);
    void stop.then((unlisten) => unlisten()).catch(() => {});
  };
}

let shown: () => void = () => {};
const shownGate = new Promise<void>((resolve) => (shown = resolve));

/**
 * Resolves once the restore is done, for main and for a window that had a session; a new
 * window waits for its doc instead (Ruling 205).
 */
export function whenRestored(): Promise<void> {
  return shownGate;
}

/**
 * Reopens this window's tabs from the last session under their old ids, then lays them
 * out as saved (Ruling 204). Files that are gone are returned in `missing`.
 */
export async function restoreWindow(label: string): Promise<RestoreResult> {
  // Before any await: a folder opened from outside from here on wins (Ruling 82).
  const folderMark = markFolder();
  let found = false;
  let outcome: 'done' | 'failed' = 'failed';
  try {
    const session = await readSession(label);
    if (!session) {
      outcome = 'done';
      return { restored: 0, missing: [] };
    }
    found = true;
    setRestoring(true);
    try {
      const result = await rebuild(session, folderMark);
      outcome = 'done';
      return result;
    } finally {
      setRestoring(false);
    }
  } finally {
    // A user change may have come first; it already opened saving.
    if (restoreState.get(label) !== 'done') restoreState.set(label, outcome);
    if (found || label === MAIN) shown();
  }
}

/** Opens every other window of the last session; each then restores itself. Main only. */
export async function restoreAllWindows(): Promise<void> {
  const store = await sessionStore();
  if ((await store.get('version')) !== VERSION) return;
  const open = new Set(await docWindowLabels());
  const labels = (await store.keys())
    .filter((key) => key.startsWith(KEY_PREFIX))
    .map((key) => key.slice(KEY_PREFIX.length))
    // Only w-* windows get the document capability; Settings is never one (Ruling 147).
    .filter((label) => label.startsWith('w-') && label !== SETTINGS_LABEL && !open.has(label));
  for (const label of labels) {
    try {
      await createAppWindow(label);
    } catch (err) {
      console.error(`Could not reopen window ${label}:`, err);
    }
  }
}

async function rebuild(session: WindowSession, folderMark: FolderMark): Promise<RestoreResult> {
  const ws = requireWorkspace();
  const saved = savedDocs(session.tabs);
  // Checked first, so a gone file is counted, not shown as an error dialog.
  const found = await pathsExist(saved.map(({ tab }) => tab.path));
  const missing: string[] = [];
  let restored = 0;
  for (const [i, { id, tab, views }] of saved.entries()) {
    if (!found[i]) {
      missing.push(tab.path);
      continue;
    }
    try {
      const opened = await restoreDoc({ id, path: tab.path, mode: tab.mode, pinned: tab.pinned });
      // Null: another window shows the file, or this one does already.
      if (!opened) continue;
      if (opened.large) largeFileNotices.add(id);
      for (const [panelId, topLine] of views) setStartTopLine(panelId, topLine);
      restored++;
    } catch (err) {
      console.error(`Could not reopen ${tab.path}:`, err);
      missing.push(tab.path);
    }
  }
  sidebar.width = session.sidebarWidth;
  // A folder opened meanwhile keeps the view its opener gave it.
  if (!folderChangedSince(folderMark)) {
    sidebar.visible = session.sidebarVisible;
    sidebar.folded = session.sidebarFolded;
    sidebar.mode = session.sidebarMode;
  }
  const missingFolder = await restoreFolder(session.folder, folderMark);
  try {
    ws.fromJSON(session.layout);
  } catch (err) {
    console.error('Could not restore the tab layout:', err);
  }
  return { restored, missing, missingFolder };
}

interface FolderMark {
  folder: string | null;
  generation: number;
}

function markFolder(): FolderMark {
  return { folder: sidebar.folder, generation: folderGeneration() };
}

// The generation also catches an open still checking its path, which has not set the folder yet.
function folderChangedSince(mark: FolderMark): boolean {
  return sidebar.folder !== mark.folder || folderGeneration() !== mark.generation;
}

/**
 * Opens the saved folder as it was saved, with no normalize_path: that can block on a dead
 * mount (Ruling 57). A folder now missing, or now a file, is dropped and returned. A folder
 * opened or closed since the restore began wins (Rulings 64, 82).
 */
async function restoreFolder(folder: string | null, mark: FolderMark): Promise<string | undefined> {
  if (folderChangedSince(mark)) return undefined;
  const kind = folder === null ? null : await folderKind(folder);
  if (folderChangedSince(mark)) return undefined;
  if (folder === null || kind === 'missing' || kind === 'file') {
    if (sidebar.folder !== null) closeFolder();
    return folder ?? undefined;
  }
  await openFolder(folder, { keepView: true });
  return undefined;
}

// A failed check is kept like one that ran out of time: listing the folder reports the problem.
async function folderKind(folder: string): Promise<PathKind> {
  try {
    const [kind] = await classifyPaths([folder]);
    return kind ?? 'unknown';
  } catch (err) {
    console.error('Could not check the saved folder:', err);
    return 'unknown';
  }
}

interface SavedDoc {
  id: string;
  tab: PersistedTab; // its first view's tab, or its first saved one
  views: [panelId: string, topLine: number][];
}

/**
 * The saved tabs grouped by doc, so each file is read, and counted when gone, once. A `~` key
 * whose `docId` names its doc is a later view of that doc; any other `~` key (hand-edited) gets
 * a new doc id, as a doc id never holds a `~`.
 */
function savedDocs(tabs: Record<string, PersistedTab>): SavedDoc[] {
  const byId = new Map<string, SavedDoc>();
  for (const [key, tab] of Object.entries(tabs)) {
    const panelId = !key.includes('~') || docIdOfPanel(key) === tab.docId ? key : crypto.randomUUID();
    const id = docIdOfPanel(panelId);
    const doc = byId.get(id) ?? { id, tab, views: [] };
    doc.views.push([panelId, tab.topLine]);
    if (panelId === id) doc.tab = tab;
    byId.set(id, doc);
  }
  return [...byId.values()];
}

async function readSession(label: string): Promise<WindowSession | null> {
  const store = await sessionStore();
  if ((await store.get('version')) !== VERSION) return null;
  const value = await store.get<unknown>(KEY_PREFIX + label);
  if (!isRecord(value) || !isRecord(value.tabs)) return null;
  const tabs: Record<string, PersistedTab> = {};
  for (const [id, tab] of Object.entries(value.tabs)) {
    if (isTab(tab)) tabs[id] = tab;
  }
  return {
    label,
    layout: value.layout,
    tabs,
    sidebarVisible: typeof value.sidebarVisible === 'boolean' ? value.sidebarVisible : value.outlineVisible !== false,
    sidebarFolded: typeof value.sidebarFolded === 'boolean' ? value.sidebarFolded : value.outlineCollapsed === true,
    sidebarWidth: savedWidth(value.sidebarWidth, value.outlineWidth),
    sidebarMode: restoreSidebarMode(value.sidebarMode),
    folder: typeof value.folder === 'string' && value.folder !== '' ? value.folder : null,
  };
}

// A bad new width falls back to a good old one, not straight to 210.
function savedWidth(sidebarWidth: unknown, outlineWidth: unknown): number {
  const width = restoreSidebarWidth(sidebarWidth);
  return width === sidebarWidth ? width : restoreSidebarWidth(outlineWidth);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTab(value: unknown): value is PersistedTab {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    typeof value.pinned === 'boolean' &&
    MODES.includes(value.mode as ViewMode) &&
    typeof value.topLine === 'number' &&
    Number.isFinite(value.topLine)
  );
}

function cancelPendingSave(): void {
  clearTimeout(pending);
  pending = undefined;
  pendingLabel = null;
}

let queue: Promise<unknown> = Promise.resolve();

// A save still writing when the window is forgotten would put the key back.
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

let opened: Promise<Store> | null = null;

// One store instance per file is shared by every window, so it is never closed.
function sessionStore(): Promise<Store> {
  opened ??= load(FILE, { autoSave: false }).catch((err) => {
    opened = null;
    throw err;
  });
  return opened;
}
