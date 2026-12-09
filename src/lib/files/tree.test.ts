import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiError } from '../i18n/uiError';
import { listFolder } from '../ipc';
import {
  collapseAll,
  compareNames,
  findNode,
  folderTree,
  folderName,
  listChildren,
  setTreeRoot,
  sortEntries,
  toggleFolder,
  visibleRows,
  type TreeNode,
} from './tree.svelte';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({ listFolder: vi.fn() }));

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
    expect(visibleRows(folderTree.current!).map((row) => row.node.entry.name)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);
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
  it('gives each shown row its level, set size, position and parent', async () => {
    await openNotes();
    await toggleFolder(node('/notes/drafts'));
    await toggleFolder(node('/notes/journal'));
    await toggleFolder(node('/notes/journal'));

    const drafts = node('/notes/drafts');
    expect(visibleRows(folderTree.current!).map(({ node: n, level, setSize, posInSet, parent }) => [n.entry.name, level, setSize, posInSet, parent])).toEqual([
      ['drafts', 1, 4, 1, null],
      ['old', 2, 3, 1, drafts],
      ['chapter-2.md', 2, 3, 2, drafts],
      ['chapter-10.md', 2, 3, 3, drafts],
      ['journal', 1, 4, 2, null],
      ['README.md', 1, 4, 3, null],
      ['todo.md', 1, 4, 4, null],
    ]);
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
