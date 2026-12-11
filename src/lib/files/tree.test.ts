import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { UiError } from '../i18n/uiError';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { classifyPaths, listFolder } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import {
  applyFolderChange,
  collapseAll,
  compareNames,
  findNode,
  folderTree,
  folderName,
  listChildren,
  clearSelection,
  revealPath,
  relistAll,
  reveals,
  selectedPath,
  setTreeRoot,
  sortEntries,
  sortTree,
  toggleFolder,
  visibleRows,
  type TreeNode,
} from './tree.svelte';
import { isNetworkPath } from './paths';
import type { FolderChange, FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({ listFolder: vi.fn(), classifyPaths: vi.fn() }));

const file = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
const folder = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'folder', link: false });
const listing = (entries: FolderEntry[], truncated = false): FolderListing => ({ entries, truncated });

// Rust sends entries in no set order (spec item 7).
const LISTINGS: Record<string, FolderListing> = {
  '/notes': listing([file('/notes', 'todo.md'), folder('/notes', 'journal'), file('/notes', 'README.md'), folder('/notes', 'drafts')]),
  '/notes/drafts': listing([file('/notes/drafts', 'chapter-10.md'), folder('/notes/drafts', 'old'), file('/notes/drafts', 'chapter-2.md')]),
  '/notes/drafts/old': listing([file('/notes/drafts/old', 'a.md')]),
  '/notes/journal': listing([file('/notes/journal', '2026.md')]),
  '/other': listing([file('/other', 'b.md')]),
};

const uiError = (code: string, name: string): UiError => ({ code, args: { name }, message: `${code} ${name}` });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const names = (nodes: readonly TreeNode[] | null | undefined) => nodes?.map((node) => node.entry.name);
const node = (path: string) => findNode(path)!;
const shape2 = (rows: ReturnType<typeof visibleRows>) => rows.map((row) => (row.kind === 'entry' ? row.node.entry.name : row.kind));

async function openNotes() {
  setTreeRoot('/notes');
  await settle();
}

beforeEach(() => {
  setTreeRoot(null);
  vi.mocked(listFolder).mockReset();
  vi.mocked(listFolder).mockImplementation(async (path) => {
    const found = LISTINGS[path];
    if (!found) throw uiError('folders.notFound', path);
    return structuredClone(found);
  });
  vi.mocked(classifyPaths).mockReset();
  vi.mocked(classifyPaths).mockImplementation(async (paths) => paths.map(() => 'folder'));
});

describe('the order of a listing (sidebar spec item 7)', () => {
  it.each(['en', 'de'])("puts folders first, then names in natural order ignoring case, in '%s'", (tag) => {
    const dir = '/d';
    const sorted = sortEntries(
      [file(dir, 'chapter-10.md'), file(dir, 'Chapter-3.md'), folder(dir, 'images'), file(dir, 'chapter-2.md'), folder(dir, 'Drafts')],
      tag,
    );
    expect(sorted.map((entry) => entry.name)).toEqual(['Drafts', 'images', 'chapter-2.md', 'Chapter-3.md', 'chapter-10.md']);
  });

  it('orders names the Collator calls equal by UTF-16 code units, whatever the input order', () => {
    const lower = file('/d', 'a.md');
    const upper = file('/d', 'A.md');
    expect(sortEntries([lower, upper], 'en').map((entry) => entry.name)).toEqual(['A.md', 'a.md']);
    expect(sortEntries([upper, lower], 'en').map((entry) => entry.name)).toEqual(['A.md', 'a.md']);
    expect(compareNames('a.md', 'A.md', 'en')).toBeGreaterThan(0);
    expect(compareNames('A.md', 'a.md', 'en')).toBeLessThan(0);
    expect(compareNames('chapter-2.md', 'chapter-10.md', 'en')).toBeLessThan(0);
    expect(compareNames('a.md', 'a.md', 'en')).toBe(0);
  });

  it('does not change the array it is given', () => {
    const entries = [file('/d', 'b.md'), file('/d', 'a.md')];
    sortEntries(entries, 'en');
    expect(entries.map((entry) => entry.name)).toEqual(['b.md', 'a.md']);
  });
});

