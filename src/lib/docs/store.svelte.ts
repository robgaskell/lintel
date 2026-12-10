import { SvelteMap } from 'svelte/reactivity';
import type { Text } from '@codemirror/state';
import { message, save } from '@tauri-apps/plugin-dialog';
import {
  claimPath,
  normalizePath,
  readTextFile,
  releasePath,
  unwatchPath,
  watchPath,
  writeTextFile,
} from '../ipc';
import { recordRecent } from '../os/recent';
import { detectLineEnding, toBuffer, toDisk, type LineEnding } from './text';
import { t } from '../i18n/index.svelte';
import { isUiError, rejectionText } from '../i18n/uiError';

export type ViewMode = 'edit' | 'split' | 'read';

/**
 * What a tab is called. Names Lintel makes up are kept as a kind and number, and turned into
 * words when read, so they follow a language change (Ruling 45).
 */
export type DocName =
  | { kind: 'file'; file: string }
  | { kind: 'untitled'; n: number }
  | { kind: 'movedBack'; from: DocName };

/** One open document, keyed by id in `docs`. */
export interface DocState {
  id: string;
  path: string | null;
  name: DocName;
  /** `name` in the UI language. */
  readonly title: string;
  text: string;
  savedText: string;
  lineEnding: LineEnding;
  diskHash: string;
  pinned: boolean;
  mode: ViewMode;
  external: 'none' | 'updated' | 'conflict' | 'deleted';
  diskText: string | null;
  lintConfigPath: string | null;
}

// $state does not track Map.set/delete, so the map itself is a SvelteMap.
export const docs: Map<string, DocState> = $state(new SvelteMap());

export const untitledCounter = $state({ n: 0 });

export function createDoc(init: {
  path: string | null;
  raw: string;
  hash: string;
  mode: ViewMode;
}): DocState {
  return insertDoc(crypto.randomUUID(), init);
}

/** Spec: above 2 MB a tab opens in Edit only, with a notice (1 MB = 1,000,000 bytes, Ruling 78). */
export const LARGE_FILE_BYTES = 2_000_000;

/** `raw` is the file's text before newline changes, so its UTF-8 length is the file size. */
export function isLargeFile(raw: string): boolean {
  return new TextEncoder().encode(raw).length > LARGE_FILE_BYTES;
}

/**
 * Opens a file from the last session under its old id, so the saved layout's views of it find
 * it (Ruling 204); Workspace.fromJSON gives a tab to a doc the layout leaves out. No dialogs and
 * no Open Recent entry; a large file opens in Edit (Ruling 222). Null when another window, or
 * this one, has the file already; rejects when it cannot be read.
 */
export async function restoreDoc(init: {
  id: string;
  path: string;
  mode: ViewMode;
  pinned: boolean;
}): Promise<{ doc: DocState; large: boolean } | null> {
  const { id, path, mode, pinned } = init;
  // Opened here already, by an outside open that did not wait for the restore (Ruling 242).
  if (findByPath(path)) return null;
  opening.add(path);
  try {
    if ((await claimPath(path)) !== null) return null;
    let read;
    try {
      read = await readTextFile(path);
    } catch (err) {
      void release(path);
      throw err;
    }
    const large = isLargeFile(read.text);
    const doc = insertDoc(id, { path, raw: read.text, hash: read.hash, mode: large ? 'edit' : mode });
    doc.pinned = pinned;
    return { doc, large };
  } finally {
    opening.delete(path);
  }
}

function insertDoc(
  id: string,
  init: { path: string | null; raw: string; hash: string; mode: ViewMode },
): DocState {
  const text = toBuffer(init.raw);
  const doc = newDoc({
    id,
    path: init.path,
    name: init.path === null ? { kind: 'untitled', n: ++untitledCounter.n } : { kind: 'file', file: baseName(init.path) },
    text,
    savedText: text,
    lineEnding: detectLineEnding(init.raw),
    diskHash: init.hash,
    pinned: false,
    mode: init.mode,
    external: 'none',
    diskText: null,
    lintConfigPath: null,
  });
  return place(doc);
}

