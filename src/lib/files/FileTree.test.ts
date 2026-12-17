import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { message } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { createDoc, docs } from '../docs/store.svelte';
import { setUiLanguage, t } from '../i18n/index.svelte';
import type { UiError } from '../i18n/uiError';
import { listFolder, popupMenu } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import { openPaths } from '../os/open';
import { cssRule, readSource } from '../../test/source';
import FileTree from './FileTree.svelte';
import { RowFlags } from './rowFlags.svelte';
import { startNew, startRename } from './fileActions';
import { askInPage, pendingTrashPrompt } from './trashPrompt.svelte';
import { applyFolderChange, findNode, folderTree, listChildren, revealPath, selectedPath, setTreeRoot, toggleFolder, visibleRows } from './tree.svelte';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({
  listFolder: vi.fn(),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  countMarkdown: vi.fn(async () => ({ count: 1, complete: true })),
  trashEntry: vi.fn(async () => {}),
  popupMenu: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), ask: vi.fn(), confirm: vi.fn() }));
vi.mock('../os/open', () => ({ openPaths: vi.fn(async () => {}) }));

type FakeEntry = { id?: string; item?: string; text?: string; enabled?: boolean; action?: (id: string) => void };
const native = vi.hoisted(() => ({ menus: [] as { items: FakeEntry[]; rid: number }[] }));
vi.mock('@tauri-apps/api/menu', () => ({
  Menu: {
    new: vi.fn(async ({ items }: { items: FakeEntry[] }) => {
      const menu = { items, rid: 90 + native.menus.length, close: vi.fn(async () => {}) };
      native.menus.push(menu);
      return menu;
    }),
  },
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(async () => {}), openUrl: vi.fn() }));

const file = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
const folder = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'folder', link: false });

let listings: Record<string, FolderListing>;
const unreadable: UiError = { code: 'folders.unreadable', args: { name: 'drafts' }, message: 'Rust English' };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const px = (value: string) => Number.parseFloat(value) || 0;
const css = () => readSource('src/lib/files/FileTree.svelte').replace(/\r\n/g, '\n');

async function showNotes() {
  setTreeRoot('/notes');
  await settle();
  return render(FileTree, { tree: folderTree.current! });
}

async function expand(path: string) {
  await toggleFolder(findNode(path)!);
  flushSync();
}

const items = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const rowNames = (root: ParentNode) => [...root.querySelectorAll('[role="treeitem"] > .row .name')].map((el) => el.textContent);
const item = (root: ParentNode, name: string) => items(root).find((el) => el.querySelector(':scope > .row .name')?.textContent === name)!;

beforeEach(() => {
  listings = {
    '/notes': { entries: [file('/notes', 'todo.md'), folder('/notes', 'drafts'), folder('/notes', 'journal'), file('/notes', 'README.md')], truncated: false },
    '/notes/drafts': { entries: [file('/notes/drafts', 'chapter-10.md'), folder('/notes/drafts', 'old'), file('/notes/drafts', 'chapter-2.md')], truncated: false },
    '/notes/drafts/old': { entries: [file('/notes/drafts/old', 'a.md')], truncated: false },
  };
  setTreeRoot(null);
  selectedPath.current = null;
  docs.clear();
  vi.mocked(listFolder).mockReset();
  vi.mocked(listFolder).mockImplementation(async (path) => structuredClone(listings[path]!));
  vi.mocked(message).mockClear();
  vi.mocked(openPaths).mockClear();
});

describe('FileTree (sidebar spec item 7)', () => {
  it('shows the listed rows in order, and a folder’s children once it is expanded', async () => {
    const { container } = await showNotes();
    expect(rowNames(container)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);

    await expand('/notes/drafts');

    expect(rowNames(container)).toEqual(['drafts', 'old', 'chapter-2.md', 'chapter-10.md', 'journal', 'README.md', 'todo.md']);
    expect(item(container, 'drafts').querySelector(':scope > [role="group"]')).not.toBeNull();
  });

  it('names the tree after the folder', async () => {
    const { container } = await showNotes();
    expect(container.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Files in notes');
  });

  it('names each row by its own name only, not by the rows under it', async () => {
    const { getByRole } = await showNotes();
    await expand('/notes/drafts');

    expect(getByRole('treeitem', { name: 'drafts' })).not.toBeNull();
    expect(getByRole('treeitem', { name: 'chapter-2.md' })).not.toBeNull();
  });

  it('takes every row’s level, set size, position and open state from visibleRows', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    await expand('/notes/drafts/old');

    const attrs = (el: HTMLElement) => ['aria-level', 'aria-setsize', 'aria-posinset', 'aria-expanded'].map((a) => el.getAttribute(a));
    expect(items(container).map(attrs)).toEqual(
      visibleRows(folderTree.current!).map((row) => [
        String(row.level),
        String(row.setSize),
        String(row.posInSet),
        row.kind === 'entry' && row.node.entry.kind === 'folder' ? String(row.node.expanded) : null,
      ]),
    );
    // Pinned too, so a slip in visibleRows itself still fails here.
    expect(attrs(item(container, 'drafts'))).toEqual(['1', '4', '1', 'true']);
    expect(attrs(item(container, 'journal'))).toEqual(['1', '4', '2', 'false']);
    expect(attrs(item(container, 'a.md'))).toEqual(['3', '1', '1', null]);
    expect(attrs(item(container, 'chapter-10.md'))).toEqual(['2', '3', '3', null]);
  });

  it('indents 18 px per level from a 6 px edge, as frame 1 does', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    await expand('/notes/drafts/old');
    const inset = (name: string) => item(container, name).querySelector<HTMLElement>(':scope > .row')!.style.paddingInlineStart;
    expect([inset('drafts'), inset('old'), inset('a.md')]).toEqual(['6px', '24px', '42px']);
  });

  it('makes the tree one tab stop: its first row', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    expect([...container.querySelectorAll('[tabindex="0"]')]).toEqual([item(container, 'drafts')]);
    expect(items(container).slice(1).every((el) => el.getAttribute('tabindex') === '-1')).toBe(true);
  });

  it('keeps file and folder names in their own case', () => {
    expect(css()).not.toMatch(/text-transform/);
  });
});

