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
