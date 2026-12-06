/** Accessibility strings a user hears (spec item 1): whole sentences, or functions that build them. */
export const a11yStrings = {
  editorName: (title: string) => `${title}, Markdown source`,
  editorNameOfView: (title: string, view: number) => `${title}, Markdown source, view ${view}`,
  previewName: (title: string) => `${title}, preview`,
  // Print and export mount a preview with no document to name.
  preview: 'Preview',
};