describe('the cap row (sidebar spec item 7)', () => {
  it('ends a capped listing with a disabled row, counted in its set and named by its text', async () => {
    listings['/notes']!.truncated = true;
    listings['/notes/drafts']!.truncated = true;
    const { container, getAllByRole } = await showNotes();
    await expand('/notes/drafts');

    const more = getAllByRole('treeitem', { name: 'More items not shown.' });
    expect(more).toHaveLength(2);
    for (const el of more) {
      expect(el.getAttribute('aria-disabled')).toBe('true');
      expect(el.parentElement!.lastElementChild).toBe(el);
      expect(el.getAttribute('aria-posinset')).toBe(el.getAttribute('aria-setsize'));
      expect(el.querySelector('button, a[href], input')).toBeNull();
    }
    expect(more.map((el) => [el.getAttribute('aria-level'), el.getAttribute('aria-setsize')])).toEqual([
      ['2', '4'],
      ['1', '5'],
    ]);
    expect(container.querySelector('[role="tree"]')!.lastElementChild).toBe(more[1]);
  });

  it('keeps every cap row, nested or not, out of the tab order', async () => {
    listings['/notes']!.truncated = true;
    listings['/notes/drafts']!.truncated = true;
    listings['/notes/drafts/old']!.truncated = true;
    const { container, getAllByRole } = await showNotes();
    await expand('/notes/drafts');
    await expand('/notes/drafts/old');

    const more = getAllByRole('treeitem', { name: 'More items not shown.' });
    expect(more.map((el) => el.getAttribute('aria-level'))).toEqual(['3', '2', '1']);
    for (const el of more) expect(el.getAttribute('tabindex')).toBe('-1');
    expect([...container.querySelectorAll('[tabindex="0"]')]).toEqual([item(container, 'drafts')]);
  });
});