/** Inserts a doc handed over from another window as it is, unsaved edits included (Ruling 186). */
export function adoptDoc(state: DocState): DocState {
  const doc = newDoc({ ...state });
  arrivals.set(doc.id, arrivalOf(doc.id) + 1);
  return place(doc);
}

/**
 * After an edit the doc holds the editor's Text, and `doc.text` builds the string only when
 * read, once per edit: a copy on every key press costs milliseconds in a large file.
 */
class LiveText {
  source = $state.raw<string | Text>('');
  #built: { from: Text; text: string } | null = null;

  constructor(text: string) {
    this.source = text;
  }

  read(): string {
    const source = this.source;
    if (typeof source === 'string') return source;
    if (this.#built?.from !== source) this.#built = { from: source, text: source.toString() };
    return this.#built.text;
  }
}

const liveTexts = new WeakMap<object, LiveText>();

function newDoc(fields: Omit<DocState, 'title'>): DocState {
  const live = new LiveText(fields.text);
  const naming = new LiveName(fields.name);
  // Svelte's proxy calls an accessor rather than tracking the field itself.
  const doc = $state<DocState>({
    ...fields,
    get text() {
      return live.read();
    },
    set text(text: string) {
      live.source = text;
    },
    get name() {
      return naming.name;
    },
    set name(name: DocName) {
      naming.name = name;
    },
    get title() {
      return nameText(naming.name);
    },
  });
  liveTexts.set(doc, live);
  return doc;
}

class LiveName {
  name: DocName;

