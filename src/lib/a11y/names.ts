import { isDirty, type DocState } from '../docs/store.svelte';
import { t } from '../i18n/index.svelte';

/** `view` is the view's place among its doc's open views, as from `viewPlace`. */
export function editorName(title: string, view: number): string {
  return view === 1 ? t('a11y.editorName', { title }) : t('a11y.editorNameOfView', { title, view });
}

export function previewName(title: string, view: number): string {
  return view === 1 ? t('a11y.previewName', { title }) : t('a11y.previewNameOfView', { title, view });
}

export function windowTitle(activeTitle: string | null): string {
  return activeTitle === null ? t('a11y.windowTitleNoTab') : t('a11y.windowTitle', { title: activeTitle });
}

const BADGE = {
  none: null,
  updated: 'a11y.tabUpdated',
  deleted: 'a11y.tabDeletedOnDisk',
  conflict: 'a11y.tabChangedOnDisk',
} as const satisfies Record<DocState['external'], string | null>;

/** What the tab shows, in words. A deleted doc is dirty, as its dot says (Ruling 152). */
export function tabName(doc: DocState): string {
  const badge = BADGE[doc.external];
  return [
    doc.title,
    doc.pinned ? t('a11y.tabPinned') : null,
    isDirty(doc) ? t('a11y.tabUnsaved') : null,
    badge === null ? null : t(badge),
  ]
    .filter((part) => part !== null)
    .join(', ');
}
