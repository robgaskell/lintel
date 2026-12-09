import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { message, open } from '@tauri-apps/plugin-dialog';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import type { UiError } from '../i18n/uiError';
import { listFolder } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import FilesPanel from './FilesPanel.svelte';
import { closeFolder } from './folder';
import { findNode, folderTree, setTreeRoot, toggleFolder } from './tree.svelte';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({ listFolder: vi.fn(), normalizePath: vi.fn(async (path: string) => path) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), ask: vi.fn(), confirm: vi.fn(), open: vi.fn(async () => null) }));

const file = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
const folder = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'folder', link: false });

let listings: Record<string, FolderListing>;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const px = (value: string) => Number.parseFloat(value) || 0;
const failure = (code: string, name: string): UiError => ({ code, args: { name }, message: 'Rust English' });

async function showFolder(path: string) {
  sidebar.folder = path;
  const view = render(FilesPanel, { panelId: null });
  await settle();
  flushSync();
  return view;
}

beforeEach(() => {
  listings = {
    '/home/me/notes': { entries: [file('/home/me/notes', 'todo.md'), folder('/home/me/notes', 'drafts')], truncated: false },
    '/home/me/notes/drafts': { entries: [folder('/home/me/notes/drafts', 'old')], truncated: false },
    '/home/me/notes/drafts/old': { entries: [file('/home/me/notes/drafts/old', 'a.md')], truncated: false },
  };
  sidebar.folder = null;
  setTreeRoot(null);
  vi.mocked(listFolder).mockReset();
  vi.mocked(listFolder).mockImplementation(async (path) => {
    const found = listings[path];
    if (!found) throw failure('folders.notFound', path);
    return structuredClone(found);
  });
  vi.mocked(message).mockClear();
  vi.mocked(open).mockClear();
});

describe('FilesPanel with no folder (sidebar spec item 5)', () => {
  it.each([
    ['en', 'No folder open.'],
    ['de', 'Kein Ordner geöffnet.'],
  ])("says no folder is open, in '%s'", (tag, line) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const { container } = render(FilesPanel, { panelId: null });

    expect(container.querySelector('.note')?.textContent?.trim()).toBe(line);
  });

  // Frame 3: the panel's one control, so the sidebar no longer makes the panel a tab stop (Ruling 62).
  it.each([
    ['en', 'Open Folder…'],
    ['de', 'Ordner öffnen …'],
  ])("offers Open Folder… under the line, which opens the folder picker, in '%s'", async (tag, name) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const { container, getByRole } = render(FilesPanel, { panelId: 'a' });

    const button = getByRole('button', { name });
    expect([...container.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]).toEqual([button]);
    expect(container.querySelector('.note')!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await fireEvent.click(button);
    expect(open).toHaveBeenCalledWith({ directory: true, multiple: false, defaultPath: undefined });
  });

  it('opens the folder chosen from Open Folder…', async () => {
    vi.mocked(open).mockResolvedValueOnce('/home/me/notes');
    const { container, getByRole } = render(FilesPanel, { panelId: 'a' });

    await fireEvent.click(getByRole('button', { name: 'Open Folder…' }));
    await settle();
    flushSync();

    expect(sidebar.folder).toBe('/home/me/notes');
    expect(container.querySelector('[role="tree"]')).not.toBeNull();
  });

  it('shows a failed Open Folder… in a dialog', async () => {
    vi.mocked(open).mockRejectedValueOnce(new Error('no picker'));
    const { getByRole } = render(FilesPanel, { panelId: 'a' });

    await fireEvent.click(getByRole('button', { name: 'Open Folder…' }));
    await settle();

    expect(message).toHaveBeenCalledWith('no picker', { title: 'Lintel', kind: 'error' });
  });

  it('makes Open Folder… at least 24 by 24 px', () => {
    const { getByRole } = render(FilesPanel, { panelId: 'a' });
    const style = getComputedStyle(getByRole('button', { name: 'Open Folder…' }));
    expect(Math.max(px(style.width), px(style.minWidth))).toBeGreaterThanOrEqual(24);
    expect(Math.max(px(style.height), px(style.minHeight))).toBeGreaterThanOrEqual(24);
  });
});

