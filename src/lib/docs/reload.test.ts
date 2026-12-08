import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listen } from '@tauri-apps/api/event';
import { message } from '@tauri-apps/plugin-dialog';
import { undo, undoDepth } from '@codemirror/commands';
import type { ChangeSet } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { FILE_CHANGED, FILE_REMOVED, pathsExist, readTextFile, WATCH_FAILED, writeTextFile } from '../ipc';
import { closeFollower, followDoc, mainStateFor } from '../editor/docState';
import { editorExtensions, runHistoryCommand } from '../editor/setup';
import { registerView, setActiveDocSource, setEditorsLocked, viewPanelId } from '../editor/views';
import {
  followWorkspace,
  handleFileChanged,
  handleFileRemoved,
  keepMine,
  listenForFileEvents,
  loadDisk,
  markSeen,
  reportLiveReloadOff,
  setReloadNoticeShower,
} from './reload';
import { createDoc, docs, isDirty, saveDoc, type DocState } from './store.svelte';
import { handleConfigFileEvent } from '../lint/config';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { en } from '../i18n/en';
import { pseudoLocalize } from '../i18n/pseudo';

vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  normalizePath: vi.fn(async (path: string) => path),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  pathsExist: vi.fn(async (paths: string[]) => paths.map(() => false)),
  claimPath: vi.fn(async () => null),
  releasePath: vi.fn(async () => {}),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), save: vi.fn() }));
vi.mock('../os/recent', () => ({ recordRecent: vi.fn() }));
vi.mock('../lint/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lint/config')>()),
  handleConfigFileEvent: vi.fn(),
}));

const read = vi.mocked(readTextFile);
const write = vi.mocked(writeTextFile);
const notices: string[] = [];
let active: string | null = null;
const views: EditorView[] = [];
const forgets: (() => void)[] = [];

beforeEach(() => {
  docs.clear();
  read.mockReset();
  write.mockReset();
  vi.mocked(message).mockReset();
  vi.mocked(pathsExist).mockClear();
  notices.length = 0;
  setReloadNoticeShower((text) => notices.push(text));
  active = null;
  setActiveDocSource({ activePanelId: () => active });
});

afterEach(() => {
  for (const forget of forgets.splice(0)) forget();
  for (const view of views.splice(0)) closeFollower(view);
  setActiveDocSource(null);
});

function openDoc(raw: string, path = '/notes/plan.md'): DocState {
  return createDoc({ path, raw, hash: 'h-old', mode: 'edit' });
}

// The editor as DocPane mounts it: a view of the document state. `changes` records each edit.
function editorFor(doc: DocState, changes: ChangeSet[] = [], panelId = doc.id): EditorView {
  const view = followDoc(doc, document.body, [
    editorExtensions(),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) changes.push(update.changes);
    }),
  ]);
  forgets.push(registerView(panelId, doc.id, view));
  views.push(view);
  return view;
}

function cursorLine(view: EditorView): number {
  return view.state.doc.lineAt(view.state.selection.main.head).number;
}

function diskHas(text: string, hash: string) {
  read.mockResolvedValueOnce({ text, hash });
}

async function conflictOver(doc: DocState, disk: string, hash: string) {
  diskHas(disk, hash);
  await handleFileChanged({ path: doc.path!, hash });
}

