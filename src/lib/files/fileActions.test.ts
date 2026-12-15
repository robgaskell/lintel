import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import { fireEvent, render } from '@testing-library/svelte';
import { ask, message } from '@tauri-apps/plugin-dialog';
import { setUiLanguage } from '../i18n/index.svelte';
import type { UiError } from '../i18n/uiError';
import { Text } from '@codemirror/state';
import { createDoc, docs, setEditorText } from '../docs/store.svelte';
import { classifyPaths, countMarkdown, createFile, createFolder, listFolder, renameEntry, trashEntry } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import WindowSidebar from '../layout/WindowSidebar.svelte';
import { openPaths } from '../os/open';
import { announce, announced } from '../ui/announce';
import { fakeStore, resetFakes } from '../../test/fakes';
import FilesPanel from './FilesPanel.svelte';
import {
  cancelNew,
  commitNew,
  commitRename,
  fieldShown,
  setFileActionNoticeShower,
  startNew,
  startRename,
  trashItem,
  trashPrompt,
} from './fileActions';
import { askInPage, pendingTrashPrompt } from './trashPrompt.svelte';
import { collapseAll, findNode, folderTree, listFresh, newField, renameField, selectedPath, setTreeRoot, toggleFolder, type TreeNode } from './tree.svelte';
import type { FolderEntry, FolderListing } from './types';

vi.mock('../ipc', () => ({
  listFolder: vi.fn(),
  normalizePath: vi.fn(async (path: string) => path),
  classifyPaths: vi.fn(),
  watchFolder: vi.fn(async () => {}),
  unwatchFolder: vi.fn(async () => {}),
  createFile: vi.fn(),
  createFolder: vi.fn(),
  renameEntry: vi.fn(),
  countMarkdown: vi.fn(),
  trashEntry: vi.fn(),
  unwatchPath: vi.fn(async () => {}),
  releasePath: vi.fn(async () => {}),
}));
const workspace = vi.hoisted(() => ({ closeDoc: vi.fn() }));
vi.mock('../os/open', () => ({ openPaths: vi.fn(async () => {}), requireWorkspace: () => workspace }));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/path', () => ({ homeDir: vi.fn(async () => '/home/me'), appDataDir: vi.fn(), join: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), ask: vi.fn(), confirm: vi.fn(), open: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
// The platform comes from the user agent; macOS ignores case in names.
vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');

const ROOT = '/home/me/notes';
const file = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
const folder = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'folder', link: false });
const refusal = (code: string, args: Record<string, string>): UiError => ({ code, args, message: 'Rust English' });

let listings: Record<string, FolderListing>;
let calls: string[];
let notices: string[];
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
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.mode = 'files';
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
  notices = [];
  setFileActionNoticeShower((text) => notices.push(text));
  vi.mocked(openPaths).mockReset();
  vi.mocked(openPaths).mockImplementation(async (paths) => {
    calls.push(`open ${paths.join(',')}`);
  });
  vi.mocked(renameEntry).mockReset();
  vi.mocked(renameEntry).mockImplementation(renameOnDisk);
});

// As Rust: a file name with no extension gets .md, and the listings under a folder move with it.
async function renameOnDisk(path: string, newName: string): Promise<string> {
  calls.push(`rename ${path} ${newName}`);
  const dir = path.slice(0, path.lastIndexOf('/'));
  const entry = listings[dir]?.entries.find((e) => e.path === path);
  const name = entry?.kind === 'file' && !newName.includes('.') ? `${newName}.md` : newName;
  const to = `${dir}/${name}`;
  if (entry) Object.assign(entry, { name, path: to });
  for (const key of Object.keys(listings)) {
    if (key !== path && !key.startsWith(`${path}/`)) continue;
    const moved = listings[key]!;
    delete listings[key];
    listings[to + key.slice(path.length)] = { ...moved, entries: moved.entries.map((e) => ({ ...e, path: to + e.path.slice(path.length) })) };
  }
  return to;
}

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

  // The field shows no words of its own, so its name has nothing visible to leave out.
  it.each([
    ['Neue Datei', 'Name der neuen Datei'],
    ['Neuer Ordner', 'Name des neuen Ordners'],
  ])('names the field opened by %s in German, on the field and its row, with its error as its description (label in name)', async (button, name) => {
    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    const { getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: button }));
    flushSync();

    const input = field()!;
    const row = input.closest<HTMLElement>('[role="treeitem"]')!;
    expect(input.getAttribute('aria-label')).toBe(name);
    expect(row.getAttribute('aria-label')).toBe(name);
    expect(row.querySelector(':scope > .row')!.textContent!.trim()).toBe('');

    await type('todo.md');
    const problem = document.getElementById(input.getAttribute('aria-describedby')!)!;
    expect(row.contains(problem)).toBe(true);
    expect(problem.textContent).toBe('Hier gibt es bereits ein Element namens todo.md.');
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

// An element outside the sidebar that takes focus, as the editor does.
function outsideButton() {
  const other = document.body.appendChild(document.createElement('button'));
  onTestFinished(() => other.remove());
  return other;
}

async function openField(view: { getByRole: (role: string, options: { name: string }) => HTMLElement }, kind: 'New File' | 'New Folder', name: string) {
  await fireEvent.click(view.getByRole('button', { name: kind }));
  flushSync();
  await type(name);
}

// WebView2 may blur a focused element as it is removed; jsdom does not, so this does it.
function blurOnRemoval() {
  const remove = Element.prototype.remove;
  let blurs = 0;
  Element.prototype.remove = function (this: Element) {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && this.contains(active)) {
      blurs++;
      active.blur();
    }
    remove.call(this);
  };
  onTestFinished(() => {
    Element.prototype.remove = remove;
  });
  return () => blurs;
}

