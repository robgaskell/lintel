import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { listen } from '@tauri-apps/api/event';
import { Window } from '@tauri-apps/api/window';
import { message } from '@tauri-apps/plugin-dialog';
import {
  claimPath,
  classifyPaths,
  frontendReady,
  normalizePath,
  readTextFile,
  releasePath,
  type OpenFilesEvent,
} from '../ipc';
import { openFolder } from '../files/folder';
import { createDoc, docs, isDirty, untitledCounter, type DocState } from '../docs/store.svelte';
import { closeFollower, followDoc } from '../editor/docState';
import { editorExtensions, runHistoryCommand } from '../editor/setup';
import { registerView, setActiveDocSource, setEditorsLocked } from '../editor/views';
import { settings } from '../settings/settings.svelte';
import {
  dropPointInPage,
  largeFileNotices,
  listenForDrops,
  listenForOpenFiles,
  MAX_DROPPED_FILES,
  newUntitled,
  OPEN_FILES,
  openPaths,
  readyForOpenFilesAgain,
  revealAnswered,
  setOpenNoticeShower,
  setWorkspace,
} from './open';
import type { Workspace } from '../layout/workspace';

const WRAPPED = /^⟦[^]*⟧$/u;
function inLanguage(tag: string, messages: Translation): void {
  registerLanguage({ tag, nativeName: tag, messages });
  setUiLanguage(tag);
  onTestFinished(() => setUiLanguage('en'));
}
const inPseudoLanguage = () => inLanguage('en-XA', pseudoLocalize(en));
import { currentPlatform } from './platform';
import { recordRecent } from './recent';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { en } from '../i18n/en';
import { pseudoLocalize } from '../i18n/pseudo';
import type { Translation } from '../i18n/types';

type Handler = (e: { payload: unknown }) => void;

const fake = vi.hoisted(() => ({
  listeners: new Map<string, Handler>(),
  drop: null as Handler | null,
  // The probe's window on a 2x screen, in points: under fullSizeContentView the webview
  // fills the 1080-point frame, and the page viewport below the title bar is 1048.
  frame: { scale: 2, outer: 1080, inner: 1080, viewport: 1048 },
  owner: {
    isMinimized: vi.fn(async () => false),
    isVisible: vi.fn(async () => true),
    unminimize: vi.fn(async () => {}),
    show: vi.fn(async () => {}),
    setFocus: vi.fn(async () => {}),
  },
}));

vi.mock('../ipc', () => ({
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  normalizePath: vi.fn(async (path: string) => path),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  claimPath: vi.fn(async () => null),
  releasePath: vi.fn(async () => {}),
  transferPath: vi.fn(async () => 1),
  completeHandoff: vi.fn(async () => true),
  cancelHandoff: vi.fn(async () => true),
  frontendReady: vi.fn(async () => ({ paths: [], folder: null, folders_not_opened: 0 })),
  classifyPaths: vi.fn(async (paths: string[]) => paths.map(() => 'file')),
}));
vi.mock('../files/folder', () => ({ openFolder: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (event: string, handler: Handler) => {
    fake.listeners.set(event, handler);
    return () => fake.listeners.delete(event);
  }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'main',
    scaleFactor: async () => fake.frame.scale,
    outerSize: async () => ({ width: 1720, height: fake.frame.outer * fake.frame.scale }),
    innerSize: async () => ({ width: 1720, height: fake.frame.inner * fake.frame.scale }),
  }),
  Window: { getByLabel: vi.fn(async () => fake.owner) },
}));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (handler: Handler) => {
      fake.drop = handler;
      return () => {};
    },
  }),
}));
Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => fake.frame.viewport });
vi.mock('@tauri-apps/plugin-dialog', () => ({
  message: vi.fn(),
  save: vi.fn(),
}));
vi.mock('./recent', () => ({ recordRecent: vi.fn() }));
vi.mock('./platform', async (original) => ({
  ...(await original<typeof import('./platform')>()),
  currentPlatform: vi.fn(() => 'macos'),
}));

const read = vi.mocked(readTextFile);
const normalize = vi.mocked(normalizePath);
const messageDialog = vi.mocked(message);
const workspace = { openDoc: vi.fn(), activateDoc: vi.fn(), closeDoc: vi.fn(async () => true), activePanelId: vi.fn(() => 'p-active') };

beforeEach(() => {
  docs.clear();
  untitledCounter.n = 0;
  normalize.mockReset();
  normalize.mockImplementation(async (path) => path);
  read.mockReset();
  read.mockImplementation(async (path) => ({ text: `# ${path}\n`, hash: `hash-${path}` }));
  messageDialog.mockReset();
  workspace.openDoc.mockReset();
  workspace.activateDoc.mockReset();
  vi.mocked(recordRecent).mockReset();
  settings.defaultMode = 'split';
  largeFileNotices.clear();
  vi.mocked(claimPath).mockReset();
  vi.mocked(claimPath).mockResolvedValue(null);
  vi.mocked(releasePath).mockReset();
  vi.mocked(releasePath).mockResolvedValue();
  vi.mocked(frontendReady).mockReset();
  vi.mocked(frontendReady).mockResolvedValue(sent([]));
  vi.mocked(classifyPaths).mockReset();
  vi.mocked(classifyPaths).mockImplementation(async (paths) => paths.map(() => 'file'));
  vi.mocked(openFolder).mockReset();
  vi.mocked(openFolder).mockResolvedValue();
  vi.mocked(Window.getByLabel).mockClear();
  for (const fn of Object.values(fake.owner)) fn.mockClear();
  fake.owner.isMinimized.mockResolvedValue(false);
  fake.owner.isVisible.mockResolvedValue(true);
  fake.listeners.clear();
  fake.drop = null;
  fake.frame = { scale: 2, outer: 1080, inner: 1080, viewport: 1048 };
  vi.mocked(currentPlatform).mockReturnValue('macos');
  setWorkspace(workspace as unknown as Workspace);
});