describe('a failed listing (sidebar spec item 7)', () => {
  async function failDrafts() {
    const view = await showNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await expand('/notes/drafts');
    return view;
  }

  it('is its own row in the folder, named by the error, with Try Again for the mouse only', async () => {
    const { container, getByRole } = await failDrafts();

    const error = getByRole('treeitem', { name: 'Could not read the folder drafts.' });
    expect(error.parentElement!.getAttribute('role')).toBe('group');
    expect(error.parentElement!.parentElement).toBe(item(container, 'drafts'));
    expect([error.getAttribute('aria-level'), error.getAttribute('aria-setsize'), error.getAttribute('aria-posinset')]).toEqual(['2', '1', '1']);
    expect(document.getElementById(error.getAttribute('aria-describedby')!)?.textContent).toBe('Press Enter to try again.');
    expect(getByRole('treeitem', { name: 'drafts' })).toBe(item(container, 'drafts'));
    expect(error.querySelector('button')?.getAttribute('tabindex')).toBe('-1');
    expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it('lists the folder again on Try Again, and never opens a dialog', async () => {
    const { container, getByRole } = await failDrafts();
    expect(listFolder).toHaveBeenCalledTimes(2);

    await fireEvent.click(getByRole('button', { name: 'Try Again' }));
    await settle();
    flushSync();

    expect(listFolder).toHaveBeenCalledTimes(3);
    expect(listFolder).toHaveBeenLastCalledWith('/notes/drafts');
    expect(container.querySelector('.error')).toBeNull();
    expect(rowNames(container)).toEqual(['drafts', 'old', 'chapter-2.md', 'chapter-10.md', 'journal', 'README.md', 'todo.md']);
    expect(message).not.toHaveBeenCalled();
  });

  it('lists the folder again on Enter, and moves focus to the folder’s row (Ruling 42)', async () => {
    const { container, getByRole } = await failDrafts();
    const error = getByRole('treeitem', { name: 'Could not read the folder drafts.' });
    error.focus();

    await fireEvent.keyDown(error, { key: 'Enter' });
    await settle();
    flushSync();

    expect(listFolder).toHaveBeenCalledTimes(3);
    expect(document.activeElement).toBe(item(container, 'drafts'));
  });

  it('moves focus from Try Again to the folder’s row, even when the listing fails again (Ruling 42)', async () => {
    const { container, getByRole } = await failDrafts();
    const button = getByRole('button', { name: 'Try Again' });
    button.focus();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);

    await fireEvent.click(button);
    await settle();
    flushSync();

    expect(document.activeElement).toBe(item(container, 'drafts'));
  });

  it('leaves focus alone when it was not on the error', async () => {
    const outside = document.body.appendChild(document.createElement('button'));
    const { getByRole } = await failDrafts();
    outside.focus();

    await fireEvent.click(getByRole('button', { name: 'Try Again' }));
    await settle();
    flushSync();

    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('after a failed re-list, shows only the error row, and the open sub-folder comes back with Try Again', async () => {
    const { container, getByRole } = await showNotes();
    await expand('/notes/drafts');
    await expand('/notes/drafts/old');
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await listChildren(findNode('/notes/drafts'));
    flushSync();

    expect(rowNames(container)).toEqual(['drafts', 'journal', 'README.md', 'todo.md']);
    expect(container.querySelector('.error')).not.toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Try Again' }));
    await settle();
    flushSync();
    expect(rowNames(container)).toEqual(['drafts', 'old', 'a.md', 'chapter-2.md', 'chapter-10.md', 'journal', 'README.md', 'todo.md']);
  });
});

describe('FileTree targets and tokens (sidebar spec items 8 and 18)', () => {
  const big = (el: HTMLElement, what: 'both' | 'height' = 'both') => {
    const style = getComputedStyle(el);
    if (what === 'both') expect(Math.max(px(style.width), px(style.minWidth)), el.outerHTML).toBeGreaterThanOrEqual(24);
    expect(Math.max(px(style.height), px(style.minHeight)), el.outerHTML).toBeGreaterThanOrEqual(24);
  };

  it('makes every row at least 24 px high and every twisty at least 24 by 24 px (Ruling 40)', async () => {
    const { container } = await showNotes();
    const rows = [...container.querySelectorAll<HTMLElement>('[role="treeitem"] > .row')];
    const twisties = [...container.querySelectorAll<HTMLElement>('.twisty')];
    expect(rows).toHaveLength(4);
    expect(twisties).toHaveLength(4);
    for (const row of rows) {
      // A row is a flex box as wide as the column, which is at least 160 px.
      expect(getComputedStyle(row).display).toBe('flex');
      big(row, 'height');
    }
    for (const twisty of twisties) big(twisty);
  });

  it('makes Try Again at least 24 by 24 px', async () => {
    await showNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await expand('/notes/drafts');
    big(document.querySelector<HTMLElement>('.error button')!);
  });

  it('draws rows on --sidebar-row-hover and --sidebar-active, the error in --sidebar-error, and focus in --accent', () => {
    expect(cssRule(css(), '.row:hover')).toMatch(/background: var\(--sidebar-row-hover\);/);
    expect(cssRule(css(), "[role='treeitem']:global([aria-selected='true']) > .row")).toMatch(/background: var\(--sidebar-active\);/);
    expect(cssRule(css(), '.error')).toMatch(/color: var\(--sidebar-error\);/);
    expect(cssRule(css(), "[role='treeitem']:focus-visible > .row")).toMatch(/outline: 2px solid var\(--accent\);/);
  });
});

const focusOn = (root: ParentNode, name: string) => {
  item(root, name).focus();
  flushSync();
};
const press = async (key: string, init: KeyboardEventInit = {}) => {
  await fireEvent.keyDown(document.activeElement!, { key, ...init });
  await settle();
  flushSync();
};
const focusedName = () => {
  const el = document.activeElement as HTMLElement | null;
  return el?.querySelector(':scope > .row .name')?.textContent ?? el?.querySelector(':scope > .row')?.textContent?.trim();
};
const stops = (root: ParentNode) => [...root.querySelectorAll('[tabindex="0"]')];
const selected = (root: ParentNode) => items(root).filter((el) => el.getAttribute('aria-selected') === 'true');

describe('selection and the tab stop (sidebar spec item 8)', () => {
  it("selects the active tab's file only, and moving focus does not change it", async () => {
    const { container } = await showNotes();
    selectedPath.current = '/notes/todo.md';
    flushSync();
    expect(selected(container)).toEqual([item(container, 'todo.md')]);

    focusOn(container, 'drafts');
    await press('ArrowDown');

    expect(document.activeElement).toBe(item(container, 'journal'));
    expect(selected(container)).toEqual([item(container, 'todo.md')]);
  });

  it('puts the tab stop on the selected row while it is shown, else on the first row', async () => {
    const { container } = await showNotes();
    selectedPath.current = '/notes/drafts/chapter-2.md';
    flushSync();
    expect(stops(container)).toEqual([item(container, 'drafts')]);

    await expand('/notes/drafts');

    expect(stops(container)).toEqual([item(container, 'chapter-2.md')]);
  });

  it('moves the tab stop with focus in the tree, and back to the selected row when focus leaves (Ruling 51)', async () => {
    const outside = document.body.appendChild(document.createElement('button'));
    onTestFinished(() => outside.remove());
    const { container } = await showNotes();
    selectedPath.current = '/notes/todo.md';
    flushSync();

    focusOn(container, 'journal');
    expect(stops(container)).toEqual([item(container, 'journal')]);

    outside.focus();
    flushSync();
    expect(stops(container)).toEqual([item(container, 'todo.md')]);
  });
});

describe('tree keys (sidebar spec item 8)', () => {
  it('moves between visible rows with Down, Up, Home and End, stopping at the ends', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    focusOn(container, 'drafts');

    const seen: (string | undefined)[] = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'Home', 'ArrowUp']) {
      await press(key);
      seen.push(focusedName());
    }

    expect(seen).toEqual(['old', 'chapter-2.md', 'old', 'todo.md', 'todo.md', 'drafts', 'drafts']);
  });

  it('opens a closed folder with Right, then moves to its first child', async () => {
    const { container } = await showNotes();
    focusOn(container, 'drafts');

    await press('ArrowRight');
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('true');
    expect(listFolder).toHaveBeenLastCalledWith('/notes/drafts');
    expect(focusedName()).toBe('drafts');

    await press('ArrowRight');
    expect(focusedName()).toBe('old');
  });

  it('closes an open folder with Left, and otherwise moves to the parent', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    focusOn(container, 'chapter-2.md');

    await press('ArrowLeft');
    expect(focusedName()).toBe('drafts');
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('true');

    await press('ArrowLeft');
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('false');
    expect(focusedName()).toBe('drafts');

    await press('ArrowLeft');
    expect(focusedName()).toBe('drafts');
  });

  it('opens a file with Enter, and toggles a folder', async () => {
    const { container } = await showNotes();
    focusOn(container, 'todo.md');
    await press('Enter');
    expect(openPaths).toHaveBeenCalledExactlyOnceWith(['/notes/todo.md']);

    focusOn(container, 'drafts');
    await press('Enter');
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('true');
    await press('Enter');
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('false');
    expect(openPaths).toHaveBeenCalledTimes(1);
  });

  it('leaves the keys alone with Ctrl, Alt or Cmd held, while composing, or with Shift on a key that types nothing', async () => {
    const { container } = await showNotes();
    focusOn(container, 'drafts');
    await press('ArrowDown', { ctrlKey: true });
    await press('ArrowDown', { altKey: true });
    await press('ArrowDown', { metaKey: true });
    await press('ArrowDown', { isComposing: true });
    await press('ArrowDown', { shiftKey: true });
    expect(focusedName()).toBe('drafts');
  });

  it('does nothing on Right on a file, or on an open folder with nothing in it', async () => {
    listings['/notes/empty'] = { entries: [], truncated: false };
    listings['/notes']!.entries.push(folder('/notes', 'empty'));
    const { container } = await showNotes();
    await expand('/notes/empty');
    focusOn(container, 'empty');
    await press('ArrowRight');
    expect(focusedName()).toBe('empty');

    focusOn(container, 'README.md');
    await press('ArrowRight');
    expect(focusedName()).toBe('README.md');
  });

  it('keeps the browser from also acting on a key it handles, and lets Tab, Escape and F-keys through', async () => {
    const { container } = await showNotes();
    const sent = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowRight', 'ArrowLeft', 'Enter', 'j', ' ']) {
      focusOn(container, 'journal');
      expect(await sent(key), key).toBe(false);
    }
    for (const key of ['Tab', 'Escape', 'F3', 'F10', 'Backspace']) {
      focusOn(container, 'journal');
      expect(await sent(key), key).toBe(true);
    }
  });

  it('walks through error and cap rows; Enter retries an error once, and does nothing on the cap row (Ruling 45)', async () => {
    listings['/notes']!.truncated = true;
    const { container, getByRole } = await showNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await expand('/notes/drafts');
    const error = getByRole('treeitem', { name: 'Could not read the folder drafts.' });
    const more = getByRole('treeitem', { name: 'More items not shown.' });
    focusOn(container, 'drafts');

    await press('ArrowDown');
    expect(document.activeElement).toBe(error);
    await press('ArrowDown');
    expect(focusedName()).toBe('journal');
    await press('End');
    expect(document.activeElement).toBe(more);

    const calls = vi.mocked(listFolder).mock.calls.length;
    for (const key of ['Enter', 'ArrowRight', 'ArrowLeft']) await press(key);
    expect(document.activeElement).toBe(more);
    expect(listFolder).toHaveBeenCalledTimes(calls);
    expect(openPaths).not.toHaveBeenCalled();

    error.focus();
    await press('Enter');
    expect(listFolder).toHaveBeenCalledTimes(calls + 1);
  });
});

