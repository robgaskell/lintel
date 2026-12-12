import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { setTopLine, takeStartTopLine, topLineOf } from '../docs/cursor.svelte';
import { createDoc, docs, untitledCounter } from '../docs/store.svelte';
import { claimPath, classifyPaths, listFolder, normalizePath, pathsExist, readTextFile } from '../ipc';
import { folderTree, setTreeRoot } from '../files/tree.svelte';
import { openFolder } from '../files/folder';
import { sidebar, type SidebarState } from '../layout/sidebar.svelte';
import session024 from '../../test/session-0.2.4.json';
import { viewPanelId } from '../editor/views';
import { Workspace } from '../layout/workspace';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import type { Translation } from '../i18n/types';
import { calls, eventModule, fakeStore, resetFakes } from '../../test/fakes';
import { largeFileNotices } from './open';
import { setWorkspace } from './open';
import {
  FORGET_WINDOW,
  forgetWindowSession,
  forgetWindowSessionLater,
  listenForForgets,
  missingFolderNotice,
  missingNotice,
  restoreAllWindows,
  restoreWindow,
  saveWindowSession,
  scheduleWindowSave,
  toWindowSession,
  type WindowSession,
} from './session';
import { createAppWindow, docWindowLabels, setRestoring } from './windows';

vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/event', () => import('../../test/fakes').then((f) => f.eventModule));
vi.mock('../ipc', () => ({
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  normalizePath: vi.fn(async (path: string) => path),
  classifyPaths: vi.fn(),
  listFolder: vi.fn(async () => ({ entries: [], truncated: false })),
  watchFolder: vi.fn(async () => {}),
  unwatchFolder: vi.fn(async () => {}),
  pathsExist: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  claimPath: vi.fn(async () => null),
  frontendReady: vi.fn(async () => []),
  releasePath: vi.fn(async () => {}),
  setWindowAppearance: vi.fn(async () => {}),
}));
vi.mock('./windows', () => ({
  createAppWindow: vi.fn(async () => ({})),
  docWindowLabels: vi.fn(async () => ['main']),
  setRestoring: vi.fn(),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'main', setTheme: async () => {} }),
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ setBackgroundColor: async () => {} }),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), open: vi.fn(), save: vi.fn() }));

const store = () => fakeStore('session.json');
const fakeLayout = { grid: 'saved' };
const workspace = {
  toJSON: vi.fn(() => fakeLayout),
  fromJSON: vi.fn(),
  docIdsInOrder: vi.fn(() => [...docs.keys()]),
  panelIdsInOrder: vi.fn(() => [...docs.keys()]),
};

function fileDoc(path: string) {
  return createDoc({ path, raw: `# ${path}\n`, hash: 'h', mode: 'split' });
}

// A stored session, so it may carry the old outline* fields as well as the new ones.
function session(tabs: WindowSession['tabs'], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { label: 'main', layout: fakeLayout, tabs, ...extra };
}

beforeEach(() => {
  resetFakes();
  docs.clear();
  untitledCounter.n = 0;
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.width = 210;
  sidebar.mode = 'outline';
  sidebar.folder = null;
  setTreeRoot(null);
  vi.clearAllMocks();
  vi.mocked(pathsExist).mockImplementation(async (paths) => paths.map(() => true));
  vi.mocked(classifyPaths).mockImplementation(async (paths) => paths.map(() => 'folder'));
  vi.mocked(readTextFile).mockImplementation(async (path) => ({ text: `# ${path}\n`, hash: `h-${path}` }));
  vi.mocked(claimPath).mockResolvedValue(null);
  setWorkspace(workspace as unknown as Workspace);
});

afterEach(() => vi.useRealTimers());

describe('toWindowSession', () => {
  it('leaves out untitled docs and keeps pin, mode, topLine and the sidebar', () => {
    const a = fileDoc('/notes/a.md');
    a.pinned = true;
    a.mode = 'read';
    setTopLine(a.id, 42);
    createDoc({ path: null, raw: '', hash: '', mode: 'edit' });

    const side: SidebarState = { visible: false, folded: true, width: 300, mode: 'files', folder: null };
    const saved = toWindowSession(workspace as unknown as Workspace, side, 'w-1');

    expect(saved).toEqual({
      label: 'w-1',
      layout: fakeLayout,
      tabs: { [a.id]: { path: '/notes/a.md', pinned: true, mode: 'read', topLine: 42 } },
      sidebarVisible: false,
      sidebarFolded: true,
      sidebarWidth: 300,
      sidebarMode: 'files',
      folder: null,
    });
  });

  it("writes the window's folder (sidebar spec item 12)", () => {
    const side: SidebarState = { visible: true, folded: false, width: 210, mode: 'files', folder: '/Users/me/notes' };

    expect(toWindowSession(workspace as unknown as Workspace, side, 'main').folder).toBe('/Users/me/notes');
  });

  it('writes the sidebar fields and no outline field (sidebar spec item 12)', () => {
    const keys = Object.keys(toWindowSession(workspace, sidebar, 'main'));

    expect(keys).toEqual(expect.arrayContaining(['sidebarVisible', 'sidebarFolded', 'sidebarWidth', 'sidebarMode']));
    expect(keys.filter((key) => key.startsWith('outline'))).toEqual([]);
  });

  it('saves a fractional scroll line as a whole 1-based line', () => {
    const a = fileDoc('/notes/a.md');
    setTopLine(a.id, 7.6);
    expect(toWindowSession(workspace, sidebar, 'main').tabs[a.id].topLine).toBe(7);
  });

  it('saves each view under its panel id with its own line, a later view naming its doc (M4.3)', () => {
    const a = fileDoc('/notes/a.md');
    const b = fileDoc('/notes/b.md');
    const second = viewPanelId(a.id, 2);
    workspace.panelIdsInOrder.mockReturnValueOnce([a.id, b.id, second]);
    setTopLine(a.id, 3);
    setTopLine(second, 40);

    expect(toWindowSession(workspace, sidebar, 'main').tabs).toEqual({
      [a.id]: { path: '/notes/a.md', pinned: false, mode: 'split', topLine: 3 },
      [b.id]: { path: '/notes/b.md', pinned: false, mode: 'split', topLine: 1 },
      [second]: { path: '/notes/a.md', pinned: false, mode: 'split', topLine: 40, docId: a.id },
    });
  });

  it('saves only the later view of a doc whose first view has closed (M4.3)', () => {
    const a = fileDoc('/notes/a.md');
    const second = viewPanelId(a.id, 2);
    workspace.panelIdsInOrder.mockReturnValueOnce([second]);
    setTopLine(a.id, 3);
    setTopLine(second, 40);

    expect(toWindowSession(workspace, sidebar, 'main').tabs).toEqual({
      [second]: { path: '/notes/a.md', pinned: false, mode: 'split', topLine: 40, docId: a.id },
    });
  });
});

