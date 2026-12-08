import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDoc, type DocState } from '../docs/store.svelte';
import { viewNumberOfPanel, viewPanelId } from '../editor/views';
import { setUiLanguage } from '../i18n/index.svelte';
import { editorName, previewName, tabName, windowTitle } from './names';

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

  // The tab shows the file name, so each view's name holds it (WCAG 2.5.3).
  it.each(['en', 'de'])("keeps the file name the tab shows in each view's name, in '%s'", (tag) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));

    for (const view of [1, 2]) {
      expect(editorName('Notizen.md', view)).toContain('Notizen.md');
      expect(previewName('Notizen.md', view)).toContain('Notizen.md');
    }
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

  // A fresh registry, so the fixture language is gone after this test (Ruling 95).
  it('builds the name from catalog entries', async () => {
    vi.resetModules();
    const i18n = await import('../i18n/index.svelte');
    const names = await import('./names');
    i18n.registerLanguage({
      tag: 'xx-x-fixture',
      nativeName: 'xx-x-fixture',
      messages: { 'a11y.tabPinned': 'pinned-xx', 'a11y.tabUnsaved': 'unsaved-xx' },
    });
    i18n.setUiLanguage('xx-x-fixture');
    onTestFinished(() => document.documentElement.setAttribute('lang', 'en'));

    expect(names.tabName(doc('notes.md', { pinned: true, text: 'edited' }))).toBe('notes.md, pinned-xx, unsaved-xx');
  });

  // Ruling 152: the dot shows on a deleted doc, so the name says so too.
  it('says unsaved changes for a deleted doc with no edits, as its dot does', () => {
    expect(tabName(doc('a.md', { external: 'deleted' }))).toBe('a.md, unsaved changes, deleted on disk');
  });
});
