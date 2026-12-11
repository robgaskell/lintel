import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { Menu } from '@tauri-apps/api/menu';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { message } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { setTopLine, topLineOf } from '../docs/cursor.svelte';
import { createDoc, docs, untitledCounter } from '../docs/store.svelte';
import { listFolder, normalizePath, popupMenu } from '../ipc';
import { Workspace } from '../layout/workspace';
import { setWorkspace } from '../os/open';
import { startNew, startRename, trashItem } from './fileActions';
import { askInPage, pendingTrashPrompt } from './trashPrompt.svelte';
import { applyFolderChange, findNode, folderTree, setTreeRoot, toggleFolder, type TreeNode } from './tree.svelte';
import { runTreeAction, showTreeMenu, treeMenuItems, type TreeMenuTarget } from './treeMenu';
import type { FolderEntry, FolderListing } from './types';

type FakeEntry = { id?: string; item?: string; text?: string; enabled?: boolean; accelerator?: string; action?: (id: string) => void };

const native = vi.hoisted(() => ({
  menus: [] as { items: FakeEntry[]; rid: number; close: ReturnType<typeof vi.fn> }[],
}));

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: {
    new: vi.fn(async ({ items }: { items: FakeEntry[] }) => {
      const menu = { items, rid: 70 + native.menus.length, close: vi.fn(async () => {}) };
      native.menus.push(menu);
      return menu;
    }),
  },
  MenuItem: { new: vi.fn() },
  PredefinedMenuItem: { new: vi.fn() },
}));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(async () => {}), openUrl: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), save: vi.fn(), ask: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'w-3', setTheme: async () => {} }),
}));
vi.mock('../ipc', () => ({
  listFolder: vi.fn(),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  spellCheck: vi.fn(async (_lang: string, words: string[]) => words.map(() => true)),
  onSpellingWordsChanged: vi.fn(async () => () => {}),
  normalizePath: vi.fn(async (path: string) => path),
  readTextFile: vi.fn(async (path: string) => ({ text: `# ${path}\n`, hash: 'h' })),
  writeTextFile: vi.fn(),
  claimPath: vi.fn(async () => null),
  frontendReady: vi.fn(async () => []),
  releasePath: vi.fn(async () => {}),
  transferPath: vi.fn(async () => 1),
  completeHandoff: vi.fn(async () => true),
  cancelHandoff: vi.fn(async () => true),
  popupMenu: vi.fn(async () => {}),
}));
vi.mock('../os/recent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../os/recent')>()),
  recordRecent: vi.fn(async () => {}),
}));
vi.mock('./fileActions', () => ({ startNew: vi.fn(), startRename: vi.fn(), trashItem: vi.fn(async () => {}) }));
vi.mock('../os/platform', () => ({ currentPlatform: vi.fn(() => 'macos'), isMac: () => true }));