describe('saveWindowSession', () => {
  it("writes key window:w-1 and touches no other key", async () => {
    store().data.set('version', 1);
    store().data.set('window:main', { keep: true });
    await restoreWindow('w-1');
    fileDoc('/notes/a.md');
    calls.length = 0;

    await saveWindowSession('w-1');

    expect(calls).toEqual(['set session.json window:w-1', 'save session.json']);
    expect(store().data.get('window:main')).toEqual({ keep: true });
    expect(store().data.get('window:w-1')).toMatchObject({ label: 'w-1', layout: fakeLayout });
  });

  it('rewrites a session of another version as version 1 (Ruling 210)', async () => {
    store().data.set('version', 2);
    store().data.set('window:old', { shape: 'unknown' });
    await restoreWindow('w-2');
    fileDoc('/notes/a.md');

    await saveWindowSession('w-2');

    expect(store().data.get('version')).toBe(1);
    expect(store().data.has('window:old')).toBe(false);
    expect(store().data.has('window:w-2')).toBe(true);
  });

  it('writes nothing before the window has restored, so the saved session stays', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-3', session({}, { label: 'w-3' }));

    await saveWindowSession('w-3');

    expect(calls).toEqual([]);
  });

  it('saves 1 s after the last change, once (Ruling 209)', async () => {
    await restoreWindow('w-4');
    fileDoc('/notes/a.md');
    vi.useFakeTimers();
    scheduleWindowSave('w-4');
    await vi.advanceTimersByTimeAsync(600);
    scheduleWindowSave('w-4');
    await vi.advanceTimersByTimeAsync(999);
    expect(store().saves).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(store().saves).toBe(1);
    expect(store().data.has('window:w-4')).toBe(true);
  });

  it('saves the sidebar folded, its width and its mode (v0.2 item 8, sidebar spec item 12)', async () => {
    await restoreWindow('w-4b');
    fileDoc('/notes/a.md');
    sidebar.folded = true;
    sidebar.width = 333;
    sidebar.mode = 'files';

    await saveWindowSession('w-4b');

    expect(store().data.get('window:w-4b')).toMatchObject({
      sidebarVisible: true,
      sidebarFolded: true,
      sidebarWidth: 333,
      sidebarMode: 'files',
    });
  });

  it('saves the folder', async () => {
    await restoreWindow('w-4c');
    fileDoc('/notes/a.md');
    sidebar.folder = '/notes';

    await saveWindowSession('w-4c');

    expect(store().data.get('window:w-4c')).toMatchObject({ folder: '/notes' });
  });
});

describe('forgetWindowSession', () => {
  it('deletes only its own key and cancels a pending save', async () => {
    store().data.set('version', 1);
    store().data.set('window:main', { keep: true });
    await restoreWindow('w-5');
    fileDoc('/notes/a.md');
    await saveWindowSession('w-5');
    vi.useFakeTimers();
    scheduleWindowSave('w-5');

    await forgetWindowSession('w-5');
    await vi.advanceTimersByTimeAsync(2000);
    await saveWindowSession('w-5');

    expect(store().data.has('window:w-5')).toBe(false);
    expect(store().data.get('window:main')).toEqual({ keep: true });
  });
});