function sent(paths: string[], folder: string | null = null, notOpened = 0): OpenFilesEvent {
  return { paths, folder, folders_not_opened: notOpened };
}

// The next claim finds the file in w-1, whose window answers whether it shows it.
function ownedElsewhere(shown: boolean | null) {
  vi.mocked(claimPath).mockImplementationOnce(async (path) => {
    if (shown !== null) setTimeout(() => revealAnswered(path, shown), 0);
    return 'w-1';
  });
}

describe('openPaths and the path registry', () => {
  it('opens the file here when its owner has no tab for it, after the owner lets go (Ruling 199)', async () => {
    ownedElsewhere(false);

    await openPaths(['/a.md']);

    expect(claimPath).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith('/a.md');
    expect(docs.size).toBe(1);
  });

  it('opens nothing when the file is claimed again before this window can', async () => {
    ownedElsewhere(false);
    vi.mocked(claimPath).mockResolvedValueOnce('w-2');

    await openPaths(['/a.md']);

    expect(read).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
  });

  it('stops waiting for an answer after a second and opens nothing', async () => {
    vi.useFakeTimers();
    try {
      ownedElsewhere(null);
      const opening = openPaths(['/a.md']);
      await vi.advanceTimersByTimeAsync(1000);
      await opening;
      expect(claimPath).toHaveBeenCalledOnce();
      expect(read).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('claims the normalised path before reading the file', async () => {
    normalize.mockImplementation(async (path) => `/real${path}`);

    await openPaths(['/a.md']);

    expect(claimPath).toHaveBeenCalledWith('/real/a.md');
    expect(vi.mocked(claimPath).mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[0]);
  });

  it('does not read a file another window owns, and opens nothing here', async () => {
    ownedElsewhere(true);

    await openPaths(['/a.md', '/b.md']);

    expect(read).not.toHaveBeenCalledWith('/a.md');
    expect(read).toHaveBeenCalledWith('/b.md');
    expect(docs.size).toBe(1);
    expect(workspace.openDoc).toHaveBeenCalledTimes(1);
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('asks nothing of the registry for a doc already open in this window', async () => {
    await openPaths(['/a.md']);
    vi.mocked(claimPath).mockClear();

    await openPaths(['/a.md']);

    expect(claimPath).not.toHaveBeenCalled();
  });

  it('releases the claim when the read fails', async () => {
    read.mockRejectedValueOnce('Lintel opens UTF-8 text files only.');

    await openPaths(['/a.md']);

    expect(releasePath).toHaveBeenCalledWith('/a.md');
    expect(messageDialog).toHaveBeenCalledOnce();
  });

  it('releases nothing when the path cannot be normalised, as nothing was claimed', async () => {
    normalize.mockRejectedValueOnce('No such file: /a.md');

    await openPaths(['/a.md']);

    expect(claimPath).not.toHaveBeenCalled();
    expect(releasePath).not.toHaveBeenCalled();
  });
});

describe('openPaths', () => {
  it('creates one doc when the same path is given twice', async () => {
    await openPaths(['/a.md', '/a.md']);

    expect(docs.size).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(workspace.openDoc).toHaveBeenCalledTimes(1);
  });

  it('activates an already-open doc without reading the file again', async () => {
    await openPaths(['/a.md']);
    const [doc] = docs.values();
    read.mockClear();
    workspace.openDoc.mockClear();

    await openPaths(['/a.md']);

    expect(read).not.toHaveBeenCalled();
    expect(workspace.openDoc).not.toHaveBeenCalled();
    expect(workspace.activateDoc).toHaveBeenCalledWith(doc.id);
  });

  it('opens new docs in split mode with the file text and hash', async () => {
    await openPaths(['/notes/b.md']);

    const [doc] = docs.values();
    expect(doc.path).toBe('/notes/b.md');
    expect(doc.title).toBe('b.md');
    expect(doc.text).toBe('# /notes/b.md\n');
    expect(doc.diskHash).toBe('hash-/notes/b.md');
    expect(doc.mode).toBe('split');
    expect(workspace.openDoc).toHaveBeenCalledWith(doc);
  });

  it('opens a new doc right of the active group with side: right (sidebar spec item 15)', async () => {
    await openPaths(['/notes/b.md'], { side: 'right' });

    const [doc] = docs.values();
    expect(workspace.openDoc).toHaveBeenCalledWith(doc, { referenceId: 'p-active', direction: 'right' });
  });

  it('opens a new doc with side: right normally when no group is active', async () => {
    workspace.activePanelId.mockReturnValueOnce(null as unknown as string);

    await openPaths(['/notes/b.md'], { side: 'right' });

    const [doc] = docs.values();
    expect(workspace.openDoc).toHaveBeenCalledWith(doc, { referenceId: undefined, direction: 'right' });
  });

  it('reports an unreadable file and still opens the rest', async () => {
    read.mockImplementation(async (path) => {
      if (path === '/bad.md') throw 'Lintel opens UTF-8 text files only.';
      return { text: 'ok', hash: 'h' };
    });

    await openPaths(['/bad.md', '/good.md']);

    expect(messageDialog).toHaveBeenCalledTimes(1);
    expect(messageDialog.mock.calls[0][0]).toContain('bad.md');
    expect(messageDialog.mock.calls[0][0]).toContain('Lintel opens UTF-8 text files only.');
    expect(messageDialog.mock.calls[0][1]).toMatchObject({ kind: 'error' });
    expect([...docs.values()].map((d) => d.path)).toEqual(['/good.md']);
    expect(recordRecent).toHaveBeenCalledOnce();
    expect(recordRecent).toHaveBeenCalledWith('/good.md');
  });

  it('opens new docs in the mode Settings names', async () => {
    settings.defaultMode = 'read';

    await openPaths(['/a.md']);

    expect([...docs.values()][0].mode).toBe('read');
  });
});

describe('openPaths large-file guard', () => {
  it('opens a 2,000,001-byte file in Edit whatever defaultMode says, with the notice', async () => {
    for (const mode of ['split', 'read'] as const) {
      docs.clear();
      settings.defaultMode = mode;
      read.mockResolvedValue({ text: 'a'.repeat(2_000_001), hash: 'h' });

      await openPaths(['/big.md']);

      const [doc] = docs.values();
      expect(doc.mode).toBe('edit');
      expect(largeFileNotices.has(doc.id)).toBe(true);
    }
  });

  it('opens a file of exactly 2,000,000 bytes in the default mode, with no notice', async () => {
    read.mockResolvedValue({ text: 'a'.repeat(2_000_000), hash: 'h' });

    await openPaths(['/edge.md']);

    const [doc] = docs.values();
    expect(doc.mode).toBe('split');
    expect(largeFileNotices.has(doc.id)).toBe(false);
  });

  it('counts UTF-8 bytes, not characters', async () => {
    // 1,000,001 characters of two bytes each.
    read.mockResolvedValue({ text: 'é'.repeat(1_000_001), hash: 'h' });

    await openPaths(['/accents.md']);

    expect([...docs.values()][0].mode).toBe('edit');
  });
});

describe('openPaths and Open Recent', () => {
  it('records each opened file under its normalised path', async () => {
    normalize.mockImplementation(async (path) => path.replace('/./', '/'));

    await openPaths(['/x/./a.md', '/b.md']);

    expect(vi.mocked(recordRecent).mock.calls).toEqual([['/x/a.md'], ['/b.md']]);
  });

  it('does not wait for the record, so a slow store never holds up the next file', async () => {
    vi.mocked(recordRecent).mockReturnValue(new Promise(() => {}));

    const done = await Promise.race([
      openPaths(['/a.md', '/b.md']).then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('stuck'), 100)),
    ]);

    expect(done).toBe('done');
    expect(docs.size).toBe(2);
  });

  it('records a file that was already open, so it moves to the top', async () => {
    await openPaths(['/a.md']);
    vi.mocked(recordRecent).mockClear();

    await openPaths(['/a.md']);

    expect(recordRecent).toHaveBeenCalledWith('/a.md');
  });
});

describe('openPaths with path spellings', () => {
  it('opens one doc for two spellings of the same file, under the normalised path', async () => {
    normalize.mockImplementation(async (path) => path.replace('/./', '/'));

    await openPaths(['/x/./a.md']);
    await openPaths(['/x/a.md']);

    expect(docs.size).toBe(1);
    const [doc] = docs.values();
    expect(doc.path).toBe('/x/a.md');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('/x/a.md');
    expect(workspace.activateDoc).toHaveBeenCalledWith(doc.id);
  });

  it('reports a path that cannot be normalised and still opens the rest', async () => {
    normalize.mockImplementation(async (path) => {
      if (path === '/gone.md') throw 'Could not open /gone.md: No such file or directory';
      return path;
    });

    await openPaths(['/gone.md', '/good.md']);

    expect(messageDialog).toHaveBeenCalledTimes(1);
    expect(messageDialog.mock.calls[0][0]).toContain('No such file');
    expect([...docs.values()].map((d) => d.path)).toEqual(['/good.md']);
  });

  it('adds the path to an error that lacks it in the language in use', async () => {
    inPseudoLanguage();
    read.mockRejectedValue('Permission denied');

    await openPaths(['/x.md']);

    const text = String(messageDialog.mock.calls[0][0]);
    expect(text).toMatch(WRAPPED);
    expect(text).toContain('/x.md');
    expect(text).toContain('Permission denied');
  });

  // Ruling 71: whether Rust's error names the path comes from its args.
  it('names the path only once in the error text', async () => {
    read.mockRejectedValue({
      code: 'files.notRead',
      args: { path: '/x.md', reason: 'Permission denied' },
      message: 'Could not read /x.md: Permission denied',
    });

    await openPaths(['/x.md']);

    expect(messageDialog.mock.calls[0][0]).toBe('Could not read /x.md: Permission denied');
  });

  it("adds the path to Rust's error when its args lack one", async () => {
    read.mockRejectedValue({ code: 'files.notUtf8', args: {}, message: 'Lintel opens UTF-8 text files only.' });

    await openPaths(['/x.md']);

    expect(messageDialog.mock.calls[0][0]).toBe('Could not open /x.md: Lintel opens UTF-8 text files only.');
  });

  it("shows Rust's error in the language in use, naming the path once", async () => {
    inPseudoLanguage();
    normalize.mockRejectedValue({
      code: 'files.notOpened',
      args: { path: '/x.md', reason: 'No such file or directory (os error 2)' },
      message: 'Could not open /x.md: No such file or directory (os error 2)',
    });

    await openPaths(['/x.md']);

    expect(messageDialog.mock.calls[0][0]).toMatch(/^⟦Could not open \/x\.md: No such file or directory \(os error 2\)~+⟧$/u);
  });

  it('creates one doc when two calls open the same path at once', async () => {
    await Promise.all([openPaths(['/a.md']), openPaths(['/a.md'])]);

    expect(docs.size).toBe(1);
    expect(workspace.openDoc).toHaveBeenCalledTimes(1);
  });
});

describe('openPaths and focus (Ruling 229)', () => {
  it('brings the window that shows the file forward, for an open from inside Lintel', async () => {
    ownedElsewhere(true);

    await openPaths(['/a.md']);

    expect(Window.getByLabel).toHaveBeenCalledWith('w-1');
    await vi.waitFor(() => expect(fake.owner.setFocus).toHaveBeenCalled());
  });

  it('leaves every window where it is for an open from outside Lintel', async () => {
    ownedElsewhere(true);

    await openPaths(['/a.md'], { fromOutside: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(Window.getByLabel).not.toHaveBeenCalled();
    expect(fake.owner.setFocus).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('unminimises a minimised owner before focusing it', async () => {
    fake.owner.isMinimized.mockResolvedValue(true);
    fake.owner.isVisible.mockResolvedValue(false);
    ownedElsewhere(true);

    await openPaths(['/a.md']);

    await vi.waitFor(() => expect(fake.owner.setFocus).toHaveBeenCalled());
    expect(fake.owner.unminimize).toHaveBeenCalled();
  });

  it('keeps a hidden owner hidden, as it is still restoring (Ruling 205)', async () => {
    fake.owner.isVisible.mockResolvedValue(false);
    ownedElsewhere(true);

    await openPaths(['/a.md']);
    await vi.waitFor(() => expect(fake.owner.isVisible).toHaveBeenCalled());

    expect(fake.owner.setFocus).not.toHaveBeenCalled();
    expect(fake.owner.show).not.toHaveBeenCalled();
  });
});

describe('listenForOpenFiles (Ruling 230)', () => {
  it('listens to this window before it reports ready, then opens the files sent before', async () => {
    vi.mocked(frontendReady).mockResolvedValue(sent(['/queued.md']));

    listenForOpenFiles();

    await vi.waitFor(() => expect(docs.size).toBe(1));
    expect(listen).toHaveBeenCalledWith(OPEN_FILES, expect.any(Function), {
      target: { kind: 'WebviewWindow', label: 'main' },
    });
    expect(vi.mocked(listen).mock.invocationCallOrder.at(-1)).toBeLessThan(
      vi.mocked(frontendReady).mock.invocationCallOrder[0],
    );
    expect([...docs.values()][0].path).toBe('/queued.md');
  });

  it('opens the files Rust sends later, without bringing any window forward', async () => {
    listenForOpenFiles();
    await vi.waitFor(() => expect(frontendReady).toHaveBeenCalled());
    ownedElsewhere(true);

    fake.listeners.get(OPEN_FILES)!({ payload: sent(['/a.md', '/b.md']) });

    await vi.waitFor(() => expect(docs.size).toBe(1));
    expect([...docs.values()][0].path).toBe('/b.md');
    expect(Window.getByLabel).not.toHaveBeenCalled();
  });
});

describe('folders from outside Lintel (sidebar spec item 6)', () => {
  const shown = vi.fn();
  beforeEach(() => {
    shown.mockReset();
    setOpenNoticeShower(shown);
  });

  it('opens the folder and the files sent before ready, and counts the folders not opened', async () => {
    vi.mocked(frontendReady).mockResolvedValue(sent(['/a.md'], '/notes', 2));

    listenForOpenFiles();

    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect(openFolder).toHaveBeenCalledExactlyOnceWith('/notes', { fromOutside: true });
    expect([...docs.values()].map((d) => d.path)).toEqual(['/a.md']);
    expect(shown).toHaveBeenCalledExactlyOnceWith({
      text: 'Lintel opens one folder per window. 2 folders were not opened.',
      details: null,
    });
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('opens a folder Rust sends later, and says "1 folder" for one', async () => {
    listenForOpenFiles();
    await vi.waitFor(() => expect(frontendReady).toHaveBeenCalled());

    fake.listeners.get(OPEN_FILES)!({ payload: sent([], '/notes', 1) });

    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect(openFolder).toHaveBeenCalledExactlyOnceWith('/notes', { fromOutside: true });
    expect(shown.mock.calls[0][0].text).toBe('Lintel opens one folder per window. 1 folder was not opened.');
  });

  it('opens no folder and shows nothing when none was sent', async () => {
    vi.mocked(frontendReady).mockResolvedValue(sent(['/a.md']));
    listenForOpenFiles();
    await vi.waitFor(() => expect(docs.size).toBe(1));
    expect(openFolder).not.toHaveBeenCalled();
    expect(shown).not.toHaveBeenCalled();
  });

  it('reports a folder that fails, the files that fail and the folders not opened in one status-bar notice', async () => {
    vi.mocked(openFolder).mockRejectedValue({ code: 'folders.notAFolder', args: { name: 'notes' }, message: 'm' });
    read.mockRejectedValue({ code: 'files.notUtf8', args: {}, message: 'm' });
    vi.mocked(frontendReady).mockResolvedValue(sent(['/x/bad.bin'], '/notes', 1));

    listenForOpenFiles();

    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect(shown).toHaveBeenCalledExactlyOnceWith({
      text: 'Could not open /notes: notes is not a folder. Lintel opens one folder per window. 1 folder was not opened. Could not open 1 file: bad.bin',
      details: 'Could not open /x/bad.bin: Lintel opens UTF-8 text files only.',
    });
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('counts the folders with the language\'s plural forms', async () => {
    inPseudoLanguage();
    vi.mocked(frontendReady).mockResolvedValue(sent([], '/notes', 3));
    listenForOpenFiles();
    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect(shown.mock.calls[0][0].text).toMatch(WRAPPED);
    expect(shown.mock.calls[0][0].text).toContain('3');
  });
});

describe('openPaths from outside Lintel (Ruling 238)', () => {
  const shown = vi.fn();
  beforeEach(() => {
    shown.mockReset();
    setOpenNoticeShower(shown);
  });

  it('names every file that failed in one notice, with the reasons, and shows no dialog', async () => {
    normalize.mockImplementation(async (path) => {
      if (path === '/y/missing.md') {
        throw { code: 'files.notOpened', args: { path, reason: 'No such file' }, message: 'm' };
      }
      return path;
    });
    read.mockImplementation(async (path) => {
      if (path === '/x/bad.bin') throw { code: 'files.notUtf8', args: {}, message: 'm' };
      return { text: 'ok', hash: 'h' };
    });

    await openPaths(['/x/bad.bin', '/good.md', '/y/missing.md'], { fromOutside: true });

    expect(messageDialog).not.toHaveBeenCalled();
    expect(shown).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenCalledWith({
      text: 'Could not open 2 files: bad.bin, missing.md',
      details:
        'Could not open /x/bad.bin: Lintel opens UTF-8 text files only.\nCould not open /y/missing.md: No such file',
    });
    expect(docs.size).toBe(1);
  });

  it('says "1 file" for one, and nothing when every file opens', async () => {
    await openPaths(['/a.md'], { fromOutside: true });
    expect(shown).not.toHaveBeenCalled();

    normalize.mockRejectedValueOnce('Could not open notes.md: the folder it was given from could not be read.');
    await openPaths(['notes.md'], { fromOutside: true });
    expect(shown.mock.calls[0][0].text).toBe('Could not open 1 file: notes.md');
  });

  it("counts the files with the language's plural forms: one for 1 file, other for 3", async () => {
    inLanguage('en-XB', {
      'notice.couldNotOpenFiles': { one: 'one: {n} — {names}', other: 'other: {n} — {names}' },
    } as Translation);
    normalize.mockRejectedValue('No such file');

    await openPaths(['/x/a.md'], { fromOutside: true });
    await openPaths(['/x/a.md', '/x/b.md', '/x/c.md'], { fromOutside: true });

    expect(shown.mock.calls.map(([notice]) => notice.text)).toEqual(['one: 1 — a.md', 'other: 3 — a.md, b.md, c.md']);
  });

  it('reports ready again when asked, and opens the files kept meanwhile (Ruling 242)', async () => {
    listenForOpenFiles();
    await vi.waitFor(() => expect(frontendReady).toHaveBeenCalledOnce());
    vi.mocked(frontendReady).mockResolvedValueOnce(sent(['/kept.md']));

    readyForOpenFilesAgain();

    await vi.waitFor(() => expect(docs.size).toBe(1));
    expect(frontendReady).toHaveBeenCalledTimes(2);
    expect([...docs.values()][0].path).toBe('/kept.md');
  });
});

describe('listenForDrops (Ruling 232)', () => {
  function drop(payload: unknown) {
    fake.drop!({ payload });
  }

  it('opens dropped files, skips missing ones, and tries one it could not check', async () => {
    vi.mocked(classifyPaths).mockResolvedValue(['file', 'missing', 'unknown']);
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());

    drop({ type: 'drop', paths: ['/a.md', '/gone.md', '/notes.txt'], position: { x: 0, y: 0 } });

    await vi.waitFor(() => expect(docs.size).toBe(2));
    expect(classifyPaths).toHaveBeenCalledWith(['/a.md', '/gone.md', '/notes.txt']);
    expect([...docs.values()].map((d) => d.path)).toEqual(['/a.md', '/notes.txt']);
    expect(read).not.toHaveBeenCalledWith('/gone.md');
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('opens the file and the first folder of a drop here, and counts the other folder in the status bar', async () => {
    const shown = vi.fn();
    setOpenNoticeShower(shown);
    vi.mocked(classifyPaths).mockResolvedValue(['folder', 'file', 'folder']);
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());

    drop({ type: 'drop', paths: ['/notes', '/a.md', '/other'], position: { x: 0, y: 0 } });

    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect([...docs.values()].map((d) => d.path)).toEqual(['/a.md']);
    expect(read).not.toHaveBeenCalledWith('/notes');
    expect(openFolder).toHaveBeenCalledExactlyOnceWith('/notes', { fromOutside: true });
    expect(shown).toHaveBeenCalledExactlyOnceWith({
      text: 'Lintel opens one folder per window. 1 folder was not opened.',
      details: null,
    });
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('reports a dropped folder that fails in the status bar, not a dialog', async () => {
    const shown = vi.fn();
    setOpenNoticeShower(shown);
    vi.mocked(classifyPaths).mockResolvedValue(['folder']);
    vi.mocked(openFolder).mockRejectedValue({ code: 'folders.notAFolder', args: { name: 'notes' }, message: 'm' });
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());

    drop({ type: 'drop', paths: ['/notes'], position: { x: 0, y: 0 } });

    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect(shown).toHaveBeenCalledExactlyOnceWith({ text: 'Could not open /notes: notes is not a folder.', details: null });
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('reports every file of a drop that failed in one dialog', async () => {
    read.mockImplementation(async (path) => {
      if (path !== '/good.md') throw 'Lintel opens UTF-8 text files only.';
      return { text: 'ok', hash: 'h' };
    });
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());

    drop({ type: 'drop', paths: ['/one.dat', '/good.md', '/two.bin'], position: { x: 0, y: 0 } });

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expect(messageDialog).toHaveBeenCalledOnce();
    expect(messageDialog.mock.calls[0][0]).toContain('one.dat');
    expect(messageDialog.mock.calls[0][0]).toContain('two.bin');
    expect(docs.size).toBe(1);
  });

  it('opens only the first 100 files of a bigger drop, and says so (Ruling 242)', async () => {
    const paths = Array.from({ length: MAX_DROPPED_FILES + 5 }, (_, i) => `/f${i}.md`);
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());

    drop({ type: 'drop', paths, position: { x: 0, y: 0 } });

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expect(MAX_DROPPED_FILES).toBe(100);
    expect(docs.size).toBe(100);
    expect(read).not.toHaveBeenCalledWith('/f100.md');
    expect(messageDialog).toHaveBeenCalledWith('Lintel used the first 100 of the 105 files dropped.', {
      title: 'Lintel',
      kind: 'info',
    });
  });

  it('says how much of a bigger drop it used in the language in use', async () => {
    inPseudoLanguage();
    const paths = Array.from({ length: MAX_DROPPED_FILES + 5 }, (_, i) => `/f${i}.md`);
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());

    drop({ type: 'drop', paths, position: { x: 0, y: 0 } });

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    const text = String(messageDialog.mock.calls[0][0]);
    expect(text).toMatch(WRAPPED);
    expect(text).toContain('105');
  });

  it('does nothing while files are only dragged over the window', async () => {
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());

    drop({ type: 'enter', paths: ['/a.md'], position: { x: 0, y: 0 } });
    drop({ type: 'over', position: { x: 0, y: 0 } });
    drop({ type: 'leave' });
    drop({ type: 'drop', paths: [], position: { x: 0, y: 0 } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(classifyPaths).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
  });
});

describe('dropPointInPage (Rulings 44 a, 47, 68)', () => {
  const frame = { scale: 2, innerHeight: 1080, viewportHeight: 1048 };

  it('takes the webview height above the page viewport off macOS y only', () => {
    // The probe: a click at client 355,668 dropped at 355,700.
    expect(dropPointInPage({ x: 355, y: 700 }, 'macos', frame)).toEqual({ x: 355, y: 668 });
  });

  it('takes the measured title bar off at scale 1, whatever its height', () => {
    expect(dropPointInPage({ x: 40, y: 700 }, 'macos', { scale: 1, innerHeight: 900, viewportHeight: 872 })).toEqual({
      x: 40,
      y: 672,
    });
  });

  it('takes nothing off on macOS in full screen, where there is no title bar', () => {
    expect(dropPointInPage({ x: 355, y: 700 }, 'macos', { ...frame, viewportHeight: 1080 })).toEqual({ x: 355, y: 700 });
  });

  it('divides Windows physical pixels by the scale factor', () => {
    expect(dropPointInPage({ x: 710, y: 1336 }, 'windows', frame)).toEqual({ x: 355, y: 668 });
  });

  it('leaves Linux logical pixels as they are', () => {
    expect(dropPointInPage({ x: 355, y: 668 }, 'linux', frame)).toEqual({ x: 355, y: 668 });
  });
});

describe('image drops (spec item 3; Ruling 44)', () => {
  const UTF8 = 'Lintel opens UTF-8 text files only.';
  const open: EditorView[] = [];
  const forgets: (() => void)[] = [];
  let under: Element | null = null;
  const elementFromPoint = vi.fn((_x: number, _y: number) => under);

  beforeEach(() => {
    under = null;
    elementFromPoint.mockClear();
    document.elementFromPoint = elementFromPoint;
  });

  afterEach(() => {
    setEditorsLocked(false);
    setActiveDocSource(null);
    for (const forget of forgets.splice(0)) forget();
    for (const view of open.splice(0)) closeFollower(view);
    document.body.replaceChildren();
    delete (document as unknown as Record<string, unknown>).elementFromPoint;
  });

  // A pane as DocPane draws it: toolbar, then the editor and preview sides.
  function pane(panelId: string, doc: DocState) {
    const root = document.createElement('div');
    root.dataset.docPane = panelId;
    root.innerHTML = '<div class="toolbar"></div><div class="editor-host"></div><div class="preview-host"><p>x</p></div>';
    document.body.append(root);
    const view = followDoc(doc, root.querySelector<HTMLElement>('.editor-host')!, editorExtensions());
    open.push(view);
    forgets.push(registerView(panelId, doc.id, view));
    return {
      view,
      editor: view.contentDOM,
      preview: root.querySelector('.preview-host p')!,
      toolbar: root.querySelector('.toolbar')!,
    };
  }

  function twoDocs() {
    const a = createDoc({ path: '/private/tmp/n/a.md', raw: 'A1\nA2', hash: '', mode: 'split' });
    const b = createDoc({ path: '/private/tmp/n/b.md', raw: 'B1\nB2', hash: '', mode: 'split' });
    return { a, b, paneA: pane(a.id, a), paneB: pane(`${b.id}~2`, b) };
  }

  async function dropFiles(paths: string[], position = { x: 355, y: 700 }) {
    listenForDrops();
    await vi.waitFor(() => expect(fake.drop).not.toBeNull());
    fake.drop!({ payload: { type: 'drop', paths, position } });
  }

  it("inserts at the drop point in the editor of the pane under it, not the active one", async () => {
    const { a, b, paneB } = twoDocs();
    const posAtCoords = vi.spyOn(paneB.view, 'posAtCoords').mockReturnValue(2);
    // Dragged from /tmp, which normalises to the doc's /private/tmp (Ruling 44 c).
    normalize.mockImplementation(async (path) => path.replace(/^\/tmp\//, '/private/tmp/'));
    under = paneB.editor;

    await dropFiles(['/tmp/n/images/photo.png']);

    await vi.waitFor(() => expect(b.text).toBe('B1\n![photo](images/photo.png)\nB2'));
    expect(elementFromPoint).toHaveBeenCalledWith(355, 668);
    expect(posAtCoords).toHaveBeenCalledWith({ x: 355, y: 668 }, false);
    expect(a.text).toBe('A1\nA2');
    expect(isDirty(b)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('inserts every image in drop order as one undoable edit, opens text files and reports the rest', async () => {
    const { b, paneB } = twoDocs();
    vi.spyOn(paneB.view, 'posAtCoords').mockReturnValue(2);
    read.mockImplementation(async (path) => {
      if (path === '/x/data.bin') throw UTF8;
      return { text: 'text', hash: 'h' };
    });
    under = paneB.editor;

    await dropFiles(['/private/tmp/n/one.png', '/x/notes.md', '/private/tmp/n/logo.SVG', '/x/data.bin']);

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expect(b.text).toBe('B1\n![one](one.png)\n![logo](logo.SVG)\nB2');
    expect([...docs.values()].map((d) => d.path)).toContain('/x/notes.md');
    expect(read).not.toHaveBeenCalledWith('/private/tmp/n/one.png');
    expect(read).not.toHaveBeenCalledWith('/private/tmp/n/logo.SVG');
    expect(messageDialog).toHaveBeenCalledWith(`Could not open /x/data.bin: ${UTF8}`, { title: 'Lintel', kind: 'error' });

    runHistoryCommand(paneB.view, undo);
    expect(b.text).toBe('B1\nB2');
  });

  it.each([
    ['the preview side', 'preview'],
    ['the pane toolbar', 'toolbar'],
  ] as const)("inserts at that view's cursor on %s", async (_, where) => {
    const { a, b, paneB } = twoDocs();
    paneB.view.dispatch({ selection: { anchor: 5 } });
    const posAtCoords = vi.spyOn(paneB.view, 'posAtCoords');
    under = paneB[where];

    await dropFiles(['/private/tmp/n/p.png']);

    await vi.waitFor(() => expect(b.text).toBe('B1\nB2\n![p](p.png)'));
    expect(posAtCoords).not.toHaveBeenCalled();
    expect(a.text).toBe('A1\nA2');
  });

  it('gives an untitled document an absolute path', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'read' });
    under = pane(doc.id, doc).preview;

    await dropFiles(['/Users/me/my photo.png']);

    await vi.waitFor(() => expect(doc.text).toBe('![my photo](/Users/me/my%20photo.png)'));
  });

  it("inserts at the active view's cursor when dropped outside every pane", async () => {
    const { a, b, paneB } = twoDocs();
    paneB.view.dispatch({ selection: { anchor: 2 } });
    setActiveDocSource({ activePanelId: () => `${b.id}~2` });
    under = document.body;

    await dropFiles(['/private/tmp/n/p.png']);

    await vi.waitFor(() => expect(b.text).toBe('B1\n![p](p.png)\nB2'));
    expect(a.text).toBe('A1\nA2');
    expect(messageDialog).not.toHaveBeenCalled();
  });

  function expectRefused() {
    expect(messageDialog).toHaveBeenCalledWith(
      `Could not open /private/tmp/n/p.png: ${UTF8}\n\nCould not open /private/tmp/n/logo.svg: ${UTF8}`,
      { title: 'Lintel', kind: 'error' },
    );
    expect(read).not.toHaveBeenCalled();
  }

  it('inserts nothing on an empty window, opens no image, and says why', async () => {
    setActiveDocSource({ activePanelId: () => null });
    under = document.body;

    await dropFiles(['/private/tmp/n/p.png', '/private/tmp/n/logo.svg']);

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expectRefused();
    expect(docs.size).toBe(0);
  });

  it('says why it took no image in the language in use', async () => {
    inPseudoLanguage();
    setActiveDocSource({ activePanelId: () => null });
    under = document.body;

    await dropFiles(['/private/tmp/n/p.png']);

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    const text = String(messageDialog.mock.calls[0][0]);
    expect(text).toMatch(WRAPPED);
    expect(text).toContain('/private/tmp/n/p.png');
    // The reason is its own catalog entry, wrapped too.
    expect(text).toContain('⟦Lintel opens UTF-8 text files only.~');
  });

  it.each([
    ['on its editor', 'editor'],
    ['outside every pane', 'outside'],
  ] as const)('inserts nothing while an update installs, dropped %s, and says why', async (_, where) => {
    const { a, b, paneB } = twoDocs();
    setActiveDocSource({ activePanelId: () => `${b.id}~2` });
    setEditorsLocked(true);
    under = where === 'editor' ? paneB.editor : document.body;

    await dropFiles(['/private/tmp/n/p.png', '/private/tmp/n/logo.svg']);

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expectRefused();
    expect([a.text, b.text]).toEqual(['A1\nA2', 'B1\nB2']);
    expect(docs.size).toBe(2);
  });

  it('uses an image path that fails to normalise as it is, and still opens the text files', async () => {
    const { b, paneB } = twoDocs();
    vi.spyOn(paneB.view, 'posAtCoords').mockReturnValue(2);
    normalize.mockImplementation(async (path) => {
      if (path.endsWith('bad.png')) throw 'gone';
      return path;
    });
    under = paneB.editor;

    await dropFiles(['/private/tmp/n/bad.png', '/x/notes.md']);

    await vi.waitFor(() => expect([...docs.values()].map((d) => d.path)).toContain('/x/notes.md'));
    expect(b.text).toBe('B1\n![bad](bad.png)\nB2');
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('counts images toward the 100-file cap (Ruling 242)', async () => {
    const { b, paneB } = twoDocs();
    vi.spyOn(paneB.view, 'posAtCoords').mockReturnValue(2);
    under = paneB.editor;
    const texts = Array.from({ length: 90 }, (_, i) => `/x/f${i}.md`);
    const images = Array.from({ length: 60 }, (_, i) => `/private/tmp/n/i${i}.png`);

    await dropFiles([...texts, ...images]);

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expect(messageDialog).toHaveBeenCalledWith('Lintel used the first 100 of the 150 files dropped.', {
      title: 'Lintel',
      kind: 'info',
    });
    expect(b.text.split('\n').filter((line) => line.startsWith('![i'))).toHaveLength(10);
    expect(b.text).toContain('![i9](i9.png)');
    expect(b.text).not.toContain('![i10]');
    expect(docs.size).toBe(2 + 90);
  });

  it('measures a title bar that is not 32 points high, at scale 1', async () => {
    const { paneB } = twoDocs();
    fake.frame = { scale: 1, outer: 900, inner: 900, viewport: 872 };
    under = paneB.editor;
    await dropFiles(['/private/tmp/n/p.png']);
    await vi.waitFor(() => expect(elementFromPoint).toHaveBeenCalledWith(355, 672));
  });

  it('measures the title bar from the window, so a full-screen drop is not moved', async () => {
    const { paneB } = twoDocs();
    fake.frame = { scale: 2, outer: 1080, inner: 1080, viewport: 1080 };
    under = paneB.editor;
    await dropFiles(['/private/tmp/n/p.png']);
    await vi.waitFor(() => expect(elementFromPoint).toHaveBeenCalledWith(355, 700));
  });

  it('maps by the platform: Windows divides by the scale factor', async () => {
    vi.mocked(currentPlatform).mockReturnValue('windows');
    await dropFiles(['/private/tmp/n/p.png'], { x: 710, y: 1336 });
    await vi.waitFor(() => expect(elementFromPoint).toHaveBeenCalledWith(355, 668));
  });

  it('still opens text files when the drop point cannot be found', async () => {
    elementFromPoint.mockImplementationOnce(() => {
      throw new Error('no layout');
    });
    await dropFiles(['/private/tmp/n/p.png', '/x/notes.md']);
    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expect([...docs.values()].map((d) => d.path)).toEqual(['/x/notes.md']);
    expect(messageDialog.mock.calls[0][0]).toBe(`Could not open /private/tmp/n/p.png: ${UTF8}`);
  });
});

describe('newUntitled', () => {
  it('makes Untitled-1 first, in split mode, and opens it', () => {
    newUntitled();

    const [doc] = docs.values();
    expect(doc.title).toBe('Untitled-1');
    expect(doc.path).toBeNull();
    expect(doc.mode).toBe('split');
    expect(untitledCounter.n).toBe(1);
    expect(workspace.openDoc).toHaveBeenCalledWith(doc);
  });

  it('numbers the next one Untitled-2', () => {
    newUntitled();
    newUntitled();

    expect([...docs.values()].map((d) => d.title)).toEqual(['Untitled-1', 'Untitled-2']);
  });

  it('uses the mode Settings names', () => {
    settings.defaultMode = 'edit';

    newUntitled();

    expect([...docs.values()][0].mode).toBe('edit');
    expect(recordRecent).not.toHaveBeenCalled();
  });
});
