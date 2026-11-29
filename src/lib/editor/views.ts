import { EditorView } from '@codemirror/view';
import { fontCompartment, fontTheme, lockCompartment, lockExtension, setNewEditorsLocked } from './setup';
import { onSettingsChanged, settings, type Settings } from '../settings/settings.svelte';

const views = new Map<string, EditorView>();
let activeSource: { activeDocId(): string | null } | null = null;

/** Records the editor of `docId`; the returned function forgets it. */
export function registerView(docId: string, view: EditorView): () => void {
  views.set(docId, view);
  return () => {
    // A remount may already have registered a newer view for the same doc.
    if (views.get(docId) === view) views.delete(docId);
  };
}

export function viewFor(docId: string): EditorView | null {
  return views.get(docId) ?? null;
}

/** Every open editor in this window. */
export function allViews(): EditorView[] {
  return [...views.values()];
}

export function setActiveDocSource(source: { activeDocId(): string | null } | null): void {
  activeSource = source;
}

export function activeDocId(): string | null {
  return activeSource?.activeDocId() ?? null;
}

/** The editor of the active tab, for menu items that act on "the current document". */
export function activeView(): EditorView | null {
  const id = activeDocId();
  return id ? viewFor(id) : null;
}

/** Puts the cursor at `pos`, scrolls it into view and focuses the editor. */
export function goTo(view: EditorView, pos: number): void {
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
  view.focus();
}

// Where to put the cursor once a doc leaves Read; its pane applies it after its own scroll.
const pendingGoTos = new Map<string, { pos: number; at: number }>();

// The switch to Split is one IPC check away. Later than this, it was skipped (Settings had
// focus), and the next switch is the user's own (Ruling 28).
const PENDING_GO_TO_MS = 1000;

/** Makes `docId`'s pane go to `pos` on its next switch out of Read (Ruling 23). */
export function setPendingGoTo(docId: string, pos: number): void {
  pendingGoTos.set(docId, { pos, at: Date.now() });
}

/** The position set for `docId`, once, if it was set no more than 1000 ms ago. */
export function takePendingGoTo(docId: string): number | undefined {
  const pending = pendingGoTos.get(docId);
  pendingGoTos.delete(docId);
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
  for (const view of views.values()) setFont(view, settings);
  return onSettingsChanged((next) => {
    const key = fontKey(next);
    if (key === last) return;
    last = key;
    for (const view of views.values()) setFont(view, next);
  });
}

/** Every editor in this window, and any made later, read-only or not (Ruling 349). */
export function setEditorsLocked(locked: boolean): void {
  setNewEditorsLocked(locked);
  for (const view of views.values()) {
    view.dispatch({ effects: lockCompartment.reconfigure(lockExtension(locked)) });
  }
}

function setFont(view: EditorView, s: Settings): void {
  view.dispatch({ effects: fontCompartment.reconfigure(fontTheme(s)) });
}

function fontKey(s: Settings): string {
  return JSON.stringify([s.editorFont, s.fontSize]);
}