const file = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
const folder = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'folder', link: false });
const listings: Record<string, FolderListing> = {
  '/notes': { entries: [file('/notes', 'todo.md'), file('/notes', 'a.md'), folder('/notes', 'drafts')], truncated: false },
  '/notes/drafts': { entries: [file('/notes/drafts', 'b.md')], truncated: false },
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const row = (path: string): TreeMenuTarget => ({ kind: 'row', node: findNode(path)! });
const header: TreeMenuTarget = { kind: 'header' };
const labels = (items: { label: string }[]) => items.map((item) => item.label);
const lastMenu = () => native.menus.at(-1)!;
// The menu as shown, with — for each separator.
const shownTexts = () => lastMenu().items.map((entry) => (entry.item === 'Separator' ? '—' : entry.text));
const shownItem = (suffix: string) => lastMenu().items.find((entry) => entry.id?.endsWith(suffix))!;

let host: HTMLElement;
let ws: Workspace;

beforeEach(async () => {
  native.menus.length = 0;
  docs.clear();
  untitledCounter.n = 0;
  pendingTrashPrompt.current = null;
  vi.mocked(listFolder).mockReset().mockImplementation(async (path) => structuredClone(listings[path]!));
  vi.mocked(popupMenu).mockReset().mockImplementation(async () => {});
  vi.mocked(writeText).mockReset().mockImplementation(async () => {});
  vi.mocked(revealItemInDir).mockReset().mockImplementation(async () => {});
  vi.mocked(normalizePath).mockReset().mockImplementation(async (path) => path);
  vi.mocked(message).mockClear();
  vi.mocked(startNew).mockClear();
  vi.mocked(startRename).mockClear();
  vi.mocked(trashItem).mockClear();
  setTreeRoot('/notes');
  await settle();
  host = document.createElement('div');
  document.body.append(host);
  ws = new Workspace(host);
  setWorkspace(ws);
});

afterEach(() => {
  ws.dispose();
  host.remove();
  setTreeRoot(null);
});

describe('treeMenuItems (sidebar spec item 15)', () => {
  it('lists a row’s items in frame 5’s order, with a separator after Open to the Side, New Folder and Move to Trash', () => {
    const items = treeMenuItems(row('/notes/todo.md'), 'macos', true);

    expect(labels(items)).toEqual(['Open', 'Open to the Side', 'New File', 'New Folder', 'Rename…', 'Move to Trash', 'Reveal in Finder', 'Copy Path']);
    expect(items.filter((item) => item.separatorAfter).map((item) => item.label)).toEqual(['Open to the Side', 'New Folder', 'Move to Trash']);
    expect(items.every((item) => item.enabled)).toBe(true);
  });

  it('greys out Open and Open to the Side on a folder row only', () => {
    const items = treeMenuItems(row('/notes/drafts'), 'macos', true);

    expect(items.filter((item) => !item.enabled).map((item) => item.label)).toEqual(['Open', 'Open to the Side']);
  });

  it('shows F2 on Rename… and the OS’s Trash key on Move to Trash, named for the Recycle Bin on Windows', () => {
    const hint = (platform: 'macos' | 'windows' | 'linux') =>
      treeMenuItems(row('/notes/todo.md'), platform, true)
        .filter((item) => item.accelerator !== undefined)
        .map((item) => [item.label, item.accelerator]);

    expect(hint('macos')).toEqual([['Rename…', 'F2'], ['Move to Trash', 'Cmd+Backspace']]);
    expect(hint('windows')).toEqual([['Rename…', 'F2'], ['Move to Recycle Bin', 'Delete']]);
    expect(hint('linux')).toEqual([['Rename…', 'F2'], ['Move to Trash', 'Delete']]);
  });

  it('drops both shortcut hints when hints is false', () => {
    for (const platform of ['macos', 'windows', 'linux'] as const) {
      const items = treeMenuItems(row('/notes/todo.md'), platform, false);
      expect(items.filter((item) => 'accelerator' in item), platform).toEqual([]);
      expect(items).toHaveLength(8);
    }
  });

  it('names the reveal item as each OS does', () => {
    const reveal = (platform: 'macos' | 'windows' | 'linux') => treeMenuItems(row('/notes/drafts'), platform, true)[6]!.label;

    expect([reveal('macos'), reveal('windows'), reveal('linux')]).toEqual(['Reveal in Finder', 'Show in Explorer', 'Show in Folder']);
  });

  it('lists New File, New Folder and Collapse All for the header and the space below the rows', () => {
    const items = treeMenuItems(header, 'macos', true);

    expect(labels(items)).toEqual(['New File', 'New Folder', 'Collapse All']);
    expect(items.every((item) => item.enabled && !item.separatorAfter && item.accelerator === undefined)).toBe(true);
  });

  it('greys out New File and New Folder while the open folder is gone, as the header buttons are', () => {
    folderTree.current!.rootGone = true;

    expect(treeMenuItems(header, 'macos', true).map((item) => [item.label, item.enabled])).toEqual([
      ['New File', false],
      ['New Folder', false],
      ['Collapse All', true],
    ]);
  });
});

describe('showTreeMenu', () => {
  it('shows a row’s menu with its separators and hints, its ids carrying the window label', async () => {
    await showTreeMenu(row('/notes/todo.md'));

    expect(shownTexts()).toEqual(['Open', 'Open to the Side', '—', 'New File', 'New Folder', '—', 'Rename…', 'Move to Trash', '—', 'Reveal in Finder', 'Copy Path']);
    expect(shownItem('tree-rename').accelerator).toBe('F2');
    expect(shownItem('tree-trash').accelerator).toBe('Cmd+Backspace');
    expect(lastMenu().items.filter((entry) => entry.id !== undefined).every((entry) => entry.id!.includes('w-3'))).toBe(true);
    expect(popupMenu).toHaveBeenCalledWith(lastMenu().rid);
  });

  it('shows the header menu with no separator', async () => {
    await showTreeMenu(header);

    expect(shownTexts()).toEqual(['New File', 'New Folder', 'Collapse All']);
  });

  it('gives each menu its own ids, and closes the last menu only when the next is built', async () => {
    await showTreeMenu(header);
    const first = lastMenu();
    expect(first.close).not.toHaveBeenCalled();

    await showTreeMenu(header);

    const ids = (menu: typeof first) => menu.items.map((entry) => entry.id);
    expect(ids(lastMenu()).some((id) => ids(first).includes(id))).toBe(false);
    expect(first.close).toHaveBeenCalledTimes(1);
  });

  it('waits for the mouse buttons to be released before popupMenu', async () => {
    let release!: (released: boolean) => void;
    const shown = showTreeMenu(header, new Promise<boolean>((resolve) => (release = resolve)));
    await settle();
    expect(popupMenu).not.toHaveBeenCalled();

    release(true);
    await shown;

    expect(popupMenu).toHaveBeenCalledTimes(1);
  });

  it('shows nothing when the window loses focus before the buttons are released', async () => {
    await showTreeMenu(header, Promise.resolve(false));

    expect(popupMenu).not.toHaveBeenCalled();
  });

  it('does nothing while the Move to Trash prompt is open (Ruling 143)', async () => {
    void askInPage({ title: 'Move?', message: '', confirm: 'Move to Trash' });

    await showTreeMenu(row('/notes/todo.md'));

    expect(native.menus).toHaveLength(0);
    expect(popupMenu).not.toHaveBeenCalled();
  });

  it('pops up only the newest of two overlapping menus, and closes the older (M3)', async () => {
    let finishFirst!: () => void;
    const realNew = vi.mocked(Menu.new).getMockImplementation()!;
    vi.mocked(Menu.new).mockImplementationOnce(async (opts) => {
      await new Promise<void>((resolve) => (finishFirst = resolve));
      return realNew(opts);
    });
    const first = showTreeMenu(row('/notes/todo.md'));
    await showTreeMenu(header);
    finishFirst();
    await first;

    expect(native.menus.map((menu) => menu.items.length)).toEqual([3, 11]);
    expect(vi.mocked(popupMenu).mock.calls).toEqual([[native.menus[0]!.rid]]);
    expect(native.menus[1]!.close).toHaveBeenCalledTimes(1);
    expect(native.menus[0]!.close).not.toHaveBeenCalled();
  });

  it('shows the reason when a chosen item fails (M4)', async () => {
    vi.mocked(revealItemInDir).mockRejectedValueOnce('No such file or directory');
    await showTreeMenu(row('/notes/todo.md'));

    shownItem('tree-reveal').action!(shownItem('tree-reveal').id!);
    await settle();

    expect(message).toHaveBeenCalledWith('No such file or directory', { title: 'Lintel', kind: 'error' });
  });

  it('runs the chosen item for the row the menu was shown for', async () => {
    await showTreeMenu(row('/notes/drafts'));

    shownItem('tree-reveal').action!(shownItem('tree-reveal').id!);
    await settle();

    expect(revealItemInDir).toHaveBeenCalledWith('/notes/drafts');
  });
});

describe('runTreeAction', () => {
  it('reveals a file and a folder by their paths', async () => {
    await runTreeAction('tree-reveal', row('/notes/todo.md'));
    await runTreeAction('tree-reveal', row('/notes/drafts'));

    expect(vi.mocked(revealItemInDir).mock.calls).toEqual([['/notes/todo.md'], ['/notes/drafts']]);
  });

  it('copies the absolute path', async () => {
    await runTreeAction('tree-copy-path', row('/notes/drafts'));

    expect(writeText).toHaveBeenCalledWith('/notes/drafts');
  });

  it('starts New File and New Folder at the row, or at the root from the header', () => {
    const drafts = findNode('/notes/drafts');
    runTreeAction('tree-new-file', row('/notes/drafts'));
    runTreeAction('tree-new-folder', header);

    expect(vi.mocked(startNew).mock.calls).toEqual([
      ['file', drafts],
      ['folder', null],
    ]);
  });

  it('starts Rename and Move to Trash on the row', async () => {
    const todo = findNode('/notes/todo.md');
    runTreeAction('tree-rename', row('/notes/todo.md'));
    await runTreeAction('tree-trash', row('/notes/todo.md'));

    expect(startRename).toHaveBeenCalledWith(todo);
    expect(trashItem).toHaveBeenCalledWith(todo);
  });

  it('collapses every folder from the header', async () => {
    const drafts = findNode('/notes/drafts') as TreeNode;
    await toggleFolder(drafts);
    expect(drafts.expanded).toBe(true);

    runTreeAction('tree-collapse-all', header);

    expect(findNode('/notes/drafts')!.expanded).toBe(false);
  });

  it('opens a file in the active group', async () => {
    ws.openDoc(createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h', mode: 'edit' }));
    flushSync();

    await runTreeAction('tree-open', row('/notes/todo.md'));
    flushSync();

    expect([...docs.values()].map((doc) => doc.path)).toEqual(['/notes/a.md', '/notes/todo.md']);
    expect(ws.groupCount()).toBe(1);
  });

  it('opens a file not open here in a new group right of the active group', async () => {
    const a = createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h', mode: 'edit' });
    ws.openDoc(a);
    flushSync();
    const active = ws.activePanelId();
    const openDoc = vi.spyOn(ws, 'openDoc');

    await runTreeAction('tree-open-side', row('/notes/todo.md'));
    flushSync();

    const todo = [...docs.values()].find((doc) => doc.path === '/notes/todo.md')!;
    expect(openDoc).toHaveBeenCalledWith(todo, { referenceId: active, direction: 'right' });
    expect(ws.groupCount()).toBe(2);
  });

  it('opens a second view of a file already open here, right of the active group', async () => {
    const todo = createDoc({ path: '/notes/todo.md', raw: 't', hash: 'h', mode: 'edit' });
    ws.openDoc(todo);
    flushSync();
    const active = ws.activePanelId();
    const openView = vi.spyOn(ws, 'openView');

    await runTreeAction('tree-open-side', row('/notes/todo.md'));
    flushSync();

    expect(openView).toHaveBeenCalledWith(todo.id, { referenceId: active, direction: 'right', ownTopLine: true });
    expect(ws.groupCount()).toBe(2);
    expect(docs.size).toBe(1);
  });

  it('starts the second view at the doc’s own top line, not the active view’s (F1)', async () => {
    const todo = createDoc({ path: '/notes/todo.md', raw: 't\n'.repeat(300), hash: 'h', mode: 'edit' });
    ws.openDoc(todo);
    flushSync();
    const todoView = ws.activePanelId()!;
    setTopLine(todoView, 7);
    ws.openDoc(createDoc({ path: '/notes/plan.md', raw: 'p\n'.repeat(300), hash: 'h', mode: 'edit' }));
    flushSync();
    setTopLine(ws.activePanelId()!, 240);
    const openView = vi.spyOn(ws, 'openView');

    await runTreeAction('tree-open-side', row('/notes/todo.md'));
    flushSync();

    expect(topLineOf(openView.mock.results[0]!.value as string)).toBe(7);
  });

  it('finds the open doc by its normalised path, as a symlink or another spelling reaches it (F6)', async () => {
    const todo = createDoc({ path: '/shared/todo.md', raw: 't', hash: 'h', mode: 'edit' });
    ws.openDoc(todo);
    flushSync();
    vi.mocked(normalizePath).mockImplementation(async (path) => (path === '/notes/todo.md' ? '/shared/todo.md' : path));

    await runTreeAction('tree-open-side', row('/notes/todo.md'));
    flushSync();

    expect(ws.groupCount()).toBe(2);
    expect(docs.size).toBe(1);
  });

  it('falls back to the tree’s path when it cannot be normalised', async () => {
    ws.openDoc(createDoc({ path: '/notes/todo.md', raw: 't', hash: 'h', mode: 'edit' }));
    flushSync();
    vi.mocked(normalizePath).mockRejectedValueOnce('gone');

    await runTreeAction('tree-open-side', row('/notes/todo.md'));
    flushSync();

    expect(ws.groupCount()).toBe(2);
  });

  it('asks for no view when no group is active (M18)', async () => {
    const todo = createDoc({ path: '/notes/todo.md', raw: 't', hash: 'h', mode: 'edit' });
    ws.openDoc(todo);
    flushSync();
    vi.spyOn(ws, 'activePanelId').mockReturnValue(null);
    const openView = vi.spyOn(ws, 'openView');

    await runTreeAction('tree-open-side', row('/notes/todo.md'));

    expect(openView).not.toHaveBeenCalled();
  });

  it('does nothing for a row that left the tree while the menu was open (F2)', async () => {
    const target = row('/notes/todo.md');
    vi.mocked(listFolder).mockImplementation(async (path) => {
      const listing = structuredClone(listings[path]!);
      if (path === '/notes') listing.entries = listing.entries.filter((entry) => entry.name !== 'todo.md');
      return listing;
    });
    await applyFolderChange({ root: '/notes', paths: ['/notes/todo.md'], rescan: false, rootGone: false });
    expect(findNode('/notes/todo.md')).toBeNull();

    for (const id of ['tree-rename', 'tree-trash', 'tree-new-file', 'tree-new-folder', 'tree-reveal', 'tree-copy-path']) {
      await runTreeAction(id, target);
    }

    expect([startRename, trashItem, startNew, revealItemInDir, writeText].map((fn) => vi.mocked(fn).mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
  });

  it('opens nothing for a folder row', async () => {
    await runTreeAction('tree-open', row('/notes/drafts'));
    await runTreeAction('tree-open-side', row('/notes/drafts'));

    expect(docs.size).toBe(0);
  });
});
