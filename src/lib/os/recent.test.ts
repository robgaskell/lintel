import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyPaths, pathsExist } from '../ipc';
import type { PathKind } from '../files/types';
import { fakeStore, loads, resetFakes } from '../../test/fakes';
import {
  clearRecent,
  forgetRecentFolder,
  getRecent,
  getRecentFolders,
  knownRecent,
  knownRecentFolders,
  onRecentChanged,
  recentMayHaveChanged,
  recordRecent,
  recordRecentFolder,
  refreshRecentFolders,
  replaceRecentPaths,
} from './recent';

vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('../ipc', () => ({
  pathsExist: vi.fn(),
  classifyPaths: vi.fn(),
  claimPath: vi.fn(async () => null),
  frontendReady: vi.fn(async () => []),
  releasePath: vi.fn(async () => {}),
  transferPath: vi.fn(async () => 1),
  completeHandoff: vi.fn(async () => true),
  cancelHandoff: vi.fn(async () => true),
}));

const exists = vi.mocked(pathsExist);
const classify = vi.mocked(classifyPaths);
const store = () => fakeStore('recent.json');
const stored = () => store().data.get('paths');
const storedFolders = () => store().data.get('folders');

beforeEach(() => {
  resetFakes();
  exists.mockReset();
  exists.mockImplementation(async (paths) => paths.map(() => true));
  classify.mockReset();
  classify.mockImplementation(async (paths) => paths.map((): PathKind => 'folder'));
});