describe('type-ahead (sidebar spec item 8)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('builds a prefix: "jo" stays on journal, where "o" alone would go to old', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    focusOn(container, 'drafts');

    await press('j');
    await press('o');

    expect(focusedName()).toBe('journal');
  });

  it('keeps the prefix at exactly 500 ms and starts a new one after', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    focusOn(container, 'drafts');

    await press('j');
    later(500);
    await press('o');
    expect(focusedName()).toBe('journal');
    later(501);
    await press('o');
    expect(focusedName()).toBe('old');
  });

  it('types with Shift, and with AltGr, which Windows sends as Ctrl+Alt', async () => {
    const { container } = await showNotes();
    focusOn(container, 'drafts');
    await press('J', { shiftKey: true });
    expect(focusedName()).toBe('journal');

    later(600);
    await press('t', { ctrlKey: true, altKey: true });
    expect(focusedName()).toBe('journal');
    await press('t', { ctrlKey: true, altKey: true, modifierAltGraph: true } as KeyboardEventInit);
    expect(focusedName()).toBe('todo.md');
  });

  it('moves to the next visible row starting with what was typed within 500 ms, ignoring case', async () => {
    const { container } = await showNotes();
    await expand('/notes/drafts');
    focusOn(container, 'chapter-2.md');

    await press('C');
    later(400);
    await press('h');
    expect(focusedName()).toBe('chapter-10.md');

    later(400);
    await press('a');
    expect(focusedName()).toBe('chapter-10.md');
  });

  it('starts a new prefix after 500 ms', async () => {
    const { container } = await showNotes();
    focusOn(container, 'drafts');

    await press('j');
    expect(focusedName()).toBe('journal');
    later(600);
    await press('r');
    expect(focusedName()).toBe('README.md');
    later(400);
    await press('e');
    expect(focusedName()).toBe('README.md');
  });

  it('skips error and cap rows (Ruling 45)', async () => {
    listings['/notes']!.truncated = true;
    const { container } = await showNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await expand('/notes/drafts');
    focusOn(container, 'journal');

    await press('m');
    later(600);
    await press('c');
    later(600);
    await press('t');

    expect(focusedName()).toBe('todo.md');
  });

  it('hears only keys typed in the tree', async () => {
    const outside = document.body.appendChild(document.createElement('input'));
    onTestFinished(() => outside.remove());
    const { container } = await showNotes();
    await fireEvent.keyDown(outside, { key: 'c' });
    focusOn(container, 'drafts');

    await press('j');

    expect(focusedName()).toBe('journal');
  });
});