describe('restoreWindow', () => {
  it('reopens each tab under its saved id, with pin, mode and line, then lays them out', async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-6',
      session({ 'id-a': { path: '/a.md', pinned: true, mode: 'read', topLine: 12 } }, { outlineVisible: false }),
    );

    const result = await restoreWindow('w-6');

    expect(result).toEqual({ restored: 1, missing: [] });
    const a = docs.get('id-a');
    expect(a).toMatchObject({ path: '/a.md', pinned: true, mode: 'read', text: '# /a.md\n' });
    expect(workspace.fromJSON).toHaveBeenCalledWith(fakeLayout);
    expect(sidebar.visible).toBe(false);
    expect(toWindowSession(workspace, sidebar, 'w-6').tabs['id-a'].topLine).toBe(12);
    expect(vi.mocked(setRestoring).mock.calls).toEqual([[true], [false]]);
  });

  it('restores the outline collapsed and at its saved width (v0.2 item 8)', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-6b', session({}, { label: 'w-6b', outlineCollapsed: true, outlineWidth: 300 }));

    await restoreWindow('w-6b');

    expect(sidebar.folded).toBe(true);
    expect(sidebar.width).toBe(300);
  });

  it('restores a v0.1.0 session expanded at 210 px', async () => {
    sidebar.folded = true;
    sidebar.width = 400;
    store().data.set('version', 1);
    store().data.set('window:w-6c', { label: 'w-6c', layout: fakeLayout, tabs: {}, outlineVisible: true });

    await restoreWindow('w-6c');

    expect(sidebar.folded).toBe(false);
    expect(sidebar.width).toBe(210);
  });

  it('restores 210 px for a saved width outside 160-480, and expanded for a collapsed flag that is not true', async () => {
    sidebar.folded = true;
    sidebar.width = 400;
    store().data.set('version', 1);
    store().data.set('window:w-6d', { ...session({}, { label: 'w-6d', outlineWidth: 600 }), outlineCollapsed: 'yes' });

    await restoreWindow('w-6d');

    expect(sidebar.width).toBe(210);
    expect(sidebar.folded).toBe(false);
  });

  it('restores a v0.2.4 session as a visible, folded Outline sidebar at 300 px', async () => {
    sidebar.folder = '/stale';
    store().data.set('version', 1);
    store().data.set('window:w-024', session024);

    await restoreWindow('w-024');

    expect({ ...sidebar }).toEqual({ visible: true, folded: true, width: 300, mode: 'outline', folder: null });
    expect(docs.get('id-024')).toMatchObject({ path: '/notes/a.md', mode: 'split' });
  });

  it('restores a hidden sidebar from an old session with only outlineVisible false', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-6e', session({}, { label: 'w-6e', outlineVisible: false }));

    await restoreWindow('w-6e');

    expect(sidebar.visible).toBe(false);
  });

  it('lets sidebarVisible win over outlineVisible', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-6f', session({}, { label: 'w-6f', sidebarVisible: false, outlineVisible: true }));

    await restoreWindow('w-6f');

    expect(sidebar.visible).toBe(false);
  });

  it('lets sidebarVisible true win over outlineVisible false', async () => {
    sidebar.visible = false;
    store().data.set('version', 1);
    store().data.set('window:w-6k', session({}, { label: 'w-6k', sidebarVisible: true, outlineVisible: false }));

    await restoreWindow('w-6k');

    expect(sidebar.visible).toBe(true);
  });

  it.each([
    [
      'no old fields, to the defaults',
      {},
      { visible: true, folded: false, width: 210, mode: 'outline' },
    ],
    [
      'the old fields',
      { outlineVisible: false, outlineCollapsed: true, outlineWidth: 320 },
      { visible: false, folded: true, width: 320, mode: 'outline' },
    ],
  ])('falls back from sidebar fields of the wrong type to %s', async (_, old, restored) => {
    Object.assign(sidebar, { visible: !restored.visible, folded: !restored.folded, width: 400, mode: 'files' });
    store().data.set('version', 1);
    const wrong = { sidebarVisible: null, sidebarFolded: 'yes', sidebarWidth: '300', sidebarMode: 1 };
    store().data.set('window:w-6l', session({}, { label: 'w-6l', ...wrong, ...old }));

    await restoreWindow('w-6l');

    expect({ ...sidebar }).toEqual({ ...restored, folder: null });
  });

  it.each([
    ['hidden', { visible: false, folded: true, width: 320, mode: 'files' }],
    ['shown', { visible: true, folded: true, width: 333, mode: 'files' }],
  ] as const)('restores the folded Files sidebar it saved, %s', async (_, saved) => {
    await restoreWindow('w-6m');
    fileDoc('/notes/a.md');
    Object.assign(sidebar, saved);
    await saveWindowSession('w-6m');
    const stored = store().data.get('window:w-6m') as Record<string, unknown>;
    expect(Object.keys(stored).filter((key) => key.startsWith('outline'))).toEqual([]);
    Object.assign(sidebar, { visible: !saved.visible, folded: false, width: 210, mode: 'outline' });
    docs.clear();

    await restoreWindow('w-6m');

    expect({ ...sidebar }).toEqual({ ...saved, folder: null });
  });

  it('restores folded from an old session with only outlineCollapsed true', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-6g', session({}, { label: 'w-6g', outlineCollapsed: true }));

    await restoreWindow('w-6g');

    expect(sidebar.folded).toBe(true);
  });

  it('lets sidebarFolded win over outlineCollapsed', async () => {
    sidebar.folded = true;
    store().data.set('version', 1);
    store().data.set('window:w-6h', session({}, { label: 'w-6h', sidebarFolded: false, outlineCollapsed: true }));

    await restoreWindow('w-6h');

    expect(sidebar.folded).toBe(false);
  });

  it.each([
    ['only outlineWidth 999', 210, { outlineWidth: 999 }],
    ['only outlineWidth 300', 300, { outlineWidth: 300 }],
    ['sidebarWidth 250 and outlineWidth 300', 250, { sidebarWidth: 250, outlineWidth: 300 }],
    ['sidebarWidth 999 and outlineWidth 300', 300, { sidebarWidth: 999, outlineWidth: 300 }],
    ['sidebarWidth 999 and outlineWidth 999', 210, { sidebarWidth: 999, outlineWidth: 999 }],
  ])('restores the width from %s as %i px', async (_, width, fields) => {
    sidebar.width = 400;
    store().data.set('version', 1);
    store().data.set('window:w-6i', session({}, { label: 'w-6i', ...fields }));

    await restoreWindow('w-6i');

    expect(sidebar.width).toBe(width);
  });

  it.each([
    ["'files'", 'files', 'files'],
    ['missing', 'outline', undefined],
    ["'tree'", 'outline', 'tree'],
    ['7', 'outline', 7],
  ] as const)('restores a sidebarMode that is %s as %s', async (_, mode, saved) => {
    sidebar.mode = mode === 'files' ? 'outline' : 'files';
    store().data.set('version', 1);
    store().data.set('window:w-6j', session({}, { label: 'w-6j', sidebarMode: saved }));

    await restoreWindow('w-6j');

    expect(sidebar.mode).toBe(mode);
  });

  it('restores the rest when a file is gone, and returns the gone one in missing', async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-7',
      session({
        'id-a': { path: '/a.md', pinned: false, mode: 'split', topLine: 1 },
        'id-gone': { path: '/gone.md', pinned: false, mode: 'split', topLine: 1 },
        'id-c': { path: '/c.md', pinned: false, mode: 'edit', topLine: 3 },
      }),
    );
    vi.mocked(pathsExist).mockImplementation(async (paths) => paths.map((p) => p !== '/gone.md'));

    const result = await restoreWindow('w-7');

    expect(result).toEqual({ restored: 2, missing: ['/gone.md'] });
    expect([...docs.keys()].sort()).toEqual(['id-a', 'id-c']);
    expect(readTextFile).not.toHaveBeenCalledWith('/gone.md');
  });

  it('restores a later view as a view of its doc with its own line, reading the file once (M4.3)', async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-13',
      session({
        v1: { path: '/v1.md', pinned: true, mode: 'read', topLine: 4 },
        'v1~2': { path: '/v1.md', pinned: true, mode: 'read', topLine: 30, docId: 'v1' },
      }),
    );

    const result = await restoreWindow('w-13');

    expect(result).toEqual({ restored: 1, missing: [] });
    expect([...docs.keys()]).toEqual(['v1']);
    expect(docs.get('v1')).toMatchObject({ path: '/v1.md', pinned: true, mode: 'read' });
    expect(readTextFile).toHaveBeenCalledTimes(1);
    expect(takeStartTopLine('v1')).toBe(4);
    expect(takeStartTopLine('v1~2')).toBe(30);
  });

  it('restores a doc whose first view had closed from its later view alone (M4.3)', async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-14',
      session({ 'v2~2': { path: '/v2.md', pinned: false, mode: 'edit', topLine: 30, docId: 'v2' } }),
    );

    expect(await restoreWindow('w-14')).toEqual({ restored: 1, missing: [] });
    expect([...docs.keys()]).toEqual(['v2']);
    expect(takeStartTopLine('v2~2')).toBe(30);
    expect(takeStartTopLine('v2')).toBeUndefined();
  });

  it("takes a doc's pin and mode from its first view's tab, wherever that tab is listed (M4.3)", async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-17',
      session({
        'v5~2': { path: '/v5.md', pinned: false, mode: 'edit', topLine: 1, docId: 'v5' },
        v5: { path: '/v5.md', pinned: true, mode: 'read', topLine: 1 },
      }),
    );

    await restoreWindow('w-17');

    expect(docs.get('v5')).toMatchObject({ pinned: true, mode: 'read' });
  });

  it('gives a "~" key whose docId does not match it a new doc id, like one with no docId', async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-18',
      session({ 'v6~2': { path: '/v6.md', pinned: false, mode: 'edit', topLine: 1, docId: 'other' } }),
    );

    await restoreWindow('w-18');

    const [doc] = [...docs.values()];
    expect(docs.size).toBe(1);
    expect(doc.path).toBe('/v6.md');
    expect([doc.id.includes('~'), doc.id === 'v6', doc.id === 'other']).toEqual([false, false, false]);
  });

  it('counts a gone file once however many views it had (M4.3)', async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-15',
      session({
        v3: { path: '/gone.md', pinned: false, mode: 'split', topLine: 1 },
        'v3~2': { path: '/gone.md', pinned: false, mode: 'split', topLine: 9, docId: 'v3' },
        'v3~3': { path: '/gone.md', pinned: false, mode: 'split', topLine: 2, docId: 'v3' },
      }),
    );
    vi.mocked(pathsExist).mockImplementation(async (paths) => paths.map((p) => p !== '/gone.md'));

    expect(await restoreWindow('w-15')).toEqual({ restored: 0, missing: ['/gone.md'] });
    expect(docs.size).toBe(0);
  });

  it('ignores a store with version 2 (fresh start) without throwing', async () => {
    store().data.set('version', 2);
    store().data.set('window:w-8', session({ 'id-a': { path: '/a.md', pinned: false, mode: 'split', topLine: 1 } }));

    await expect(restoreWindow('w-8')).resolves.toEqual({ restored: 0, missing: [] });
    await expect(restoreAllWindows()).resolves.toBeUndefined();

    expect(docs.size).toBe(0);
    expect(workspace.fromJSON).not.toHaveBeenCalled();
    expect(createAppWindow).not.toHaveBeenCalled();
  });

  it('leaves a file another window already shows to that window', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-9', session({ 'id-a': { path: '/a.md', pinned: false, mode: 'split', topLine: 1 } }));
    vi.mocked(claimPath).mockResolvedValue('main');

    expect(await restoreWindow('w-9')).toEqual({ restored: 0, missing: [] });
    expect(readTextFile).not.toHaveBeenCalled();
  });

  it('never records restored files in Open Recent and shows no dialog', async () => {
    const { message } = await import('@tauri-apps/plugin-dialog');
    store().data.set('version', 1);
    store().data.set('window:w-10', session({ 'id-a': { path: '/a.md', pinned: false, mode: 'split', topLine: 1 } }));
    vi.mocked(readTextFile).mockRejectedValue(new Error('not UTF-8'));

    expect(await restoreWindow('w-10')).toEqual({ restored: 0, missing: ['/a.md'] });
    expect(message).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.includes('recent.json'))).toEqual([]);
  });
});