describe('the field when Files stops showing it (Ruling 99 F1)', () => {
  const triggers: [string, () => void, () => void][] = [
    ['switching to Outline', () => (sidebar.mode = 'outline'), () => (sidebar.mode = 'files')],
    ['folding the sidebar', () => (sidebar.folded = true), () => (sidebar.folded = false)],
    ['hiding the sidebar', () => (sidebar.visible = false), () => (sidebar.visible = true)],
  ];

  it.each(triggers)('is cancelled on %s, never made, and not back when Files shows again', async (_, hide, show) => {
    const view = render(WindowSidebar, { panelId: null });
    sidebar.folder = ROOT;
    await done();
    await openField(view, 'New File', 'ideas');
    const blurs = blurOnRemoval();

    hide();
    flushSync();
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(newField.current).toBeNull();
    expect(createFile).not.toHaveBeenCalled();

    const other = outsideButton();
    other.focus();
    show();
    flushSync();
    await done();

    expect(field()).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it.each([
    ['a folder change', () => (sidebar.folder = '/home/me/other')],
    ['Close Folder', () => (sidebar.folder = null)],
  ])('is cancelled on %s and never made', async (_, change) => {
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };
    const view = render(WindowSidebar, { panelId: null });
    sidebar.folder = ROOT;
    await done();
    await openField(view, 'New File', 'ideas');
    const blurs = blurOnRemoval();

    change();
    flushSync();
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(newField.current).toBeNull();
    expect(createFile).not.toHaveBeenCalled();
    expect(field()).toBeNull();
  });
});

describe('focus after a create (Ruling 99 F2, F3)', () => {
  it('leaves focus where the user moved it after a blur makes a folder', async () => {
    const view = await showNotes();
    await openField(view, 'New Folder', 'later');
    const other = outsideButton();

    other.focus();
    await done();

    expect(createFolder).toHaveBeenCalledWith(ROOT, 'later');
    expect(selectedPath.current).toBe(`${ROOT}/later`);
    expect(document.activeElement).toBe(other);
  });

  it('moves focus to nothing of its own after a blur makes a file', async () => {
    const view = await showNotes();
    await openField(view, 'New File', 'later');
    const other = outsideButton();

    other.focus();
    await done();

    expect(openPaths).toHaveBeenCalledWith([`${ROOT}/later.md`]);
    expect(document.activeElement).toBe(other);
  });

  it('closes the field and shows the refusal in the status bar when a blur make is refused', async () => {
    vi.mocked(createFolder).mockRejectedValueOnce(refusal('names.exists', { name: 'images' }));
    const view = await showNotes();
    await openField(view, 'New Folder', 'images');
    const other = outsideButton();

    other.focus();
    await done();

    expect(field()).toBeNull();
    expect(notices).toEqual(['There is already an item called images here.']);
    expect(document.activeElement).toBe(other);
  });

  it('keeps the field open and focused, and reads out the reason, when an Enter make is refused', async () => {
    vi.mocked(createFolder).mockRejectedValueOnce(refusal('names.exists', { name: 'images' }));
    const view = await showNotes();
    await openField(view, 'New Folder', 'images');

    press(field()!, 'Enter');
    await done();

    expect(document.activeElement).toBe(field());
    expect(document.getElementById(field()!.getAttribute('aria-describedby')!)?.textContent).toBe('There is already an item called images here.');
    expect(notices).toEqual([]);
    await vi.waitFor(() => expect(get(announced).polite).toBe('There is already an item called images here.'));
  });
});

describe('the guards around the field (Ruling 99 F4, F7, F8)', () => {
  it('ignores a blur that leaves the field focused, as when the window loses focus', async () => {
    const view = await showNotes();
    await openField(view, 'New File', 'ideas');

    await fireEvent.blur(field()!);
    await done();

    expect(field()).not.toBeNull();
    expect(createFile).not.toHaveBeenCalled();
  });

  it('gives focus back to the button when a refused name loses focus to nothing', async () => {
    const view = await showNotes();
    await openField(view, 'New File', 'notes.txt');

    field()!.blur();
    await done();

    expect(document.activeElement).toBe(view.getByRole('button', { name: 'New File' }));
  });

  it('leaves focus where it went when a refused name loses focus to something', async () => {
    const view = await showNotes();
    await openField(view, 'New File', 'notes.txt');
    const other = outsideButton();

    other.focus();
    await done();

    expect(field()).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it("closes the field when its folder is collapsed, and moves focus to the folder's row", async () => {
    const { container } = await showNotes();
    startNew('file', findNode(`${ROOT}/drafts`));
    await done();
    expect(document.activeElement).toBe(field());

    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();

    expect(newField.current).toBeNull();
    expect(field()).toBeNull();
    expect((document.activeElement as HTMLElement).querySelector(':scope > .row .name')?.textContent).toBe('drafts');
    expect(container.contains(document.activeElement)).toBe(true);
  });

  it("closes the field on Collapse All, and moves focus to the top folder's row", async () => {
    listings[`${ROOT}/drafts/old`] = { entries: [file(`${ROOT}/drafts/old`, 'a.md')], truncated: false };
    listings[`${ROOT}/drafts`]!.entries.push(folder(`${ROOT}/drafts`, 'old'));
    const view = await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    startNew('file', findNode(`${ROOT}/drafts/old`));
    await done();
    expect(document.activeElement).toBe(field());

    await fireEvent.click(view.getByRole('button', { name: 'Collapse All' }));
    await done();

    expect(newField.current).toBeNull();
    expect((document.activeElement as HTMLElement).querySelector(':scope > .row .name')?.textContent).toBe('drafts');
  });

  it('neither lists nor opens anything when the folder changes during a make', async () => {
    let finish!: (path: string) => void;
    vi.mocked(createFile).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };
    const view = await showNotes();
    await openField(view, 'New File', 'ideas');
    press(field()!, 'Enter');
    await done();

    sidebar.folder = '/home/me/other';
    await done();
    calls = [];
    finish(`${ROOT}/ideas.md`);
    await done();

    expect(calls).toEqual([]);
    expect(findNode(`${ROOT}/ideas.md`)).toBeNull();
  });

  it('does nothing when the folder is gone or cannot be read', async () => {
    await showNotes();
    folderTree.current!.rootGone = true;
    startNew('file', null);
    expect(newField.current).toBeNull();

    folderTree.current!.rootGone = false;
    folderTree.current!.rootError = refusal('folders.unreadable', { name: 'notes' });
    startNew('folder', null);
    expect(newField.current).toBeNull();
  });

  it('keeps the starter of a newer field when an older make ends', async () => {
    let finish!: (path: string) => void;
    vi.mocked(createFile).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const view = await showNotes();
    await openField(view, 'New File', 'ideas');
    press(field()!, 'Enter');
    await done();
    press(field()!, 'Escape');
    await done();

    const newFolder = view.getByRole('button', { name: 'New Folder' });
    await openField(view, 'New Folder', 'x');
    finish(`${ROOT}/ideas.md`);
    await done();
    press(field()!, 'Escape');
    await done();

    expect(document.activeElement).toBe(newFolder);
  });

  it('shows the reason while typing, without reading it out at each key', async () => {
    const view = await showNotes();
    await openField(view, 'New File', 'notes.txt');

    const reason = document.getElementById(field()!.getAttribute('aria-describedby')!)!;
    expect(reason.textContent).toBe('A Markdown file name ends in .md or .markdown.');
    expect(reason.closest('[aria-live]')).toBeNull();
    await done();
    expect(get(announced).polite).not.toContain('A Markdown file name');
  });

  it("gives the field row a place in its set, and counts it in its siblings' sets", async () => {
    const { container, getByRole } = await showNotes();
    await fireEvent.click(getByRole('button', { name: 'New File' }));
    flushSync();

    const places = [...container.querySelectorAll('[role="tree"] > [role="treeitem"]')].map((el) => [el.getAttribute('aria-posinset'), el.getAttribute('aria-setsize')]);
    expect(places).toEqual([
      ['1', '3'],
      ['2', '3'],
      ['3', '3'],
    ]);
  });
});

describe('the blur guard when the folder fails (Ruling 100)', () => {
  it.each([
    ['gone', () => (folderTree.current!.rootGone = true)],
    ['unreadable', () => (folderTree.current!.rootError = refusal('folders.unreadable', { name: 'notes' }))],
  ])('makes nothing from a blur on removal once the folder is %s', async (_, fail) => {
    const view = await showNotes();
    await openField(view, 'New File', 'ideas');
    const blurs = blurOnRemoval();

    fail();
    flushSync();
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(createFile).not.toHaveBeenCalled();
  });

  it('says a field no longer open is not shown', async () => {
    const view = await showNotes();
    await openField(view, 'New File', 'ideas');
    const field = newField.current!;
    expect(fieldShown(field)).toBe(true);

    cancelNew(false);

    expect(fieldShown(field)).toBe(false);
  });

  it('opens nothing when the folder changes while its new listing is under way', async () => {
    let finish!: () => void;
    const listed = vi.mocked(listFolder).getMockImplementation()!;
    const view = await showNotes();
    await openField(view, 'New File', 'ideas');
    vi.mocked(listFolder).mockImplementationOnce((path) => new Promise((resolve) => (finish = () => resolve(listed(path)))));
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };

    press(field()!, 'Enter');
    await done();
    sidebar.folder = '/home/me/other';
    await done();
    finish();
    await done();

    expect(createFile).toHaveBeenCalledTimes(1);
    expect(openPaths).not.toHaveBeenCalled();
  });
});

// The row whose shown name is `name`.
function rowNamed(name: string): HTMLElement {
  const rows = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  return rows.find((li) => li.querySelector(':scope > .row .name')?.textContent === name)!;
}

async function pressF2(name: string) {
  const row = rowNamed(name);
  row.focus();
  const event = press(row, 'F2');
  await done();
  return event;
}

async function showChapters() {
  listings[ROOT]!.entries.push(file(ROOT, 'chapter-2.md'));
  return showNotes();
}

const focusedName = () => (document.activeElement as HTMLElement).querySelector(':scope > .row .name')?.textContent;

describe('the rename field (sidebar spec item 10)', () => {
  it('turns the name into a field named for it on F2, focused, with the name selected without .md', async () => {
    await showChapters();

    const f2 = await pressF2('chapter-2.md');

    expect(f2.defaultPrevented).toBe(true);
    const input = field()!;
    expect(input.getAttribute('aria-label')).toBe('Rename chapter-2.md');
    expect(input.value).toBe('chapter-2.md');
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'chapter-2'.length]);
    expect(document.activeElement).toBe(input);
    expect(rowNamed('chapter-2.md').contains(input)).toBe(true);
  });

  it('names the field in German with the name it shows and the menu verb, with its error as its description (label in name)', async () => {
    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    await showChapters();

    await pressF2('chapter-2.md');

    const input = field()!;
    const label = input.getAttribute('aria-label')!;
    expect(label).toBe('chapter-2.md umbenennen');
    expect(label).toContain(input.value);

    await type('Todo');
    const problem = document.getElementById(input.getAttribute('aria-describedby')!)!;
    expect(input.closest('[role="treeitem"]')!.contains(problem)).toBe(true);
    expect(problem.textContent).toBe('Hier gibt es bereits ein Element namens Todo.md.');
  });

  it("selects a folder's whole name", async () => {
    await showNotes();
    await pressF2('drafts');
    const input = field()!;
    expect(input.getAttribute('aria-label')).toBe('Rename drafts');
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'drafts'.length]);
  });

  it('keeps arrows, Home, End and letters in the field', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    const input = field()!;

    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 't']) {
      expect(press(input, key).defaultPrevented).toBe(false);
    }
    await done();

    expect(document.activeElement).toBe(input);
    expect(field()).toBe(input);
  });

  it('opens nothing when the field is clicked', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await fireEvent.click(field()!);
    await done();
    expect(openPaths).not.toHaveBeenCalled();
    expect(field()).not.toBeNull();
  });
});

