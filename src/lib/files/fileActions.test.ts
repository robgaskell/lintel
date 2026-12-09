import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { setUiLanguage } from '../i18n/index.svelte';
import type { UiError } from '../i18n/uiError';
import { classifyPaths, createFile, createFolder, listFolder } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import { openPaths } from '../os/open';
import FilesPanel from './FilesPanel.svelte';
import { commitNew, startNew } from './fileActions';
import { findNode, folderTree, newField, selectedPath, setTreeRoot } from './tree.svelte';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({
  listFolder: vi.fn(),
  normalizePath: vi.fn(async (path: string) => path),
  classifyPaths: vi.fn(),
  watchFolder: vi.fn(async () => {}),
  unwatchFolder: vi.fn(async () => {}),
  createFile: vi.fn(),
  createFolder: vi.fn(),
}));
vi.mock('../os/open', () => ({ openPaths: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/path', () => ({ homeDir: vi.fn(async () => '/home/me'), appDataDir: vi.fn(), join: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), ask: vi.fn(), confirm: vi.fn(), open: vi.fn(async () => null) }));
// The platform comes from the user agent; macOS ignores case in names.
vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');

const ROOT = '/home/me/notes';
const file = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
const folder = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'folder', link: false });
const refusal = (code: string, args: Record<string, string>): UiError => ({ code, args, message: 'Rust English' });

let listings: Record<string, FolderListing>;
let calls: string[];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function showNotes() {
  sidebar.folder = ROOT;
  const view = render(FilesPanel, { panelId: null });
  await settle();
  flushSync();
  return view;
}

const field = () => document.querySelector<HTMLInputElement>('[role="tree"] input');
const rowNames = (root: ParentNode) => [...root.querySelectorAll('[role="treeitem"] > .row .name')].map((el) => el.textContent);
const press = (target: HTMLElement, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

async function type(name: string) {
  await fireEvent.input(field()!, { target: { value: name } });
}

async function done() {
  for (let i = 0; i < 5; i++) await settle();
  flushSync();
}

beforeEach(() => {
  listings = {
    [ROOT]: { entries: [file(ROOT, 'todo.md'), folder(ROOT, 'drafts')], truncated: false },
    [`${ROOT}/drafts`]: { entries: [file(`${ROOT}/drafts`, 'chapter.md')], truncated: false },
  };
  calls = [];
  sidebar.folder = null;
  setTreeRoot(null);
  selectedPath.current = null;
  vi.mocked(listFolder).mockReset();
  vi.mocked(listFolder).mockImplementation(async (path) => {
    calls.push(`list ${path}`);
    const found = listings[path];
    if (!found) throw refusal('folders.notFound', { name: path });
    return structuredClone(found);
  });
  vi.mocked(classifyPaths).mockReset();
  vi.mocked(classifyPaths).mockImplementation(async (paths) => paths.map(() => 'folder'));
  vi.mocked(createFile).mockReset();
  vi.mocked(createFile).mockImplementation(async (dir, name) => {
    calls.push(`create ${name}`);
    const made = name.includes('.') ? name : `${name}.md`;
    listings[dir]!.entries.push(file(dir, made));
    return `${dir}/${made}`;
  });
  vi.mocked(createFolder).mockReset();
  vi.mocked(createFolder).mockImplementation(async (dir, name) => `${dir}/${name}`);
  vi.mocked(openPaths).mockReset();
  vi.mocked(openPaths).mockImplementation(async (paths) => {
    calls.push(`open ${paths.join(',')}`);
  });
});

describe('where New File and New Folder put the field (sidebar spec item 11)', () => {
  it('puts it first at the root from the header, focused and named for a file', async () => {
    const { container, getByRole } = await showNotes();

    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();

    const input = field()!;
    expect(input.getAttribute('aria-label')).toBe('Name of the new file');
    expect(document.activeElement).toBe(input);
    const tree = container.querySelector('[role="tree"]')!;
    expect(tree.firstElementChild?.contains(input)).toBe(true);
    expect(rowNames(container)).toEqual(['drafts', 'todo.md']);
  });

  it('names the field for a folder, in English and German', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New Folder' }));
    flushSync();
    expect(field()!.getAttribute('aria-label')).toBe('Name of the new folder');

    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    flushSync();
    expect(field()!.getAttribute('aria-label')).toBe('Name des neuen Ordners');
  });

  it("puts it first in a folder row's children, and opens the folder", async () => {
    const { container } = await showNotes();

    startNew('file', findNode(`${ROOT}/drafts`));
    await done();

    const drafts = container.querySelector<HTMLElement>('[role="treeitem"][aria-expanded="true"]')!;
    expect(drafts.querySelector(':scope > .row .name')?.textContent).toBe('drafts');
    const group = drafts.querySelector(':scope > [role="group"]')!;
    expect(group.firstElementChild?.contains(field())).toBe(true);
    expect(rowNames(group)).toEqual(['chapter.md']);
  });

  it("puts it in a file row's own folder", async () => {
    const { container } = await showNotes();
    startNew('file', findNode(`${ROOT}/drafts`));
    await done();
    newField.current = null;
    flushSync();

    startNew('folder', findNode(`${ROOT}/drafts/chapter.md`));
    flushSync();

    const group = container.querySelector('[role="treeitem"][aria-expanded="true"] > [role="group"]')!;
    expect(group.firstElementChild?.contains(field())).toBe(true);
  });

  it('shows it at the root of a folder with no Markdown, above the note', async () => {
    listings[ROOT] = { entries: [], truncated: false };
    const { container, getByRole } = await showNotes();
    expect(container.querySelector('[role="tree"]')).toBeNull();

    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();

    const input = field()!;
    expect(input).not.toBeNull();
    const note = container.querySelector('.note')!;
    expect(note.textContent?.trim()).toBe('No Markdown files in this folder.');
    expect(input.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('creating from the field (sidebar spec item 11)', () => {
  it('makes the file on Enter, lists its folder again, then opens it and selects its row', async () => {
    const { container, getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('ideas');
    calls = [];

    const enter = press(field()!, 'Enter');
    await done();

    expect(enter.defaultPrevented).toBe(true);
    expect(createFile).toHaveBeenCalledWith(ROOT, 'ideas');
    expect(calls).toEqual(['create ideas', `list ${ROOT}`, `open ${ROOT}/ideas.md`]);
    expect(field()).toBeNull();
    expect(rowNames(container)).toEqual(['drafts', 'ideas.md', 'todo.md']);
    expect(selectedPath.current).toBe(`${ROOT}/ideas.md`);
  });

  it('makes a folder that stays listed with no Markdown, and selects and focuses its row', async () => {
    const { container, getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New Folder' }));
    flushSync();
    await type('empty');

    press(field()!, 'Enter');
    await done();

    expect(createFolder).toHaveBeenCalledWith(ROOT, 'empty');
    expect(openPaths).not.toHaveBeenCalled();
    expect(folderTree.current!.madeHere.has(`${ROOT}/empty`)).toBe(true);
    expect(rowNames(container)).toEqual(['drafts', 'empty', 'todo.md']);
    const row = container.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]')!;
    expect(row.querySelector(':scope > .row .name')?.textContent).toBe('empty');
    expect(document.activeElement).toBe(row);
  });

  it('creates on blur with a valid name', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('ideas');

    field()!.blur();
    await done();

    expect(createFile).toHaveBeenCalledWith(ROOT, 'ideas');
  });

  it('creates once when Enter and then blur both ask', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('ideas');

    press(field()!, 'Enter');
    field()!.blur();
    await done();

    expect(createFile).toHaveBeenCalledTimes(1);
  });

  it('keeps the field open with the reason when Rust refuses', async () => {
    vi.mocked(createFile).mockRejectedValueOnce(refusal('names.exists', { name: 'ideas.md' }));
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('ideas');

    press(field()!, 'Enter');
    await done();

    const input = field()!;
    expect(input).not.toBeNull();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('There is already an item called ideas.md here.');
    expect(openPaths).not.toHaveBeenCalled();
  });

  it('calls commitNew safely with no field open', async () => {
    await showNotes();
    await commitNew('ideas');
    expect(createFile).not.toHaveBeenCalled();
  });
});

describe('refused names and cancelling (sidebar spec item 11)', () => {
  it('shows why a name is refused under the field, and creates nothing', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('notes.txt');

    press(field()!, 'Enter');
    await done();

    const input = field()!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const reason = document.getElementById(input.getAttribute('aria-describedby')!);
    expect(reason?.textContent).toBe('A Markdown file name ends in .md or .markdown.');
    expect(createFile).not.toHaveBeenCalled();
  });

  it('refuses a name already in the folder, ignoring case on macOS', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('TODO');

    press(field()!, 'Enter');
    await done();

    const input = field()!;
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('There is already an item called TODO.md here.');
    expect(createFile).not.toHaveBeenCalled();
  });

  it('marks nothing invalid while the name is fine', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('ideas');

    expect(field()!.hasAttribute('aria-invalid')).toBe(false);
    expect(field()!.hasAttribute('aria-describedby')).toBe(false);
  });

  it('cancels on Escape, marks the key handled, and gives focus back to the button', async () => {
    const { getByRole } = await showNotes();
    const button = getByRole('button', { name: 'New File' });
    await fireEvent.click(button);
    flushSync();
    await type('ideas');

    const escape = press(field()!, 'Escape');
    await done();

    expect(escape.defaultPrevented).toBe(true);
    expect(field()).toBeNull();
    expect(createFile).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });

  it.each(['', 'notes.txt'])('cancels on blur with the name %j', async (name) => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type(name);

    field()!.blur();
    await done();

    expect(field()).toBeNull();
    expect(createFile).not.toHaveBeenCalled();
  });

  it('starts each field empty, and a blur from the field it replaced makes nothing', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('ideas');
    const first = field()!;

    await fireEvent.click(getByRole('button', { name: 'New Folder' }));
    flushSync();
    await fireEvent.blur(first);
    await done();

    expect(field()!.value).toBe('');
    expect(field()!.getAttribute('aria-label')).toBe('Name of the new folder');
    expect(createFile).not.toHaveBeenCalled();
    expect(createFolder).not.toHaveBeenCalled();
  });

  it('leaves Enter and Escape to an input method while it composes', async () => {
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();
    await type('ideas');

    for (const key of ['Enter', 'Escape']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true });
      field()!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    await done();

    expect(field()).not.toBeNull();
    expect(createFile).not.toHaveBeenCalled();
  });
});

describe('the header buttons (sidebar spec item 11)', () => {
  it('are turned off when the folder is gone or cannot be read', async () => {
    const { getByRole } = await showNotes();
    folderTree.current!.rootGone = true;
    flushSync();
    expect(getByRole('button', { name: 'New File' })).toHaveProperty('disabled', true);
    expect(getByRole('button', { name: 'New Folder' })).toHaveProperty('disabled', true);

    folderTree.current!.rootGone = false;
    folderTree.current!.rootError = refusal('folders.unreadable', { name: 'notes' });
    flushSync();
    expect(getByRole('button', { name: 'New File' })).toHaveProperty('disabled', true);
    expect(getByRole('button', { name: 'Collapse All' })).toHaveProperty('disabled', false);
  });
});