  constructor(name: DocName) {
    this.name = $state.raw(name);
  }
}

function nameText(name: DocName): string {
  switch (name.kind) {
    case 'file':
      return name.file;
    // A string, so the number is never grouped (Ruling 34).
    case 'untitled':
      return t('doc.untitled', { n: String(name.n) });
    case 'movedBack':
      return t('doc.movedBack', { title: nameText(name.from) });
  }
}

/** Gives the doc the editor's text after an edit, without copying it. */
export function setEditorText(doc: DocState, text: Text): void {
  // Every doc is made by newDoc.
  liveTexts.get(doc)!.source = text;
}

/**
 * The text without a copy: the editor's Text after an edit, else a string. Tracked as
 * `doc.text` is, and a new value by `===` after every edit, so an effect can wait to read it.
 */
export function textSource(doc: Pick<DocState, 'text'>): string | Text {
  return liveTexts.get(doc)?.source ?? doc.text;
}

/**
 * Every way a doc arrives in this window ends here: open, restore, hand-over, and a doc that
 * comes back from a failed one. Its file is watched from the hash it carries (Ruling 257).
 */
function place(doc: DocState): DocState {
  docs.set(doc.id, doc);
  if (doc.path !== null) void watch(doc.path, doc.diskHash);
  hooks?.placed(doc);
  return doc;
}

/** Lets another module follow each doc through this window, as the lint config does (Ruling 284). */
export interface DocHooks {
  /** Opened, restored, handed over, or back from a failed hand-over. */
  placed(doc: DocState): void;
  removed(id: string): void;
  /** After a save wrote the doc, or the doc moved (followPath); `oldPath` is its path before. */
  saved(doc: DocState, oldPath: string | null): void;
}

let hooks: DocHooks | null = null;

export function setDocHooks(next: DocHooks | null): void {
  hooks = next;
}

const moveListeners = new Set<(doc: DocState) => void>();

/** Hears each doc that moved to a new path, by Save As or a rename (Ruling 111). Returns the stop. */
export function onDocMoved(listener: (doc: DocState) => void): () => void {
  moveListeners.add(listener);
  return () => moveListeners.delete(listener);
}

/**
 * Moves the doc to `newPath`. Its edits stay unsaved. Claiming, watching and recent files
 * are the caller's: Save As does them here; a rename did them in Rust (spec item 10).
 */
export function followPath(doc: DocState, oldPath: string | null, newPath: string): void {
  doc.path = newPath;
  doc.name = { kind: 'file', file: baseName(newPath) };
  hooks?.saved(doc, oldPath);
  for (const listener of moveListeners) listener(doc);
}

// A doc keeps its id across windows, so a doc back from a failed hand-over needs this.
const arrivals = new Map<string, number>();

/**
 * The doc's id plus how many times it has arrived in this window, so a doc that left and
 * came back is not taken for one already asked about (Ruling 235).
 */
export function arrivalKey(id: string): string {
  return `${id}#${arrivalOf(id)}`;
}

function arrivalOf(id: string): number {
  return arrivals.get(id) ?? 0;
}

/**
 * Every way a doc leaves this window ends here, so its path is released for other windows
 * (Ruling 185). It does not prompt. `keepClaim` is for a hand-over, which moves the claim.
 */
export function removeDoc(id: string, { keepClaim = false } = {}): void {
  const path = docs.get(id)?.path ?? null;
  docs.delete(id);
  hooks?.removed(id);
  if (path === null) return;
  // A hand-over unwatches too; Rust keeps the watch once the new window has taken it.
  void unwatch(path);
  if (!keepClaim) void release(path);
}

/**
 * Paths this window has claimed for a doc that does not have them yet, while a file opens
 * or a Save As runs. Their claims are right though no tab shows them (Ruling 213).
 */
export const opening = new Set<string>();

const handoffs = new Set<Promise<unknown>>();

/** Counts a hand-over of a doc to another window until it settles. */
export function trackHandoff(handoff: Promise<unknown>): void {
  handoffs.add(handoff);
  const forget = () => handoffs.delete(handoff);
  handoff.then(forget, forget);
}

/**
 * Resolves once every hand-over running now has settled. A doc that comes back is then
 * in `docs`, so closing or quitting asks about it (Ruling 213).
 */
export async function handoffsSettled(): Promise<void> {
  await Promise.allSettled([...handoffs]);
}

let showTab: (id: string) => void = () => {};

/** How Save As brings forward the tab that already has the chosen file. */
export function setTabShower(show: (id: string) => void): void {
  showTab = show;
}

/** A doc whose file was deleted is unsaved too: its tab holds the only copy (Ruling 357). */
export function isDirty(doc: DocState): boolean {
  return hasUnsavedEdits(doc) || doc.external === 'deleted';
}

export function hasUnsavedEdits(doc: Pick<DocState, 'text' | 'savedText'>): boolean {
  // Most edits change the length, so the text is seldom copied for this.
  return textSource(doc).length !== doc.savedText.length || doc.text !== doc.savedText;
}

/**
 * Resolves to false when the user cancels: the Save As dialog, or Replace over a newer
 * version on disk. Rejects for an unknown id. A second call while a save is running gets
 * the first call's promise.
 */
export function saveDoc(id: string): Promise<boolean> {
  return onceAtATime(id, async () => runSave(getDoc(id)));
}

/** As saveDoc, but always asks for a path. */
export function saveDocAs(id: string): Promise<boolean> {
  return onceAtATime(id, async () => runSaveAs(getDoc(id)));
}

/**
 * Asks Save / Don't Save / Cancel when the doc is dirty, then removes it from `docs`.
 * False means the doc stays open: Cancel, a cancelled Save As, or a failed save.
 */
export async function closeDocWithPrompt(id: string): Promise<boolean> {
  if (!(await mayClose(getDoc(id)))) return false;
  removeDoc(id);
  return true;
}

/**
 * Prompts for each dirty doc in `ids`, in order, without closing any of them.
 * False at the first Cancel. `beforeAsk` lets the caller show the doc being asked about.
 */
export async function confirmCloseAll(
  ids: string[],
  beforeAsk?: (id: string) => void,
): Promise<boolean> {
  for (const id of ids) {
    const doc = docs.get(id);
    if (!doc || !isDirty(doc)) continue;
    beforeAsk?.(id);
    if (!(await mayClose(doc))) return false;
  }
  return true;
}

/** Resolves once no save of `id` is running, including one started while waiting. */
export async function saveSettled(id: string): Promise<void> {
  for (let running = inFlight.get(id); running; running = inFlight.get(id)) {
    await running.catch(() => {});
  }
}

/** Resolves once every save running now has finished, whatever its outcome. */
export async function savesSettled(): Promise<void> {
  await Promise.allSettled([...inFlight.values()]);
}

export function findByPath(path: string): DocState | undefined {
  for (const doc of docs.values()) {
    if (doc.path === path) return doc;
  }
  return undefined;
}

const inFlight = new Map<string, Promise<boolean>>();

// A double Cmd+S must not start two writes of the same doc (Ruling 11).
function onceAtATime(id: string, run: () => Promise<boolean>): Promise<boolean> {
  const running = inFlight.get(id);
  if (running) return running;
  const promise = run().finally(() => inFlight.delete(id));
  inFlight.set(id, promise);
  return promise;
}

function getDoc(id: string): DocState {
  const doc = docs.get(id);
  if (!doc) throw new Error(`No open document has id ${id}`);
  return doc;
}

async function runSave(doc: DocState): Promise<boolean> {
  // Untitled docs always ask for a path, even when empty (Ruling 14).
  if (doc.path === null) return runSaveAs(doc);
  // A clean save must not touch the file, so its bytes stay identical.
  if (!isDirty(doc)) return true;
  let path = doc.path;
  // After each dialog the path is read again: a rename may have moved the doc meanwhile.
  if (doc.external === 'conflict') {
    if (!(await mayReplace(doc))) return false;
    path = await writeFollowingMove(doc, doc.path ?? path, null);
  } else {
    try {
      path = await writeFollowingMove(doc, path, doc.diskHash);
    } catch (err) {
      if (!isUiError(err) || err.code !== CHANGED_ON_DISK) throw err;
      if (!(await mayReplace(doc))) return false;
      path = await writeFollowingMove(doc, doc.path ?? path, null);
    }
  }
  hooks?.saved(doc, path);
  return true;
}

/** The code of files.rs's moved_while_saving: the save waited on a rename that moved its file. */
export const MOVED_WHILE_SAVING = 'files.movedWhileSaving';

// Rust refuses before its PathsMoved reaches this window, so wait for it, but not for ever.
const MOVE_WAIT_MS = 5000;

/** Writes `path`, or once more where a rename took it (Ruling 112). Returns the path written. */
async function writeFollowingMove(doc: DocState, path: string, expectedHash: string | null): Promise<string> {
  try {
    await writeTo(doc, path, expectedHash);
    return path;
  } catch (err) {
    if (!isUiError(err) || err.code !== MOVED_WHILE_SAVING) throw err;
    const moved = await pathAfterMove(doc, path);
    if (moved === null) throw err;
    await writeTo(doc, moved, expectedHash);
    return moved;
  }
}

function pathAfterMove(doc: DocState, path: string): Promise<string | null> {
  if (doc.path !== path) return Promise.resolve(doc.path);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve(doc.path === path ? null : doc.path);
    };
    const timer = setTimeout(done, MOVE_WAIT_MS);
    const stop = onDocMoved((moved) => {
      if (moved === doc) done();
    });
  });
}