describe('handleFileChanged', () => {
  it('reloads a clean active doc in its editor, keeping the cursor line', async () => {
    const doc = openDoc('# Plan\n\none\ntwo\n');
    const view = editorFor(doc);
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 2 } });
    active = doc.id;
    diskHas('# New plan\n\none\ntwo\nthree\n', 'h-new');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });

    expect(view.state.doc.toString()).toBe('# New plan\n\none\ntwo\nthree\n');
    expect(cursorLine(view)).toBe(3);
    expect(doc.text).toBe('# New plan\n\none\ntwo\nthree\n');
    expect(doc.savedText).toBe(doc.text);
    expect(doc.diskHash).toBe('h-new');
    expect(doc.external).toBe('none');
    expect(notices).toEqual(['plan.md reloaded from disk']);
  });

  it('still reloads an editor locked for an update, as the file is not an edit (Ruling 353)', async () => {
    const doc = openDoc('# Plan\n');
    const view = editorFor(doc);
    active = doc.id;
    setEditorsLocked(true);
    try {
      diskHas('# New plan\n', 'h-new');
      await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });
      expect(view.state.doc.toString()).toBe('# New plan\n');
      expect(doc.text).toBe('# New plan\n');
    } finally {
      setEditorsLocked(false);
    }
  });

  it('replaces only what changed, so an appended line leaves the rest and the cursor alone', async () => {
    const doc = openDoc('one\ntwo\n');
    const changes: ChangeSet[] = [];
    const view = editorFor(doc, changes);
    view.dispatch({ selection: { anchor: 5 } });
    diskHas('one\ntwo\nmore\n', 'h-new');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });

    const touched: [number, number, string][] = [];
    changes[0].iterChanges((from, to, _f, _t, inserted) => touched.push([from, to, inserted.toString()]));
    expect(touched).toEqual([[8, 8, 'more\n']]);
    expect(view.state.selection.main.head).toBe(5);
  });

  it('reloads a clean inactive doc and marks it updated', async () => {
    const doc = openDoc('old\n');
    active = 'another-doc';
    diskHas('new\r\n', 'h-new');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });

    expect(doc.text).toBe('new\n');
    expect(doc.savedText).toBe('new\n');
    expect(doc.lineEnding).toBe('\r\n');
    expect(doc.diskHash).toBe('h-new');
    expect(doc.external).toBe('updated');
    expect(notices).toEqual(['plan.md reloaded from disk']);
  });

  it('does not mark a doc updated while another group shows it (Ruling 265)', async () => {
    const doc = openDoc('old\n');
    active = 'another-doc';
    const stop = followWorkspace({ onActiveChange: () => () => {}, isVisible: (id) => id === doc.id });
    diskHas('new\n', 'h-new');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });
    stop();

    expect(doc.text).toBe('new\n');
    expect(doc.external).toBe('none');
  });

  it('holds the disk version of a dirty doc as a conflict and changes nothing else', async () => {
    const doc = openDoc('old\n');
    const view = editorFor(doc);
    view.dispatch({ changes: { from: 3, insert: ' mine' } });

    await conflictOver(doc, 'theirs\r\n', 'h-theirs');

    expect(doc.external).toBe('conflict');
    expect(doc.diskText).toBe('theirs\n');
    expect(doc.diskHash).toBe('h-theirs');
    expect(doc.text).toBe('old mine\n');
    expect(doc.savedText).toBe('old\n');
    expect(view.state.doc.toString()).toBe('old mine\n');
    expect(notices).toEqual([]);
  });

  it('reads nothing when the hash is the one the doc has, or the path is not open here', async () => {
    openDoc('old\n');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-old' });
    await handleFileChanged({ path: '/notes/other.md', hash: 'h-new' });

    expect(read).not.toHaveBeenCalled();
  });

  it('drops a read that a save finished during, then finds the file is the saved one (Ruling 263)', async () => {
    const doc = openDoc('old\n');
    const view = editorFor(doc);
    write.mockResolvedValueOnce('h-mine');
    read.mockImplementationOnce(async () => {
      view.dispatch({ changes: { from: 3, insert: ' mine' } });
      await saveDoc(doc.id);
      return { text: 'theirs\n', hash: 'h-theirs' };
    });
    diskHas('old mine\n', 'h-mine');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-theirs' });

    expect(view.state.doc.toString()).toBe('old mine\n');
    expect(doc.savedText).toBe('old mine\n');
    expect(doc.diskHash).toBe('h-mine');
    expect(doc.external).toBe('none');
  });

  it('keeps "Deleted on disk" when the file is removed during the read (Ruling 278)', async () => {
    const doc = openDoc('old\n');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    read.mockImplementationOnce(async () => {
      await handleFileRemoved({ path: '/notes/plan.md' });
      return { text: 'new\n', hash: 'h-new' };
    });
    read.mockRejectedValueOnce('Could not read /notes/plan.md: gone');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });

    expect(doc.external).toBe('deleted');
    expect(doc.text).toBe('old\n');
    expect(doc.diskHash).toBe('h-old');
    quiet.mockRestore();
  });

  it('looks again when the doc was edited during the read, and holds a conflict', async () => {
    const doc = openDoc('old\n');
    read.mockImplementationOnce(async () => {
      doc.text = 'typed meanwhile\n';
      return { text: 'theirs\n', hash: 'h-theirs' };
    });
    diskHas('theirs\n', 'h-theirs');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-theirs' });

    expect(doc.external).toBe('conflict');
    expect(doc.diskText).toBe('theirs\n');
    expect(doc.text).toBe('typed meanwhile\n');
  });

  it('logs and ignores a file that can no longer be read', async () => {
    const doc = openDoc('old\n');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    read.mockRejectedValueOnce('Lintel opens UTF-8 text files only.');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });

    expect(doc.text).toBe('old\n');
    expect(doc.external).toBe('none');
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('makes the reload one undo step that brings the old text back as unsaved (Ruling 258)', async () => {
    const doc = openDoc('old\n');
    const view = editorFor(doc);
    // An edit saved just now, which a reload must not join in one undo step.
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    doc.savedText = doc.text;
    active = doc.id;
    diskHas('new\n', 'h-new');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });
    runHistoryCommand(view, undo);

    expect(doc.text).toBe('xold\n');
    expect(isDirty(doc)).toBe(true);
  });
});