describe('recordRecent', () => {
  it('moves a path recorded again to the top, with no duplicates', async () => {
    await recordRecent('/a.md');
    await recordRecent('/b.md');
    await recordRecent('/a.md');

    expect(await getRecent(20)).toEqual(['/a.md', '/b.md']);
    expect(store().data.get('version')).toBe(1);
  });

  it('saves recent.json after each change, with autoSave off', async () => {
    await recordRecent('/a.md');
    expect(store().saves).toBe(1);
    await clearRecent();
    expect(store().saves).toBe(2);
    expect(loads).toContainEqual({ path: 'recent.json', options: { autoSave: false } });
  });

  it('never rejects, even when a listener throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stop = onRecentChanged(() => {
      throw new Error('listener broke');
    });

    await expect(recordRecent('/a.md')).resolves.toBeUndefined();

    stop();
    error.mockRestore();
  });

  it('keeps the newest 20 of 25', async () => {
    for (let i = 1; i <= 25; i++) await recordRecent(`/${i}.md`);

    const paths = stored() as string[];
    expect(paths).toHaveLength(20);
    expect(paths[0]).toBe('/25.md');
    expect(paths.at(-1)).toBe('/6.md');
  });

  it('keeps both of two records made at once', async () => {
    await Promise.all([recordRecent('/a.md'), recordRecent('/b.md')]);

    expect(stored()).toEqual(['/b.md', '/a.md']);
  });

  it('logs a store failure instead of throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(store(), 'set').mockRejectedValueOnce(new Error('disk full'));

    await expect(recordRecent('/a.md')).resolves.toBeUndefined();

    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('tells listeners after each change', async () => {
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    await recordRecent('/a.md');
    await clearRecent();
    stop();
    await recordRecent('/b.md');

    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe('getRecent', () => {
  beforeEach(async () => {
    for (let i = 1; i <= 20; i++) await recordRecent(`/${i}.md`);
  });

  it('returns at most `limit` paths, newest first', async () => {
    expect(await getRecent(5)).toEqual(['/20.md', '/19.md', '/18.md', '/17.md', '/16.md']);
  });

  it('returns nothing for a limit of 0, without checking the disk', async () => {
    expect(await getRecent(0)).toEqual([]);
    expect(exists).not.toHaveBeenCalled();
  });

  it('drops a path whose file is gone, and forgets it', async () => {
    exists.mockImplementation(async (paths) => paths.map((p) => p !== '/19.md'));

    expect(await getRecent(3)).toEqual(['/20.md', '/18.md', '/17.md']);
    expect(stored()).not.toContain('/19.md');
    expect(stored()).toHaveLength(19);
  });
});

describe('knownRecent', () => {
  it('returns the stored list at once, without checking the disk', async () => {
    await recordRecent('/a.md');
    await recordRecent('/b.md');
    let finishCheck: (found: boolean[]) => void = () => {};
    exists.mockReturnValueOnce(new Promise((resolve) => (finishCheck = resolve)));
    const checking = getRecent(5);

    expect(await knownRecent(1)).toEqual(['/b.md']);
    expect(await knownRecent(0)).toEqual([]);
    finishCheck([true, true]);
    await checking;
  });
});

describe('a stored list from another version', () => {
  it('is ignored', async () => {
    store().data.set('version', 2);
    store().data.set('paths', ['/a.md']);

    expect(await getRecent(5)).toEqual([]);
    expect(await knownRecent(5)).toEqual([]);
  });
});

describe('recentMayHaveChanged', () => {
  it('tells listeners, so the menu reads the list again', () => {
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    recentMayHaveChanged();

    expect(changed).toHaveBeenCalledOnce();
    stop();
  });
});

describe('clearRecent', () => {
  it('empties both lists (sidebar spec item 13)', async () => {
    await recordRecent('/a.md');
    await recordRecentFolder('/notes');

    await clearRecent();

    expect(stored()).toEqual([]);
    expect(storedFolders()).toEqual([]);
    expect(await getRecentFolders(5)).toEqual([]);
  });

  it('empties the list', async () => {
    await recordRecent('/a.md');

    await clearRecent();

    expect(await getRecent(5)).toEqual([]);
    expect(stored()).toEqual([]);
  });
});

describe('recent folders (sidebar spec item 13)', () => {
  it('loads a recent.json with no folders as none, and keeps version 1 and the files', async () => {
    store().data.set('version', 1);
    store().data.set('paths', ['/a.md']);

    expect(await knownRecentFolders(5)).toEqual([]);
    expect(await getRecentFolders(5)).toEqual([]);

    await recordRecentFolder('/notes');
    expect(store().data.get('version')).toBe(1);
    expect(stored()).toEqual(['/a.md']);
    expect(storedFolders()).toEqual(['/notes']);
  });

  it('keeps folders newest first, with no duplicates, at most 5', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'b']) await recordRecentFolder(`/${name}`);

    expect(storedFolders()).toEqual(['/b', '/f', '/e', '/d', '/c']);
    expect(await knownRecentFolders(20)).toEqual(['/b', '/f', '/e', '/d', '/c']);
  });

  it('keeps the files when a folder is recorded, and the folders when a file is', async () => {
    await recordRecent('/a.md');
    await recordRecentFolder('/notes');
    await recordRecent('/b.md');

    expect(stored()).toEqual(['/b.md', '/a.md']);
    expect(storedFolders()).toEqual(['/notes']);
  });

  it('keeps both of a folder and a file recorded at once', async () => {
    await Promise.all([recordRecentFolder('/notes'), recordRecent('/a.md')]);

    expect(storedFolders()).toEqual(['/notes']);
    expect(stored()).toEqual(['/a.md']);
  });

  it('tells listeners after a folder is recorded', async () => {
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    await recordRecentFolder('/notes');
    stop();

    expect(changed).toHaveBeenCalledOnce();
  });

  it('logs a store failure instead of throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(store(), 'set').mockRejectedValueOnce(new Error('disk full'));

    await expect(recordRecentFolder('/notes')).resolves.toBeUndefined();

    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('returns at most `limit` folders, and none for 0 without checking the disk', async () => {
    for (const name of ['a', 'b', 'c']) await recordRecentFolder(`/${name}`);

    expect(await getRecentFolders(2)).toEqual(['/c', '/b']);
    expect(await getRecentFolders(0)).toEqual([]);
    expect(await knownRecentFolders(1)).toEqual(['/c']);
    expect(await knownRecentFolders(0)).toEqual([]);
    expect(classify).toHaveBeenCalledOnce();
  });

  it('drops for good a folder now missing or a file, keeps one the check could not answer, and tells listeners', async () => {
    for (const name of ['gone', 'slow', 'file', 'here']) await recordRecentFolder(`/${name}`);
    const kinds: Record<string, PathKind> = { '/gone': 'missing', '/slow': 'unknown', '/file': 'file', '/here': 'folder' };
    classify.mockImplementation(async (paths) => paths.map((p) => kinds[p]));
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    expect(await getRecentFolders(5)).toEqual(['/here', '/slow']);
    stop();

    expect(storedFolders()).toEqual(['/here', '/slow']);
    expect(changed).toHaveBeenCalledOnce();
    expect(exists).not.toHaveBeenCalled();
  });

  it('writes nothing and tells no one when every folder is still there', async () => {
    await recordRecentFolder('/notes');
    const saves = store().saves;
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    expect(await getRecentFolders(5)).toEqual(['/notes']);
    stop();

    expect(store().saves).toBe(saves);
    expect(changed).not.toHaveBeenCalled();
  });

  // A dead mount can hold the check for its whole 1 s budget (Ruling 67).
  it('lets a record finish while the check is still running', async () => {
    await recordRecentFolder('/notes');
    let finishCheck: (kinds: PathKind[]) => void = () => {};
    classify.mockReturnValueOnce(new Promise((resolve) => (finishCheck = resolve)));
    const checking = getRecentFolders(5);

    await recordRecent('/a.md');
    await recordRecentFolder('/work');
    expect(stored()).toEqual(['/a.md']);
    expect(storedFolders()).toEqual(['/work', '/notes']);

    finishCheck(['folder']);
    await checking;
  });

  it('keeps a folder recorded during the check when pruning another', async () => {
    await recordRecentFolder('/gone');
    let finishCheck: (kinds: PathKind[]) => void = () => {};
    classify.mockReturnValueOnce(new Promise((resolve) => (finishCheck = resolve)));
    const checking = getRecentFolders(5);

    await recordRecentFolder('/work');
    finishCheck(['missing']);
    await checking;

    expect(storedFolders()).toEqual(['/work']);
  });

  it('ignores folders stored by another version', async () => {
    store().data.set('version', 2);
    store().data.set('folders', ['/notes']);

    expect(await knownRecentFolders(5)).toEqual([]);
    expect(await getRecentFolders(5)).toEqual([]);
  });
});

// Ruling 74: run in the background at start and on focus, whether or not Files shows.
describe('refreshRecentFolders (sidebar spec item 13)', () => {
  it('drops folders now missing or a file, keeps unknown ones, and tells listeners', async () => {
    for (const name of ['gone', 'slow', 'file', 'here']) await recordRecentFolder(`/${name}`);
    const kinds: Record<string, PathKind> = { '/gone': 'missing', '/slow': 'unknown', '/file': 'file', '/here': 'folder' };
    classify.mockImplementation(async (paths) => paths.map((p) => kinds[p]));
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    await refreshRecentFolders();
    stop();

    expect(storedFolders()).toEqual(['/here', '/slow']);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('tells listeners even when nothing was dropped, so the lists are read again', async () => {
    await recordRecentFolder('/notes');
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    await refreshRecentFolders();
    stop();

    expect(changed).toHaveBeenCalledOnce();
    expect(storedFolders()).toEqual(['/notes']);
  });

  it('logs a failed check instead of rejecting', async () => {
    await recordRecentFolder('/notes');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    classify.mockRejectedValueOnce(new Error('ipc gone'));

    await expect(refreshRecentFolders()).resolves.toBeUndefined();

    expect(error).toHaveBeenCalled();
    expect(storedFolders()).toEqual(['/notes']);
    error.mockRestore();
  });
});

describe('forgetRecentFolder (sidebar spec item 13)', () => {
  it('removes the folder at once and tells listeners', async () => {
    await recordRecentFolder('/gone');
    await recordRecentFolder('/notes');
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    await forgetRecentFolder('/gone');
    stop();

    expect(storedFolders()).toEqual(['/notes']);
    expect(changed).toHaveBeenCalledOnce();
    expect(classify).not.toHaveBeenCalled();
  });

  it('logs a store failure instead of throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(store(), 'set').mockRejectedValueOnce(new Error('disk full'));

    await expect(forgetRecentFolder('/gone')).resolves.toBeUndefined();

    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('replaceRecentPaths (sidebar spec item 10)', () => {
  const seed = (paths: string[], folders: string[]) => {
    store().data.set('version', 1);
    store().data.set('paths', paths);
    store().data.set('folders', folders);
  };

  it('moves each recent file and folder at or under the renamed path, each in its place', async () => {
    seed(['/x.md', '/n/drafts2/b.md', '/n/drafts/a.md', '/n/drafts/sub/c.md'], ['/n/drafts', '/z', '/n/drafts/sub']);
    const changed = vi.fn();
    const stop = onRecentChanged(changed);

    await replaceRecentPaths('/n/drafts', '/n/old');
    stop();

    expect(stored()).toEqual(['/x.md', '/n/drafts2/b.md', '/n/old/a.md', '/n/old/sub/c.md']);
    expect(storedFolders()).toEqual(['/n/old', '/z', '/n/old/sub']);
    expect(store().saves).toBe(1);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('keeps the earlier place when the new path is listed already', async () => {
    seed(['/n/old/a.md', '/q.md', '/n/drafts/a.md'], ['/n/drafts', '/n/old']);

    await replaceRecentPaths('/n/drafts', '/n/old');

    expect(stored()).toEqual(['/n/old/a.md', '/q.md']);
    expect(storedFolders()).toEqual(['/n/old']);
  });

  it('matches paths in their exact case, as Rust sends them', async () => {
    seed(['/n/Drafts/a.md'], ['/n/DRAFTS']);

    await replaceRecentPaths('/n/drafts', '/n/old');

    expect(stored()).toEqual(['/n/Drafts/a.md']);
    expect(storedFolders()).toEqual(['/n/DRAFTS']);
  });

  it('takes a backslash as a separator on Windows only', async () => {
    seed(['C:\\n\\drafts\\a.md'], []);
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    await replaceRecentPaths('C:\\n\\drafts', 'C:\\n\\old');
    expect(stored()).toEqual(['C:\\n\\drafts\\a.md']);

    agent.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    await replaceRecentPaths('C:\\n\\drafts', 'C:\\n\\old');
    agent.mockRestore();
    expect(stored()).toEqual(['C:\\n\\old\\a.md']);
  });

  it('loads a file from before the sidebar, with no folders, and logs a store failure instead of throwing', async () => {
    store().data.set('version', 1);
    store().data.set('paths', ['/n/drafts/a.md']);
    await replaceRecentPaths('/n/drafts', '/n/old');
    expect(stored()).toEqual(['/n/old/a.md']);

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(store(), 'set').mockRejectedValueOnce(new Error('disk full'));
    await expect(replaceRecentPaths('/n/old', '/n/later')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
