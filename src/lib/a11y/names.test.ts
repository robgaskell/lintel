import { describe, expect, it } from 'vitest';
import { viewNumberOfPanel, viewPanelId } from '../editor/views';
import { editorName, previewName, windowTitle } from './names';

describe('accessible names (spec item 1)', () => {
  it('names the first view of a doc after its file', () => {
    expect(editorName('notes.md', 1)).toBe('notes.md, Markdown source');
  });

  it('adds the view number from the second view on', () => {
    expect(editorName('notes.md', 2)).toBe('notes.md, Markdown source, view 2');
    expect(editorName('notes.md', 3)).toBe('notes.md, Markdown source, view 3');
  });

  it('names the preview after its file', () => {
    expect(previewName('Untitled-1', 1)).toBe('Untitled-1, preview');
  });

  it('adds the view number to the preview from the second view on', () => {
    expect(previewName('notes.md', 2)).toBe('notes.md, preview, view 2');
  });
});

describe('windowTitle (spec item 2)', () => {
  it('puts the active tab title before the app name', () => {
    expect(windowTitle('notes.md')).toBe('notes.md — Lintel');
  });

  it('is just the app name with no tab open', () => {
    expect(windowTitle(null)).toBe('Lintel');
  });
});

describe('viewNumberOfPanel', () => {
  it('undoes viewPanelId', () => {
    expect([1, 2, 3, 12].map((n) => viewNumberOfPanel(viewPanelId('doc-a', n)))).toEqual([1, 2, 3, 12]);
  });
});
