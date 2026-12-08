import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync, tick } from 'svelte';
import { undo } from '@codemirror/commands';
import { render, screen } from '@testing-library/svelte';
import { createDoc, docs, type DocState } from '../docs/store.svelte';
import { closeFollower, followDoc } from '../editor/docState';
import { runHistoryCommand } from '../editor/setup';
import Tab, { type TabApi } from './Tab.svelte';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';

vi.mock('../ipc', () => ({
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
}));

beforeEach(() => docs.clear());

function fakeApi() {
  const listeners = new Set<() => void>();
  const event = (listener: () => void) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  };
  const api: TabApi = { onDidTitleChange: event, onDidMove: event };
  return { api, listeners };
}

// The role="tab" element dockview builds around each tab renderer (Ruling 153).
function dockviewTab(role: string | null = 'tab'): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'dv-tab';
  if (role) wrapper.setAttribute('role', role);
  document.body.append(wrapper);
  onTestFinished(() => wrapper.remove());
  return wrapper;
}

function tab(external: DocState['external']) {
  const doc = createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
  doc.external = external;
  return render(Tab, { target: dockviewTab(), props: { doc, panelId: doc.id, onClose: vi.fn(), api: fakeApi().api } });
}

describe('Tab', () => {
  it('shows "Updated" for a doc reloaded while its tab was not active', () => {
    const { container } = tab('updated');
    expect(container.querySelector('.lintel-tab')?.textContent).toContain('Updated');
  });

  it('shows "Deleted on disk" for a doc whose file is gone', () => {
    const { container } = tab('deleted');
    expect(container.querySelector('.lintel-tab')?.textContent).toContain('Deleted on disk');
  });

  it('shows "Changed on disk" for a doc in conflict, so a tab in the background shows it too', () => {
    const { container } = tab('conflict');
    expect(container.querySelector('.lintel-tab')?.textContent).toContain('Changed on disk');
  });

  // WCAG 2.5.3, matched without case (Ruling 42): the badge is a word in the name.
  it.each(['en', 'de', 'xx'])("names the tab with the words its badges and marks show, in '%s'", (tag) => {
    registerLanguage({
      tag: 'xx',
      nativeName: 'xx',
      messages: {
        'tab.updated': 'Neu geladen',
        'a11y.tabUpdated': 'neu geladen',
        'tab.deletedOnDisk': 'Gelöscht',
        'a11y.tabDeletedOnDisk': 'gelöscht',
        'tab.changedOnDisk': 'Geändert',
        'a11y.tabChangedOnDisk': 'geändert',
        'tab.pinned': 'Angeheftet',
        'a11y.tabPinned': 'angeheftet',
        'tab.unsaved': 'Nicht gesichert',
        'a11y.tabUnsaved': 'nicht gesichert',
      } as Record<string, string>,
    });
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const shown = {
      en: ['Updated', 'Deleted on disk', 'Changed on disk'],
      de: ['Aktualisiert', 'Auf dem Datenträger gelöscht', 'Auf dem Datenträger geändert'],
      xx: ['Neu geladen', 'Gelöscht', 'Geändert'],
    }[tag]!;

    (['updated', 'deleted', 'conflict'] as const).forEach((external, i) => {
      const wrapper = dockviewTab();
      const doc = createDoc({ path: `/notes/${external}.md`, raw: '', hash: 'h', mode: 'edit' });
      doc.external = external;
      doc.pinned = true;
      doc.text = 'edited';
      render(Tab, { target: wrapper, props: { doc, panelId: doc.id, onClose: vi.fn(), api: fakeApi().api } });
      flushSync();
      const name = wrapper.getAttribute('aria-label')!.toLowerCase();
      const badge = wrapper.querySelector('.badge')!.textContent!;
      const marks = [...wrapper.querySelectorAll('[role="img"]')].map((mark) => mark.getAttribute('aria-label')!);

      expect(badge).toBe(shown[i]);
      expect(marks).toHaveLength(2);
      for (const words of [badge, ...marks]) expect(name).toContain(words.toLowerCase());
    });
  });

  it('shows no badge for a doc in step with its file', () => {
    const { container } = tab('none');
    const text = container.querySelector('.lintel-tab')?.textContent ?? '';
    expect(text).not.toMatch(/Updated|Deleted on disk|Changed on disk/);
  });

  it('drops the unsaved mark when an undo puts the saved text back', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'abc', hash: 'h', mode: 'edit' });
    const view = followDoc(doc, document.body, []);
    onTestFinished(() => closeFollower(view));
    const { container } = render(Tab, { doc, panelId: doc.id, api: null, onClose: vi.fn() });
    const dirty = () => container.querySelector('[aria-label="Unsaved changes"]') !== null;

    view.dispatch({ changes: { from: 3, insert: 'd' } });
    flushSync();
    expect(dirty()).toBe(true);
    view.dispatch({ changes: { from: 4, insert: 'e' } });
    flushSync();
    expect(dirty()).toBe(true);

    runHistoryCommand(view, undo);
    flushSync();
    expect(doc.text).toBe('abc');
    expect(dirty()).toBe(false);
  });
});

describe('Tab name', () => {
  function named(change: Partial<Pick<DocState, 'pinned' | 'text'>>) {
    const doc = createDoc({ path: '/notes/notes.md', raw: '', hash: 'h', mode: 'edit' });
    Object.assign(doc, change);
    const { api, listeners } = fakeApi();
    const wrapper = dockviewTab();
    const view = render(Tab, { target: wrapper, props: { doc, panelId: doc.id, onClose: vi.fn(), api } });
    return { ...view, doc, wrapper, listeners };
  }

  it('names the enclosing tab by what the tab shows', async () => {
    named({ pinned: true, text: 'edited' });
    await tick();

    expect(screen.getByRole('tab', { name: 'notes.md, pinned, unsaved changes' })).toBeTruthy();
  });

  it('updates the name when the doc is saved', async () => {
    const { doc } = named({ pinned: true, text: 'edited' });
    await tick();

    doc.savedText = doc.text;
    await tick();

    expect(screen.getByRole('tab', { name: 'notes.md, pinned' })).toBeTruthy();
  });

  // dockview writes the bare title on a title change, after this tab's own listener runs.
  it('writes the name again after a title change', async () => {
    const { wrapper, listeners } = named({ pinned: true });
    await tick();

    for (const listener of listeners) listener();
    wrapper.setAttribute('aria-label', 'notes.md');
    await tick();

    expect(wrapper.getAttribute('aria-label')).toBe('notes.md, pinned');
  });

  it('drops its listeners when unmounted', async () => {
    const { unmount, listeners } = named({});
    await tick();
    expect(listeners.size).toBeGreaterThan(0);

    unmount();

    expect(listeners.size).toBe(0);
  });

  // Ruling 150: an overflow-list row is a copy of the tab, in a wrapper with no role.
  it('labels nothing in the overflow list', async () => {
    const doc = createDoc({ path: '/notes/notes.md', raw: '', hash: 'h', mode: 'edit' });
    doc.pinned = true;
    const wrapper = dockviewTab(null);
    render(Tab, { target: wrapper, props: { doc, panelId: doc.id, onClose: vi.fn(), api: null } });
    await tick();

    expect(wrapper.hasAttribute('aria-label')).toBe(false);
  });
});