describe('the mouse (sidebar spec item 8)', () => {
  const rowOf = (root: ParentNode, name: string) => item(root, name).querySelector<HTMLElement>(':scope > .row')!;

  it('opens a file on a click, and puts focus and the tab stop on its row (Ruling 49)', async () => {
    const { container } = await showNotes();
    await fireEvent.click(rowOf(container, 'todo.md'));
    flushSync();

    expect(openPaths).toHaveBeenCalledExactlyOnceWith(['/notes/todo.md']);
    expect(document.activeElement).toBe(item(container, 'todo.md'));
    expect(stops(container)).toEqual([item(container, 'todo.md')]);
  });

  it('leaves focus that the press already put on the row alone, so WebKit shows no focus ring', async () => {
    const { container } = await showNotes();
    item(container, 'todo.md').focus();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    onTestFinished(() => focus.mockRestore());

    await fireEvent.click(rowOf(container, 'todo.md'));

    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(item(container, 'todo.md'));
  });

  // As a click on the New field's blank row does: neither opens the file nor closes the field.
  it('keeps the Rename field open on a click on the blank part of its row', async () => {
    const { container } = await showNotes();
    startRename(findNode('/notes/todo.md')!);
    flushSync();
    const input = container.querySelector<HTMLInputElement>('input.rename')!;
    await fireEvent.input(input, { target: { value: 'q/' } });

    await fireEvent.click(rowOf(container, 'todo.md').querySelector('.twisty')!);
    flushSync();

    expect(openPaths).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(container.querySelector('input.rename')).toBe(input);
  });

  it('toggles a folder on a click on its row or its twisty, and not on a click on a row inside it', async () => {
    const { container } = await showNotes();
    await fireEvent.click(rowOf(container, 'drafts'));
    await settle();
    flushSync();
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('true');

    await fireEvent.click(rowOf(container, 'chapter-2.md'));
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('true');
    expect(openPaths).toHaveBeenCalledExactlyOnceWith(['/notes/drafts/chapter-2.md']);

    await fireEvent.click(rowOf(container, 'drafts').querySelector('.twisty')!);
    flushSync();
    expect(item(container, 'drafts').getAttribute('aria-expanded')).toBe('false');
  });
});

