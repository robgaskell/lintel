/** Accessibility strings a user hears: whole sentences, or functions that build them. */
export const a11yStrings = {
  editorName: (title: string) => `${title}, Markdown source`,
  editorNameOfView: (title: string, view: number) => `${title}, Markdown source, view ${view}`,
  previewName: (title: string) => `${title}, preview`,
  previewNameOfView: (title: string, view: number) => `${title}, preview, view ${view}`,
  windowTitle: (title: string) => `${title} — Lintel`,
  windowTitleNoTab: 'Lintel',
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
};
