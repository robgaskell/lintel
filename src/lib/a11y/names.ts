import { isDirty, type DocState } from '../docs/store.svelte';
import { a11yStrings } from './strings';

/** `view` is the view's place among its doc's open views, as from `viewPlace`. */
export function editorName(title: string, view: number): string {
  return view === 1 ? a11yStrings.editorName(title) : a11yStrings.editorNameOfView(title, view);
}

export function previewName(title: string, view: number): string {
  return view === 1 ? a11yStrings.previewName(title) : a11yStrings.previewNameOfView(title, view);
}

export function windowTitle(activeTitle: string | null): string {
  return activeTitle === null ? a11yStrings.windowTitleNoTab : a11yStrings.windowTitle(activeTitle);
}

const BADGE: Record<DocState['external'], string | null> = {
  none: null,
  updated: a11yStrings.tabUpdated,
  deleted: a11yStrings.tabDeletedOnDisk,
  conflict: a11yStrings.tabChangedOnDisk,
};

/** What the tab shows, in words. A deleted doc is dirty, as its dot says (Ruling 152). */
export function tabName(doc: DocState): string {
  const parts = [doc.title];
  if (doc.pinned) parts.push(a11yStrings.tabPinned);
  if (isDirty(doc)) parts.push(a11yStrings.tabUnsavedChanges);
  const badge = BADGE[doc.external];
  if (badge) parts.push(badge);
  return parts.join(', ');
}