describe('lazy listing (sidebar spec item 7)', () => {
  it('lists only the top level when a root is set, folders first', async () => {
    await openNotes();

    expect(listFolder).toHaveBeenCalledTimes(1);
    expect(listFolder).toHaveBeenCalledWith('/notes');
    const tree = folderTree.current!;
    expect(tree.root).toBe('/notes');
    expect(names(tree.top)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);
    expect(tree.top!.every((n) => n.children === null && !n.expanded && n.error === null)).toBe(true);
    expect(tree.madeHere.size).toBe(0);
    expect(tree.watchFallback).toBe(false);
  });

  it('lists a folder once when it is expanded, and again after it is collapsed and expanded', async () => {
    await openNotes();

    await toggleFolder(node('/notes/drafts'));
    expect(listFolder).toHaveBeenCalledTimes(2);
    expect(listFolder).toHaveBeenLastCalledWith('/notes/drafts');
    expect(node('/notes/drafts').expanded).toBe(true);
    expect(names(node('/notes/drafts').children)).toEqual(['old', 'chapter-2.md', 'chapter-10.md']);

    await toggleFolder(node('/notes/drafts'));
    expect(node('/notes/drafts').expanded).toBe(false);
    expect(listFolder).toHaveBeenCalledTimes(2);

    await toggleFolder(node('/notes/drafts'));
    expect(listFolder).toHaveBeenCalledTimes(3);
    expect(listFolder).toHaveBeenLastCalledWith('/notes/drafts');
  });

  it('keeps a listed sub-folder open when its parent is listed again', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/drafts/old'));

    await listChildren(node('/notes/drafts'));

    expect(node('/notes/drafts/old').expanded).toBe(true);
    expect(names(node('/notes/drafts/old').children)).toEqual(['a.md']);
  });

  it('does not list a file', async () => {
    await openNotes();
    await toggleFolder(node('/notes/todo.md'));
    expect(listFolder).toHaveBeenCalledTimes(1);
    expect(node('/notes/todo.md').expanded).toBe(false);
  });

  it('marks a listing that hit the cap, at the root and in a folder', async () => {
    vi.mocked(listFolder).mockResolvedValueOnce(listing([folder('/big', 'sub')], true));
    setTreeRoot('/big');
    await settle();
    expect(folderTree.current!.truncated).toBe(true);

    vi.mocked(listFolder).mockResolvedValueOnce(listing([file('/big/sub', 'x.md')], true));
    await toggleFolder(node('/big/sub'));
    expect(node('/big/sub').truncated).toBe(true);
  });

  it('keeps a failed listing as the folder error, and clears it when Try Again works', async () => {
    await openNotes();
    const failure = uiError('folders.unreadable', 'drafts');
    vi.mocked(listFolder).mockRejectedValueOnce(failure);

    await toggleFolder(node('/notes/drafts'));
    expect(node('/notes/drafts').error).toEqual(failure);
    expect(node('/notes/drafts').children).toBeNull();

    await listChildren(node('/notes/drafts'));
    expect(node('/notes/drafts').error).toBeNull();
    expect(names(node('/notes/drafts').children)).toEqual(['old', 'chapter-2.md', 'chapter-10.md']);
  });

  it('turns a rejection that is not a UiError into one, so it can still be shown', async () => {
    await openNotes();
    vi.mocked(listFolder).mockRejectedValueOnce('disk on fire');
    await toggleFolder(node('/notes/drafts'));
    expect(node('/notes/drafts').error).toMatchObject({ message: 'disk on fire' });
  });

  it('marks a root that is gone, and shows no tree for it', async () => {
    setTreeRoot('/gone');
    await settle();
    const tree = folderTree.current!;
    expect(tree.rootGone).toBe(true);
    expect(tree.rootError).toBeNull();
    expect(tree.top).toBeNull();
  });

  it.each(['folders.timedOut', 'folders.unreadable', 'folders.notAFolder'])('keeps %s at the root as the root error (Ruling 39)', async (code) => {
    const failure = uiError(code, 'notes');
    vi.mocked(listFolder).mockRejectedValueOnce(failure);
    setTreeRoot('/notes');
    await settle();
    expect(folderTree.current!.rootError).toEqual(failure);
    expect(folderTree.current!.rootGone).toBe(false);
    expect(folderTree.current!.top).toBeNull();

    await listChildren(null);
    expect(folderTree.current!.rootError).toBeNull();
    expect(names(folderTree.current!.top)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);
  });

  it('closes every folder on Collapse All', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/drafts/old'));
    await toggleFolder(node('/notes/journal'));

    collapseAll();

    expect([node('/notes/drafts'), node('/notes/drafts/old'), node('/notes/journal')].map((n) => n.expanded)).toEqual([false, false, false]);
    expect(shape2(visibleRows(folderTree.current!))).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);
  });

  it('finds a listed node by its path, and nothing for a path not listed', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    expect(findNode('/notes/drafts/chapter-2.md')?.entry.name).toBe('chapter-2.md');
    expect(findNode('/notes/drafts/old/a.md')).toBeNull();
    expect(findNode('/elsewhere/x.md')).toBeNull();
  });

  it('clears the tree when the root is cleared', async () => {
    await openNotes();
    setTreeRoot(null);
    expect(folderTree.current).toBeNull();
  });
});