describe('restoreAllWindows', () => {
  it('opens every saved window but main and Settings', async () => {
    store().data.set('version', 1);
    for (const label of ['main', 'w-1', 'w-2', 'settings']) store().data.set(`window:${label}`, session({}));
    vi.mocked(docWindowLabels).mockResolvedValue(['main', 'w-2']);

    await restoreAllWindows();

    expect(vi.mocked(createAppWindow).mock.calls).toEqual([['w-1']]);
  });
});

describe('restoring the folder (sidebar spec item 12)', () => {
  it('restores a folder saved in Outline and folded, still in Outline and folded', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-f1', session({}, { label: 'w-f1', sidebarMode: 'outline', sidebarFolded: true, folder: '/notes' }));

    const result = await restoreWindow('w-f1');

    expect({ ...sidebar }).toMatchObject({ visible: true, folded: true, mode: 'outline', folder: '/notes' });
    expect(result.missingFolder).toBeUndefined();
    expect(classifyPaths).toHaveBeenCalledWith(['/notes']);
  });

  it('restores the tree of a folder saved in Files', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-f2', session({}, { label: 'w-f2', sidebarMode: 'files', folder: '/notes' }));

    await restoreWindow('w-f2');

    expect(sidebar).toMatchObject({ mode: 'files', folder: '/notes' });
    expect(folderTree.current?.root).toBe('/notes');
    expect(listFolder).toHaveBeenCalledWith('/notes');
  });

  it('leaves the recent folders unchanged, in the same order (sidebar spec item 13)', async () => {
    const recent = fakeStore('recent.json');
    recent.data.set('version', 1);
    recent.data.set('folders', ['/work', '/notes']);
    store().data.set('version', 1);
    store().data.set('window:w-fr', session({}, { label: 'w-fr', folder: '/notes' }));

    await restoreWindow('w-fr');

    expect(sidebar.folder).toBe('/notes');
    expect(recent.data.get('folders')).toEqual(['/work', '/notes']);
    expect(recent.saves).toBe(0);
  });

  // normalize_path blocks with no time limit, so a dead mount would hold up the restore.
  it('never normalises the saved folder (Ruling 57)', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-f3', session({}, { label: 'w-f3', folder: '/notes' }));

    await restoreWindow('w-f3');

    expect(normalizePath).not.toHaveBeenCalled();
  });

  it.each(['missing', 'file'] as const)('drops a folder that is now %s and returns it as missing', async (kind) => {
    vi.mocked(classifyPaths).mockResolvedValueOnce([kind]);
    store().data.set('version', 1);
    store().data.set('window:w-f4', session({ 'id-a': { path: '/a.md', pinned: false, mode: 'edit', topLine: 1 } }, { label: 'w-f4', folder: '/Users/me/notes' }));

    const result = await restoreWindow('w-f4');

    expect(sidebar.folder).toBeNull();
    expect(folderTree.current).toBeNull();
    expect(result).toEqual({ restored: 1, missing: [], missingFolder: '/Users/me/notes' });
    expect(workspace.fromJSON).toHaveBeenCalledWith(fakeLayout);
  });

  it('keeps a folder whose check ran out of time, so listing it reports any problem', async () => {
    vi.mocked(classifyPaths).mockResolvedValueOnce(['unknown']);
    store().data.set('version', 1);
    store().data.set('window:w-f5', session({}, { label: 'w-f5', folder: '/Volumes/share/notes' }));

    const result = await restoreWindow('w-f5');

    expect(sidebar.folder).toBe('/Volumes/share/notes');
    expect(folderTree.current?.root).toBe('/Volumes/share/notes');
    expect(result.missingFolder).toBeUndefined();
  });

  it('logs why the check of the saved folder failed', async () => {
    const failure = new Error('no answer');
    vi.mocked(classifyPaths).mockRejectedValueOnce(failure);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    store().data.set('version', 1);
    store().data.set('window:w-f6', session({}, { label: 'w-f6', folder: '/notes' }));

    await restoreWindow('w-f6');

    expect(error).toHaveBeenCalledWith('Could not check the saved folder:', failure);
  });

  it('keeps the folder and still lays out the tabs when the check fails (Ruling 57)', async () => {
    vi.mocked(classifyPaths).mockRejectedValueOnce(new Error('no answer'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    store().data.set('version', 1);
    store().data.set('window:w-f6', session({}, { label: 'w-f6', folder: '/notes' }));

    const result = await restoreWindow('w-f6');

    expect(workspace.fromJSON).toHaveBeenCalledWith(fakeLayout);
    expect(sidebar.folder).toBe('/notes');
    expect(result.missingFolder).toBeUndefined();
  });

  it.each([
    ['no folder field', {}],
    ['a folder that is not a path', { folder: 42 }],
    ['an empty folder', { folder: '' }],
  ])('restores no folder from a session with %s, and checks nothing', async (_name, extra) => {
    sidebar.folder = '/stale';
    store().data.set('version', 1);
    store().data.set('window:w-f7', session({}, { label: 'w-f7', ...extra }));

    const result = await restoreWindow('w-f7');

    expect(sidebar.folder).toBeNull();
    expect(classifyPaths).not.toHaveBeenCalled();
    expect(result.missingFolder).toBeUndefined();
  });
});