describe('the unsaved mark (sidebar spec items 8 and 16)', () => {
  async function withDirtyChapter() {
    const view = await showNotes();
    await expand('/notes/drafts');
    const doc = createDoc({ path: '/notes/drafts/chapter-2.md', raw: 'a', hash: 'h', mode: 'edit' });
    doc.text = 'ab';
    createDoc({ path: '/notes/todo.md', raw: 'a', hash: 'h', mode: 'edit' });
    flushSync();
    return view;
  }
  const label = (row: HTMLElement) => document.getElementById(row.getAttribute('aria-labelledby')!)?.textContent;

  it('shows ● after the name of a file open here with unsaved edits, and adds it to the row’s name', async () => {
    const { container, getByRole } = await withDirtyChapter();
    const row = item(container, 'chapter-2.md');

    const mark = row.querySelector(':scope > .row .name + .unsaved');
    expect(mark?.textContent).toBe('●');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(getByRole('treeitem', { name: 'chapter-2.md, unsaved changes' })).toBe(row);
    expect(item(container, 'todo.md').querySelector('.unsaved')).toBeNull();
    expect(label(item(container, 'todo.md'))).toBe('todo.md');
  });

  it('drops the mark once the file is saved', async () => {
    const { container } = await withDirtyChapter();
    const doc = [...docs.values()].find((d) => d.path === '/notes/drafts/chapter-2.md')!;
    doc.savedText = doc.text;
    flushSync();
    expect(item(container, 'chapter-2.md').querySelector('.unsaved')).toBeNull();
    expect(label(item(container, 'chapter-2.md'))).toBe('chapter-2.md');
  });

  it('keeps the file name in the German name, with the German label (label in name)', async () => {
    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    const { container } = await withDirtyChapter();
    const name = label(item(container, 'chapter-2.md'));

    expect(name).toContain('chapter-2.md');
    expect(name).toContain('nicht gespeicherte Änderungen');
    expect(name).toBe(t('a11y.treeUnsaved', { name: 'chapter-2.md' }));
  });

  it('names every row in German by the name it shows: file, folder and unsaved file (label in name)', async () => {
    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    const { container, getByRole } = await withDirtyChapter();

    for (const name of ['todo.md', 'drafts', 'journal', 'README.md', 'chapter-10.md', 'old']) {
      expect(getByRole('treeitem', { name })).toBe(item(container, name));
    }
    expect(getByRole('treeitem', { name: 'chapter-2.md, nicht gespeicherte Änderungen' })).toBe(item(container, 'chapter-2.md'));
    expect(getByRole('tree', { name: 'Dateien in notes' })).toBe(container.querySelector('[role="tree"]'));
  });
});

describe('the active file (sidebar spec item 8)', () => {
  let scroll: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    scroll = vi.fn();
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = scroll as unknown as Element['scrollIntoView'];
    sidebar.folder = '/notes';
  });
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    sidebar.folder = null;
  });
  const rowOf = (root: ParentNode, name: string) => item(root, name).querySelector(':scope > .row');

  it('selects a revealed row and scrolls it into view, without moving focus', async () => {
    const outside = document.body.appendChild(document.createElement('button'));
    onTestFinished(() => outside.remove());
    const { container } = await showNotes();
    outside.focus();

    await revealPath('/notes/drafts/old/a.md');
    await settle();
    flushSync();

    expect(selected(container)).toEqual([item(container, 'a.md')]);
    expect(scroll.mock.contexts).toContain(rowOf(container, 'a.md'));
    expect(document.activeElement).toBe(outside);
  });

  it('scrolls the selected row into view when the tree is drawn (Ruling 47)', async () => {
    setTreeRoot('/notes');
    await revealPath('/notes/drafts/chapter-2.md');
    scroll.mockClear();

    const { container } = render(FileTree, { tree: folderTree.current! });
    await settle();
    flushSync();

    expect(scroll.mock.contexts).toContain(rowOf(container, 'chapter-2.md'));
  });
});

// Mounting 5,000 rows under jsdom takes about 2 s on a laptop, and over 5 s on a shared
// Windows runner. The tests count row updates, not time.
describe('a tree of 5,000 rows (Ruling 54)', { timeout: 20_000 }, () => {
  const ROWS = 5000;

  async function bigTree() {
    const names = Array.from({ length: ROWS }, (_, i) => `f${String(i).padStart(4, '0')}.md`);
    listings['/notes'] = { entries: names.map((name) => file('/notes', name)), truncated: false };
    const view = await showNotes();
    flushSync();
    return view;
  }

  it('updates no row while typing in a file, and only its row when its unsaved state flips', async () => {
    const { container } = await bigTree();
    const doc = createDoc({ path: '/notes/f0002.md', raw: 'a', hash: 'h', mode: 'edit' });
    flushSync();
    const reads = vi.spyOn(RowFlags.prototype, 'has');
    onTestFinished(() => reads.mockRestore());

    doc.text = 'ab';
    flushSync();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(item(container, 'f0002.md').querySelector('.unsaved')).not.toBeNull();

    reads.mockClear();
    doc.text = 'abc';
    flushSync();
    doc.text = 'abcd';
    flushSync();
    expect(reads).toHaveBeenCalledTimes(0);
  });

  it('updates only the two rows whose tab stop moves on an arrow key', async () => {
    const { container } = await bigTree();
    focusOn(container, 'f0100.md');
    const reads = vi.spyOn(RowFlags.prototype, 'has');
    onTestFinished(() => reads.mockRestore());

    await press('ArrowDown');

    expect(focusedName()).toBe('f0101.md');
    expect(stops(container)).toEqual([item(container, 'f0101.md')]);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
  });
});