describe('visible rows (sidebar spec item 8)', () => {
  const shape = (rows: ReturnType<typeof visibleRows>) =>
    rows.map((row) => [row.kind === 'entry' ? row.node.entry.name : row.kind, row.level, row.setSize, row.posInSet, row.parent?.entry.name ?? null]);

  it('gives each shown row its level, set size, position and parent', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/journal'));
    await toggleFolder(node('/notes/journal'));

    expect(shape(visibleRows(folderTree.current!))).toEqual([
      ['drafts', 1, 4, 1, null],
      ['old', 2, 3, 1, 'drafts'],
      ['chapter-2.md', 2, 3, 2, 'drafts'],
      ['chapter-10.md', 2, 3, 3, 'drafts'],
      ['journal', 1, 4, 2, null],
      ['README.md', 1, 4, 3, null],
      ['todo.md', 1, 4, 4, null],
    ]);
    expect(visibleRows(folderTree.current!)[1]!.parent).toBe(node('/notes/drafts'));
  });

  it('ends a capped listing with a cap row counted in its set, at the root and in a folder', async () => {
    vi.mocked(listFolder).mockResolvedValueOnce(listing([folder('/big', 'sub'), file('/big', 'a.md')], true));
    setTreeRoot('/big');
    await settle();
    vi.mocked(listFolder).mockResolvedValueOnce(listing([file('/big/sub', 'x.md')], true));
    await toggleFolder(node('/big/sub'));

    expect(shape(visibleRows(folderTree.current!))).toEqual([
      ['sub', 1, 3, 1, null],
      ['x.md', 2, 2, 1, 'sub'],
      ['more', 2, 2, 2, 'sub'],
      ['a.md', 1, 3, 2, null],
      ['more', 1, 3, 3, null],
    ]);
  });

  it('shows a failed listing as one error row in place of the children', async () => {
    await openNotes();
    const failure = uiError('folders.unreadable', 'drafts');
    vi.mocked(listFolder).mockRejectedValueOnce(failure);
    await toggleFolder(node('/notes/drafts'));

    const rows = visibleRows(folderTree.current!);
    expect(shape(rows).slice(0, 3)).toEqual([
      ['drafts', 1, 4, 1, null],
      ['error', 2, 1, 1, 'drafts'],
      ['journal', 1, 4, 2, null],
    ]);
    expect(rows[1]).toMatchObject({ kind: 'error', error: failure });
  });
});

describe('a listing that fails after it worked (sidebar spec item 7)', () => {
  it('keeps the children and open sub-folders, and shows only the error row until Try Again works', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/drafts/old'));
    vi.mocked(listFolder).mockRejectedValueOnce(uiError('folders.timedOut', 'drafts'));

    await listChildren(node('/notes/drafts'));

    expect(names(node('/notes/drafts').children)).toEqual(['old', 'chapter-2.md', 'chapter-10.md']);
    expect(shape2(visibleRows(folderTree.current!)).slice(0, 3)).toEqual(['drafts', 'error', 'journal']);

    await listChildren(node('/notes/drafts'));
    expect(node('/notes/drafts/old').expanded).toBe(true);
    expect(shape2(visibleRows(folderTree.current!)).slice(0, 5)).toEqual(['drafts', 'old', 'a.md', 'chapter-2.md', 'chapter-10.md']);
  });

  it('keeps the top level and its open folders when the root fails to list again', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    vi.mocked(listFolder).mockRejectedValueOnce(uiError('folders.timedOut', 'notes'));

    await listChildren(null);
    expect(folderTree.current!.rootError?.code).toBe('folders.timedOut');
    expect(names(folderTree.current!.top)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);

    await listChildren(null);
    expect(folderTree.current!.rootError).toBeNull();
    expect(node('/notes/drafts').expanded).toBe(true);
  });

  it('drops the cap row when a capped listing comes back whole, at the root and in a folder', async () => {
    vi.mocked(listFolder).mockResolvedValueOnce(listing([folder('/big', 'sub')], true));
    setTreeRoot('/big');
    await settle();
    vi.mocked(listFolder).mockResolvedValueOnce(listing([file('/big/sub', 'x.md')], true));
    await toggleFolder(node('/big/sub'));

    vi.mocked(listFolder).mockResolvedValueOnce(listing([folder('/big', 'sub')], false));
    await listChildren(null);
    vi.mocked(listFolder).mockResolvedValueOnce(listing([file('/big/sub', 'x.md')], false));
    await listChildren(node('/big/sub'));

    expect(folderTree.current!.truncated).toBe(false);
    expect(node('/big/sub').truncated).toBe(false);
  });
});