describe('a folder opened while the restore runs (Ruling 64)', () => {
  it('stays open when the session saved no folder', async () => {
    let checked = () => {};
    vi.mocked(pathsExist).mockImplementationOnce((paths) => new Promise((resolve) => (checked = () => resolve(paths.map(() => true)))));
    store().data.set('version', 1);
    store().data.set('window:w-r1', session({ 'id-a': { path: '/a.md', pinned: false, mode: 'edit', topLine: 1 } }, { label: 'w-r1' }));

    const restoring = restoreWindow('w-r1');
    await vi.waitFor(() => expect(pathsExist).toHaveBeenCalled());
    sidebar.folder = '/mine';
    setTreeRoot('/mine');
    checked();
    const result = await restoring;

    expect(sidebar.folder).toBe('/mine');
    expect(folderTree.current?.root).toBe('/mine');
    expect(result.missingFolder).toBeUndefined();
  });

  it('wins over the saved folder', async () => {
    let classified = () => {};
    vi.mocked(classifyPaths).mockImplementationOnce((paths) => new Promise((resolve) => (classified = () => resolve(paths.map(() => 'folder')))));
    store().data.set('version', 1);
    store().data.set('window:w-r2', session({}, { label: 'w-r2', folder: '/notes' }));

    const restoring = restoreWindow('w-r2');
    await vi.waitFor(() => expect(classifyPaths).toHaveBeenCalled());
    sidebar.folder = '/mine';
    setTreeRoot('/mine');
    classified();
    await restoring;

    expect(sidebar.folder).toBe('/mine');
    expect(folderTree.current?.root).toBe('/mine');
    expect(listFolder).not.toHaveBeenCalledWith('/notes');
    expect(workspace.fromJSON).toHaveBeenCalledWith(fakeLayout);
  });
});

