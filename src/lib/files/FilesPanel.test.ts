import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { cssRule, readSource } from '../../test/source';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { message, open } from '@tauri-apps/plugin-dialog';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import type { UiError } from '../i18n/uiError';
import { classifyPaths, listFolder, normalizePath, popupMenu } from '../ipc';
import { homeDir } from '@tauri-apps/api/path';
import { fakeStore, resetFakes } from '../../test/fakes';
import { settings } from '../settings/settings.svelte';
import { sidebar } from '../layout/sidebar.svelte';
import { docs, type DocState } from '../docs/store.svelte';
import FilesPanel from './FilesPanel.svelte';
import { closeFolder, openFolder } from './folder';
import { recentMayHaveChanged } from '../os/recent';
import { applyFolderChange, findNode, folderTree, setTreeRoot, toggleFolder } from './tree.svelte';
import { cancelNew, cancelRename, startNew, startRename } from './fileActions';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({
  listFolder: vi.fn(),
  normalizePath: vi.fn(async (path: string) => path),
  classifyPaths: vi.fn(),
  watchFolder: vi.fn(async () => {}),
  unwatchFolder: vi.fn(async () => {}),
  popupMenu: vi.fn(async () => {}),
}));
type FakeEntry = { id?: string; item?: string; text?: string; enabled?: boolean };
const native = vi.hoisted(() => ({ menus: [] as { items: FakeEntry[]; rid: number }[] }));
vi.mock('@tauri-apps/api/menu', () => ({
  Menu: {
    new: vi.fn(async ({ items }: { items: FakeEntry[] }) => {
      const menu = { items, rid: 60 + native.menus.length, close: vi.fn(async () => {}) };
      native.menus.push(menu);
      return menu;
    }),
  },
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(async () => {}), openUrl: vi.fn() }));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/path', () => ({ homeDir: vi.fn(async () => '/home/me'), appDataDir: vi.fn(), join: vi.fn() }));
// The platform comes from the user agent; jsdom's reads as Windows.
const userAgent = vi.spyOn(navigator, 'userAgent', 'get');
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
  resetFakes();
  settings.recentLimit = 5;
  userAgent.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
  vi.mocked(homeDir).mockResolvedValue('/home/me');
  vi.mocked(classifyPaths).mockReset();
  vi.mocked(classifyPaths).mockImplementation(async (paths) => paths.map(() => 'folder'));
  vi.mocked(normalizePath).mockClear();
});

function storeRecentFolders(folders: string[]) {
  fakeStore('recent.json').data.set('version', 1);
  fakeStore('recent.json').data.set('folders', folders);
}

async function showRecent() {
  const view = render(FilesPanel, { panelId: 'a' });
  await settle();
  flushSync();
  return view;
}

const entries = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('.recent li button')].map((button) => [
    button.querySelector('.recent-name')?.textContent,
    button.querySelector('.recent-path')?.textContent,
  ]);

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