describe('renaming from the field (sidebar spec item 10)', () => {
  it('renames on Enter, lists the folder again, reads out the result and focuses the new row', async () => {
    const { container } = await showChapters();
    await pressF2('chapter-2.md');
    await type('Notes');
    calls = [];

    const enter = press(field()!, 'Enter');
    await done();

    expect(enter.defaultPrevented).toBe(true);
    expect(renameEntry).toHaveBeenCalledExactlyOnceWith(`${ROOT}/chapter-2.md`, 'Notes');
    expect(calls).toEqual([`rename ${ROOT}/chapter-2.md Notes`, `list ${ROOT}`]);
    expect(field()).toBeNull();
    expect(rowNames(container)).toEqual(['drafts', 'Notes.md', 'todo.md']);
    expect(selectedPath.current).toBe(`${ROOT}/Notes.md`);
    expect(focusedName()).toBe('Notes.md');
    await vi.waitFor(() => expect(get(announced).polite).toBe('Renamed to Notes.md.'));
  });

  it('renames a case-only change', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('Chapter-2.md');

    press(field()!, 'Enter');
    await done();

    expect(renameEntry).toHaveBeenCalledExactlyOnceWith(`${ROOT}/chapter-2.md`, 'Chapter-2.md');
  });

  it.each([['chapter-2'], ['chapter-2.md']])('does nothing for the unchanged name %s on Enter, and gives focus back to the row', async (name) => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type(name);
    announce('');

    press(field()!, 'Enter');
    await done();

    expect(renameEntry).not.toHaveBeenCalled();
    expect(field()).toBeNull();
    expect(focusedName()).toBe('chapter-2.md');
    expect(get(announced).polite).toBe('');
  });

  it('cancels on Escape, marks the key handled, and gives focus back to the row', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('other');

    const escape = press(field()!, 'Escape');
    await done();

    expect(escape.defaultPrevented).toBe(true);
    expect(renameEntry).not.toHaveBeenCalled();
    expect(field()).toBeNull();
    expect(focusedName()).toBe('chapter-2.md');
  });

  it('renames on blur with a valid name, leaving focus where it went', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('later');
    const other = outsideButton();

    other.focus();
    await done();

    expect(renameEntry).toHaveBeenCalledExactlyOnceWith(`${ROOT}/chapter-2.md`, 'later');
    expect(document.activeElement).toBe(other);
  });

  it.each([
    ['a refused', 'notes.txt'],
    ['an unchanged', 'chapter-2.md'],
  ])('cancels on blur with %s name', async (_, name) => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type(name);
    const other = outsideButton();

    other.focus();
    await done();

    expect(renameEntry).not.toHaveBeenCalled();
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('gives focus back to the row when a refused name loses focus to nothing', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('notes.txt');

    field()!.blur();
    await done();

    expect(focusedName()).toBe('chapter-2.md');
  });

  it('ignores a blur that leaves the field focused, as when the window loses focus', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('later');

    await fireEvent.blur(field()!);
    await done();

    expect(field()).not.toBeNull();
    expect(renameEntry).not.toHaveBeenCalled();
  });

  it('renames once when Enter and then blur both ask', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('later');

    press(field()!, 'Enter');
    field()!.blur();
    await done();

    expect(renameEntry).toHaveBeenCalledTimes(1);
  });

  it('calls commitRename safely with no field open', async () => {
    await showNotes();
    await commitRename('later');
    expect(renameEntry).not.toHaveBeenCalled();
  });
});

describe('refused renames (sidebar spec item 10)', () => {
  it('shows why a name is refused under the field, and does not try the rename', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('notes.txt');

    const input = field()!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('A Markdown file name ends in .md or .markdown.');

    press(input, 'Enter');
    await done();

    expect(renameEntry).not.toHaveBeenCalled();
    expect(field()).toBe(input);
  });

  it('refuses the name of another item in the folder', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('Todo');

    expect(document.getElementById(field()!.getAttribute('aria-describedby')!)?.textContent).toBe('There is already an item called Todo.md here.');
  });

  it('keeps the field and the old row, with the reason read out, when the rename fails', async () => {
    vi.mocked(renameEntry).mockRejectedValueOnce(refusal('files.renameFailed', { name: 'chapter-2.md', reason: 'busy' }));
    const { container } = await showChapters();
    await pressF2('chapter-2.md');
    await type('later');

    press(field()!, 'Enter');
    await done();

    const input = field()!;
    expect(document.activeElement).toBe(input);
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('Could not rename chapter-2.md: busy');
    expect(rowNames(container)).toEqual(['drafts', 'chapter-2.md', 'todo.md']);
    await vi.waitFor(() => expect(get(announced).polite).toBe('Could not rename chapter-2.md: busy'));
  });

  it('closes the field and shows the refusal in the status bar when a blur rename fails', async () => {
    vi.mocked(renameEntry).mockRejectedValueOnce(refusal('names.exists', { name: 'later.md' }));
    await showChapters();
    await pressF2('chapter-2.md');
    await type('later');
    const other = outsideButton();

    other.focus();
    await done();

    expect(field()).toBeNull();
    expect(notices).toEqual(['There is already an item called later.md here.']);
    expect(document.activeElement).toBe(other);
  });
});

