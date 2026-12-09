import { beforeEach, describe, expect, it, vi } from 'vitest';
import { open } from '@tauri-apps/plugin-dialog';
import { createDoc, docs } from '../docs/store.svelte';
import { setActiveDocSource } from '../editor/views';
import { listFolder, normalizePath } from '../ipc';
import { sidebar, sidebarFocus } from '../layout/sidebar.svelte';
import { fakeStore, resetFakes } from '../../test/fakes';
import { chooseFolder, closeFolder, openFolder, shortHome } from './folder';
import { folderTree, setTreeRoot } from './tree.svelte';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('../ipc', () => ({
  listFolder: vi.fn(async () => ({ entries: [], truncated: false })),
  normalizePath: vi.fn(async (path: string) => path),
}));

let active: string | null = null;
const recentFolders = () => fakeStore('recent.json').data.get('folders');

beforeEach(() => {
  vi.clearAllMocks();
  resetFakes();
  docs.clear();
  active = null;
  setActiveDocSource({ activePanelId: () => active });
  Object.assign(sidebar, { visible: true, folded: false, mode: 'outline', folder: null });
  sidebarFocus.wanted = false;
  setTreeRoot(null);
});

function tab(path: string) {
  return createDoc({ path, raw: '# x\n', hash: 'h', mode: 'edit' });
}

describe('openFolder (sidebar spec item 6)', () => {
  it('replaces the folder, keeps both tabs, and shows, unfolds and selects Files', async () => {
    const a = tab('/notes/a.md');
    const b = tab('/notes/b.md');
    Object.assign(sidebar, { visible: false, folded: true, mode: 'outline', folder: '/old' });
    setTreeRoot('/old');

    await openFolder('/new');

    expect(sidebar).toMatchObject({ visible: true, folded: false, mode: 'files', folder: '/new' });
    expect(sidebarFocus.wanted).toBe(true);
    expect(folderTree.current?.root).toBe('/new');
    expect(listFolder).toHaveBeenCalledWith('/new');
    expect([...docs.keys()]).toEqual([a.id, b.id]);
  });

  it('opens the normalised path', async () => {
    vi.mocked(normalizePath).mockResolvedValueOnce('/Users/me/notes');

    await openFolder('/Users/me/./notes/');

    expect(normalizePath).toHaveBeenCalledWith('/Users/me/./notes/');
    expect(sidebar.folder).toBe('/Users/me/notes');
  });

  it('with keepView leaves the sidebar shown as it was, and takes the saved path as it is (Ruling 57)', async () => {
    Object.assign(sidebar, { visible: true, folded: true, mode: 'outline' });

    await openFolder('/notes', { keepView: true });

    expect(sidebar).toMatchObject({ visible: true, folded: true, mode: 'outline', folder: '/notes' });
    expect(sidebarFocus.wanted).toBe(false);
    expect(normalizePath).not.toHaveBeenCalled();
    expect(folderTree.current?.root).toBe('/notes');
  });

  // Sidebar spec items 6 and 13: Open Folder…, a recent folder, argv, Finder and a drop all come here.
  it('records the normalised folder as the newest recent folder', async () => {
    await openFolder('/old');
    vi.mocked(normalizePath).mockResolvedValueOnce('/Users/me/notes');
    await openFolder('/Users/me/./notes/');

    expect(recentFolders()).toEqual(['/Users/me/notes', '/old']);
  });

  it('with keepView, as at session restore, leaves the recent folders as they were', async () => {
    fakeStore('recent.json').data.set('version', 1);
    fakeStore('recent.json').data.set('folders', ['/work', '/notes']);

    await openFolder('/notes', { keepView: true });

    expect(recentFolders()).toEqual(['/work', '/notes']);
    expect(fakeStore('recent.json').saves).toBe(0);
  });

  it('records nothing when the folder cannot be opened', async () => {
    vi.mocked(normalizePath).mockRejectedValueOnce(new Error('gone'));

    await expect(openFolder('/gone')).rejects.toThrow('gone');

    expect(recentFolders()).toBeUndefined();
  });

  it('lists the folder afresh when it is opened again', async () => {
    await openFolder('/notes');
    const first = folderTree.current;

    await openFolder('/notes');

    expect(folderTree.current).not.toBe(first);
    expect(listFolder).toHaveBeenCalledTimes(2);
  });
});

describe('closeFolder (sidebar spec item 6)', () => {
  it('clears the folder and its tree, and keeps the tabs', async () => {
    const a = tab('/notes/a.md');
    sidebar.folder = '/notes';
    setTreeRoot('/notes');

    closeFolder();

    expect(sidebar.folder).toBeNull();
    expect(folderTree.current).toBeNull();
    expect([...docs.keys()]).toEqual([a.id]);
  });
});

describe('chooseFolder (sidebar spec item 6)', () => {
  it("starts the picker in the window's folder", async () => {
    sidebar.folder = '/notes';
    active = tab('/elsewhere/a.md').id;

    await chooseFolder();

    expect(open).toHaveBeenCalledWith({ directory: true, multiple: false, defaultPath: '/notes' });
  });

  it.each([
    ['/notes/drafts/a.md', '/notes/drafts'],
    ['C:\\Users\\me\\notes\\a.md', 'C:\\Users\\me\\notes'],
    ['C:\\a.md', 'C:\\'],
    ['/a.md', '/'],
  ])("else in the active tab's folder: %s starts in %s", async (path, folder) => {
    active = tab(path).id;

    await chooseFolder();

    expect(open).toHaveBeenCalledWith({ directory: true, multiple: false, defaultPath: folder });
  });

  it('starts with no folder named when there is neither', async () => {
    await chooseFolder();

    expect(vi.mocked(open).mock.lastCall?.[0]).toEqual({ directory: true, multiple: false, defaultPath: undefined });
  });

  it('opens the chosen folder', async () => {
    vi.mocked(open).mockResolvedValueOnce('/picked');

    await chooseFolder();

    expect(sidebar).toMatchObject({ visible: true, mode: 'files', folder: '/picked' });
  });

  it('changes nothing on a cancel', async () => {
    Object.assign(sidebar, { visible: false, folded: true, mode: 'outline', folder: '/notes' });
    setTreeRoot('/notes');
    const tree = folderTree.current;
    vi.mocked(open).mockResolvedValueOnce(null);

    await chooseFolder();

    expect(sidebar).toMatchObject({ visible: false, folded: true, mode: 'outline', folder: '/notes' });
    expect(folderTree.current).toBe(tree);
    expect(normalizePath).not.toHaveBeenCalled();
  });
});

describe('shortHome (sidebar spec item 5)', () => {
  it.each([
    ['/Users/rob/notes', '/Users/rob', 'macos', '~/notes'],
    ['/Users/rob', '/Users/rob', 'macos', '~'],
    ['/Users/rob/notes', '/Users/rob/', 'macos', '~/notes'],
    ['/home/rob/work/handbook', '/home/rob', 'linux', '~/work/handbook'],
    ['/Users/rob2/notes', '/Users/rob', 'macos', '/Users/rob2/notes'],
    ['/srv/notes', '/Users/rob', 'linux', '/srv/notes'],
    ['/srv/notes', '/', 'linux', '/srv/notes'],
    ['/srv/notes', '', 'linux', '/srv/notes'],
    ['C:\\Users\\rob\\notes', 'C:\\Users\\rob', 'windows', 'C:\\Users\\rob\\notes'],
  ] as const)('shows %s, with home %s on %s, as %s', (path, home, platform, shown) => {
    expect(shortHome(path, home, platform)).toBe(shown);
  });
});