describe("FilesPanel's Open This File's Folder, with no folder open", () => {
  function activeDoc(path: string | null) {
    docs.set('a', { id: 'a', path, text: '', savedText: '' } as DocState);
    onTestFinished(() => void docs.delete('a'));
  }

  it.each([
    ['en', "Open This File's Folder"],
    ['de', 'Ordner dieser Datei öffnen'],
  ])("offers it under Open Folder… when the active tab is a saved file, in '%s'", (tag, name) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    activeDoc('/home/me/notes/todo.md');
    const { container, getByRole } = render(FilesPanel, { panelId: 'a' });

    const buttons = [...container.querySelectorAll('.actions button')];
    expect(buttons.at(-1)).toBe(getByRole('button', { name }));
    expect(buttons.at(-1)!.getAttribute('title')).toBe('/home/me/notes');
  });

  it("opens the active file's folder in Files", async () => {
    activeDoc('/home/me/notes/todo.md');
    const { container, getByRole } = render(FilesPanel, { panelId: 'a' });

    await fireEvent.click(getByRole('button', { name: "Open This File's Folder" }));
    await settle();
    flushSync();

    expect(sidebar.folder).toBe('/home/me/notes');
    expect(container.querySelector('[role="tree"]')).not.toBeNull();
  });

  it('follows the active tab, and a second view of the same file', () => {
    activeDoc('/home/me/notes/todo.md');
    docs.set('b', { id: 'b', path: '/home/me/notes/drafts/b.md', text: '', savedText: '' } as DocState);
    onTestFinished(() => void docs.delete('b'));
    const { getByRole, rerender } = render(FilesPanel, { panelId: 'a' });
    expect(getByRole('button', { name: "Open This File's Folder" }).title).toBe('/home/me/notes');

    void rerender({ panelId: 'b~2' });
    flushSync();
    expect(getByRole('button', { name: "Open This File's Folder" }).title).toBe('/home/me/notes/drafts');
  });

  it('is not offered for an unsaved tab, or with no tab', () => {
    activeDoc(null);
    for (const panelId of ['a', null]) {
      const { queryByRole, unmount } = render(FilesPanel, { panelId });
      expect(queryByRole('button', { name: "Open This File's Folder" }), String(panelId)).toBeNull();
      unmount();
    }
  });

  it('shows a failed open in a dialog', async () => {
    activeDoc('/home/me/gone/todo.md');
    vi.mocked(normalizePath).mockRejectedValueOnce(failure('folders.notFound', 'gone'));
    const { getByRole } = render(FilesPanel, { panelId: 'a' });

    await fireEvent.click(getByRole('button', { name: "Open This File's Folder" }));
    await settle();

    expect(message).toHaveBeenCalledWith(expect.stringContaining('gone'), { title: 'Lintel', kind: 'error' });
  });
});

// jsdom lays nothing out, so the rules are checked.
describe('FilesPanel with no folder, laid out', () => {
  const source = () => readSource('src/lib/files/FilesPanel.svelte').replace(/\r\n/g, '\n');

  it('puts the line and its buttons in the middle of the panel', () => {
    expect(cssRule(source(), '.empty')).toMatch(/margin: auto 0;/);
    expect(cssRule(source(), '.empty .note')).toMatch(/text-align: center;/);
    expect(cssRule(source(), '.empty .actions')).toMatch(/align-items: center;/);
    const { container } = render(FilesPanel, { panelId: null });
    expect(container.querySelector('.empty .note')).not.toBeNull();
    expect(container.querySelector('.empty .actions')).not.toBeNull();
  });
});

// jsdom lays nothing out, so the rule is checked. Seen at 480 by 320 in German.
describe('FilesPanel in a small window', () => {
  it('scrolls inside the sidebar, so recent folders never run over the status bar', () => {
    const rule = cssRule(readSource('src/lib/files/FilesPanel.svelte').replace(/\r\n/g, '\n'), '.files');
    expect(rule).toMatch(/min-height: 0;/);
    expect(rule).toMatch(/overflow-y: auto;/);
  });
});