describe('findNode by its index (sidebar spec item 7)', () => {
  it('finds a listed node inside a collapsed folder, and never walks the tree', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/drafts/old'));
    await toggleFolder(node('/notes/drafts'));

    expect(findNode('/notes/drafts/old/a.md')?.entry.name).toBe('a.md');

    // Planted without a listing, so only a walk could find them.
    const ghost = (path: string): TreeNode => ({ entry: { name: 'ghost.md', path, kind: 'file', link: false }, children: null, expanded: false, truncated: false, error: null });
    node('/notes/drafts').children!.push(ghost('/notes/drafts/ghost.md'));
    folderTree.current!.top!.push(ghost('/notes/ghost.md'));
    expect(findNode('/notes/drafts/ghost.md')).toBeNull();
    expect(findNode('/notes/ghost.md')).toBeNull();
  });

  it('forgets a node, and everything under it, once a listing no longer has it', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/drafts/old'));
    LISTINGS['/notes/drafts'] = listing([file('/notes/drafts', 'chapter-2.md')]);
    onTestFinished(() => {
      LISTINGS['/notes/drafts'] = listing([file('/notes/drafts', 'chapter-10.md'), folder('/notes/drafts', 'old'), file('/notes/drafts', 'chapter-2.md')]);
    });

    await listChildren(node('/notes/drafts'));

    expect(findNode('/notes/drafts/chapter-2.md')).not.toBeNull();
    expect(findNode('/notes/drafts/chapter-10.md')).toBeNull();
    expect(findNode('/notes/drafts/old')).toBeNull();
    expect(findNode('/notes/drafts/old/a.md')).toBeNull();
  });

  it('forgets every node when the root changes', async () => {
    await openNotes();
    setTreeRoot('/other');
    expect(findNode('/notes/drafts')).toBeNull();
  });
});

describe('order and the UI language (sidebar spec item 7)', () => {
  // Swedish puts ä after z; English puts it with a.
  registerLanguage({ tag: 'sv', nativeName: 'Svenska', messages: en });
  const nordic = listing([file('/n', 'z.md'), file('/n', 'ä.md')]);

  it('sorts a listing with the UI language', async () => {
    setUiLanguage('sv');
    onTestFinished(() => setUiLanguage('en'));
    vi.mocked(listFolder).mockResolvedValueOnce(structuredClone(nordic));
    setTreeRoot('/n');
    await settle();
    expect(names(folderTree.current!.top)).toEqual(['z.md', 'ä.md']);
  });

  it('sorts shown listings again for a new UI language', async () => {
    vi.mocked(listFolder).mockResolvedValueOnce(listing([folder('/n', 'sub'), file('/n', 'z.md'), file('/n', 'ä.md')]));
    setTreeRoot('/n');
    await settle();
    vi.mocked(listFolder).mockResolvedValueOnce(structuredClone({ entries: [file('/n/sub', 'z.md'), file('/n/sub', 'ä.md')], truncated: false }));
    await toggleFolder(node('/n/sub'));
    await toggleFolder(node('/n/sub'));
    expect(names(folderTree.current!.top)).toEqual(['sub', 'ä.md', 'z.md']);

    sortTree('sv');

    expect(names(folderTree.current!.top)).toEqual(['sub', 'z.md', 'ä.md']);
    expect(names(node('/n/sub').children)).toEqual(['z.md', 'ä.md']);
  });
});

describe('late answers (Ruling 41)', () => {
  it('drops a listing that answers after its folder was collapsed', async () => {
    await openNotes();
    const late = deferred<FolderListing>();
    vi.mocked(listFolder).mockReturnValueOnce(late.promise);

    const opening = toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/drafts'));
    late.resolve(listing([file('/notes/drafts', 'late.md')]));
    await opening;

    expect(node('/notes/drafts').expanded).toBe(false);
    expect(node('/notes/drafts').children).toBeNull();
  });

  it('drops a failure that answers after its folder was collapsed', async () => {
    await openNotes();
    const late = deferred<FolderListing>();
    vi.mocked(listFolder).mockReturnValueOnce(late.promise);

    const opening = toggleFolder(node('/notes/drafts'));
    collapseAll();
    late.reject(uiError('folders.unreadable', 'drafts'));
    await opening;

    expect(node('/notes/drafts').error).toBeNull();
  });

  it('drops listings that answer after the root changed', async () => {
    const lateRoot = deferred<FolderListing>();
    vi.mocked(listFolder).mockReturnValueOnce(lateRoot.promise);
    setTreeRoot('/notes');
    const first = folderTree.current!;

    setTreeRoot('/other');
    await settle();
    lateRoot.resolve(listing([file('/notes', 'late.md')]));
    await settle();

    expect(first.top).toBeNull();
    expect(folderTree.current!.root).toBe('/other');
    expect(names(folderTree.current!.top)).toEqual(['b.md']);
  });

  it('drops a folder listing that answers after the root changed', async () => {
    await openNotes();
    const drafts = node('/notes/drafts');
    const late = deferred<FolderListing>();
    vi.mocked(listFolder).mockReturnValueOnce(late.promise);

    const opening = toggleFolder(drafts);
    setTreeRoot('/other');
    await settle();
    late.resolve(listing([file('/notes/drafts', 'late.md')]));
    await opening;

    expect(drafts.children).toBeNull();
    expect(names(folderTree.current!.top)).toEqual(['b.md']);
  });

  it('drops an older listing of a folder that answers after a newer one started', async () => {
    await openNotes();
    const drafts = node('/notes/drafts');
    drafts.expanded = true;
    const older = deferred<FolderListing>();
    const newer = deferred<FolderListing>();
    vi.mocked(listFolder).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    const first = listChildren(drafts);
    const second = listChildren(drafts);
    newer.resolve(listing([file('/notes/drafts', 'new.md')]));
    await second;
    older.resolve(listing([file('/notes/drafts', 'old.md')]));
    await first;

    expect(names(node('/notes/drafts').children)).toEqual(['new.md']);
  });

  it('drops an older root listing that answers after a newer one started', async () => {
    await openNotes();
    const older = deferred<FolderListing>();
    const newer = deferred<FolderListing>();
    vi.mocked(listFolder).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    const first = listChildren(null);
    const second = listChildren(null);
    newer.resolve(listing([file('/notes', 'new.md')]));
    await second;
    older.reject(uiError('folders.notFound', 'notes'));
    await first;

    expect(folderTree.current!.rootGone).toBe(false);
    expect(names(folderTree.current!.top)).toEqual(['new.md']);
  });
});