describe('the Move to Trash keys (sidebar spec item 8, Ruling 136)', () => {
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
  const asked = () => pendingTrashPrompt.current?.title ?? null;

  beforeEach(() => {
    onTestFinished(() => pendingTrashPrompt.current?.resolve(false));
  });

  const on = (agent: string) => {
    const spy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    onTestFinished(() => spy.mockRestore());
  };

  it('asks on Delete on a focused row, on every OS', async () => {
    on(WINDOWS);
    const { container } = await showNotes();
    focusOn(container, 'todo.md');
    const event = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    await settle();

    expect(asked()).toBe('Move “todo.md” to the Recycle Bin?');
    expect(event.defaultPrevented).toBe(true);
  });

  it('asks on Cmd+Backspace on macOS only', async () => {
    on(MAC);
    const { container } = await showNotes();
    focusOn(container, 'todo.md');
    await press('Backspace', { metaKey: true });
    expect(asked()).toBe('Move “todo.md” to the Trash?');
  });

  it('ignores Cmd+Backspace off macOS, Ctrl+Backspace and plain Backspace', async () => {
    on(WINDOWS);
    const { container } = await showNotes();
    focusOn(container, 'todo.md');
    await press('Backspace', { metaKey: true });
    await press('Backspace', { ctrlKey: true });
    await press('Backspace');
    on(MAC);
    await press('Backspace', { ctrlKey: true });
    await press('Backspace', { metaKey: true, shiftKey: true });

    expect(asked()).toBeNull();
  });

  it('still ignores every other Cmd chord on a row', async () => {
    on(MAC);
    const { container } = await showNotes();
    focusOn(container, 'drafts');
    await press('ArrowDown', { metaKey: true });
    await press('Delete', { metaKey: true });

    expect(document.activeElement).toBe(item(container, 'drafts'));
    expect(asked()).toBeNull();
  });

  it('never acts on Delete outside the tree, as in the editor', async () => {
    on(MAC);
    await showNotes();
    const editor = document.body.appendChild(document.createElement('textarea'));
    onTestFinished(() => editor.remove());
    editor.focus();
    await press('Delete');
    await press('Backspace', { metaKey: true });

    expect(asked()).toBeNull();
  });
});

describe('Delete on a row that is not an item (Ruling 138 F4)', () => {
  it('does nothing on an error row', async () => {
    const { container } = await showNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await expand('/notes/drafts');
    const errorRow = container.querySelector<HTMLElement>('[role="treeitem"].error')!;
    errorRow.focus();
    const event = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    errorRow.dispatchEvent(event);
    await settle();

    expect(event.defaultPrevented).toBe(false);
    expect(pendingTrashPrompt.current).toBeNull();
  });
});