/** The code of files.rs's changed_on_disk: another program changed the file since Lintel read it. */
export const CHANGED_ON_DISK = 'files.changedOnDisk';

// Cancel keeps both versions: the user's text stays unsaved and the file stays as it is.
async function mayReplace(doc: DocState): Promise<boolean> {
  const replace = t('dialog.replace');
  const answer = await message(t('dialog.replaceNewer', { title: doc.title }), {
    title: 'Lintel',
    kind: 'warning',
    buttons: { ok: replace, cancel: t('dialog.cancel') },
  });
  return answer === replace;
}

async function runSaveAs(doc: DocState): Promise<boolean> {
  const path = await save({
    defaultPath: doc.path ?? `${doc.title}.md`,
    filters: [{ name: t('dialog.filterMarkdown'), extensions: ['md', 'markdown'] }],
  });
  if (path === null) return false;
  const oldPath = doc.path;
  // A file that does not exist yet keeps the spelling chosen until it is written.
  const chosen = await normalizedOrAsGiven(path);
  // A file is never open in two places (spec), so Save As must not write over it.
  const otherTab = findByPath(chosen);
  if (otherTab && otherTab !== doc) {
    showTab(otherTab.id);
    await message(t('dialog.openInAnotherTab', { name: baseName(chosen) }), { title: 'Lintel', kind: 'error' });
    return false;
  }
  let newPath: string;
  let movedFrom: string | null;
  opening.add(chosen);
  try {
    if (chosen !== oldPath && (await claimPath(chosen)) !== null) {
      await refuseOpenElsewhere(chosen);
      return false;
    }
    try {
      // The save dialog has already asked before replacing an existing file.
      await writeTo(doc, path, null);
    } catch (err) {
      if (chosen !== oldPath) void release(chosen);
      throw err;
    }
    // Inside the try, so `opening` or the doc always holds the new path.
    newPath = await normalizedOrAsGiven(path);
    // A rename during the awaits above moved the doc, and Rust its claim and watch, from here.
    movedFrom = doc.path;
    followPath(doc, movedFrom, newPath);
  } finally {
    opening.delete(chosen);
  }
  if (newPath !== chosen) {
    void claimPath(newPath).catch((err) => console.error('Could not claim the saved file:', err));
    void release(chosen);
  }
  if (newPath !== movedFrom) void watch(newPath, doc.diskHash);
  if (movedFrom !== null && movedFrom !== newPath) {
    void unwatch(movedFrom);
    void release(movedFrom);
  }
  // Every Save As route passes here (Ruling 49). Not awaited: a slow store must not delay a save.
  void recordRecent(newPath);
  return true;
}