describe('FilesPanel recent folders (sidebar spec items 5 and 13)', () => {
  it.each([
    ['en', 'Recent folders'],
    ['de', 'Zuletzt geöffnete Ordner'],
  ])("lists them under a heading after Open Folder…, name over path with home as ~, in '%s'", async (tag, heading) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    storeRecentFolders(['/home/me/Documents/notes', '/srv/handbook']);

    const { container, getByRole } = await showRecent();

    const list = getByRole('list', { name: heading });
    expect(getByRole('heading', { name: heading })).not.toBeNull();
    expect(entries(container)).toEqual([
      ['notes', '~/Documents/notes'],
      ['handbook', '/srv/handbook'],
    ]);
    const openButton = container.querySelector('[data-sidebar-stop]')!;
    expect(openButton.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.querySelector('[data-sidebar-stop]')).toBeNull();
  });

  it('shows the path as it is on Windows', async () => {
    userAgent.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    vi.mocked(homeDir).mockResolvedValue('C:\\Users\\me');
    storeRecentFolders(['C:\\Users\\me\\notes']);

    const { container } = await showRecent();

    expect(entries(container)).toEqual([['notes', 'C:\\Users\\me\\notes']]);
  });

  it('shows the full path when the home folder cannot be found', async () => {
    vi.mocked(homeDir).mockRejectedValue(new Error('no home'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    storeRecentFolders(['/home/me/notes']);

    const { container } = await showRecent();

    expect(entries(container)).toEqual([['notes', '/home/me/notes']]);
  });

  it('shows at most 5, and at most the Recent files setting', async () => {
    storeRecentFolders(['/a', '/b', '/c', '/d', '/e']);
    settings.recentLimit = 20;
    const { container } = await showRecent();
    expect(entries(container).map(([name]) => name)).toEqual(['a', 'b', 'c', 'd', 'e']);

    settings.recentLimit = 2;
    await settle();
    flushSync();
    expect(entries(container).map(([name]) => name)).toEqual(['a', 'b']);
  });

  it('leaves out the list and its heading at a Recent files setting of 0', async () => {
    storeRecentFolders(['/a']);
    settings.recentLimit = 0;

    const { container, queryByRole } = await showRecent();

    expect(container.querySelector('.recent')).toBeNull();
    expect(queryByRole('heading')).toBeNull();
    expect(classifyPaths).not.toHaveBeenCalled();
  });

  it('leaves out the heading when there are no recent folders', async () => {
    const { container, queryByRole } = await showRecent();

    expect(container.querySelector('.recent')).toBeNull();
    expect(queryByRole('heading')).toBeNull();
  });

  it('opens the folder chosen from the list', async () => {
    storeRecentFolders(['/home/me/notes']);
    const { container, getByRole } = await showRecent();

    await fireEvent.click(getByRole('button', { name: /^notes/ }));
    await settle();
    flushSync();

    // As recorded: normalize_path can block on a dead mount (Ruling 74).
    expect(normalizePath).not.toHaveBeenCalled();
    expect(sidebar.folder).toBe('/home/me/notes');
    expect(container.querySelector('[role="tree"]')).not.toBeNull();
  });

  it('shows a recent folder found gone in a dialog, and drops it at once', async () => {
    storeRecentFolders(['/home/me/gone', '/home/me/notes']);
    const { container, getByRole } = await showRecent();
    vi.mocked(classifyPaths).mockImplementation(async (paths) => paths.map((p) => (p.endsWith('gone') ? 'missing' : 'folder')));

    await fireEvent.click(getByRole('button', { name: /^gone/ }));
    await settle();
    await settle();
    flushSync();

    expect(message).toHaveBeenCalledWith('Could not find the folder gone.', { title: 'Lintel', kind: 'error' });
    expect(sidebar.folder).toBeNull();
    expect(entries(container).map(([name]) => name)).toEqual(['notes']);
    expect(fakeStore('recent.json').data.get('folders')).toEqual(['/home/me/notes']);
  });

  it('keeps and shows a folder whose check ran out of time', async () => {
    storeRecentFolders(['/slow']);
    vi.mocked(classifyPaths).mockImplementation(async (paths) => paths.map(() => 'unknown'));

    const { container } = await showRecent();

    expect(entries(container).map(([name]) => name)).toEqual(['slow']);
    expect(fakeStore('recent.json').data.get('folders')).toEqual(['/slow']);
  });

  // Ruling 72: App asks for this on window focus (Ruling 74), so another window's folder shows.
  it('reads the list again when it may have changed', async () => {
    const { container } = await showRecent();
    expect(entries(container)).toEqual([]);

    storeRecentFolders(['/home/me/notes']);
    recentMayHaveChanged();
    await settle();
    flushSync();

    expect(entries(container)).toEqual([['notes', '~/notes']]);
  });

  it('hides the list at once when Recent files goes from 5 to 0', async () => {
    storeRecentFolders(['/home/me/notes']);
    const { container, queryByRole } = await showRecent();
    expect(entries(container)).toHaveLength(1);

    settings.recentLimit = 0;
    flushSync();

    expect(container.querySelector('.recent')).toBeNull();
    expect(queryByRole('heading')).toBeNull();
  });

  it('shows the newest read when an older one answers last', async () => {
    storeRecentFolders(['/old']);
    let finishFirst: (kinds: ('folder' | 'missing')[]) => void = () => {};
    vi.mocked(classifyPaths).mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)));
    const { container } = await showRecent();

    storeRecentFolders(['/new']);
    recentMayHaveChanged();
    await settle();
    finishFirst(['folder']);
    await settle();
    flushSync();

    expect(entries(container).map(([name]) => name)).toEqual(['new']);
  });

  it('checks nothing while a folder is open', async () => {
    await showFolder('/home/me/notes');
    storeRecentFolders(['/home/me/notes']);
    vi.mocked(classifyPaths).mockClear();

    recentMayHaveChanged();
    await settle();

    expect(classifyPaths).not.toHaveBeenCalled();
  });

  it('shows the folder just closed', async () => {
    const view = await showFolder('/home/me/notes');
    storeRecentFolders(['/home/me/notes']);

    closeFolder();
    await settle();
    flushSync();

    expect(entries(view.container)).toEqual([['notes', '~/notes']]);
  });

  it('makes each entry at least 24 by 24 px', async () => {
    storeRecentFolders(['/home/me/notes']);
    const { getByRole } = await showRecent();
    const style = getComputedStyle(getByRole('button', { name: /^notes/ }));

    expect(Math.max(px(style.height), px(style.minHeight))).toBeGreaterThanOrEqual(24);
    expect(Math.max(px(style.width), px(style.minWidth))).toBeGreaterThanOrEqual(24);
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

  it('says the open folder is no longer there once a watch reports it gone (spec item 9)', async () => {
    const { container } = await showFolder('/home/me/notes');
    expect(container.querySelector('[role="tree"]')).not.toBeNull();

    await applyFolderChange({ root: '/home/me/notes', paths: ['/home/me/notes'], rescan: false, rootGone: true });
    flushSync();

    expect(container.querySelector('.note')?.textContent?.trim()).toBe('This folder is no longer there.');
    expect(container.querySelector('[role="tree"]')).toBeNull();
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

  // Ruling 82: what had focus is gone, so focus stays in the panel, on the new tree.
  it('moves focus from a tree row to the new tree when a folder from outside replaces it', async () => {
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };
    const { container } = await showFolder('/home/me/notes');
    container.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]')!.focus();

    await openFolder('/home/me/other', { fromOutside: true });
    await settle();
    flushSync();
    await settle();

    const stop = container.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]');
    expect(stop?.textContent).toContain('b.md');
    expect(document.activeElement).toBe(stop);
  });

  it('moves focus from Open Folder… to the tree of a folder opened from outside', async () => {
    const { container, getByRole } = await showRecent();
    getByRole('button', { name: 'Open Folder…' }).focus();

    await openFolder('/home/me/notes', { fromOutside: true });
    await settle();
    flushSync();
    await settle();

    expect(document.activeElement).toBe(container.querySelector('[role="tree"] [tabindex="0"]'));
  });

  it('moves focus to Open Folder… when the folder from outside is gone', async () => {
    const { container } = await showFolder('/home/me/notes');
    container.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]')!.focus();

    await openFolder('/home/me/gone', { fromOutside: true });
    await settle();
    flushSync();
    await settle();

    expect(document.activeElement?.textContent).toBe('Open Folder…');
  });

  it('leaves focus where it was when a folder from outside opens with focus outside the panel', async () => {
    const outside = document.body.appendChild(document.createElement('button'));
    onTestFinished(() => outside.remove());
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };
    await showFolder('/home/me/notes');
    outside.focus();

    await openFolder('/home/me/other', { fromOutside: true });
    await settle();
    flushSync();
    await settle();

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

    const button = container.querySelector<HTMLElement>('.head button.collapse')!;
    expect(button.title).toBe(collapse);
    expect(button.getAttribute('aria-label')!.toLowerCase()).toContain(collapse.toLowerCase());
    expect(container.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe(tree);
  });

  it.each([
    ['en', 'New File', 'New Folder'],
    ['de', 'Neue Datei', 'Neuer Ordner'],
  ])("puts New File and New Folder before Collapse All, each named by its title, in '%s'", async (tag, newFile, newFolder) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const { container } = await showFolder('/home/me/notes');

    const buttons = [...container.querySelectorAll<HTMLElement>('.head button')];
    expect(buttons.map((button) => button.title)).toEqual([newFile, newFolder, tag === 'de' ? 'Alle einklappen' : 'Collapse All']);
    for (const button of buttons) expect(button.getAttribute('aria-label')!.toLowerCase()).toContain(button.title.toLowerCase());
  });

  it('makes New File and New Folder at least 24 by 24 px', async () => {
    const { getByRole } = await showFolder('/home/me/notes');
    for (const name of ['New File', 'New Folder']) {
      const style = getComputedStyle(getByRole('button', { name }));
      expect(Math.max(px(style.width), px(style.minWidth))).toBeGreaterThanOrEqual(24);
      expect(Math.max(px(style.height), px(style.minHeight))).toBeGreaterThanOrEqual(24);
    }
  });
});

