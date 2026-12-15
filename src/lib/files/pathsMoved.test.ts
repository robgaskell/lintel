import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDoc, docs, onDocMoved, saveDoc, setDocHooks } from '../docs/store.svelte';
import { watchFolder, writeTextFile } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import { currentPlatform } from '../os/platform';
import { recordRecent, recordRecentFolder, replaceRecentPaths } from '../os/recent';
import { eventModule, fakeStore, listenCalls, resetFakes } from '../../test/fakes';
import { applyPathsMoved, listenForPathsMoved, PATHS_MOVED } from './pathsMoved';
import { folderTree, setTreeRoot } from './tree.svelte';

vi.mock('@tauri-apps/api/event', () => import('../../test/fakes').then((f) => f.eventModule));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock('../ipc', () => ({
  claimPath: vi.fn(async () => null),
  releasePath: vi.fn(async () => {}),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => 'h-saved'),
  listFolder: vi.fn(async () => ({ entries: [], truncated: false })),
  normalizePath: vi.fn(async (path: string) => path),
  classifyPaths: vi.fn(async (paths: string[]) => paths.map(() => 'folder')),
  watchFolder: vi.fn(async () => {}),
  unwatchFolder: vi.fn(async () => {}),
}));
vi.mock('../os/recent', async (importOriginal) => {
  const real = await importOriginal<typeof import('../os/recent')>();
  return {
    ...real,
    recordRecent: vi.fn(real.recordRecent),
    recordRecentFolder: vi.fn(real.recordRecentFolder),
    replaceRecentPaths: vi.fn(real.replaceRecentPaths),
  };
});
vi.mock('../os/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../os/platform')>()),
  currentPlatform: vi.fn(() => 'macos'),
}));

const move = (from: string, to: string) => ({ moves: [{ from, to }] });

beforeEach(() => {
  vi.clearAllMocks();
  resetFakes();
  docs.clear();
  Object.assign(sidebar, { visible: true, folded: false, mode: 'outline', folder: null });
  setTreeRoot(null);
});

