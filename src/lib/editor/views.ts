import { EditorView } from '@codemirror/view';
import { SvelteMap } from 'svelte/reactivity';
import {
  fontCompartment,
  fontTheme,
  lockCompartment,
  lockExtension,
  phrasesCompartment,
  phrasesExtension,
  setNewEditorsLocked,
} from './setup';
import { onSettingsChanged, settings, type Settings } from '../settings/settings.svelte';

/** The panel id of a doc's `n`th view: the doc id for the first, so v0.1.0 sessions restore. */
export function viewPanelId(docId: string, n: number): string {
  return n === 1 ? docId : `${docId}~${n}`;
}

/**
 * The panel id for a new view of `docId`: the smallest `~n` from 2 that `open` lacks. The doc
 * id itself is never reused, though its first view may have closed.
 */
export function nextViewPanelId(docId: string, open: string[]): string {
  let n = 2;
  while (open.includes(viewPanelId(docId, n))) n++;
  return viewPanelId(docId, n);
}

// Doc ids never hold a `~`: new ones are UUIDs, and session restore replaces a saved id that does.
export function docIdOfPanel(panelId: string): string {
  const cut = panelId.indexOf('~');
  return cut === -1 ? panelId : panelId.slice(0, cut);
}

/** The `n` that `viewPanelId` was given: 1 for the first view. */
export function viewNumberOfPanel(panelId: string): number {
  const cut = panelId.indexOf('~');
  return cut === -1 ? 1 : Number(panelId.slice(cut + 1));
}

// Each doc pane open in this window. Reactive, so view places follow views opening and closing.
const openPanes = new SvelteMap<string, symbol>();

/** Records that the pane of `panelId` is open; the returned function forgets it. */
export function registerPane(panelId: string): () => void {
  const token = Symbol(panelId);
  openPanes.set(panelId, token);
  return () => {
    if (openPanes.get(panelId) === token) openPanes.delete(panelId);
  };
}

/**
 * The view's place among its doc's open panes, by `viewPanelId` number: 1 for the first. A
 * panel id keeps its number after others close, so a lone `~2` is still place 1.
 */
export function viewPlace(panelId: string): number {
  const docId = docIdOfPanel(panelId);
  const own = viewNumberOfPanel(panelId);
  let place = 1;
  for (const id of openPanes.keys()) {
    if (docIdOfPanel(id) === docId && viewNumberOfPanel(id) < own) place++;
  }
  return place;
}

/** A view is one tab showing a document; a document has one or more in a window (spec). */
export interface DocView {
  panelId: string;
  docId: string;
}

interface Registered extends DocView {
  view: EditorView;
  // Bumped on registration and on focus; the highest is the doc's view in use.
  used: number;
}

const views = new Map<string, Registered>();
let useCount = 0;
let activeSource: { activePanelId(): string | null } | null = null;
let watchingFocus = false;

/** Records the editor of panel `panelId`, which shows `docId`; the returned function forgets it. */
export function registerView(panelId: string, docId: string, view: EditorView): () => void {
  watchFocus();
  views.set(panelId, { panelId, docId, view, used: ++useCount });
  return () => {
    // A remount may already have registered a newer view for the same panel.
    if (views.get(panelId)?.view === view) views.delete(panelId);
  };
}

// One document listener, so registering needs nothing from the view (tests pass stand-ins).
function watchFocus(): void {
  if (watchingFocus) return;
  watchingFocus = true;
  document.addEventListener(
    'focusin',
    (event) => {
      const editor = event.target instanceof Element ? event.target.closest<HTMLElement>('.cm-editor') : null;
      const view = editor && EditorView.findFromDOM(editor);
      for (const entry of views.values()) if (entry.view === view) entry.used = ++useCount;
    },
    true,
  );
}

export function viewForPanel(panelId: string): EditorView | null {
  return views.get(panelId)?.view ?? null;
}

/** Every open editor of `docId`, in the order they were registered. */
export function viewsOf(docId: string): EditorView[] {
  return [...views.values()].filter((entry) => entry.docId === docId).map((entry) => entry.view);
}

/** The doc's most recently focused editor, for work on the document rather than one view. */
export function viewFor(docId: string): EditorView | null {
  return lastUsed(docId)?.view ?? null;
}

/** The panel of `viewFor(docId)`. */
export function lastFocusedPanel(docId: string): string | null {
  return lastUsed(docId)?.panelId ?? null;
}

function lastUsed(docId: string): Registered | undefined {
  let found: Registered | undefined;
  for (const entry of views.values()) {
    if (entry.docId === docId && (!found || entry.used > found.used)) found = entry;
  }
  return found;
}

/** Every open editor in this window. */
export function allViews(): EditorView[] {
  return [...views.values()].map((entry) => entry.view);
}