describe('FilesPanel with a folder (sidebar spec item 7)', () => {
  it("lists the window's folder, and heads it with the folder's name and its full path as the title", async () => {
    const { container } = await showFolder('/home/me/notes');

    expect(listFolder).toHaveBeenCalledWith('/home/me/notes');
    const head = container.querySelector('.head .name')!;
    expect(head.textContent?.trim()).toBe('notes');
    expect(head.getAttribute('title')).toBe('/home/me/notes');
    expect(container.querySelector('[role="tree"]')).not.toBeNull();
  });

  it('names a Windows folder by its last part', async () => {
    listings['C:\\Users\\me\\Book'] = { entries: [file('C:\\Users\\me\\Book', 'a.md')], truncated: false };
    const { container } = await showFolder('C:\\Users\\me\\Book');
    expect(container.querySelector('.head .name')?.textContent?.trim()).toBe('Book');
  });

  it('lists a new folder when the window’s folder changes', async () => {
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };
    const { container } = await showFolder('/home/me/notes');

    sidebar.folder = '/home/me/other';
    flushSync();
    await settle();
    flushSync();

    expect(folderTree.current?.root).toBe('/home/me/other');
    expect(container.querySelector('.head .name')?.textContent?.trim()).toBe('other');
  });

  it('closes every folder on Collapse All', async () => {
    const { container, getByRole } = await showFolder('/home/me/notes');
    await toggleFolder(findNode('/home/me/notes/drafts')!);
    await toggleFolder(findNode('/home/me/notes/drafts/old')!);
    flushSync();
    expect(container.querySelectorAll('[aria-expanded="true"]')).toHaveLength(2);

    await fireEvent.click(getByRole('button', { name: 'Collapse All' }));

    expect(container.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0);
    expect(container.querySelectorAll('[aria-expanded="false"]')).toHaveLength(1);
  });

  it('says a folder with no Markdown files has none, under the header', async () => {
    listings['/home/me/notes'] = { entries: [], truncated: false };
    const { container } = await showFolder('/home/me/notes');

    const note = container.querySelector('.head + .note');
    expect(note?.textContent?.trim()).toBe('No Markdown files in this folder.');
    expect(container.querySelector('[role="tree"]')).toBeNull();
  });

  it('says a folder that is gone is no longer there, and shows no tree', async () => {
    const { container } = await showFolder('/home/me/gone');

    expect(container.querySelector('.note')?.textContent?.trim()).toBe('This folder is no longer there.');
    expect(container.querySelector('[role="tree"]')).toBeNull();
    expect(message).not.toHaveBeenCalled();
  });

  it('offers Open Folder… and Close Folder when the folder is no longer there', async () => {
    const { container, getByRole } = await showFolder('/home/me/gone');

    await fireEvent.click(getByRole('button', { name: 'Open Folder…' }));
    expect(open).toHaveBeenCalledWith({ directory: true, multiple: false, defaultPath: '/home/me/gone' });

    await fireEvent.click(getByRole('button', { name: 'Close Folder' }));
    flushSync();
    expect(sidebar.folder).toBeNull();
    expect(container.querySelector('.note')?.textContent?.trim()).toBe('No folder open.');
  });

  // The button goes with the folder; focus would fall to the page (Ruling 64).
  it('moves focus from the gone folder\'s Close Folder to Open Folder…', async () => {
    const { getByRole } = await showFolder('/home/me/gone');
    const close = getByRole('button', { name: 'Close Folder' });
    close.focus();

    await fireEvent.click(close);
    await settle();

    expect(document.activeElement).toBe(getByRole('button', { name: 'Open Folder…' }));
  });

  it('moves focus from a tree row to Open Folder… when File > Close Folder closes the folder', async () => {
    const { container, getByRole } = await showFolder('/home/me/notes');
    container.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]')!.focus();

    closeFolder();
    await settle();

    expect(document.activeElement).toBe(getByRole('button', { name: 'Open Folder…' }));
  });

  it('leaves focus where it was when the folder closes with focus outside the panel', async () => {
    const outside = document.body.appendChild(document.createElement('button'));
    onTestFinished(() => outside.remove());
    const { getByRole } = await showFolder('/home/me/gone');
    outside.focus();

    await fireEvent.click(getByRole('button', { name: 'Close Folder' }));
    await settle();

    expect(sidebar.folder).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it.each([
    ['de', 'Ordner öffnen …', 'Ordner schließen'],
  ])("names the gone folder's buttons in '%s'", async (tag, openName, closeName) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const { getByRole } = await showFolder('/home/me/gone');

    expect(getByRole('button', { name: openName })).toBeTruthy();
    expect(getByRole('button', { name: closeName })).toBeTruthy();
  });

  it("makes the gone folder's buttons at least 24 by 24 px", async () => {
    const { getByRole } = await showFolder('/home/me/gone');
    for (const name of ['Open Folder…', 'Close Folder']) {
      const style = getComputedStyle(getByRole('button', { name }));
      expect(Math.max(px(style.width), px(style.minWidth))).toBeGreaterThanOrEqual(24);
      expect(Math.max(px(style.height), px(style.minHeight))).toBeGreaterThanOrEqual(24);
    }
  });

  it.each([
    ['folders.timedOut', 'The folder notes took too long to answer.'],
    ['folders.unreadable', 'Could not read the folder notes.'],
    ['folders.notAFolder', 'notes is not a folder.'],
  ])('shows %s at the root inline with Try Again, in place of the tree (Ruling 39)', async (code, text) => {
    vi.mocked(listFolder).mockRejectedValueOnce(failure(code, 'notes'));
    const { container, getByRole } = await showFolder('/home/me/notes');

    expect(container.querySelector('.error')?.textContent).toContain(text);
    expect(container.querySelector('[role="tree"]')).toBeNull();
    expect(container.querySelector('.note')).toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Try Again' }));
    await settle();
    flushSync();

    expect(listFolder).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.error')).toBeNull();
    expect(container.querySelector('[role="tree"]')).not.toBeNull();
    expect(message).not.toHaveBeenCalled();
  });

  it('moves focus from a root Try Again to the tree once it lists (Ruling 42)', async () => {
    vi.mocked(listFolder).mockRejectedValueOnce(failure('folders.timedOut', 'notes'));
    const { container, getByRole } = await showFolder('/home/me/notes');
    const button = getByRole('button', { name: 'Try Again' });
    button.focus();

    await fireEvent.click(button);
    await settle();
    flushSync();

    expect(document.activeElement).toBe(container.querySelector('[role="tree"] [tabindex="0"]'));
    expect(document.activeElement?.getAttribute('role')).toBe('treeitem');
  });

  it('moves focus from a root Try Again to the header when there is still no tree (Ruling 42)', async () => {
    vi.mocked(listFolder).mockRejectedValueOnce(failure('folders.timedOut', 'notes')).mockRejectedValueOnce(failure('folders.notFound', 'notes'));
    const { getByRole } = await showFolder('/home/me/notes');
    const button = getByRole('button', { name: 'Try Again' });
    button.focus();

    await fireEvent.click(button);
    await settle();
    flushSync();

    expect(document.activeElement).toBe(getByRole('button', { name: 'Collapse All' }));
  });

  it('leaves focus alone when a root Try Again is clicked while focus is elsewhere (Ruling 42)', async () => {
    vi.mocked(listFolder).mockRejectedValueOnce(failure('folders.timedOut', 'notes'));
    const outside = document.body.appendChild(document.createElement('button'));
    onTestFinished(() => outside.remove());
    const { getByRole } = await showFolder('/home/me/notes');
    outside.focus();

    await fireEvent.click(getByRole('button', { name: 'Try Again' }));
    await settle();
    flushSync();

    expect(document.activeElement).toBe(outside);
  });

  it('makes the root Try Again at least 24 by 24 px', async () => {
    vi.mocked(listFolder).mockRejectedValueOnce(failure('folders.timedOut', 'notes'));
    const { getByRole } = await showFolder('/home/me/notes');
    const style = getComputedStyle(getByRole('button', { name: 'Try Again' }));
    expect(Math.max(px(style.width), px(style.minWidth))).toBeGreaterThanOrEqual(24);
    expect(Math.max(px(style.height), px(style.minHeight))).toBeGreaterThanOrEqual(24);
  });

  it('sorts the shown rows again when the UI language changes', async () => {
    // Swedish puts ä after z; English puts it with a.
    registerLanguage({ tag: 'sv', nativeName: 'Svenska', messages: en });
    onTestFinished(() => setUiLanguage('en'));
    listings['/home/me/notes'] = { entries: [file('/home/me/notes', 'z.md'), file('/home/me/notes', 'ä.md')], truncated: false };
    const { container } = await showFolder('/home/me/notes');
    const shown = () => [...container.querySelectorAll('[role="treeitem"] .name')].map((el) => el.textContent);
    expect(shown()).toEqual(['ä.md', 'z.md']);

    setUiLanguage('sv');
    flushSync();

    expect(shown()).toEqual(['z.md', 'ä.md']);
  });

  it('makes Collapse All at least 24 by 24 px', async () => {
    const { getByRole } = await showFolder('/home/me/notes');
    const style = getComputedStyle(getByRole('button', { name: 'Collapse All' }));
    expect(Math.max(px(style.width), px(style.minWidth))).toBeGreaterThanOrEqual(24);
    expect(Math.max(px(style.height), px(style.minHeight))).toBeGreaterThanOrEqual(24);
  });

  it.each([
    ['en', 'Collapse All', 'Files in notes'],
    ['de', 'Alle einklappen', 'Dateien in notes'],
  ])("names Collapse All by its title, and the tree by the folder, in '%s'", async (tag, collapse, tree) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const { container } = await showFolder('/home/me/notes');

    const button = container.querySelector<HTMLElement>('.head button')!;
    expect(button.title).toBe(collapse);
    expect(button.getAttribute('aria-label')!.toLowerCase()).toContain(collapse.toLowerCase());
    expect(container.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe(tree);
  });
});