describe('the root cannot be renamed (sidebar spec item 10)', () => {
  it('has no Rename in the header, and F2 there does nothing', async () => {
    const view = await showNotes();
    expect(view.queryAllByRole('button', { name: /rename/i })).toEqual([]);

    const collapse = view.getByRole('button', { name: 'Collapse All' });
    collapse.focus();
    press(collapse, 'F2');
    await done();

    expect(field()).toBeNull();
    expect(document.activeElement).toBe(collapse);
  });
});

describe('a renamed folder (Ruling 118)', () => {
  it('keeps its open state, its listings and its open sub-folders, and its row is selected and focused', async () => {
    listings[`${ROOT}/drafts`]!.entries.push(folder(`${ROOT}/drafts`, 'old'));
    listings[`${ROOT}/drafts/old`] = { entries: [file(`${ROOT}/drafts/old`, 'a.md')], truncated: false };
    const { container } = await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    await toggleFolder(findNode(`${ROOT}/drafts/old`)!);
    await done();

    await pressF2('drafts');
    await type('final');
    press(field()!, 'Enter');
    await done();

    expect(findNode(`${ROOT}/drafts`)).toBeNull();
    expect(findNode(`${ROOT}/final`)?.expanded).toBe(true);
    expect(findNode(`${ROOT}/final/old`)?.expanded).toBe(true);
    expect(findNode(`${ROOT}/final/old/a.md`)).not.toBeNull();
    expect(rowNames(container)).toEqual(['final', 'old', 'a.md', 'chapter.md', 'todo.md']);
    expect(selectedPath.current).toBe(`${ROOT}/final`);
    expect(focusedName()).toBe('final');
    await vi.waitFor(() => expect(get(announced).polite).toBe('Renamed to final.'));
  });

  it('stays listed when made here with no Markdown', async () => {
    const view = await showNotes();
    await openField(view, 'New Folder', 'empty');
    press(field()!, 'Enter');
    await done();

    await pressF2('empty');
    await type('blank');
    press(field()!, 'Enter');
    await done();

    expect(folderTree.current!.madeHere.has(`${ROOT}/blank`)).toBe(true);
    expect(rowNames(view.container)).toEqual(['blank', 'drafts', 'todo.md']);
  });

  it('moves the closed recent file and the recent folder under it, each in its place', async () => {
    resetFakes();
    const recent = fakeStore('recent.json');
    recent.data.set('version', 1);
    recent.data.set('paths', ['/x.md', '/y.md', `${ROOT}/drafts/a.md`]);
    recent.data.set('folders', [`${ROOT}/drafts`, '/z']);
    await showNotes();

    await pressF2('drafts');
    await type('old');
    press(field()!, 'Enter');
    await done();

    expect(recent.data.get('paths')).toEqual(['/x.md', '/y.md', `${ROOT}/old/a.md`]);
    expect(recent.data.get('folders')).toEqual([`${ROOT}/old`, '/z']);
  });
});

describe('one inline field at a time (Ruling 117)', () => {
  it('closes the New field without making anything when F2 opens a rename', async () => {
    const view = await showNotes();
    await openField(view, 'New File', 'ideas');
    const blurs = blurOnRemoval();

    startRename(findNode(`${ROOT}/todo.md`)!);
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(newField.current).toBeNull();
    expect(createFile).not.toHaveBeenCalled();
    expect(field()!.getAttribute('aria-label')).toBe('Rename todo.md');
  });

  it('closes the rename field without renaming when New opens', async () => {
    await showNotes();
    await pressF2('todo.md');
    await type('later');
    const blurs = blurOnRemoval();

    startNew('file', null);
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(renameEntry).not.toHaveBeenCalled();
    expect(field()!.getAttribute('aria-label')).toBe('Name of the new file');
  });

  it("closes the rename field when its folder is collapsed, and moves focus to the folder's row", async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    await pressF2('chapter.md');
    await type('later');
    const blurs = blurOnRemoval();

    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(field()).toBeNull();
    expect(renameEntry).not.toHaveBeenCalled();
    expect(focusedName()).toBe('drafts');
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    expect(renameField.current).toBeNull();
    expect(field()).toBeNull();
  });

  it("closes the rename field on Collapse All, and moves focus to the top folder's row", async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    await pressF2('chapter.md');
    await type('later');
    const blurs = blurOnRemoval();

    collapseAll();
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(field()).toBeNull();
    expect(renameEntry).not.toHaveBeenCalled();
    expect(focusedName()).toBe('drafts');
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    expect(renameField.current).toBeNull();
    expect(field()).toBeNull();
  });

  it.each<[string, () => void, () => void]>([
    ['switching to Outline', () => (sidebar.mode = 'outline'), () => (sidebar.mode = 'files')],
    ['hiding the sidebar', () => (sidebar.visible = false), () => (sidebar.visible = true)],
    ['a folder change', () => (sidebar.folder = '/home/me/other'), () => {}],
  ])('closes the rename field without renaming on %s', async (_, hide, show) => {
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };
    render(WindowSidebar, { panelId: null });
    sidebar.folder = ROOT;
    await done();
    await pressF2('todo.md');
    await type('later');
    const blurs = blurOnRemoval();

    hide();
    flushSync();
    await done();
    show();
    flushSync();
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(renameEntry).not.toHaveBeenCalled();
    expect(field()).toBeNull();
  });
});

describe('a field whose folder or row a new listing drops (Ruling 101)', () => {
  const drop = (dir: string, name: string) => {
    listings[dir]!.entries = listings[dir]!.entries.filter((e) => e.name !== name);
  };
  const replace = (dir: string, name: string) => {
    listings[dir]!.entries = listings[dir]!.entries.map((e) => (e.name === name ? { ...e, kind: e.kind === 'file' ? 'folder' : 'file' } : e));
  };

  it.each([
    ['drops', drop],
    ['replaces', replace],
  ])("closes the New field without making anything when a listing %s its folder", async (_, change) => {
    await showNotes();
    startNew('file', findNode(`${ROOT}/drafts`));
    await done();
    await type('ideas');
    const blurs = blurOnRemoval();

    change(ROOT, 'drafts');
    await listFresh(folderTree.current!, null);
    flushSync();
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(createFile).not.toHaveBeenCalled();
    expect(newField.current).toBeNull();
    expect(notices).toEqual([]);
  });

  it.each([
    ['drops', drop],
    ['replaces', replace],
  ])('closes the rename field without renaming when a listing %s its row', async (_, change) => {
    await showNotes();
    await pressF2('todo.md');
    await type('later');
    expect(field()).not.toBeNull();
    const blurs = blurOnRemoval();

    change(ROOT, 'todo.md');
    await listFresh(folderTree.current!, null);
    flushSync();
    await done();

    expect(blurs()).toBeGreaterThan(0);
    expect(renameEntry).not.toHaveBeenCalled();
    expect(field()).toBeNull();
    expect(notices).toEqual([]);
  });
});

// Holds the next rename until the returned call; `fail` rejects it instead.
function holdRename(fail?: UiError) {
  let finish!: () => void;
  vi.mocked(renameEntry).mockImplementationOnce(
    (path, name) => new Promise((resolve, reject) => (finish = () => (fail ? reject(fail) : resolve(renameOnDisk(path, name))))),
  );
  return () => finish();
}

// Holds the next listing of `dir` until the returned call. It answers with the folder as it is
// now, or with `fresh`, as it is at the call.
function holdListing(dir: string, fresh = false) {
  const before = structuredClone(listings[dir]!);
  const listed = vi.mocked(listFolder).getMockImplementation()!;
  let finish!: () => void;
  let held = false;
  vi.mocked(listFolder).mockImplementation((path) => {
    if (path !== dir || held) return listed(path);
    held = true;
    calls.push(`list ${path}`);
    return new Promise((resolve) => (finish = () => resolve(structuredClone(fresh ? listings[dir]! : before))));
  });
  return () => finish();
}