describe('a doc with two views (M4.2)', () => {
  it('changes the doc once, shows it in both views with each cursor on its line, as one undo step', async () => {
    const doc = openDoc('a\nb\nc\nd\n');
    const [firstChanges, secondChanges]: ChangeSet[][] = [[], []];
    const first = editorFor(doc, firstChanges);
    const second = editorFor(doc, secondChanges, viewPanelId(doc.id, 2));
    first.dispatch({ selection: { anchor: first.state.doc.line(2).from + 1 } });
    second.dispatch({ selection: { anchor: second.state.doc.line(4).from } });
    active = doc.id;
    diskHas('A\nb\nc\nd\ne\n', 'h-new');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });

    expect([first.state.doc.toString(), second.state.doc.toString(), doc.text]).toEqual([
      'A\nb\nc\nd\ne\n',
      'A\nb\nc\nd\ne\n',
      'A\nb\nc\nd\ne\n',
    ]);
    expect([firstChanges.length, secondChanges.length]).toEqual([1, 1]);
    expect([cursorLine(first), cursorLine(second)]).toEqual([2, 4]);
    expect(undoDepth(mainStateFor(doc.id))).toBe(1);
    runHistoryCommand(first, undo);
    expect([first.state.doc.toString(), second.state.doc.toString()]).toEqual(['a\nb\nc\nd\n', 'a\nb\nc\nd\n']);
  });

  it('loads the disk version into both views of a locked doc', async () => {
    const doc = openDoc('old\n');
    const first = editorFor(doc);
    const second = editorFor(doc, [], viewPanelId(doc.id, 2));
    first.dispatch({ changes: { from: 3, insert: ' mine' } });
    await conflictOver(doc, 'theirs\n', 'h-theirs');
    diskHas('newest\n', 'h-newest');
    setEditorsLocked(true);

    await loadDisk(doc.id);
    setEditorsLocked(false);

    expect([first.state.doc.toString(), second.state.doc.toString(), doc.text]).toEqual([
      'newest\n',
      'newest\n',
      'newest\n',
    ]);
  });
});

describe('keepMine', () => {
  it('drops the disk version, and the next save writes my text over it', async () => {
    const doc = openDoc('old\n');
    doc.text = 'mine\n';
    await conflictOver(doc, 'theirs\n', 'h-theirs');

    keepMine(doc.id);

    expect(doc.diskText).toBeNull();
    expect(doc.external).toBe('none');
    expect(doc.diskHash).toBe('h-theirs');
    // Unsaved now means "differs from the file on disk".
    expect(doc.savedText).toBe('theirs\n');
    doc.text = 'theirs\n';
    expect(isDirty(doc)).toBe(false);
  });
});