// Ruling 82: a folder from outside keeps Files shown, whenever in the restore it lands.
describe('a folder opened from outside while the restore runs (Ruling 82)', () => {
  const saved = () =>
    session({ 'id-a': { path: '/a.md', pinned: false, mode: 'edit', topLine: 1 } }, {
      label: 'w-o',
      folder: '/notes',
      sidebarVisible: false,
      sidebarFolded: true,
      sidebarMode: 'outline',
    });
  const filesShown = { visible: true, folded: false, mode: 'files', folder: '/out' };

  it('wins when it lands while the session is still being read', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-o', saved());
    const get = store().get.bind(store());
    let read = () => {};
    const reading = new Promise<void>((resolve) => (read = resolve));
    vi.spyOn(store(), 'get').mockImplementation(async (key) => {
      if (key === 'window:w-o') await reading;
      return get(key);
    });

    const restoring = restoreWindow('w-o');
    await openFolder('/out', { fromOutside: true });
    read();
    const result = await restoring;

    expect({ ...sidebar }).toMatchObject(filesShown);
    expect(folderTree.current?.root).toBe('/out');
    expect(listFolder).not.toHaveBeenCalledWith('/notes');
    expect(result.missingFolder).toBeUndefined();
  });

  it('keeps Files shown when it lands while the tabs are restored', async () => {
    let checked = () => {};
    vi.mocked(pathsExist).mockImplementationOnce((paths) => new Promise((resolve) => (checked = () => resolve(paths.map(() => true)))));
    store().data.set('version', 1);
    store().data.set('window:w-o', saved());

    const restoring = restoreWindow('w-o');
    await vi.waitFor(() => expect(pathsExist).toHaveBeenCalled());
    await openFolder('/out', { fromOutside: true });
    checked();
    await restoring;

    expect({ ...sidebar }).toMatchObject(filesShown);
    expect(folderTree.current?.root).toBe('/out');
    expect(listFolder).not.toHaveBeenCalledWith('/notes');
  });

  it('wins when it is still being checked as the restore reaches the folder', async () => {
    let normalised = () => {};
    vi.mocked(normalizePath).mockImplementationOnce((path) => new Promise((resolve) => (normalised = () => resolve(path))));
    store().data.set('version', 1);
    store().data.set('window:w-o', saved());

    const restoring = restoreWindow('w-o');
    const opening = openFolder('/out', { fromOutside: true });
    await restoring;
    normalised();
    await opening;

    expect({ ...sidebar }).toMatchObject(filesShown);
    expect(folderTree.current?.root).toBe('/out');
    expect(listFolder).not.toHaveBeenCalledWith('/notes');
  });
});