describe('FilesPanel menus (sidebar spec item 15)', () => {
  const menuTexts = () => native.menus.map((menu) => menu.items.filter((e) => e.item !== 'Separator').map((e) => [e.text, e.enabled]));
  const contextMenu = (target: Element) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 });
    target.dispatchEvent(event);
    return event;
  };
  const HEADER = [
    ['New File', true],
    ['New Folder', true],
    ['Collapse All', true],
  ];

  beforeEach(() => {
    native.menus.length = 0;
    vi.mocked(popupMenu).mockClear();
  });

  it('shows New File, New Folder and Collapse All on the header, its buttons and the space below the rows', async () => {
    const { container } = await showFolder('/home/me/notes');

    for (const target of [container.querySelector('.head .name')!, container.querySelector('.head .collapse')!, container.querySelector('.files')!]) {
      native.menus.length = 0;
      const event = contextMenu(target);
      await settle();
      expect(event.defaultPrevented).toBe(true);
      expect(menuTexts()).toEqual([HEADER]);
    }
    expect(popupMenu).toHaveBeenCalledTimes(3);
  });

  it('shows one menu, the row’s, for a right-click on a row', async () => {
    const { container } = await showFolder('/home/me/notes');

    contextMenu(container.querySelector('[role="treeitem"] .name')!);
    await settle();

    expect(menuTexts().map((menu) => menu.map(([text]) => text))).toEqual([
      ['Open', 'Open to the Side', 'New File', 'New Folder', 'Rename…', 'Move to Trash', 'Reveal in Finder', 'Copy Path'],
    ]);
  });

  it('greys out New File and New Folder while the folder is gone', async () => {
    const { container } = await showFolder('/home/me/notes');
    folderTree.current!.rootGone = true;
    flushSync();

    contextMenu(container.querySelector('.head .name')!);
    await settle();

    expect(menuTexts()).toEqual([
      [
        ['New File', false],
        ['New Folder', false],
        ['Collapse All', true],
      ],
    ]);
  });

  it('leaves the New and Rename fields to the browser’s text menu (M2)', async () => {
    const { container } = await showFolder('/home/me/notes');

    startNew('file', null);
    flushSync();
    const newEvent = contextMenu(container.querySelector('[role="treeitem"].new input')!);
    await settle();
    cancelNew(false);
    flushSync();

    startRename(findNode('/home/me/notes/todo.md')!);
    flushSync();
    const renameEvent = contextMenu(container.querySelector('input.rename')!);
    await settle();
    cancelRename(false);

    expect([newEvent.defaultPrevented, renameEvent.defaultPrevented]).toEqual([false, false]);
    expect(native.menus).toHaveLength(0);
  });

  it('shows no Files menu with no folder open', async () => {
    const { container } = await showRecent();

    const event = contextMenu(container.querySelector('.files')!);
    await settle();

    expect(event.defaultPrevented).toBe(false);
    expect(native.menus).toHaveLength(0);
  });
});
