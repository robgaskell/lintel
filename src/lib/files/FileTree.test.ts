import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { message } from '@tauri-apps/plugin-dialog';
import type { UiError } from '../i18n/uiError';
import { listFolder } from '../ipc';
import { cssRule, readSource } from '../../test/source';
import FileTree from './FileTree.svelte';
import { findNode, folderTree, setTreeRoot, toggleFolder } from './tree.svelte';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({ listFolder: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), ask: vi.fn(), confirm: vi.fn() }));

const file = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
const folder = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'folder', link: false });

let listings: Record<string, FolderListing>;
const unreadable: UiError = { code: 'folders.unreadable', args: { name: 'drafts' }, message: 'Rust English' };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const px = (value: string) => Number.parseFloat(value) || 0;

async function showNotes() {
  setTreeRoot('/notes');
  await settle();
  const view = render(FileTree, { tree: folderTree.current! });
  return view;
}

const rowNames = (root: ParentNode) => [...root.querySelectorAll('[role="treeitem"] > .row .name')].map((el) => el.textContent);

beforeEach(() => {
  listings = {
    '/notes': { entries: [file('/notes', 'todo.md'), folder('/notes', 'drafts'), file('/notes', 'README.md')], truncated: false },
    '/notes/drafts': { entries: [file('/notes/drafts', 'chapter-10.md'), file('/notes/drafts', 'chapter-2.md')], truncated: false },
  };
  setTreeRoot(null);
  vi.mocked(listFolder).mockReset();
  vi.mocked(listFolder).mockImplementation(async (path) => structuredClone(listings[path]!));
  vi.mocked(message).mockClear();
});

describe('FileTree (sidebar spec item 7)', () => {
  it('shows the listed rows in order, and a folder’s children once it is expanded', async () => {
    const { container } = await showNotes();
    expect(rowNames(container)).toEqual(['drafts', 'README.md', 'todo.md']);

    await toggleFolder(findNode('/notes/drafts')!);
    flushSync();

    expect(rowNames(container)).toEqual(['drafts', 'chapter-2.md', 'chapter-10.md', 'README.md', 'todo.md']);
    expect(container.querySelector('[role="treeitem"] [role="group"]')).not.toBeNull();
  });

  it('names the tree after the folder', async () => {
    const { container } = await showNotes();
    expect(container.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Files in notes');
  });

  it('ends a listing that hit the cap with a row that cannot be focused or used', async () => {
    listings['/notes']!.truncated = true;
    listings['/notes/drafts']!.truncated = true;
    const { container } = await showNotes();
    await toggleFolder(findNode('/notes/drafts')!);
    flushSync();

    const more = [...container.querySelectorAll('.more')];
    expect(more.map((el) => el.textContent?.trim())).toEqual(['More items not shown.', 'More items not shown.']);
    for (const el of more) {
      expect(el.parentElement!.lastElementChild).toBe(el);
      expect(el.matches('a[href], button, input, [tabindex], [role="treeitem"]')).toBe(false);
      expect(el.querySelector('a[href], button, input, [tabindex]')).toBeNull();
    }
    expect(container.querySelector('[role="tree"]')!.lastElementChild).toBe(more[1]);
  });

  it('shows a failed listing in place of the children with Try Again, and never a dialog', async () => {
    const { container, getByRole } = await showNotes();
    vi.mocked(listFolder).mockRejectedValueOnce(unreadable);
    await toggleFolder(findNode('/notes/drafts')!);
    flushSync();

    const drafts = container.querySelector('[role="treeitem"]')!;
    expect(drafts.querySelector('.error')?.textContent).toContain('Could not read the folder drafts.');
    expect(drafts.querySelector('[role="group"]')).toBeNull();
    expect(listFolder).toHaveBeenCalledTimes(2);

    await fireEvent.click(getByRole('button', { name: 'Try Again' }));
    await settle();
    flushSync();

    expect(listFolder).toHaveBeenCalledTimes(3);
    expect(listFolder).toHaveBeenLastCalledWith('/notes/drafts');
    expect(container.querySelector('.error')).toBeNull();
    expect(rowNames(container)).toEqual(['drafts', 'chapter-2.md', 'chapter-10.md', 'README.md', 'todo.md']);
    expect(message).not.toHaveBeenCalled();
  });

  it('keeps file and folder names in their own case', () => {
    const css = readSource('src/lib/files/FileTree.svelte').replace(/\r\n/g, '\n');
    expect(css).not.toMatch(/text-transform/);
  });
});

describe('FileTree targets and tokens (sidebar spec items 8 and 18)', () => {
  it('makes every row at least 24 px high and every twisty at least 24 by 24 px (Ruling 40)', async () => {
    const { container } = await showNotes();
    const rows = [...container.querySelectorAll<HTMLElement>('[role="treeitem"] > .row')];
    const twisties = [...container.querySelectorAll<HTMLElement>('.twisty')];
    expect(rows).toHaveLength(3);
    expect(twisties).toHaveLength(3);
    for (const row of rows) {
      const style = getComputedStyle(row);
      // A row is a flex box as wide as the column, which is at least 160 px.
      expect(style.display).toBe('flex');
      expect(Math.max(px(style.height), px(style.minHeight)), row.outerHTML).toBeGreaterThanOrEqual(24);
    }
    for (const twisty of twisties) {
      const style = getComputedStyle(twisty);
      expect(Math.max(px(style.width), px(style.minWidth)), twisty.outerHTML).toBeGreaterThanOrEqual(24);
      expect(Math.max(px(style.height), px(style.minHeight)), twisty.outerHTML).toBeGreaterThanOrEqual(24);
    }
  });

  it('draws rows on --sidebar-row-hover and --sidebar-active, and the error in --sidebar-error', () => {
    const css = readSource('src/lib/files/FileTree.svelte').replace(/\r\n/g, '\n');
    expect(cssRule(css, '.row:hover')).toMatch(/background: var\(--sidebar-row-hover\);/);
    expect(cssRule(css, "[role='treeitem']:global([aria-selected='true']) > .row")).toMatch(/background: var\(--sidebar-active\);/);
    expect(cssRule(css, '.error')).toMatch(/color: var\(--sidebar-error\);/);
  });
});