describe('saving a window with a folder and no tabs (sidebar spec item 12)', () => {
  it('keeps the key of a window other than main that has a folder', async () => {
    store().data.set('version', 1);
    await restoreWindow('w-22');
    docs.clear();
    sidebar.folder = '/notes';

    await saveWindowSession('w-22');

    expect(store().data.get('window:w-22')).toMatchObject({ label: 'w-22', tabs: {}, folder: '/notes' });
  });
});

describe('missingFolderNotice', () => {
  it("names the folder by its own name, in the UI language", () => {
    expect(missingFolderNotice('/Users/me/notes')).toBe('The folder notes from last session was not found.');
    expect(missingFolderNotice('C:\\Users\\me\\notes')).toBe('The folder notes from last session was not found.');

    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    expect(missingFolderNotice('/Users/me/notes')).toBe('Der Ordner notes aus der letzten Sitzung wurde nicht gefunden.');
  });
});

describe('missingNotice', () => {
  it('counts the files in words (Ruling 212)', () => {
    expect(missingNotice(1)).toBe('1 file from last session was not found');
    expect(missingNotice(3)).toBe('3 files from last session were not found');
  });

  it("uses the language's plural forms: one for 1 file, other for 3", () => {
    registerLanguage({
      tag: 'en-XB',
      nativeName: 'XB',
      messages: { 'notice.missingFromSession': { one: 'one: {n}', other: 'other: {n}' } } as Translation,
    });
    setUiLanguage('en-XB');
    onTestFinished(() => setUiLanguage('en'));

    expect([missingNotice(1), missingNotice(3)]).toEqual(['one: 1', 'other: 3']);
  });
});

describe('a real Workspace round trip', () => {
  let host: HTMLElement;
  let ws: Workspace;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    ws = new Workspace(host);
    setWorkspace(ws);
  });

  afterEach(() => {
    ws.dispose();
    host.remove();
  });

  it('gives a saved tab whose id holds "~" a new doc id, so the tab closes like any other (M4.1)', async () => {
    store().data.set('version', 1);
    store().data.set(
      'window:w-12',
      session({ 'x~2': { path: '/x.md', pinned: false, mode: 'edit', topLine: 4 } }, { label: 'w-12', layout: { grid: 'broken' } }),
    );

    await restoreWindow('w-12');

    expect(docs.has('x~2')).toBe(false);
    const [doc] = [...docs.values()];
    expect(doc).toMatchObject({ path: '/x.md' });
    expect(doc.id).not.toContain('~');
    expect(ws.panelIdsInOrder()).toEqual([doc.id]);
    expect(topLineOf(doc.id)).toBe(4);
    expect(await ws.closeDoc(doc.id)).toBe(true);
    expect(ws.panelIdsInOrder()).toEqual([]);
  });

  it('brings back both views of a doc in their groups with their own lines, also once only the later one is left (M4.3)', async () => {
    const relaunch = async () => {
      ws.dispose();
      docs.clear();
      ws = new Workspace(host);
      setWorkspace(ws);
      await restoreWindow('w-16');
      flushSync();
    };
    const a = fileDoc('/a.md');
    const b = fileDoc('/b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    const second = ws.split(a.id, 'right')!;
    flushSync();
    setTopLine(a.id, 3);
    setTopLine(second, 7);
    await restoreWindow('w-16');
    await saveWindowSession('w-16');
    const panels = ws.panelIdsInOrder();
    setTopLine(a.id, 1);
    setTopLine(second, 1);

    await relaunch();

    expect(panels).toEqual([a.id, b.id, second]);
    expect(ws.panelIdsInOrder()).toEqual(panels);
    expect(ws.groupCount()).toBe(2);
    expect([...docs.keys()].sort()).toEqual([a.id, b.id].sort());
    expect(topLineOf(a.id)).toBe(3);
    expect(topLineOf(second)).toBe(7);

    await ws.closeView(a.id);
    await saveWindowSession('w-16');
    setTopLine(second, 1);
    await relaunch();

    expect(ws.panelIdsInOrder()).toEqual([b.id, second]);
    expect(ws.groupCount()).toBe(2);
    expect(docs.has(a.id)).toBe(true);
    expect(topLineOf(second)).toBe(7);
  });

  it('brings back every tab and split, untitled left out', async () => {
    const a = fileDoc('/a.md');
    const b = fileDoc('/b.md');
    const c = fileDoc('/c.md');
    const untitled = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    for (const doc of [a, b, c, untitled]) ws.openDoc(doc);
    ws.split(b.id, 'right');
    await restoreWindow('w-11');
    await saveWindowSession('w-11');
    const order = ws.docIdsInOrder().filter((id) => id !== untitled.id);

    // Relaunch: a fresh window with no docs.
    ws.dispose();
    docs.clear();
    ws = new Workspace(host);
    setWorkspace(ws);
    await restoreWindow('w-11');

    expect(ws.groupCount()).toBe(2);
    expect(ws.docIdsInOrder()).toEqual(order);
    expect(docs.has(untitled.id)).toBe(false);
  });
});

describe('saving a window with no tabs (Ruling 220)', () => {
  it('removes the key of a window other than main instead of saving it empty', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-20', session({ old: { path: '/old.md', pinned: false, mode: 'edit', topLine: 1 } }));
    await restoreWindow('w-21');
    store().data.set('window:w-21', { stale: true });
    docs.clear();
    createDoc({ path: null, raw: '', hash: '', mode: 'edit' });

    await saveWindowSession('w-21');

    expect(store().data.has('window:w-21')).toBe(false);
  });

  it('still saves main with no tabs', async () => {
    store().data.set('version', 1);
    await restoreWindow('main');
    docs.clear();

    await saveWindowSession('main');

    expect(store().data.get('window:main')).toMatchObject({ label: 'main', tabs: {} });
  });
});