describe('applyPathsMoved (sidebar spec item 10)', () => {
  it('moves each doc under a renamed folder, keeping its unsaved edits, and a save then writes there', async () => {
    const saved: string[] = [];
    setDocHooks({ placed: () => {}, removed: () => {}, saved: (doc, old) => saved.push(`${old} -> ${doc.path}`) });
    const movedDocs: string[] = [];
    const stop = onDocMoved((doc) => movedDocs.push(doc.id));
    try {
      const a = createDoc({ path: '/n/notes/a.md', raw: 'a\n', hash: 'ha', mode: 'edit' });
      const deep = createDoc({ path: '/n/notes/sub/deep.md', raw: 'd\n', hash: 'hd', mode: 'edit' });
      a.text = 'edited\n';

      applyPathsMoved(move('/n/notes', '/n/ideas'));

      expect([a.path, a.title, deep.path, deep.title]).toEqual([
        '/n/ideas/a.md',
        'a.md',
        '/n/ideas/sub/deep.md',
        'deep.md',
      ]);
      expect([a.text, a.savedText, a.diskHash]).toEqual(['edited\n', 'a\n', 'ha']);
      expect(saved).toEqual(['/n/notes/a.md -> /n/ideas/a.md', '/n/notes/sub/deep.md -> /n/ideas/sub/deep.md']);
      expect(movedDocs).toEqual([a.id, deep.id]);

      await saveDoc(a.id);
      expect(writeTextFile).toHaveBeenCalledExactlyOnceWith('/n/ideas/a.md', 'edited\n', 'ha');
    } finally {
      stop();
      setDocHooks(null);
    }
  });

  it('leaves alone a doc under no move, a sibling whose name only starts the same, and an untitled doc', () => {
    const other = createDoc({ path: '/n/other/b.md', raw: 'b\n', hash: 'hb', mode: 'edit' });
    const sibling = createDoc({ path: '/n/notes2/c.md', raw: 'c\n', hash: 'hc', mode: 'edit' });
    const untitled = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    const inside = createDoc({ path: '/n/notes/a.md', raw: 'a\n', hash: 'ha', mode: 'edit' });
    const heard = vi.fn();
    const stop = onDocMoved(heard);

    applyPathsMoved(move('/n/notes', '/n/ideas'));
    stop();

    expect([other.path, sibling.path, untitled.path]).toEqual(['/n/other/b.md', '/n/notes2/c.md', null]);
    expect(heard).toHaveBeenCalledExactlyOnceWith(inside);
  });

  it('matches each doc against the first move covering its path before any move', () => {
    const a = createDoc({ path: '/n/a.md', raw: 'a\n', hash: 'h', mode: 'edit' });

    applyPathsMoved({ moves: [{ from: '/n/a.md', to: '/n/b.md' }, { from: '/n/b.md', to: '/n/c.md' }] });

    expect(a.path).toBe('/n/b.md');
  });

  it('takes a backslash as a separator on Windows only', () => {
    vi.mocked(currentPlatform).mockReturnValue('windows');
    const win = createDoc({ path: 'C:\\n\\notes\\a.md', raw: 'a\n', hash: 'h', mode: 'edit' });
    const mixed = createDoc({ path: 'C:\\n\\notes/b.md', raw: 'b\n', hash: 'h', mode: 'edit' });
    applyPathsMoved(move('C:\\n\\notes', 'C:\\n\\ideas'));
    expect([win.path, mixed.path]).toEqual(['C:\\n\\ideas\\a.md', 'C:\\n\\ideas/b.md']);

    vi.mocked(currentPlatform).mockReturnValue('macos');
    // On macOS and Linux a backslash is part of a file name.
    const named = createDoc({ path: '/n/notes\\x.md', raw: 'x\n', hash: 'h', mode: 'edit' });
    applyPathsMoved(move('/n/notes', '/n/ideas'));
    expect(named.path).toBe('/n/notes\\x.md');
  });

  it('never records a recent file', () => {
    const doc = createDoc({ path: '/n/notes/a.md', raw: 'a\n', hash: 'h', mode: 'edit' });

    applyPathsMoved(move('/n/notes', '/n/ideas'));

    expect(doc.path).toBe('/n/ideas/a.md');
    expect(recordRecent).not.toHaveBeenCalled();
    // Only the window that renamed replaces the recent paths (sidebar spec item 10).
    expect(replaceRecentPaths).not.toHaveBeenCalled();
  });

  it("switches the window's folder inside the moved one, keeping the view and the recent folders", async () => {
    const recent = fakeStore('recent.json');
    recent.data.set('folders', ['/a', '/n/notes', '/b']);
    Object.assign(sidebar, { mode: 'files', folded: true, folder: '/n/notes/drafts' });

    applyPathsMoved(move('/n/notes', '/n/ideas'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sidebar).toMatchObject({ mode: 'files', folded: true, folder: '/n/ideas/drafts' });
    expect(folderTree.current?.root).toBe('/n/ideas/drafts');
    expect(watchFolder).toHaveBeenCalledExactlyOnceWith('/n/ideas/drafts');
    expect(recordRecentFolder).not.toHaveBeenCalled();
    expect(replaceRecentPaths).not.toHaveBeenCalled();
    expect(recent.data.get('folders')).toEqual(['/a', '/n/notes', '/b']);
  });

  it('leaves a folder outside the move alone', () => {
    Object.assign(sidebar, { mode: 'files', folder: '/n/notes2' });
    const doc = createDoc({ path: '/n/notes/a.md', raw: 'a\n', hash: 'h', mode: 'edit' });

    applyPathsMoved(move('/n/notes', '/n/ideas'));

    expect(doc.path).toBe('/n/ideas/a.md');
    expect(sidebar.folder).toBe('/n/notes2');
    expect(watchFolder).not.toHaveBeenCalled();
  });
});

describe('listenForPathsMoved', () => {
  it("hears Rust's event for this window's label only, and applies it until stopped", async () => {
    const doc = createDoc({ path: '/n/notes/a.md', raw: 'a\n', hash: 'h', mode: 'edit' });
    const stop = listenForPathsMoved('window-2');
    await vi.waitFor(() => expect(listenCalls.some((c) => c.event === PATHS_MOVED)).toBe(true));

    expect(listenCalls.filter((c) => c.event === PATHS_MOVED)).toEqual([
      { event: PATHS_MOVED, options: { target: { kind: 'WebviewWindow', label: 'window-2' } } },
    ]);
    await eventModule.emit(PATHS_MOVED, move('/n/notes', '/n/ideas'));
    await vi.waitFor(() => expect(doc.path).toBe('/n/ideas/a.md'));

    stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await eventModule.emit(PATHS_MOVED, move('/n/ideas', '/n/later'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(doc.path).toBe('/n/ideas/a.md');
  });
});
