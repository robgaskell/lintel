import { describe, expect, it, vi } from 'vitest';
import { createDoc, type DocState } from '../docs/store.svelte';
import { viewNumberOfPanel, viewPanelId } from '../editor/views';
import { editorName, previewName, tabName, windowTitle } from './names';
import { a11yStrings } from './strings';

vi.mock('../ipc', () => ({
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
}));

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

describe('tabName', () => {
  function doc(name: string, change: Partial<Pick<DocState, 'pinned' | 'external' | 'text'>> = {}): DocState {
    const d = createDoc({ path: `/notes/${name}`, raw: 'text', hash: 'h', mode: 'edit' });
    Object.assign(d, change);
    return d;
  }

  it('is the bare title for a saved, unpinned doc in step with its file', () => {
    expect(tabName(doc('notes.md'))).toBe('notes.md');
  });

  it('adds pinned, then unsaved changes', () => {
    expect(tabName(doc('notes.md', { pinned: true, text: 'edited' }))).toBe('notes.md, pinned, unsaved changes');
  });

  it('adds each badge last, as the tab shows it', () => {
    expect(tabName(doc('a.md', { external: 'updated' }))).toBe('a.md, updated');
    expect(tabName(doc('a.md', { external: 'conflict', text: 'edited' }))).toBe('a.md, unsaved changes, changed on disk');
  });

  // Ruling 170: a translation may put the parts in another order, with its own separator.
  it('builds the name from the strings template', () => {
    const template = a11yStrings.tabName;
    a11yStrings.tabName = (title, state) =>
      [state.unsaved ? 'not saved' : null, state.pinned ? 'pinned' : null, title].filter(Boolean).join(' / ');
    try {
      expect(tabName(doc('notes.md', { pinned: true, text: 'edited' }))).toBe('not saved / pinned / notes.md');
    } finally {
      a11yStrings.tabName = template;
    }
  });

  // Ruling 152: the dot shows on a deleted doc, so the name says so too.
  it('says unsaved changes for a deleted doc with no edits, as its dot does', () => {
    expect(tabName(doc('a.md', { external: 'deleted' }))).toBe('a.md, unsaved changes, deleted on disk');
  });
});