describe('a save still writing when its window is forgotten (Ruling 235)', () => {
  it('runs the forget after the save, so the key stays deleted', async () => {
    store().data.set('version', 1);
    await restoreWindow('w-60');
    fileDoc('/notes/a.md');
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const realSet = store().set.bind(store());
    vi.spyOn(store(), 'set').mockImplementationOnce(async (key, value) => {
      await held;
      return realSet(key, value);
    });

    const saving = saveWindowSession('w-60');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const forgetting = forgetWindowSession('w-60');
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([saving, forgetting]);

    expect(store().data.has('window:w-60')).toBe(false);
  });
});

describe('forgetting a closed window (Ruling 220)', () => {
  async function closedWindowKey(label: string) {
    store().data.set('version', 1);
    store().data.set(`window:${label}`, session({}, { label }));
  }

  it('forgets the key 2 s after the window closes, while this window stays open', async () => {
    vi.useFakeTimers();
    await closedWindowKey('w-30');
    listenForForgets('main');
    await vi.advanceTimersByTimeAsync(0);

    await forgetWindowSessionLater('w-30');
    await vi.advanceTimersByTimeAsync(1999);
    expect(store().data.has('window:w-30')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);

    expect(store().data.has('window:w-30')).toBe(false);
  });

  it('keeps the key when this window closes too within the 2 s, as on a quit', async () => {
    vi.useFakeTimers();
    await closedWindowKey('w-31');
    const stop = listenForForgets('main');
    await vi.advanceTimersByTimeAsync(0);

    await eventModule.emit(FORGET_WINDOW, { label: 'w-31' });
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(5000);

    expect(store().data.has('window:w-31')).toBe(true);
  });

  it("does not drop this window's own pending save", async () => {
    vi.useFakeTimers();
    await closedWindowKey('w-32');
    await restoreWindow('w-33');
    fileDoc('/notes/a.md');
    scheduleWindowSave('w-33');

    await forgetWindowSession('w-32');
    await vi.advanceTimersByTimeAsync(1000);

    expect(store().data.has('window:w-33')).toBe(true);
  });
});

describe('a failed restore (Ruling 222)', () => {
  it('keeps the stored session until the user changes something', async () => {
    vi.useFakeTimers();
    const saved = session({ 'id-a': { path: '/a.md', pinned: false, mode: 'split', topLine: 1 } }, { label: 'w-40' });
    store().data.set('version', 1);
    store().data.set('window:w-40', saved);
    vi.mocked(pathsExist).mockRejectedValueOnce(new Error('ipc down'));
    // The mount-time save, scheduled before the restore ran.
    scheduleWindowSave('w-40');

    await expect(restoreWindow('w-40')).rejects.toThrow('ipc down');
    await vi.advanceTimersByTimeAsync(1000);
    await saveWindowSession('w-40');
    expect(store().data.get('window:w-40')).toEqual(saved);

    fileDoc('/notes/new.md');
    scheduleWindowSave('w-40');
    await vi.advanceTimersByTimeAsync(1000);
    expect(store().data.get('window:w-40')).not.toEqual(saved);
  });
});

describe('restoring a large file (Ruling 222)', () => {
  it('opens it in Edit with the large-file notice', async () => {
    store().data.set('version', 1);
    store().data.set('window:w-41', session({ big: { path: '/big.md', pinned: false, mode: 'read', topLine: 1 } }));
    vi.mocked(readTextFile).mockResolvedValue({ text: 'x'.repeat(2_000_001), hash: 'h' });

    await restoreWindow('w-41');

    expect(docs.get('big')?.mode).toBe('edit');
    expect(largeFileNotices.has('big')).toBe(true);
  });
});

// Fresh modules: the gate is one promise per window, settled once.
describe('the show gate (Ruling 205)', () => {
  async function freshSession() {
    vi.resetModules();
    const session = await import('./session');
    const open = await import('./open');
    open.setWorkspace(workspace as unknown as Workspace);
    return { session };
  }

  async function settles(promise: Promise<void>): Promise<boolean> {
    const later = new Promise<false>((resolve) => setTimeout(() => resolve(false), 20));
    return Promise.race([promise.then(() => true as const), later]);
  }

  it('opens for main once its restore is done, with or without a session', async () => {
    const { session } = await freshSession();
    const gate = session.whenRestored();
    expect(await settles(gate)).toBe(false);

    await session.restoreWindow('main');

    expect(await settles(gate)).toBe(true);
  });

  it('stays shut for a new window with no session, which waits for its doc instead', async () => {
    const { session } = await freshSession();

    await session.restoreWindow('w-50');

    expect(await settles(session.whenRestored())).toBe(false);
  });

  it('opens for a window that had a session', async () => {
    const { session } = await freshSession();
    // The store module the fresh session module sees.
    const { load } = await import('@tauri-apps/plugin-store');
    const fresh = await load('session.json');
    await fresh.set('version', 1);
    await fresh.set('window:w-51', { label: 'w-51', layout: {}, tabs: {}, outlineVisible: true });

    await session.restoreWindow('w-51');

    expect(await settles(session.whenRestored())).toBe(true);
  });
});