describe('loadDisk', () => {
  it('loads the file as it is now, with its line ending, into the editor (Ruling 263)', async () => {
    const doc = openDoc('old\n');
    const view = editorFor(doc);
    view.dispatch({ changes: { from: 3, insert: ' mine' } });
    await conflictOver(doc, 'theirs\n', 'h-theirs');
    diskHas('newest\r\n', 'h-newest');

    await loadDisk(doc.id);

    expect(view.state.doc.toString()).toBe('newest\n');
    expect(doc.text).toBe('newest\n');
    expect(doc.savedText).toBe('newest\n');
    expect(doc.lineEnding).toBe('\r\n');
    expect(doc.diskHash).toBe('h-newest');
    expect(doc.diskText).toBeNull();
    expect(doc.external).toBe('none');
    runHistoryCommand(view, undo);
    expect(doc.text).toBe('old mine\n');
  });

  it('shows why the file could not be read and keeps the banner', async () => {
    const doc = openDoc('old\n');
    doc.text = 'mine\n';
    await conflictOver(doc, 'theirs\n', 'h-theirs');
    // As read_text_file rejects; the catalog's text is shown, not `message`.
    read.mockRejectedValueOnce({
      code: 'files.notRead',
      args: { path: '/notes/plan.md', reason: 'gone' },
      message: 'Rust English',
    });

    await loadDisk(doc.id);

    expect(message).toHaveBeenCalledWith(
      'Could not read /notes/plan.md: gone',
      expect.objectContaining({ kind: 'error' }),
    );
    expect(doc.external).toBe('conflict');
    expect(doc.diskText).toBe('theirs\n');
    expect(doc.text).toBe('mine\n');
  });
});

describe('a doc deleted on disk whose file comes back (Ruling 358)', () => {
  it('takes the new bytes when it has no edits, as a clean doc does, not a conflict', async () => {
    const doc = openDoc('old\n');
    doc.external = 'deleted';
    read.mockResolvedValueOnce({ text: 'back\n', hash: 'h-back' });

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-back' });

    expect(doc.external).not.toBe('conflict');
    expect(doc.text).toBe('back\n');
    expect(doc.diskHash).toBe('h-back');
    expect(doc.diskText).toBeNull();
  });
});

describe('handleFileRemoved', () => {
  it('marks the doc deleted, and a save of the clean doc writes it once and clears the mark', async () => {
    const doc = openDoc('kept\n');
    write.mockResolvedValueOnce('h-kept');

    await handleFileRemoved({ path: '/notes/plan.md' });
    expect(doc.external).toBe('deleted');

    expect(await saveDoc(doc.id)).toBe(true);
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('/notes/plan.md', 'kept\n', 'h-old');
    expect(doc.external).toBe('none');
  });

  it('does nothing when the file is there after all, as after a save that raced it (Ruling 263)', async () => {
    const doc = openDoc('kept\n');
    vi.mocked(pathsExist).mockResolvedValueOnce([true]);

    await handleFileRemoved({ path: '/notes/plan.md' });

    expect(pathsExist).toHaveBeenCalledWith(['/notes/plan.md']);
    expect(doc.external).toBe('none');
  });

  it('drops the disk version a conflict held', async () => {
    const doc = openDoc('old\n');
    doc.text = 'mine\n';
    await conflictOver(doc, 'theirs\n', 'h-theirs');

    await handleFileRemoved({ path: '/notes/plan.md' });

    expect(doc.external).toBe('deleted');
    expect(doc.diskText).toBeNull();
  });

  it('clears the mark when the file comes back as it was', async () => {
    const doc = openDoc('kept\n');
    await handleFileRemoved({ path: '/notes/plan.md' });
    diskHas('kept\n', 'h-old');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-old' });

    expect(doc.external).toBe('none');
    expect(notices).toEqual([]);
  });
});

describe('markSeen', () => {
  it("clears 'updated' and leaves the other marks", () => {
    const updated = openDoc('a', '/notes/a.md');
    const deleted = openDoc('b', '/notes/b.md');
    updated.external = 'updated';
    deleted.external = 'deleted';

    markSeen(updated.id);
    markSeen(deleted.id);
    markSeen(null);

    expect(updated.external).toBe('none');
    expect(deleted.external).toBe('deleted');
  });
});

// As watch.rs sends it on WATCH_FAILED.
const folderNotWatched = {
  code: 'watch.folderNotWatched',
  args: { folder: '/notes', reason: 'too many files' },
  message: 'Could not watch /notes: too many files',
};