describe('the Files menus (sidebar spec items 8 and 15)', () => {
  // jsdom's user agent reads as Windows.
  const ROW = ['Open', 'Open to the Side', 'New File', 'New Folder', 'Rename…', 'Move to Recycle Bin', 'Show in Explorer', 'Copy Path'];
  const HEADER = ['New File', 'New Folder', 'Collapse All'];
  const menuTexts = () => native.menus.at(-1)?.items.filter((entry) => entry.item !== 'Separator').map((entry) => entry.text) ?? null;
  const choose = (suffix: string) => {
    const entry = native.menus.at(-1)!.items.find((e) => e.id?.endsWith(suffix))!;
    entry.action!(entry.id!);
  };
  const contextMenu = (target: Element, init: MouseEventInit = {}) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const tree = (root: ParentNode) => root.querySelector('[role="tree"]')!;

  beforeEach(() => {
    native.menus.length = 0;
    vi.mocked(popupMenu).mockClear();
    vi.mocked(writeText).mockClear();
    onTestFinished(() => pendingTrashPrompt.current?.resolve(false));
  });

  it('shows the row menu for the row under a right-click, in place of the browser menu', async () => {
    const { container } = await showNotes();

    const event = contextMenu(item(container, 'todo.md').querySelector('.name')!);
    await settle();

    expect(event.defaultPrevented).toBe(true);
    expect(menuTexts()).toEqual(ROW);
    expect(popupMenu).toHaveBeenCalledTimes(1);
    choose('tree-copy-path');
    await settle();
    expect(writeText).toHaveBeenCalledWith('/notes/todo.md');
  });

  it('shows the focused row’s menu on Shift+F10 or the Menu key, wherever the engine aims the event', async () => {
    const { container } = await showNotes();
    focusOn(container, 'drafts');

    contextMenu(document.activeElement!, { clientX: 0, clientY: 0 });
    await settle();
    expect(native.menus.at(-1)!.items.filter((e) => e.enabled === false).map((e) => e.text)).toEqual(['Open', 'Open to the Side']);

    contextMenu(tree(container), { clientX: 0, clientY: 0 });
    await settle();
    expect(menuTexts()).toEqual(ROW);
    choose('tree-copy-path');
    await settle();
    expect(writeText).toHaveBeenCalledWith('/notes/drafts');
  });

  const onAgent = (agent: string) => {
    const spy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    onTestFinished(() => spy.mockRestore());
  };
  const shiftF10 = () => {
    const event = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    return event;
  };

  it('shows the focused row’s menu on Shift+F10 on macOS, where WebKit sends no contextmenu (Ruling 159)', async () => {
    onAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    const { container } = await showNotes();
    focusOn(container, 'drafts');

    const event = shiftF10();
    await settle();

    expect(event.defaultPrevented).toBe(true);
    expect(popupMenu).toHaveBeenCalledTimes(1);
    expect(native.menus.at(-1)!.items.filter((e) => e.enabled === false).map((e) => e.text)).toEqual(['Open', 'Open to the Side']);
    choose('tree-copy-path');
    await settle();
    expect(writeText).toHaveBeenCalledWith('/notes/drafts');
  });

  it('leaves Shift+F10 to the browser’s contextmenu off macOS, so the menu opens once', async () => {
    onAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const { container } = await showNotes();
    focusOn(container, 'drafts');

    const event = shiftF10();
    await settle();

    expect(event.defaultPrevented).toBe(false);
    expect(popupMenu).not.toHaveBeenCalled();
  });

  it('waits for the mouse buttons to be released before popupMenu', async () => {
    const { container } = await showNotes();

    contextMenu(item(container, 'todo.md'), { buttons: 2 });
    await settle();
    expect(popupMenu).not.toHaveBeenCalled();

    window.dispatchEvent(new MouseEvent('mouseup', { buttons: 0 }));
    await settle();
    expect(popupMenu).toHaveBeenCalledTimes(1);
  });

  it('shows the header menu on the space below the rows, an error row and the cap row (Ruling 145)', async () => {
    listings['/notes']!.truncated = true;
    const { container } = await showNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await expand('/notes/drafts');

    for (const target of [tree(container), container.querySelector('[role="treeitem"].error')!, container.querySelector('[role="treeitem"].more')!]) {
      native.menus.length = 0;
      const event = contextMenu(target);
      await settle();
      expect(event.defaultPrevented).toBe(true);
      expect(menuTexts()).toEqual(HEADER);
    }
  });

  it('leaves the name field to the browser’s text menu, and shows no Files menu there (Ruling 145)', async () => {
    const { container } = await showNotes();
    startNew('file', null);
    flushSync();
    const input = container.querySelector<HTMLInputElement>('[role="treeitem"].new input')!;

    const event = contextMenu(input);
    await settle();

    expect(event.defaultPrevented).toBe(false);
    expect(native.menus).toHaveLength(0);
  });

  it('shows no menu on the name field’s row outside its input (M1)', async () => {
    const { container } = await showNotes();
    startNew('file', null);
    flushSync();

    const event = contextMenu(container.querySelector('[role="treeitem"].new > .row')!);
    await settle();

    expect(event.defaultPrevented).toBe(true);
    expect(native.menus).toHaveLength(0);
  });

  it('acts on no row that left the tree while its menu was open, so Delete still works elsewhere (F2)', async () => {
    const { container } = await showNotes();
    contextMenu(item(container, 'todo.md'));
    await settle();
    listings['/notes']!.entries = listings['/notes']!.entries.filter((entry) => entry.name !== 'todo.md');
    await applyFolderChange({ root: '/notes', paths: ['/notes/todo.md'], rescan: false, rootGone: false });
    flushSync();

    choose('tree-rename');
    await settle();
    flushSync();
    focusOn(container, 'README.md');
    await press('Delete');

    expect(container.querySelector('input.rename')).toBeNull();
    expect(pendingTrashPrompt.current).not.toBeNull();
  });

  it('shows no menu while the Move to Trash prompt is open (Ruling 143)', async () => {
    const { container } = await showNotes();
    void askInPage({ title: 'Move?', message: '', confirm: 'Move to Trash' });

    contextMenu(item(container, 'todo.md'));
    await settle();

    expect(native.menus).toHaveLength(0);
    expect(popupMenu).not.toHaveBeenCalled();
  });
});
