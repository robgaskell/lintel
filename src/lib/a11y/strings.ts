/** Accessibility strings a user hears: whole sentences, or functions that build them. */
export const a11yStrings = {
  editorName: (title: string) => `${title}, Markdown source`,
  editorNameOfView: (title: string, view: number) => `${title}, Markdown source, view ${view}`,
  previewName: (title: string) => `${title}, preview`,
  previewNameOfView: (title: string, view: number) => `${title}, preview, view ${view}`,
  windowTitle: (title: string) => `${title} — Lintel`,
  windowTitleNoTab: 'Lintel',
  // The notice's live region: its text, then the details its button opens.
  noticeWithDetails: (text: string, details: string) => `${text}. ${details}`,
  // Print and export mount a preview with no document to name.
  preview: 'Preview',
};