export function setActiveDocSource(source: { activePanelId(): string | null } | null): void {
  activeSource = source;
}

export function activePanelId(): string | null {
  return activeSource?.activePanelId() ?? null;
}

export function activeDocId(): string | null {
  const panelId = activePanelId();
  return panelId === null ? null : docIdOfPanel(panelId);
}

/** The editor of the active tab, for menu items that act on "the current document". */
export function activeView(): EditorView | null {
  const panelId = activePanelId();
  return panelId === null ? null : viewForPanel(panelId);
}

// Read hides the editor, so Edit > Find opens the preview's own find bar (v0.2.1 Ruling 11).
const finds = new Map<string, () => void>();

/** Records how to open the Read find bar of panel `panelId`; the returned function forgets it. */
export function registerFind(panelId: string, open: () => void): () => void {
  finds.set(panelId, open);
  return () => {
    if (finds.get(panelId) === open) finds.delete(panelId);
  };
}

/** Opens the active tab's Read find bar, or null when it has none. */
export function activeFind(): (() => void) | null {
  const panelId = activePanelId();
  return (panelId !== null && finds.get(panelId)) || null;
}

/** Puts the cursor at `pos`, scrolls it into view and focuses the editor. */
export function goTo(view: EditorView, pos: number): void {
  // With its bottom covered (the open lint list), the line goes in the top third of what shows.
  const pane = view.scrollDOM.getBoundingClientRect();
  const shown = Math.max(0, uncoveredBottom(view, pane.bottom) - pane.top);
  const scroll =
    shown < pane.height
      ? EditorView.scrollIntoView(pos, { y: 'start', yMargin: Math.max(5, shown / 3) })
      : EditorView.scrollIntoView(pos, { y: 'center' });
  view.dispatch({ selection: { anchor: pos }, effects: scroll });
  view.focus();
}

function uncoveredBottom(view: EditorView, bottom: number): number {
  for (const covered of view.state.facet(EditorView.coveredMargins)) {
    bottom = Math.min(bottom, covered(view)?.bottom ?? bottom);
  }
  return bottom;
}

// Where to put the cursor once a doc leaves Read, by panel; that pane applies it after its own scroll.
const pendingGoTos = new Map<string, { pos: number; at: number }>();

// The switch to Split is one IPC check away. Later than this, it was skipped (Settings had
// focus), and the next switch is the user's own (Ruling 28).
const PENDING_GO_TO_MS = 1000;

/** Makes the pane of `panelId` go to `pos` on its next switch out of Read (Rulings 23, 30). */
export function setPendingGoTo(panelId: string, pos: number): void {
  pendingGoTos.set(panelId, { pos, at: Date.now() });
}

/** The position set for `panelId`, once, if it was set no more than 1000 ms ago. */
export function takePendingGoTo(panelId: string): number | undefined {
  const pending = pendingGoTos.get(panelId);
  pendingGoTos.delete(panelId);
  if (!pending || Date.now() - pending.at > PENDING_GO_TO_MS) return undefined;
  return pending.pos;
}

/** Drops every pending go-to, as when the active tab changes before the switch happens. */
export function clearPendingGoTos(): void {
  pendingGoTos.clear();
}

/**
 * Puts the editor font and size into every editor now, then after each change to either
 * in any window (Ruling 170). Returns a stop function.
 */
export function followEditorFont(): () => void {
  let last = fontKey(settings);
  for (const view of allViews()) setFont(view, settings);
  return onSettingsChanged((next) => {
    const key = fontKey(next);
    if (key === last) return;
    last = key;
    for (const view of allViews()) setFont(view, next);
  });
}

/** Every editor in this window, and any made later, read-only or not (Ruling 349). */
export function setEditorsLocked(locked: boolean): void {
  setNewEditorsLocked(locked);
  for (const view of allViews()) {
    view.dispatch({ effects: lockCompartment.reconfigure(lockExtension(locked)) });
  }
}

/**
 * Puts CodeMirror's words in the UI language into every editor in this window; new ones get
 * them from editorExtensions. An open search panel is rebuilt, so its field loses focus (Ruling 49).
 */
export function relabelEditors(): void {
  for (const view of allViews()) {
    const reading = view.scrollSnapshot();
    view.dispatch({ effects: phrasesCompartment.reconfigure(phrasesExtension()) });
    // New phrases redraw the whole editor, which ignores a scroll in the same transaction (Ruling 65).
    view.dispatch({ effects: reading });
  }
}

function setFont(view: EditorView, s: Settings): void {
  view.dispatch({ effects: fontCompartment.reconfigure(fontTheme(s)) });
}

function fontKey(s: Settings): string {
  return JSON.stringify([s.editorFont, s.fontSize]);
}