describe('live reload switched off (Ruling 265)', () => {
  it('says so once per window, with the first reason', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});

    reportLiveReloadOff('Could not watch /notes: too many open files');
    reportLiveReloadOff(new Error('again'));

    expect(notices).toEqual(['Live reload is off: Could not watch /notes: too many open files']);
    quiet.mockRestore();
  });

  it('says so when Rust could not watch a folder (Ruling 358)', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(listen).mockClear();
    await listenForFileEvents('w-1').ready;
    const failed = vi.mocked(listen).mock.calls.find(([event]) => event === WATCH_FAILED)?.[1];

    (failed as (e: unknown) => void)({ payload: folderNotWatched });

    expect(notices).toEqual(['Live reload is off: Could not watch /notes: too many files']);
    quiet.mockRestore();
  });

  // Only watch.* entries are whole "Live reload is off" sentences (Ruling 73).
  it('puts any other UiError after "Live reload is off:"', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});

    reportLiveReloadOff({ code: 'files.notRead', args: { path: '/notes', reason: 'gone' }, message: 'm' });

    expect(notices).toEqual(['Live reload is off: Could not read /notes: gone']);
    quiet.mockRestore();
  });

  it("says Rust's own message for a cause the catalog lacks", () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});

    reportLiveReloadOff({ code: 'watch.fromTheFuture', args: {}, message: 'the watcher is asleep' });

    expect(notices).toEqual(['Live reload is off: the watcher is asleep']);
    quiet.mockRestore();
  });

  it('says so when this window cannot listen for file events', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(listen).mockRejectedValueOnce(new Error('no event plugin'));

    await listenForFileEvents('w-1').ready;

    expect(notices).toEqual(['Live reload is off: no event plugin']);
    quiet.mockRestore();
  });
});

describe('listenForFileEvents', () => {
  it("listens for this window's changes and removals only", async () => {
    const doc = openDoc('kept\n');
    vi.mocked(listen).mockClear();
    const { ready } = listenForFileEvents('w-1');
    await ready;

    const calls = vi.mocked(listen).mock.calls;
    expect(calls.map(([event, , options]) => [event, options])).toEqual([
      [FILE_CHANGED, { target: { kind: 'WebviewWindow', label: 'w-1' } }],
      [FILE_REMOVED, { target: { kind: 'WebviewWindow', label: 'w-1' } }],
      [WATCH_FAILED, { target: { kind: 'WebviewWindow', label: 'w-1' } }],
    ]);
    const removed = calls[1][1] as (e: { payload: { path: string } }) => void;
    removed({ payload: { path: '/notes/plan.md' } });
    await vi.waitFor(() => expect(doc.external).toBe('deleted'));
  });

  it('passes each change and removal on to the lint config too (Ruling 284)', async () => {
    vi.mocked(listen).mockClear();
    await listenForFileEvents('main').ready;
    const [changed, removed] = vi.mocked(listen).mock.calls.map(([, handler]) => handler as (e: unknown) => void);

    changed({ payload: { path: '/repo/.markdownlint.json', hash: 'h' } });
    removed({ payload: { path: '/repo/.markdownlint.yaml' } });

    expect(vi.mocked(handleConfigFileEvent).mock.calls).toEqual([
      ['/repo/.markdownlint.json'],
      ['/repo/.markdownlint.yaml'],
    ]);
  });
});

describe('reload notices in en-XA', () => {
  const WRAPPED = /^⟦[^]*⟧$/u;
  beforeEach(() => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
  });
  afterEach(() => setUiLanguage('en'));

  it('says a doc reloaded, and that live reload is off, in the language in use', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const doc = openDoc('# Plan\n');
    editorFor(doc);
    active = doc.id;
    diskHas('# New\n', 'h-new');

    await handleFileChanged({ path: '/notes/plan.md', hash: 'h-new' });
    reportLiveReloadOff('too many open files');

    expect(notices.filter((text) => !WRAPPED.test(text))).toEqual([]);
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain('plan.md');
    expect(notices[1]).toContain('too many open files');
    quiet.mockRestore();
  });

  // Ruling 73: one whole sentence per cause, with the folder in it.
  it("says why Rust could not watch a folder, as one sentence", () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});

    reportLiveReloadOff(folderNotWatched);

    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^⟦Live reload is off: Could not watch \/notes: too many files~+⟧$/);
    quiet.mockRestore();
  });
});
