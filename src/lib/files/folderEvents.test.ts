import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { listFolder } from '../ipc';
import { eventModule, listenCalls, resetFakes } from '../../test/fakes';
import { FOLDER_CHANGED, FOLDER_WATCH_FAILED, listenForFolderChanges } from './folderEvents';
import { folderTree, setTreeRoot } from './tree.svelte';
import type { FolderChange, FolderWatchFailed } from './types';

vi.mock('@tauri-apps/api/event', () => import('../../test/fakes').then((f) => f.eventModule));
vi.mock('../ipc', () => ({ listFolder: vi.fn(async () => ({ entries: [], truncated: false })) }));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const LIMIT = 'This folder is too large to watch. Lintel updates the list when you return to the window.';
const failure = (root: string, code = 'folders.watchLimit', args: Record<string, string> = {}): FolderWatchFailed => ({
  root,
  error: { code, args, message: 'Rust English' },
});
const change = (root: string, paths: string[]): FolderChange => ({ root, paths, rescan: false, rootGone: false });

async function listening(label = 'main') {
  const notice = vi.fn();
  const stop = listenForFolderChanges(label, notice);
  onTestFinished(stop);
  await settle();
  return notice;
}

async function send(event: string, payload: unknown) {
  await eventModule.emit(event, payload);
  await settle();
}

beforeEach(() => {
  resetFakes();
  setTreeRoot(null);
  vi.clearAllMocks();
});

describe('listenForFolderChanges (sidebar spec item 9)', () => {
  it("listens for this window's folder events only (Ruling 86)", async () => {
    await listening('w-1');

    const target = { target: { kind: 'WebviewWindow', label: 'w-1' } };
    expect(listenCalls).toEqual([
      { event: FOLDER_CHANGED, options: target },
      { event: FOLDER_WATCH_FAILED, options: target },
    ]);
  });

  it('re-lists what a change outside Lintel touched', async () => {
    setTreeRoot('/notes');
    await listening();
    vi.mocked(listFolder).mockClear();

    await send(FOLDER_CHANGED, change('/notes', ['/notes/a.md']));

    expect(listFolder).toHaveBeenCalledWith('/notes');
  });

  it('after a watch failure re-lists on focus, and shows the notice once per folder opened', async () => {
    setTreeRoot('/notes');
    const notice = await listening();

    await send(FOLDER_WATCH_FAILED, failure('/notes'));
    await send(FOLDER_WATCH_FAILED, failure('/notes', 'folders.watchFailed', { reason: 'later' }));

    expect(folderTree.current?.watchFallback).toBe(true);
    expect(notice.mock.calls).toEqual([[LIMIT]]);

    setTreeRoot('/notes');
    await send(FOLDER_WATCH_FAILED, failure('/notes', 'folders.watchFailed', { reason: 'no access' }));

    expect(notice.mock.calls).toEqual([
      [LIMIT],
      ['Lintel cannot watch this folder for changes (no access). It updates the list when you return to the window.'],
    ]);
  });

  it('ignores a failure for a folder no longer open (Ruling 86)', async () => {
    setTreeRoot('/new');
    const notice = await listening();

    await send(FOLDER_WATCH_FAILED, failure('/old'));

    expect(folderTree.current?.watchFallback).toBe(false);
    expect(notice).not.toHaveBeenCalled();
  });

  it('shows no notice for a network folder, which is never watched', async () => {
    const notice = await listening();

    setTreeRoot('//server/share');
    await settle();

    expect(folderTree.current?.watchFallback).toBe(true);
    expect(notice).not.toHaveBeenCalled();
  });

  it('hears nothing once stopped', async () => {
    setTreeRoot('/notes');
    const notice = vi.fn();
    const stop = listenForFolderChanges('main', notice);
    await settle();
    stop();
    await settle();

    await send(FOLDER_WATCH_FAILED, failure('/notes'));

    expect(notice).not.toHaveBeenCalled();
    expect(folderTree.current?.watchFallback).toBe(false);
  });
});