describe('a rename under way (Ruling 122)', () => {
  it('keeps focus on the read-only field, refuses F2 after Escape, and renames nothing back (F1, F7)', async () => {
    await showChapters();
    const release = holdRename();
    await pressF2('chapter-2.md');
    await type('later');
    blurOnRemoval();

    press(field()!, 'Enter');
    await done();
    expect(field()!.readOnly).toBe(true);
    expect(document.activeElement).toBe(field());

    press(field()!, 'Escape');
    await done();
    await pressF2('chapter-2.md');
    expect(field()).toBeNull();

    release();
    await done();

    expect(renameEntry).toHaveBeenCalledExactlyOnceWith(`${ROOT}/chapter-2.md`, 'later');
    expect(focusedName()).toBe('later.md');
  });

  it("refuses F2 on a row inside a folder whose rename is under way (F1)", async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    const release = holdRename();
    await pressF2('drafts');
    await type('final');
    blurOnRemoval();
    outsideButton().focus();
    await done();

    await pressF2('chapter.md');
    expect(rowNamed('chapter.md').querySelector('input')).toBeNull();
    expect(renameField.current?.path).toBe(`${ROOT}/drafts`);
    release();
    await done();

    expect(renameEntry).toHaveBeenCalledExactlyOnceWith(`${ROOT}/drafts`, 'final');
    expect(findNode(`${ROOT}/final/chapter.md`)).not.toBeNull();
  });

  it('keeps focus in the tree while the folder is listed again after the rename (F7)', async () => {
    await showChapters();
    await pressF2('chapter-2.md');
    await type('later');
    const release = holdListing(ROOT, true);

    press(field()!, 'Enter');
    await done();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.querySelector('[role="tree"]')!.contains(document.activeElement)).toBe(true);

    release();
    await done();
    expect(focusedName()).toBe('later.md');
  });

  it('renames once on a second Enter while the first runs', async () => {
    await showChapters();
    const release = holdRename();
    await pressF2('chapter-2.md');
    await type('later');

    press(field()!, 'Enter');
    press(field()!, 'Enter');
    await done();
    release();
    await done();

    expect(renameEntry).toHaveBeenCalledTimes(1);
  });

  it('says in the status bar why a rename failed after Escape closed its field (F6)', async () => {
    await showChapters();
    const release = holdRename(refusal('files.renameFailed', { name: 'chapter-2.md', reason: 'busy' }));
    await pressF2('chapter-2.md');
    await type('later');

    press(field()!, 'Enter');
    await done();
    press(field()!, 'Escape');
    await done();
    release();
    await done();

    expect(notices).toEqual(['Could not rename chapter-2.md: busy']);
    expect(focusedName()).toBe('chapter-2.md');
  });

  it('lists nothing when the folder changes during a rename', async () => {
    listings['/home/me/other'] = { entries: [file('/home/me/other', 'b.md')], truncated: false };
    await showNotes();
    const release = holdRename();
    await pressF2('todo.md');
    await type('later');
    press(field()!, 'Enter');
    await done();

    sidebar.folder = '/home/me/other';
    await done();
    calls = [];
    release();
    await done();

    expect(calls).toEqual([`rename ${ROOT}/todo.md later`]);
  });

  it('lists nothing when a listing dropped the folder during a rename', async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    const release = holdRename();
    await pressF2('chapter.md');
    await type('later');
    press(field()!, 'Enter');
    await done();

    listings[ROOT]!.entries = listings[ROOT]!.entries.filter((e) => e.name !== 'drafts');
    await listFresh(folderTree.current!, null);
    await done();
    calls = [];
    release();
    await done();

    expect(calls).toEqual([`rename ${ROOT}/drafts/chapter.md later`]);
    expect(findNode(`${ROOT}/drafts/later.md`)).toBeNull();
  });

  it('opens no field while the folder is gone or cannot be read', async () => {
    await showNotes();
    const todo = findNode(`${ROOT}/todo.md`)!;
    folderTree.current!.rootGone = true;
    startRename(todo);
    expect(renameField.current).toBeNull();

    folderTree.current!.rootGone = false;
    folderTree.current!.rootError = refusal('folders.unreadable', { name: 'notes' });
    startRename(todo);
    expect(renameField.current).toBeNull();
  });
});

