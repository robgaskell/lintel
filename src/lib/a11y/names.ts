import { a11yStrings } from './strings';

/** `view` is 1 for a doc's first view, as from `viewNumberOfPanel`. */
export function editorName(title: string, view: number): string {
  return view === 1 ? a11yStrings.editorName(title) : a11yStrings.editorNameOfView(title, view);
}

export function previewName(title: string): string {
  return a11yStrings.previewName(title);
}