describe('folderName', () => {
  it.each([
    ['/Users/me/notes', 'notes'],
    ['/Users/me/notes/', 'notes'],
    ['C:\\Users\\me\\notes', 'notes'],
    ['\\\\server\\share\\notes', 'notes'],
    ['/', '/'],
    ['C:\\', 'C:\\'],
  ])('names %s as %s', (path, name) => {
    expect(folderName(path)).toBe(name);
  });
});

describe('revealPath (sidebar spec item 8)', () => {
  // A file three folders deep: journal, y2026 and q4.
  const PLAN = '/notes/journal/y2026/q4/plan.md';
  const DEEP: Record<string, FolderListing> = {
    '/notes/journal': listing([file('/notes/journal', '2026.md'), folder('/notes/journal', 'y2026')]),
    '/notes/journal/y2026': listing([folder('/notes/journal/y2026', 'q4')]),
    '/notes/journal/y2026/q4': listing([file('/notes/journal/y2026/q4', 'plan.md')]),
  };
  const ANCESTORS = ['/notes/journal', '/notes/journal/y2026', '/notes/journal/y2026/q4'];
  const listedOf = (path: string) => vi.mocked(listFolder).mock.calls.filter(([p]) => p === path).length;

  beforeEach(() => {
    sidebar.folder = '/notes';
    selectedPath.current = null;
    onTestFinished(() => {
      sidebar.folder = null;
    });
    vi.mocked(listFolder).mockImplementation(async (path) => {
      const found = DEEP[path] ?? LISTINGS[path];
      if (!found) throw uiError('folders.notFound', path);
      return structuredClone(found);
    });
  });

  it('lists and expands each ancestor, selects the row and returns its node', async () => {
    await openNotes();

    const found = await revealPath(PLAN);

    expect(found).not.toBeNull();
    expect(found).toBe(findNode(PLAN));
    expect(ANCESTORS.map((path) => node(path).expanded)).toEqual([true, true, true]);
    expect(shape2(visibleRows(folderTree.current!))).toContain('plan.md');
    expect(selectedPath.current).toBe(PLAN);
  });

  it('makes the tree for the open folder and lists its root when there is none (Ruling 46)', async () => {
    expect(folderTree.current).toBeNull();

    const found = await revealPath(PLAN);

    expect(folderTree.current?.root).toBe('/notes');
    expect(found).toBe(findNode(PLAN));
    expect(listedOf('/notes')).toBe(1);
  });

  it('waits for a root listing already under way, without asking twice', async () => {
    const root = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => root.promise);
    setTreeRoot('/notes');

    const revealing = revealPath(PLAN);
    root.resolve(structuredClone(LISTINGS['/notes']!));

    const found = await revealing;
    expect(found?.entry.path).toBe(PLAN);
    expect(listedOf('/notes')).toBe(1);
  });

  it('leaves an open ancestor open, without listing it again', async () => {
    await openNotes();
    await toggleFolder(node('/notes/journal'));

    expect((await revealPath(PLAN))?.entry.path).toBe(PLAN);
    expect(listedOf('/notes/journal')).toBe(1);
    expect(node('/notes/journal').expanded).toBe(true);
  });

  it.each(['/other/b.md', '/notes2/x.md', '/notes'])('returns null and selects nothing for %s, which is not under the root', async (path) => {
    await openNotes();
    selectedPath.current = '/notes/todo.md';
    const before = vi.mocked(listFolder).mock.calls.length;

    expect(await revealPath(path)).toBeNull();
    expect(selectedPath.current).toBeNull();
    expect(listFolder).toHaveBeenCalledTimes(before);
  });

  it('returns null and selects nothing for a file no listing holds', async () => {
    await openNotes();
    selectedPath.current = '/notes/todo.md';

    expect(await revealPath('/notes/drafts/gone.md')).toBeNull();
    expect(selectedPath.current).toBeNull();
  });

  it('returns null with no open folder', async () => {
    sidebar.folder = null;
    expect(await revealPath(PLAN)).toBeNull();
    expect(selectedPath.current).toBeNull();
    expect(listFolder).not.toHaveBeenCalled();
  });

  it('drops a reveal that a newer one overtook', async () => {
    await openNotes();
    const slow = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => slow.promise);

    const first = revealPath(PLAN);
    await settle();
    expect(listedOf('/notes/journal')).toBe(1);
    const second = revealPath('/notes/todo.md');
    expect(await second).toBe(findNode('/notes/todo.md'));
    slow.resolve(structuredClone(DEEP['/notes/journal']!));

    expect(await first).toBeNull();
    expect(selectedPath.current).toBe('/notes/todo.md');
  });

  it('waits for a listing of an ancestor already under way, and lists it only once', async () => {
    await openNotes();
    const journal = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => journal.promise);
    void toggleFolder(node('/notes/journal'));

    const revealing = revealPath(PLAN);
    journal.resolve(structuredClone(DEEP['/notes/journal']!));

    expect((await revealing)?.entry.path).toBe(PLAN);
    expect(listedOf('/notes/journal')).toBe(1);
  });

  it('waits again when a newer listing of an ancestor overtakes the one it waited for', async () => {
    await openNotes();
    const first = deferred<FolderListing>();
    const second = deferred<FolderListing>();
    vi.mocked(listFolder)
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const revealing = revealPath(PLAN);
    await settle();
    void listChildren(node('/notes/journal'));
    first.resolve(structuredClone(DEEP['/notes/journal']!));
    await settle();
    second.resolve(structuredClone(DEEP['/notes/journal']!));

    expect((await revealing)?.entry.path).toBe(PLAN);
    expect(selectedPath.current).toBe(PLAN);
  });

  it('does not list again an open ancestor whose listing failed', async () => {
    await openNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(uiError('folders.unreadable', 'journal'));
    await toggleFolder(node('/notes/journal'));

    expect(await revealPath(PLAN)).toBeNull();
    expect(listedOf('/notes/journal')).toBe(1);
  });

  it('lists an open ancestor that was never listed', async () => {
    await openNotes();
    node('/notes/journal').expanded = true;

    expect((await revealPath(PLAN))?.entry.path).toBe(PLAN);
    expect(listedOf('/notes/journal')).toBe(1);
  });

  it('opens no more folders once a newer reveal overtakes it', async () => {
    await openNotes();
    const slow = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => slow.promise);

    const first = revealPath(PLAN);
    await settle();
    expect(listedOf('/notes/journal')).toBe(1);
    await revealPath('/notes/todo.md');
    slow.resolve(structuredClone(DEEP['/notes/journal']!));
    await first;
    await settle();

    expect(listedOf('/notes/journal/y2026')).toBe(0);
    expect(node('/notes/journal/y2026').expanded).toBe(false);
  });

  it('neither counts nor returns its row once a newer reveal overtakes it after its last folder', async () => {
    await openNotes();
    const slow = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => slow.promise);

    const first = revealPath('/notes/journal/2026.md');
    await settle();
    expect(listedOf('/notes/journal')).toBe(1);
    await revealPath('/notes/todo.md');
    const counted = reveals.count;
    slow.resolve(structuredClone(DEEP['/notes/journal']!));

    expect(await first).toBeNull();
    expect(reveals.count).toBe(counted);
    expect(selectedPath.current).toBe('/notes/todo.md');
  });

  it('clearSelection selects nothing and stops a reveal under way', async () => {
    await openNotes();
    const slow = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => slow.promise);

    const revealing = revealPath(PLAN);
    await settle();
    expect(listedOf('/notes/journal')).toBe(1);
    clearSelection();
    slow.resolve(structuredClone(DEEP['/notes/journal']!));

    expect(await revealing).toBeNull();
    expect(selectedPath.current).toBeNull();
    expect(listedOf('/notes/journal/y2026')).toBe(0);
  });

  it('touches nothing for a path beside the root that starts with its name, such as /notes2', async () => {
    const revealing = revealPath('/notes2/x.md');
    expect(selectedPath.current).toBeNull();
    expect(await revealing).toBeNull();
    expect(folderTree.current).toBeNull();
    expect(listFolder).not.toHaveBeenCalled();
  });

  it('walks Windows paths', async () => {
    const win = (dir: string, name: string, kind: 'file' | 'folder'): FolderEntry => ({ name, path: `${dir}\\${name}`, kind, link: false });
    const WIN: Record<string, FolderListing> = {
      'C:\\notes': listing([win('C:\\notes', 'drafts', 'folder')]),
      'C:\\notes\\drafts': listing([win('C:\\notes\\drafts', 'a.md', 'file')]),
    };
    vi.mocked(listFolder).mockImplementation(async (path) => structuredClone(WIN[path]!));
    sidebar.folder = 'C:\\notes';

    expect((await revealPath('C:\\notes\\drafts\\a.md'))?.entry.name).toBe('a.md');
  });
});