describe('listings around a renamed folder (Ruling 122 F3, F4)', () => {
  it('keeps the open state when a listing of its folder was under way', async () => {
    const { container } = await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    const release = holdListing(ROOT);
    void listFresh(folderTree.current!, null);
    await done();

    await pressF2('drafts');
    await type('final');
    press(field()!, 'Enter');
    await done();
    release();
    await done();

    expect(findNode(`${ROOT}/final`)?.expanded).toBe(true);
    expect(rowNames(container)).toEqual(['final', 'chapter.md', 'todo.md']);
  });

  it('lists the renamed folder again when its own listing was under way', async () => {
    const { container } = await showNotes();
    const release = holdListing(`${ROOT}/drafts`);
    void toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();

    await pressF2('drafts');
    await type('final');
    press(field()!, 'Enter');
    await done();
    release();
    await done();

    expect(findNode(`${ROOT}/drafts/chapter.md`)).toBeNull();
    expect(findNode(`${ROOT}/final/chapter.md`)).not.toBeNull();
    expect(rowNames(container)).toEqual(['final', 'chapter.md', 'todo.md']);
  });

  it('drops a listing of a sub-folder asked before a rename inside it, but not the root\'s', async () => {
    const drafts = `${ROOT}/drafts`;
    listings[drafts]!.entries.push(folder(drafts, 'part'));
    listings[`${drafts}/part`] = { entries: [file(`${drafts}/part`, 'scene.md')], truncated: false };
    const { container } = await showNotes();
    await toggleFolder(findNode(drafts)!);
    await done();
    await toggleFolder(findNode(`${drafts}/part`)!);
    await done();
    const releaseDrafts = holdListing(drafts);
    void listFresh(folderTree.current!, findNode(drafts));
    const releaseRoot = holdListing(ROOT, true);
    void listFresh(folderTree.current!, null);
    await done();

    await pressF2('part');
    await type('final');
    press(field()!, 'Enter');
    await done();
    listings[ROOT]!.entries.push(file(ROOT, 'new.md'));
    releaseDrafts();
    releaseRoot();
    await done();

    expect(findNode(`${drafts}/final`)?.expanded).toBe(true);
    expect(findNode(`${drafts}/part`)).toBeNull();
    expect(findNode(`${ROOT}/new.md`)).not.toBeNull();
    expect(rowNames(container)).toContain('scene.md');
  });

  it('leaves a sibling whose name only starts the same alone', async () => {
    listings[ROOT]!.entries.push(folder(ROOT, 'drafts2'));
    listings[`${ROOT}/drafts2`] = { entries: [file(`${ROOT}/drafts2`, 'b.md')], truncated: false };
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts2`)!);
    await done();

    await pressF2('drafts');
    await type('final');
    press(field()!, 'Enter');
    await done();

    expect(findNode(`${ROOT}/drafts2`)?.expanded).toBe(true);
    expect(findNode(`${ROOT}/drafts2/b.md`)).not.toBeNull();
  });
});

const entryNode = (entry: FolderEntry): TreeNode => ({ entry, children: null, expanded: false, truncated: false, error: null });
const answer = (confirmed: boolean) => pendingTrashPrompt.current!.resolve(confirmed);

async function trashOnDisk(path: string): Promise<void> {
  calls.push(`trash ${path}`);
  const dir = path.slice(0, path.lastIndexOf('/'));
  const listing = listings[dir];
  if (listing) listing.entries = listing.entries.filter((e) => e.path !== path);
  for (const key of Object.keys(listings)) if (key === path || key.startsWith(`${path}/`)) delete listings[key];
}

async function pressDelete(name: string) {
  const row = rowNamed(name);
  row.focus();
  const event = press(row, 'Delete');
  await done();
  return event;
}

function openDoc(path: string, edited = false) {
  const doc = createDoc({ path, raw: 'text', hash: 'h', mode: 'edit' });
  if (edited) docs.get(doc.id)!.text = 'edited';
  return docs.get(doc.id)!;
}

function setUpTrash() {
  docs.clear();
  vi.mocked(countMarkdown).mockReset();
  vi.mocked(countMarkdown).mockImplementation(async () => ({ count: 1, complete: true }));
  vi.mocked(trashEntry).mockReset();
  vi.mocked(trashEntry).mockImplementation(trashOnDisk);
  workspace.closeDoc.mockReset();
  workspace.closeDoc.mockImplementation(async (id: string) => {
    calls.push(`close ${docs.has(id) ? 'a doc still open' : 'a removed doc'}`);
    return true;
  });
  onTestFinished(() => {
    pendingTrashPrompt.current?.resolve(false);
    docs.clear();
  });
}

describe('the Move to Trash prompt text (sidebar spec item 14)', () => {
  const chapter = entryNode(file(ROOT, 'chapter-10.md'));
  const drafts = entryNode(folder(ROOT, 'drafts'));

  it('names the item, with the Recycle Bin on Windows', () => {
    expect(trashPrompt(chapter, null, 0, 'macos')).toEqual({ title: 'Move “chapter-10.md” to the Trash?', message: '', confirm: 'Move to Trash' });
    expect(trashPrompt(chapter, null, 0, 'linux')).toEqual({ title: 'Move “chapter-10.md” to the Trash?', message: '', confirm: 'Move to Trash' });
    expect(trashPrompt(chapter, null, 0, 'windows')).toEqual({
      title: 'Move “chapter-10.md” to the Recycle Bin?',
      message: '',
      confirm: 'Move to Recycle Bin',
    });
  });

  it('says a file open with unsaved changes loses them', () => {
    expect(trashPrompt(chapter, null, 1, 'macos').message).toBe('It is open with unsaved changes. The tab closes and the changes are lost.');
  });

  it("gives a folder's Markdown count, at least when the count stopped, and its unsaved files", () => {
    expect(trashPrompt(drafts, { count: 12, complete: true }, 0, 'macos').message).toBe('It holds 12 Markdown files.');
    expect(trashPrompt(drafts, { count: 1, complete: true }, 0, 'macos').message).toBe('It holds 1 Markdown file.');
    expect(trashPrompt(drafts, { count: 400, complete: false }, 2, 'macos').message).toBe(
      'It holds at least 400 Markdown files. 2 are open with unsaved changes. Their tabs close and the changes are lost.',
    );
    expect(trashPrompt(drafts, { count: 3, complete: true }, 1, 'windows').message).toBe(
      'It holds 3 Markdown files. 1 is open with unsaved changes. Its tab closes and the changes are lost.',
    );
    expect(trashPrompt(drafts, null, 0, 'macos').message).toBe('');
  });

  it('speaks German', () => {
    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    expect(trashPrompt(chapter, null, 0, 'macos').title).toBe('„chapter-10.md“ in den Papierkorb verschieben?');
    expect(trashPrompt(drafts, { count: 12, complete: true }, 2, 'windows').message).toBe(
      'Er enthält 12 Markdown-Dateien. 2 davon sind mit nicht gespeicherten Änderungen geöffnet. Ihre Tabs werden geschlossen, und die Änderungen gehen verloren.',
    );
  });
});

describe('the in-page prompt (Ruling 133)', () => {
  it('waits for the answer, then closes; a newer prompt answers an older one Cancel', async () => {
    const first = askInPage({ title: 'one', message: '', confirm: 'Move to Trash' });
    expect(pendingTrashPrompt.current?.title).toBe('one');
    const second = askInPage({ title: 'two', message: '', confirm: 'Move to Trash' });
    await expect(first).resolves.toBe(false);
    expect(pendingTrashPrompt.current?.title).toBe('two');

    answer(true);
    await expect(second).resolves.toBe(true);
    expect(pendingTrashPrompt.current).toBeNull();
  });
});

describe('Move to Trash (sidebar spec item 14)', () => {
  beforeEach(setUpTrash);

  it('asks with the count and this window’s unsaved tabs inside, counting edits only (Ruling 135)', async () => {
    await showNotes();
    openDoc(`${ROOT}/drafts/chapter.md`, true);
    openDoc(`${ROOT}/drafts/gone.md`).external = 'deleted';
    openDoc(`${ROOT}/drafts2/other.md`, true);
    vi.mocked(countMarkdown).mockResolvedValueOnce({ count: 3, complete: true });

    await pressDelete('drafts');

    expect(countMarkdown).toHaveBeenCalledExactlyOnceWith(`${ROOT}/drafts`);
    expect(pendingTrashPrompt.current).toMatchObject({
      title: 'Move “drafts” to the Trash?',
      message: 'It holds 3 Markdown files. 1 is open with unsaved changes. Its tab closes and the changes are lost.',
      confirm: 'Move to Trash',
    });
  });

  it('trashes nothing on Cancel, and gives focus back to the row', async () => {
    await showNotes();
    await pressDelete('todo.md');
    expect(pendingTrashPrompt.current?.title).toBe('Move “todo.md” to the Trash?');
    // The inert window took focus from the row.
    (document.activeElement as HTMLElement).blur();

    answer(false);
    await done();

    expect(trashEntry).not.toHaveBeenCalled();
    expect(rowNames(document)).toContain('todo.md');
    expect(focusedName()).toBe('todo.md');
  });

  it('moves the item, closes this window’s tabs at or under it with no prompt, lists its folder again and reads out the result', async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    const inside = openDoc(`${ROOT}/drafts/chapter.md`, true);
    const beside = openDoc(`${ROOT}/drafts2/other.md`, true);
    await pressDelete('drafts');
    calls = [];

    answer(true);
    await done();

    expect(calls).toEqual(['trash /home/me/notes/drafts', 'close a removed doc', `list ${ROOT}`]);
    expect(workspace.closeDoc).toHaveBeenCalledExactlyOnceWith(inside.id);
    expect(docs.has(inside.id)).toBe(false);
    expect(docs.has(beside.id)).toBe(true);
    expect(message).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(rowNames(document)).toEqual(['todo.md']);
    await vi.waitFor(() => expect(get(announced).polite).toBe('Moved drafts to the Trash.'));
  });

  it('reads out the Recycle Bin on Windows', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    onTestFinished(() => void vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'));
    listings[ROOT]!.entries.push(file(ROOT, 'chapter-10.md'));
    await showNotes();
    await pressDelete('chapter-10.md');
    expect(pendingTrashPrompt.current?.confirm).toBe('Move to Recycle Bin');

    answer(true);
    await done();

    await vi.waitFor(() => expect(get(announced).polite).toBe('Moved chapter-10.md to the Recycle Bin.'));
  });

  it('says why a move failed, and closes no tab', async () => {
    await showNotes();
    const doc = openDoc(`${ROOT}/todo.md`, true);
    vi.mocked(trashEntry).mockRejectedValueOnce(refusal('trash.failed', { name: 'todo.md', reason: 'Operation not permitted' }));
    await pressDelete('todo.md');
    (document.activeElement as HTMLElement).blur();

    answer(true);
    await done();

    expect(notices).toEqual(['Could not move todo.md to the Trash or Recycle Bin: Operation not permitted']);
    expect(docs.has(doc.id)).toBe(true);
    expect(workspace.closeDoc).not.toHaveBeenCalled();
    expect(rowNames(document)).toContain('todo.md');
    expect(focusedName()).toBe('todo.md');
  });
});

describe('focus after Move to Trash (Ruling 134)', () => {
  beforeEach(setUpTrash);

  async function trash(name: string) {
    await pressDelete(name);
    (document.activeElement as HTMLElement).blur();
    answer(true);
    await done();
  }

  it('goes to the next sibling row', async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    await trash('drafts');
    expect(focusedName()).toBe('todo.md');
  });

  it('goes to the previous visible row when there is no next sibling', async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    await trash('todo.md');
    expect(focusedName()).toBe('chapter.md');
  });

  it("goes to the parent folder's row when its last child goes", async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    await trash('chapter.md');
    expect(focusedName()).toBe('drafts');
  });

  it('goes to New File when the tree is left empty', async () => {
    listings[ROOT]!.entries = [file(ROOT, 'todo.md')];
    const view = await showNotes();
    await trash('todo.md');
    expect(document.activeElement).toBe(view.getByRole('button', { name: 'New File' }));
  });

  it('leaves focus where the user put it while the move ran', async () => {
    await showNotes();
    let finish!: () => void;
    vi.mocked(trashEntry).mockImplementationOnce((path) => new Promise((resolve) => (finish = () => resolve(trashOnDisk(path)))));
    await pressDelete('drafts');
    answer(true);
    await done();
    const other = outsideButton();
    other.focus();

    finish();
    await done();

    expect(document.activeElement).toBe(other);
  });
});

describe('the tree after Move to Trash (Ruling 137)', () => {
  beforeEach(setUpTrash);

  it('forgets the trashed subtree, its made folders and its open state, so a Put Back shows it closed', async () => {
    const before = structuredClone(listings);
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    folderTree.current!.madeHere.add(`${ROOT}/drafts/empty`);
    await pressDelete('drafts');
    answer(true);
    await done();

    expect(findNode(`${ROOT}/drafts`)).toBeNull();
    expect(findNode(`${ROOT}/drafts/chapter.md`)).toBeNull();
    expect(folderTree.current!.madeHere.has(`${ROOT}/drafts/empty`)).toBe(false);

    listings = before;
    await listFresh(folderTree.current!, null);
    await done();
    expect(rowNamed('drafts').getAttribute('aria-expanded')).toBe('false');
    expect(findNode(`${ROOT}/drafts`)!.children).toBeNull();
  });

  it('drops a listing of its folder asked before the move, which would show it again', async () => {
    await showNotes();
    await pressDelete('todo.md');
    const release = holdListing(ROOT);
    void listFresh(folderTree.current!, null);
    await done();

    answer(true);
    await done();
    release();
    await done();

    expect(rowNames(document)).toEqual(['drafts']);
  });
});

describe('when Move to Trash does nothing (Ruling 136)', () => {
  beforeEach(setUpTrash);

  it('does nothing while a field is open', async () => {
    await showNotes();
    await pressF2('todo.md');
    await trashItem(findNode(`${ROOT}/drafts`)!);
    startNew('file', null);
    await trashItem(findNode(`${ROOT}/drafts`)!);

    expect(countMarkdown).not.toHaveBeenCalled();
    expect(pendingTrashPrompt.current).toBeNull();
  });

  it('asks once for a second Delete while the first is under way', async () => {
    await showNotes();
    await pressDelete('drafts');
    await pressDelete('todo.md');

    expect(countMarkdown).toHaveBeenCalledOnce();
    expect(pendingTrashPrompt.current?.title).toBe('Move “drafts” to the Trash?');
  });

  it('never trashes the open folder itself', async () => {
    await showNotes();
    await trashItem(entryNode({ name: 'notes', path: ROOT, kind: 'folder', link: false }));
    expect(countMarkdown).not.toHaveBeenCalled();
    expect(pendingTrashPrompt.current).toBeNull();
  });
});

describe('field failures with no field left (Rulings 123, 124)', () => {
  it('says in the status bar why a create failed after Escape closed its field (Ruling 123)', async () => {
    const view = await showNotes();
    let finish!: () => void;
    vi.mocked(createFile).mockImplementationOnce(
      () => new Promise((_, reject) => (finish = () => reject(refusal('files.createFailed', { name: 'later.md', reason: 'busy' })))),
    );
    await openField(view, 'New File', 'later');
    press(field()!, 'Enter');
    await done();
    press(field()!, 'Escape');
    await done();

    finish();
    await done();

    expect(notices).toEqual(['Could not create later.md: busy']);
  });

  it('takes a second Enter after a failed rename (Ruling 124)', async () => {
    await showChapters();
    vi.mocked(renameEntry).mockRejectedValueOnce(refusal('files.renameFailed', { name: 'chapter-2.md', reason: 'busy' }));
    await pressF2('chapter-2.md');
    await type('later');
    press(field()!, 'Enter');
    await done();

    press(field()!, 'Enter');
    await done();

    expect(renameEntry).toHaveBeenCalledTimes(2);
    expect(focusedName()).toBe('later.md');
  });

  it('leaves focus where the user put it after Escape while a rename runs (Ruling 124)', async () => {
    await showChapters();
    const release = holdRename();
    await pressF2('chapter-2.md');
    await type('later');
    press(field()!, 'Enter');
    await done();
    press(field()!, 'Escape');
    await done();
    const other = outsideButton();
    other.focus();

    release();
    await done();

    expect(document.activeElement).toBe(other);
  });
});

// Holds the next trash until the returned call, which moves the item on disk then.
function holdTrash() {
  let finish!: () => void;
  vi.mocked(trashEntry).mockImplementationOnce((path) => new Promise((resolve) => (finish = () => resolve(trashOnDisk(path)))));
  return () => finish();
}

// As WebView2 can: a removed element keeps focus, so activeElement is not the body.
function keepFocusOnRemoval() {
  let last: Element | null = null;
  const track = (event: FocusEvent) => (last = event.target as Element);
  document.addEventListener('focusin', track);
  const real = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!.get!;
  const spy = vi.spyOn(document, 'activeElement', 'get').mockImplementation(function (this: Document) {
    const active = real.call(this) as Element | null;
    return active === document.body && last !== null && !last.isConnected ? last : active;
  });
  onTestFinished(() => {
    document.removeEventListener('focusin', track);
    spy.mockRestore();
  });
}

describe('edits made while the move runs (Ruling 138 F1)', () => {
  beforeEach(setUpTrash);

  it('keeps a tab edited since the prompt open as deleted on disk, with its edits', async () => {
    await showNotes();
    const doc = openDoc(`${ROOT}/todo.md`);
    const release = holdTrash();
    await pressDelete('todo.md');
    answer(true);
    await done();

    doc.text = 'typed while the move ran';
    release();
    await done();

    expect(docs.has(doc.id)).toBe(true);
    expect(docs.get(doc.id)!.external).toBe('deleted');
    expect(docs.get(doc.id)!.text).toBe('typed while the move ran');
    expect(workspace.closeDoc).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();
  });

  it('still closes a tab left as it was when the prompt was answered', async () => {
    await showNotes();
    const doc = openDoc(`${ROOT}/todo.md`, true);
    const release = holdTrash();
    await pressDelete('todo.md');
    answer(true);
    await done();
    release();
    await done();

    expect(docs.has(doc.id)).toBe(false);
    expect(workspace.closeDoc).toHaveBeenCalledExactlyOnceWith(doc.id);
  });
});

describe('tabs during the move, opened or edited in the editor (Ruling 139)', () => {
  beforeEach(setUpTrash);

  async function trashHeld(name: string, during: () => void) {
    const release = holdTrash();
    await pressDelete(name);
    answer(true);
    await done();
    during();
    release();
    await done();
  }

  it('keeps a tab opened under the item after the answer, as deleted on disk', async () => {
    await showNotes();
    let opened!: ReturnType<typeof openDoc>;
    await trashHeld('drafts', () => (opened = openDoc(`${ROOT}/drafts/chapter.md`)));

    expect(docs.has(opened.id)).toBe(true);
    expect(docs.get(opened.id)!.external).toBe('deleted');
    expect(workspace.closeDoc).not.toHaveBeenCalled();
  });

  it("closes a tab whose editor text is the same since the answer", async () => {
    await showNotes();
    const doc = openDoc(`${ROOT}/todo.md`);
    setEditorText(doc, Text.of(['edited in the editor']));
    await trashHeld('todo.md', () => {});

    expect(docs.has(doc.id)).toBe(false);
    expect(workspace.closeDoc).toHaveBeenCalledExactlyOnceWith(doc.id);
  });

  it('keeps a tab whose editor text changed since the answer, with its edits', async () => {
    await showNotes();
    const doc = openDoc(`${ROOT}/todo.md`);
    setEditorText(doc, Text.of(['edited in the editor']));
    await trashHeld('todo.md', () => setEditorText(doc, Text.of(['typed while the move ran'])));

    expect(docs.get(doc.id)!.external).toBe('deleted');
    expect(docs.get(doc.id)!.text).toBe('typed while the move ran');
    expect(workspace.closeDoc).not.toHaveBeenCalled();
  });
});

describe('focus when the folder changes during the move (Ruling 138 F2)', () => {
  beforeEach(setUpTrash);

  it('goes to the next row found before the move, though a re-list dropped the item first', async () => {
    await showNotes();
    const release = holdTrash();
    await pressDelete('drafts');
    answer(true);
    await done();
    await trashOnDisk(`${ROOT}/drafts`);
    await listFresh(folderTree.current!, null);
    await done();

    release();
    await done();

    expect(rowNames(document)).toEqual(['todo.md']);
    expect(focusedName()).toBe('todo.md');
  });

  it('goes to the previous row when the next one went too', async () => {
    listings[ROOT]!.entries.push(file(ROOT, 'zeta.md'));
    await showNotes();
    const release = holdTrash();
    await pressDelete('todo.md');
    answer(true);
    await done();
    await trashOnDisk(`${ROOT}/zeta.md`);
    await listFresh(folderTree.current!, null);
    await done();

    release();
    await done();

    expect(focusedName()).toBe('drafts');
  });

  it('lists no folder the outside change removed', async () => {
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    const release = holdTrash();
    await pressDelete('chapter.md');
    answer(true);
    await done();
    await trashOnDisk(`${ROOT}/drafts`);
    await listFresh(folderTree.current!, null);
    await done();
    calls = [];

    release();
    await done();

    expect(calls).not.toContain(`list ${ROOT}/drafts`);
  });

  it('moves focus from a removed row that kept it', async () => {
    keepFocusOnRemoval();
    await showNotes();
    await pressDelete('drafts');
    answer(true);
    await done();
    expect(focusedName()).toBe('todo.md');
  });

  it('leaves focus on another row the user moved to while the move ran', async () => {
    listings[ROOT]!.entries.push(file(ROOT, 'zeta.md'));
    await showNotes();
    const release = holdTrash();
    await pressDelete('drafts');
    answer(true);
    await done();
    rowNamed('zeta.md').focus();

    release();
    await done();

    expect(focusedName()).toBe('zeta.md');
  });
});

describe('a tree replaced during the move (Ruling 138 F4)', () => {
  beforeEach(setUpTrash);
  const OTHER = '/home/me/other';

  it('neither lists nor focuses in a tree opened while the move ran', async () => {
    listings[OTHER] = { entries: [file(OTHER, 'b.md')], truncated: false };
    await showNotes();
    const release = holdTrash();
    await pressDelete('drafts');
    answer(true);
    await done();
    sidebar.folder = OTHER;
    flushSync();
    await done();
    (document.activeElement as HTMLElement).blur();
    calls = [];

    release();
    await done();

    expect(calls).toEqual(['trash /home/me/notes/drafts']);
    expect(document.activeElement).toBe(document.body);
  });

  it('moves no focus when the tree is replaced while its folder is listed again', async () => {
    listings[OTHER] = { entries: [file(OTHER, 'b.md')], truncated: false };
    await showNotes();
    await pressDelete('drafts');
    const relist = holdListing(ROOT, true);
    answer(true);
    await done();
    sidebar.folder = OTHER;
    flushSync();
    await done();
    (document.activeElement as HTMLElement).blur();

    relist();
    await done();

    expect(document.activeElement).toBe(document.body);
  });
});

describe('the trashed row leaves at once (Ruling 138 F4)', () => {
  beforeEach(setUpTrash);

  // The first listing was asked before the trash; the second is the fresh one after it.
  function holdTwoListings(dir: string) {
    const listed = vi.mocked(listFolder).getMockImplementation()!;
    const held: (() => void)[] = [];
    vi.mocked(listFolder).mockImplementation((path) => {
      if (path !== dir || held.length === 2) return listed(path);
      // As the folder is when the listing is asked.
      const snapshot = structuredClone(listings[dir]!);
      return new Promise((resolve) => held.push(() => resolve(snapshot)));
    });
    return held;
  }

  it.each([
    ['at the top', ROOT, 'todo.md', ['drafts', 'chapter.md', 'other.md']],
    ['in a folder', `${ROOT}/drafts`, 'chapter.md', ['drafts', 'other.md', 'todo.md']],
  ])('%s, and a listing asked before the move never brings it back', async (_where, dir, name, expected) => {
    listings[`${ROOT}/drafts`]!.entries.push(file(`${ROOT}/drafts`, 'other.md'));
    await showNotes();
    await toggleFolder(findNode(`${ROOT}/drafts`)!);
    await done();
    const held = holdTwoListings(dir);
    await pressDelete(name);
    void listFresh(folderTree.current!, dir === ROOT ? null : findNode(dir));
    await done();

    answer(true);
    await done();
    expect(rowNames(document)).toEqual(expected);

    held[0]!();
    await done();
    expect(rowNames(document)).toEqual(expected);
    held[1]!();
    await done();
    expect(rowNames(document)).toEqual(expected);
  });
});

describe('the guards around a trash (Ruling 138 F4)', () => {
  beforeEach(setUpTrash);

  it('opens no New or Rename field while a trash asks', async () => {
    await showNotes();
    await pressDelete('drafts');
    startNew('file', null);
    startRename(findNode(`${ROOT}/todo.md`)!);
    expect(newField.current).toBeNull();
    expect(renameField.current).toBeNull();
  });

  it('starts no trash after Escape while a rename runs', async () => {
    await showChapters();
    const release = holdRename();
    await pressF2('chapter-2.md');
    await type('later');
    press(field()!, 'Enter');
    await done();
    press(field()!, 'Escape');
    await done();

    await pressDelete('todo.md');
    expect(pendingTrashPrompt.current).toBeNull();
    release();
    await done();
  });

  it('still asks when the Markdown count fails, with no count line', async () => {
    await showNotes();
    vi.mocked(countMarkdown).mockRejectedValueOnce(new Error('unreadable'));
    await pressDelete('drafts');
    expect(pendingTrashPrompt.current).toMatchObject({ title: 'Move “drafts” to the Trash?', message: '' });
  });
});
