import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import { fireEvent, render } from '@testing-library/svelte';
import { setUiLanguage } from '../i18n/index.svelte';
import type { UiError } from '../i18n/uiError';
import { classifyPaths, createFile, createFolder, listFolder } from '../ipc';
import { sidebar } from '../layout/sidebar.svelte';
import WindowSidebar from '../layout/WindowSidebar.svelte';
import { openPaths } from '../os/open';
import { announced } from '../ui/announce';
import FilesPanel from './FilesPanel.svelte';
import { cancelNew, commitNew, fieldShown, setFileActionNoticeShower, startNew } from './fileActions';
import { findNode, folderTree, newField, selectedPath, setTreeRoot, toggleFolder } from './tree.svelte';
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