describe('changes made outside Lintel (sidebar spec item 9)', () => {
  const change = (paths: string[], more: Partial<FolderChange> = {}): FolderChange => ({
    root: '/notes',
    paths,
    rescan: false,
    rootGone: false,
    ...more,
  });
  const listedPaths = () => vi.mocked(listFolder).mock.calls.map(([path]) => path).sort();

  // The root and drafts are listed; drafts/old and journal are not.
  async function openDrafts() {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    vi.mocked(listFolder).mockClear();
  }

  it('re-lists the deepest listed folder holding each changed path, once', async () => {
    await openDrafts();

    await applyFolderChange(change(['/notes/drafts/old/deeper/x.md', '/notes/drafts/new.md']));

    expect(listedPaths()).toEqual(['/notes/drafts']);
  });

  it('counts the root as listed, for a path in a folder not listed or for a listed folder itself', async () => {
    await openDrafts();

    await applyFolderChange(change(['/notes/journal/2027.md', '/notes/drafts']));

    expect(listedPaths()).toEqual(['/notes']);
  });

  it('shows a file added outside Lintel', async () => {
    await openDrafts();
    LISTINGS['/notes/drafts']!.entries.push(file('/notes/drafts', 'new.md'));
    onTestFinished(() => void LISTINGS['/notes/drafts']!.entries.pop());

    await applyFolderChange(change(['/notes/drafts/new.md']));

    expect(names(node('/notes/drafts').children)).toContain('new.md');
  });

  it('re-lists every listed folder on a rescan', async () => {
    await openDrafts();
    await toggleFolder(node('/notes/drafts/old'));
    toggleFolder(node('/notes/drafts/old'));
    vi.mocked(listFolder).mockClear();

    await applyFolderChange(change([], { rescan: true }));

    expect(listedPaths()).toEqual(['/notes', '/notes/drafts', '/notes/drafts/old']);
  });

  it('re-lists the root and every listed folder for relistAll', async () => {
    await openDrafts();

    await relistAll();

    expect(listedPaths()).toEqual(['/notes', '/notes/drafts']);
  });

  // Ruling 90: a build writing many files must not re-list a folder for every batch.
  it('lists a folder at most twice for 50 changes during a slow listing', async () => {
    await openDrafts();
    const slow = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => slow.promise);
    const drafts = () => vi.mocked(listFolder).mock.calls.filter(([path]) => path === '/notes/drafts').length;

    const done = Array.from({ length: 50 }, (_, i) => applyFolderChange(change([`/notes/drafts/build-${i}.md`])));
    slow.resolve(structuredClone(LISTINGS['/notes/drafts']!));
    await Promise.all(done);
    await settle();

    expect(drafts()).toBeLessThanOrEqual(2);
    expect(drafts()).toBeGreaterThanOrEqual(1);
  });

  // Ruling 92: changes spread over time, not only in one tick, still keep one listing in flight.
  it('never has two listings of a folder in flight while changes keep arriving', async () => {
    await openDrafts();
    const pending: (() => void)[] = [];
    let inFlight = 0;
    let most = 0;
    vi.mocked(listFolder).mockImplementation(async (path) => {
      const now = structuredClone(LISTINGS[path]!);
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise<void>((resolve) => pending.push(resolve));
      inFlight--;
      return now;
    });
    LISTINGS['/notes/drafts']!.entries.push(file('/notes/drafts', 'last.md'));
    onTestFinished(() => void LISTINGS['/notes/drafts']!.entries.pop());

    const done: Promise<void>[] = [];
    for (let i = 0; i < 5; i++) {
      done.push(applyFolderChange(change([`/notes/drafts/build-${i}.md`])));
      await settle();
    }
    while (pending.length > 0) {
      pending.shift()!();
      await settle();
    }
    await Promise.all(done);

    expect(most).toBe(1);
    expect(names(node('/notes/drafts').children)).toContain('last.md');
  });

  it('lists again after the slow listing, so a change made during it shows', async () => {
    await openDrafts();
    const slow = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => slow.promise);
    const first = applyFolderChange(change(['/notes/drafts/a.md']));
    const second = applyFolderChange(change(['/notes/drafts/new.md']));
    LISTINGS['/notes/drafts']!.entries.push(file('/notes/drafts', 'new.md'));
    onTestFinished(() => void LISTINGS['/notes/drafts']!.entries.pop());

    slow.resolve(listing([]));
    await Promise.all([first, second]);

    expect(names(node('/notes/drafts').children)).toContain('new.md');
  });

  it('keeps the root gone when a listing asked before the delete lands after it', async () => {
    await openNotes();
    const late = deferred<FolderListing>();
    vi.mocked(listFolder).mockImplementationOnce(() => late.promise);
    const asked = listChildren(null);

    await applyFolderChange(change(['/notes'], { rootGone: true }));
    late.resolve(structuredClone(LISTINGS['/notes']!));
    await asked;

    expect(folderTree.current?.rootGone).toBe(true);
  });

  it('marks the root gone', async () => {
    await openNotes();

    await applyFolderChange(change(['/notes'], { rootGone: true }));

    expect(folderTree.current?.rootGone).toBe(true);
  });

  it('ignores a change to a folder no longer open (Ruling 86)', async () => {
    await openNotes();
    vi.mocked(listFolder).mockClear();

    await applyFolderChange(change(['/other/b.md'], { root: '/other', rescan: true, rootGone: true }));

    expect(listFolder).not.toHaveBeenCalled();
    expect(folderTree.current?.rootGone).toBe(false);
  });

  it.each(['//server/share', '\\\\server\\share', '/\\server\\share', '\\\\?\\UNC\\server\\share'])(
    'never watches %s, so it re-lists on focus (spec item 7)',
    (root) => {
      expect(isNetworkPath(root)).toBe(true);
      setTreeRoot(root);
      expect(folderTree.current?.watchFallback).toBe(true);
    },
  );

  it.each(['/notes', 'C:\\notes', 'Z:\\share'])('expects %s to be watched', (root) => {
    expect(isNetworkPath(root)).toBe(false);
    setTreeRoot(root);
    expect(folderTree.current?.watchFallback).toBe(false);
  });
});

