import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { message } from '@tauri-apps/plugin-dialog';
import type { UiError } from '../i18n/uiError';
import { listFolder } from '../ipc';
import { cssRule, readSource } from '../../test/source';
import FileTree from './FileTree.svelte';
import { findNode, folderTree, listChildren, setTreeRoot, toggleFolder, visibleRows } from './tree.svelte';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({ listFolder: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), ask: vi.fn(), confirm: vi.fn() }));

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
  vi.mocked(listFolder).mockReset();
  vi.mocked(listFolder).mockImplementation(async (path) => structuredClone(listings[path]!));
  vi.mocked(message).mockClear();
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