async function refuseOpenElsewhere(path: string): Promise<void> {
  await message(t('dialog.openInAnotherWindow', { name: baseName(path) }), { title: 'Lintel', kind: 'error' });
}

/** `expectedHash` null writes whatever is on disk now. */
async function writeTo(doc: DocState, path: string, expectedHash: string | null): Promise<void> {
  // Snapshot first: edits typed while the write is in flight stay unsaved.
  const text = doc.text;
  const hash = await writeTextFile(path, toDisk(text, doc.lineEnding), expectedHash);
  doc.savedText = text;
  doc.diskHash = hash;
  doc.external = 'none';
  doc.diskText = null;
}

async function mayClose(doc: DocState): Promise<boolean> {
  if (!isDirty(doc)) return true;
  const question = t(hasUnsavedEdits(doc) ? 'dialog.saveChanges' : 'dialog.saveDeleted', { title: doc.title });
  const [saveLabel, dontSaveLabel] = [t('dialog.save'), t('dialog.dontSave')];
  const answer = await message(question, {
    title: 'Lintel',
    kind: 'warning',
    buttons: { yes: saveLabel, no: dontSaveLabel, cancel: t('dialog.cancel') },
  });
  // The dialog returns the clicked label; anything unexpected (Esc, a dismissed sheet) is Cancel.
  if (answer === dontSaveLabel) return true;
  if (answer !== saveLabel) return false;
  try {
    if (!(await saveDoc(doc.id))) return false;
  } catch (err) {
    await message(rejectionText(err), { title: 'Lintel', kind: 'error' });
    return false;
  }
  // A save already running when Save was chosen wrote an older snapshot (Ruling 42).
  return !isDirty(doc);
}

// The file is already written, so failing here would lose track of it; the chosen
// spelling only weakens duplicate detection in openPaths.
export async function normalizedOrAsGiven(path: string): Promise<string> {
  try {
    return await normalizePath(path);
  } catch {
    return path;
  }
}

// A failed release only leaves the file claimed by this window until it closes.
async function release(path: string): Promise<void> {
  // Another tab of this window may still show the file.
  if (findByPath(path)) return;
  try {
    await releasePath(path);
  } catch (err) {
    console.error(`Could not release ${path}:`, err);
  }
}

let reportWatchFailure: (err: unknown) => void = (err) => console.error(err);

/** How a failed watch is reported; the window then says live reload is off (Ruling 265). */
export function setWatchFailureReporter(report: (err: unknown) => void): void {
  reportWatchFailure = report;
}

/** Reports a watch that failed, as the window's own doc watches do. */
export function watchFailed(err: unknown): void {
  reportWatchFailure(err);
}

// Unwatched, the file only stops reloading; nothing is lost.
async function watch(path: string, hash: string): Promise<void> {
  try {
    await watchPath(path, hash);
  } catch (err) {
    watchFailed(err);
  }
}

async function unwatch(path: string): Promise<void> {
  if (findByPath(path)) return;
  try {
    await unwatchPath(path);
  } catch (err) {
    console.error(`Could not stop watching ${path}:`, err);
  }
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
