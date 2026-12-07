/** Accessibility strings a user hears: whole sentences, or functions that build them. */
export const a11yStrings = {
  editorName: (title: string) => `${title}, Markdown source`,
  editorNameOfView: (title: string, view: number) => `${title}, Markdown source, view ${view}`,
  previewName: (title: string) => `${title}, preview`,
  previewNameOfView: (title: string, view: number) => `${title}, preview, view ${view}`,
  windowTitle: (title: string) => `${title} — Lintel`,
  windowTitleNoTab: 'Lintel',
  // The empty window's hidden h1, so a screen reader's heading list has a top.
  emptyWindowHeading: 'Lintel',
  // The notice's live region: its text, then each line of its details, as sentences, since
  // the region runs lines together.
  noticeWithDetails: (text: string, details: string) =>
    [text, ...details.split('\n')]
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .map((line) => (/[.!?]$/.test(line) ? line : `${line}.`))
      .join(' '),
  // Print and export mount a preview with no document to name.
  preview: 'Preview',
  // Read through the announcer when each appears (spec item 5).
  updateReady: (version: string) => `Lintel ${version} is ready to install.`,
  changedOnDisk: (fileName: string) => `${fileName} changed on disk while you have unsaved edits.`,
  remoteImagesBlocked: 'This document has remote images. They were blocked to protect your privacy.',
  largeFilePreviewOff: 'Large file: preview is off. Switch to Split or Read to render it.',
  // Spoken versions name the doc, since a pane may show beside others.
  largeFilePreviewOffIn: (title: string) =>
    `${title} is a large file: preview is off. Switch to Split or Read to render it.`,
  renderErrorIn: (title: string, error: string) => `${title} could not be shown. ${error}`,
  installingUpdate: 'Installing update…',
  // F6 can land on the bar itself when it holds only text (Ruling 2).
  statusBar: 'Status bar',
  focusNextArea: 'Focus Next Area',
  focusPreviousArea: 'Focus Previous Area',
  outlineWidth: (px: number) => `${px} pixels`,
  // A diagram's name when its source has no accTitle line.
  diagram: 'Diagram',
  // An image box's reason in print and export, which must not name a local path (Ruling 133).
  imageNotAvailable: 'Image not available',
  // The names of a wide table's and code block's scroll regions.
  table: 'Table',
  code: 'Code',
  // Outline rows are links, not headings, so the name carries the level.
  outlineRow: (text: string, level: number) => `${text}, heading level ${level}`,
  // A tab's title, then what the tab shows (spec item 1).
  tabName: (title: string, state: { pinned: boolean; unsaved: boolean; badge: string | null }) =>
    [title, state.pinned ? 'pinned' : null, state.unsaved ? 'unsaved changes' : null, state.badge]
      .filter((part) => part !== null)
      .join(', '),
  tabUpdated: 'updated',
  tabDeletedOnDisk: 'deleted on disk',
  tabChangedOnDisk: 'changed on disk',
};