describe('folders made with New Folder (sidebar spec item 7)', () => {
  it('keeps a made folder with no Markdown listed after its parent is listed again, as a folder', async () => {
    await openNotes();
    folderTree.current!.madeHere.add('/notes/aaa');

    await listChildren(null);

    expect(names(folderTree.current!.top)).toEqual(['aaa', 'drafts', 'journal', 'README.md', 'todo.md']);
    expect(findNode('/notes/aaa')?.entry).toEqual({ name: 'aaa', path: '/notes/aaa', kind: 'folder', link: false });
    expect(classifyPaths).toHaveBeenCalledWith(['/notes/aaa']);
  });

  it('keeps a made folder inside a sub-folder only in that folder', async () => {
    await openNotes();
    folderTree.current!.madeHere.add('/notes/drafts/empty');

    await toggleFolder(node('/notes/drafts'));
    await listChildren(null);

    expect(names(node('/notes/drafts').children)).toEqual(['empty', 'old', 'chapter-2.md', 'chapter-10.md']);
    expect(names(folderTree.current!.top)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);
  });

  it('drops a made folder deleted outside Lintel at the next listing', async () => {
    await openNotes();
    const tree = folderTree.current!;
    tree.madeHere.add('/notes/aaa');
    await listChildren(null);
    vi.mocked(classifyPaths).mockResolvedValueOnce(['missing']);

    await listChildren(null);

    expect(names(tree.top)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);
    expect(findNode('/notes/aaa')).toBeNull();
    expect(tree.madeHere.has('/notes/aaa')).toBe(false);
  });

  it('drops a made folder that a file has replaced', async () => {
    await openNotes();
    const tree = folderTree.current!;
    tree.madeHere.add('/notes/aaa');
    vi.mocked(classifyPaths).mockResolvedValueOnce(['file']);

    await listChildren(null);

    expect(findNode('/notes/aaa')).toBeNull();
    expect(tree.madeHere.has('/notes/aaa')).toBe(false);
  });

  it('asks the disk nothing when no made folder is missing from the listing', async () => {
    await openNotes();
    await listChildren(null);
    folderTree.current!.madeHere.add('/notes/drafts');
    await listChildren(null);

    expect(classifyPaths).not.toHaveBeenCalled();
  });

  it('forgets made folders when the folder changes', async () => {
    await openNotes();
    folderTree.current!.madeHere.add('/notes/aaa');

    setTreeRoot('/notes');
    await settle();

    expect(folderTree.current!.madeHere.size).toBe(0);
    expect(findNode('/notes/aaa')).toBeNull();
  });

  it('drops a listing whose disk check answers after a newer listing started (Ruling 41)', async () => {
    await openNotes();
    const tree = folderTree.current!;
    tree.madeHere.add('/notes/aaa');
    const late = deferred<('file' | 'folder' | 'missing' | 'unknown')[]>();
    vi.mocked(classifyPaths).mockReturnValueOnce(late.promise);
    const first = listChildren(null);
    await settle();
    vi.mocked(listFolder).mockResolvedValueOnce(listing([file('/notes', 'only.md')]));

    await listChildren(null);
    late.resolve(['folder']);
    await first;

    expect(names(tree.top)).toEqual(['aaa', 'only.md']);
  });
});
