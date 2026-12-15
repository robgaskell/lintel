import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  claimPath,
  normalizePath,
  readTextFile,
  releasePath,
  unwatchPath,
  watchPath,
  writeTextFile,
} from '../ipc';
import { message, save } from '@tauri-apps/plugin-dialog';
import { recordRecent } from '../os/recent';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { en } from '../i18n/en';
import { pseudoLocalize } from '../i18n/pseudo';
import {
  adoptDoc,
  CHANGED_ON_DISK,
  closeDocWithPrompt,
  confirmCloseAll,
  createDoc,
  docs,
  findByPath,
  followPath,
  isDirty,
  MOVED_WHILE_SAVING,
  onDocMoved,
  opening,
  removeDoc,
  restoreDoc,
  saveDoc,
  saveSettled,
  setTabShower,
  saveDocAs,
  setDocHooks,
  setWatchFailureReporter,
  untitledCounter,
  type DocState,
} from './store.svelte';

vi.mock('../ipc', () => ({
  normalizePath: vi.fn(async (path: string) => path),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  claimPath: vi.fn(async () => null),
  frontendReady: vi.fn(async () => []),
  releasePath: vi.fn(async () => {}),
  transferPath: vi.fn(async () => 1),
  completeHandoff: vi.fn(async () => true),
  cancelHandoff: vi.fn(async () => true),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  message: vi.fn(),
  save: vi.fn(),
}));
vi.mock('../os/recent', () => ({ recordRecent: vi.fn() }));

const write = vi.mocked(writeTextFile);
const normalize = vi.mocked(normalizePath);
const saveDialog = vi.mocked(save);
const messageDialog = vi.mocked(message);
// As write_text_file rejects when the file changed since Lintel read it (Ruling 70).
const changedOnDisk = {
  code: 'files.changedOnDisk',
  args: {},
  message: 'The file changed on disk since Lintel last read it.',
};

beforeEach(() => {
  docs.clear();
  untitledCounter.n = 0;
  write.mockReset();
  normalize.mockReset();
  normalize.mockImplementation(async (path) => path);
  saveDialog.mockReset();
  messageDialog.mockReset();
  vi.mocked(recordRecent).mockReset();
  vi.mocked(claimPath).mockReset();
  vi.mocked(claimPath).mockResolvedValue(null);
  vi.mocked(releasePath).mockReset();
  vi.mocked(releasePath).mockResolvedValue();
  vi.mocked(watchPath).mockClear();
  vi.mocked(unwatchPath).mockClear();
});

describe('doc hooks (Ruling 284)', () => {
  it('hear each arrival, departure and save, with the path before a Save As', async () => {
    const heard: string[] = [];
    setDocHooks({
      placed: (doc) => heard.push(`placed ${doc.path}`),
      removed: (id) => heard.push(`removed ${id === docs.get(id)?.id ? 'still open' : 'gone'}`),
      saved: (doc, oldPath) => heard.push(`saved ${oldPath} as ${doc.path}`),
    });
    try {
      vi.mocked(readTextFile).mockResolvedValue({ text: 'x', hash: 'h' });
      write.mockResolvedValue('h2');
      saveDialog.mockResolvedValue('/notes/b.md');

      const a = createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h0', mode: 'edit' });
      await restoreDoc({ id: 'r', path: '/notes/r.md', mode: 'edit', pinned: false });
      a.text = 'changed';
      await saveDoc(a.id);
      await saveDocAs(a.id);
      const moved = { ...a };
      removeDoc(a.id, { keepClaim: true });
      adoptDoc(moved);

      expect(heard).toEqual([
        'placed /notes/a.md',
        'placed /notes/r.md',
        'saved /notes/a.md as /notes/a.md',
        'saved /notes/a.md as /notes/b.md',
        'removed gone',
        'placed /notes/b.md',
      ]);
    } finally {
      setDocHooks(null);
    }
  });
});

describe('followPath (sidebar spec item 10)', () => {
  it('moves the doc, keeps its edits, and tells the lint hooks, then the move listeners', () => {
    const heard: string[] = [];
    setDocHooks({
      placed: () => {},
      removed: () => {},
      saved: (doc, oldPath) => heard.push(`saved ${oldPath} as ${doc.path}`),
    });
    const stop = onDocMoved((doc) => heard.push(`moved ${doc.path} ${doc.title}`));
    try {
      const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
      doc.text = 'edited\n';

      followPath(doc, '/notes/a.md', '/drafts/b.md');

      expect(heard).toEqual(['saved /notes/a.md as /drafts/b.md', 'moved /drafts/b.md b.md']);
      expect(doc.name).toEqual({ kind: 'file', file: 'b.md' });
      expect([doc.text, doc.savedText, doc.diskHash]).toEqual(['edited\n', 'a\n', 'h0']);
      expect(findByPath('/drafts/b.md')).toBe(doc);
    } finally {
      stop();
      setDocHooks(null);
    }
  });

  it('stops telling a listener once it is stopped', () => {
    const [stopped, still] = [vi.fn(), vi.fn()];
    onDocMoved(stopped)();
    const stop = onDocMoved(still);
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });

    followPath(doc, '/notes/a.md', '/notes/b.md');
    stop();

    expect(stopped).not.toHaveBeenCalled();
    expect(still).toHaveBeenCalledExactlyOnceWith(doc);
  });

  it('is the way Save As moves the doc, before it claims or watches the new path', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    saveDialog.mockResolvedValue('/notes/b.md');
    write.mockResolvedValue('h1');
    const order: string[] = [];
    vi.mocked(watchPath).mockImplementationOnce(async (path) => void order.push(`watch ${path}`));
    const stop = onDocMoved((moved) => order.push(`moved ${moved.path}`));
    try {
      expect(await saveDocAs(doc.id)).toBe(true);
    } finally {
      stop();
    }

    expect(order).toEqual(['moved /notes/b.md', 'watch /notes/b.md']);
    expect(recordRecent).toHaveBeenCalledExactlyOnceWith('/notes/b.md');
  });
});

describe('a save held behind a rename that moved its file (Ruling 112)', () => {
  const movedWhileSaving = {
    code: MOVED_WHILE_SAVING,
    args: {},
    message: 'The file was moved while Lintel was saving it.',
  };

  it('writes once more at the path the move took the doc to, keeping the hash it expects', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'b\n';
    write.mockImplementationOnce(async () => {
      // Rust refuses before PathsMoved reaches the window.
      setTimeout(() => followPath(doc, '/notes/a.md', '/drafts/a.md'), 10);
      throw movedWhileSaving;
    });
    write.mockResolvedValueOnce('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write.mock.calls).toEqual([
      ['/notes/a.md', 'b\n', 'h0'],
      ['/drafts/a.md', 'b\n', 'h0'],
    ]);
    expect([doc.path, doc.savedText, doc.diskHash]).toEqual(['/drafts/a.md', 'b\n', 'h1']);
  });

  it('gives up when no move arrives in time, and keeps the edits unsaved', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'b\n';
    write.mockRejectedValue(movedWhileSaving);

    const saving = saveDoc(doc.id);
    const failed = expect(saving).rejects.toBe(movedWhileSaving);
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;

    expect(write).toHaveBeenCalledOnce();
    expect(isDirty(doc)).toBe(true);
  });

  it('tries only once more', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'b\n';
    write.mockImplementationOnce(async () => {
      followPath(doc, '/notes/a.md', '/drafts/a.md');
      throw movedWhileSaving;
    });
    write.mockRejectedValueOnce(movedWhileSaving);

    await expect(saveDoc(doc.id)).rejects.toBe(movedWhileSaving);

    expect(write).toHaveBeenCalledTimes(2);
  });

  it("waits for this doc's own move, not another doc's", async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    const other = createDoc({ path: '/notes/z.md', raw: 'z\n', hash: 'hz', mode: 'edit' });
    doc.text = 'b\n';
    write.mockImplementationOnce(async () => {
      setTimeout(() => followPath(other, '/notes/z.md', '/drafts/z.md'), 5);
      setTimeout(() => followPath(doc, '/notes/a.md', '/drafts/a.md'), 20);
      throw movedWhileSaving;
    });
    write.mockResolvedValueOnce('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write.mock.lastCall?.[0]).toBe('/drafts/a.md');
  });
});

describe('a rename while the Replace dialog is open (Ruling 114)', () => {
  // Another window renames the file while the user reads the dialog.
  function renameDuringDialog(doc: DocState, to: string) {
    const from = doc.path!;
    messageDialog.mockImplementationOnce(async () => {
      followPath(doc, from, to);
      return 'Replace';
    });
  }

  it('writes a doc in conflict where the file went, and leaves no file at the old path', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'mine\n';
    doc.external = 'conflict';
    renameDuringDialog(doc, '/notes/b.md');
    write.mockResolvedValue('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write.mock.calls).toEqual([['/notes/b.md', 'mine\n', null]]);
    expect([doc.path, isDirty(doc)]).toEqual(['/notes/b.md', false]);
  });

  it('writes a doc that changed on disk where the file went', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'mine\n';
    write.mockRejectedValueOnce(changedOnDisk).mockResolvedValueOnce('h1');
    renameDuringDialog(doc, '/notes/b.md');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write.mock.calls.map(([path]) => path)).toEqual(['/notes/a.md', '/notes/b.md']);
  });
});

describe('a rename while Save As is writing (Ruling 114)', () => {
  it('releases and unwatches the path the rename took the doc to, not the one it had before', async () => {
    const saved = vi.fn();
    setDocHooks({ placed: () => {}, removed: () => {}, saved });
    onTestFinished(() => setDocHooks(null));
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    saveDialog.mockResolvedValue('/notes/c.md');
    write.mockImplementationOnce(async () => {
      followPath(doc, '/notes/a.md', '/notes/b.md');
      return 'h1';
    });
    saved.mockClear();

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(vi.mocked(unwatchPath).mock.calls).toEqual([['/notes/b.md']]);
    expect(vi.mocked(releasePath).mock.calls).toEqual([['/notes/b.md']]);
    expect(saved.mock.lastCall).toEqual([doc, '/notes/b.md']);
  });
});

describe('createDoc', () => {
  it('loads raw text into an LF buffer and keeps the ending', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\r\nb\r\n', hash: 'h0', mode: 'edit' });
    expect(doc.text).toBe('a\nb\n');
    expect(doc.savedText).toBe('a\nb\n');
    expect(doc.lineEnding).toBe('\r\n');
    expect(doc.diskHash).toBe('h0');
    expect(doc.title).toBe('a.md');
    expect(doc.external).toBe('none');
    expect(doc.diskText).toBeNull();
    expect(doc.lintConfigPath).toBeNull();
    expect(docs.get(doc.id)).toBe(doc);
  });

  it('names untitled docs Untitled-1, Untitled-2', () => {
    expect(createDoc({ path: null, raw: '', hash: '', mode: 'edit' }).title).toBe('Untitled-1');
    expect(createDoc({ path: null, raw: '', hash: '', mode: 'edit' }).title).toBe('Untitled-2');
  });

  it('takes the title from a Windows path', () => {
    const doc = createDoc({ path: 'C:\\notes\\b.md', raw: '', hash: '', mode: 'edit' });
    expect(doc.title).toBe('b.md');
  });
});

describe('findByPath', () => {
  it('finds an open doc by path', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: '', hash: '', mode: 'edit' });
    expect(findByPath('/notes/a.md')).toBe(doc);
    expect(findByPath('/notes/missing.md')).toBeUndefined();
  });
});

describe('saveDoc', () => {
  it('writes nothing when the doc is not dirty', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\r\nb\r\n', hash: 'h0', mode: 'edit' });
    expect(isDirty(doc)).toBe(false);
    expect(await saveDoc(doc.id)).toBe(true);
    expect(write).toHaveBeenCalledTimes(0);
  });

  it('writes the edit back with the original CRLF endings', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\r\nb\r\n', hash: 'h0', mode: 'edit' });
    doc.text = 'a\nbc\n';
    expect(isDirty(doc)).toBe(true);
    write.mockResolvedValue('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('/notes/a.md', 'a\r\nbc\r\n', 'h0');
    expect(doc.savedText).toBe(doc.text);
    expect(doc.diskHash).toBe('h1');
    expect(isDirty(doc)).toBe(false);
  });

  it('writes a clean doc that was deleted on disk, and clears the mark', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.external = 'deleted';
    write.mockResolvedValue('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write).toHaveBeenCalledWith('/notes/a.md', 'a\n', 'h0');
    expect(doc.external).toBe('none');
  });

  it('keeps edits typed during the write as unsaved', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'ab\n';
    write.mockImplementation(async () => {
      doc.text = 'abc\n';
      return 'h1';
    });

    await saveDoc(doc.id);

    expect(doc.savedText).toBe('ab\n');
    expect(isDirty(doc)).toBe(true);
  });

  it('asks for a path for a clean, empty untitled doc', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    saveDialog.mockResolvedValue('/notes/empty.md');
    write.mockResolvedValue('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(saveDialog).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('/notes/empty.md', '', null);
    expect(doc.path).toBe('/notes/empty.md');
  });

  it('keeps the doc dirty when the write fails', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'ab\n';
    write.mockRejectedValue('Could not save /notes/a.md: disk full');

    await expect(saveDoc(doc.id)).rejects.toBe('Could not save /notes/a.md: disk full');

    expect(isDirty(doc)).toBe(true);
    expect(doc.diskHash).toBe('h0');
  });

  it('clears the held disk version on a save the user lets replace it', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'mine\n';
    doc.external = 'conflict';
    doc.diskText = 'theirs\n';
    messageDialog.mockResolvedValue('Replace');
    write.mockResolvedValue('h1');

    await saveDoc(doc.id);

    expect(doc.external).toBe('none');
    expect(doc.diskText).toBeNull();
  });

  it('writes once when Save is pressed twice during one write', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'ab\n';
    let finish: (hash: string) => void = () => {};
    write.mockImplementation(() => new Promise<string>((resolve) => (finish = resolve)));

    const first = saveDoc(doc.id);
    const second = saveDoc(doc.id);
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    finish('h1');

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('throws for an unknown doc id', async () => {
    await expect(saveDoc('no-such-id')).rejects.toThrow('no-such-id');
    await expect(saveDocAs('no-such-id')).rejects.toThrow('no-such-id');
  });

  it('asks for a path when the doc is untitled, and returns false on cancel', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    doc.text = 'new\n';
    saveDialog.mockResolvedValue(null);

    expect(await saveDoc(doc.id)).toBe(false);
    expect(write).toHaveBeenCalledTimes(0);
  });
});

describe('saving over a newer version on disk (Ruling 357)', () => {
  function conflicted(): DocState {
    const doc = createDoc({ path: '/notes/plan.md', raw: 'base\n', hash: 'h-theirs', mode: 'split' });
    doc.text = 'mine\n';
    doc.external = 'conflict';
    doc.diskText = 'theirs\n';
    return doc;
  }

  it('asks before Save writes during a conflict, and Cancel writes nothing and keeps both', async () => {
    const doc = conflicted();
    messageDialog.mockResolvedValue('Cancel');

    expect(await saveDoc(doc.id)).toBe(false);

    expect(messageDialog).toHaveBeenCalledWith(
      'plan.md changed on disk. Replace it with your version?',
      expect.objectContaining({ buttons: { ok: 'Replace', cancel: 'Cancel' } }),
    );
    expect(write).not.toHaveBeenCalled();
    expect(doc.external).toBe('conflict');
    expect(doc.diskText).toBe('theirs\n');
    expect(doc.text).toBe('mine\n');
  });

  it("writes the user's version during a conflict on Replace", async () => {
    const doc = conflicted();
    messageDialog.mockResolvedValue('Replace');
    write.mockResolvedValue('h-mine');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write).toHaveBeenCalledWith('/notes/plan.md', 'mine\n', null);
    expect(doc.external).toBe('none');
    expect(doc.diskText).toBeNull();
  });

  it('asks when the file changed on disk unnoticed, and Cancel leaves it', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'mine\n';
    write.mockRejectedValue(changedOnDisk);
    messageDialog.mockResolvedValue('Cancel');

    expect(await saveDoc(doc.id)).toBe(false);

    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('/notes/a.md', 'mine\n', 'h0');
    expect(isDirty(doc)).toBe(true);
    expect(doc.diskHash).toBe('h0');
  });

  it('writes over a file changed unnoticed on Replace', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'mine\n';
    write.mockRejectedValueOnce(changedOnDisk).mockResolvedValueOnce('h-mine');
    messageDialog.mockResolvedValue('Replace');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(write).toHaveBeenLastCalledWith('/notes/a.md', 'mine\n', null);
    expect(doc.diskHash).toBe('h-mine');
    expect(isDirty(doc)).toBe(false);
  });

  it('keeps the tab open when Save in the close prompt meets a conflict and Cancel', async () => {
    const doc = conflicted();
    for (const answer of ['Save', 'Cancel', 'Save', 'Cancel']) messageDialog.mockResolvedValueOnce(answer);

    expect(await closeDocWithPrompt(doc.id)).toBe(false);
    expect(await confirmCloseAll([doc.id])).toBe(false);

    expect(write).not.toHaveBeenCalled();
    expect(docs.has(doc.id)).toBe(true);
    expect(doc.external).toBe('conflict');
  });

  // Ruling 70: matched by its code, so a translated message still asks.
  it('matches the code of the error Rust sends (files.rs changed_on_disk)', () => {
    const rust = readFileSync('src-tauri/src/files.rs', 'utf8').replace(/\r\n/g, '\n');
    expect(rust).toMatch(new RegExp(`fn changed_on_disk\\(\\) -> UiError \\{\\s*UiError::new\\(\\s*"${CHANGED_ON_DISK}"`));
  });

  it('shows any other save error in the UI language', async () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
    onTestFinished(() => setUiLanguage('en'));
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    doc.text = 'mine\n';
    write.mockRejectedValue({ code: 'files.readOnly', args: {}, message: 'This file is read-only.' });
    messageDialog.mockResolvedValueOnce(pseudoLocalize(en)['dialog.save'] as string);

    expect(await closeDocWithPrompt(doc.id)).toBe(false);

    expect(messageDialog).toHaveBeenLastCalledWith(expect.stringMatching(/^⟦This file is read-only\.~+⟧$/), {
      title: 'Lintel',
      kind: 'error',
    });
  });
});

describe('saveDocAs', () => {
  it('writes to the chosen path and renames the doc', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    doc.text = 'new\n';
    saveDialog.mockResolvedValue('/notes/new.md');
    write.mockResolvedValue('h2');

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(write).toHaveBeenCalledWith('/notes/new.md', 'new\n', null);
    expect(doc.path).toBe('/notes/new.md');
    expect(doc.title).toBe('new.md');
    expect(doc.diskHash).toBe('h2');
    expect(isDirty(doc)).toBe(false);
  });

  it('keeps the old path when the write fails', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'edit' });
    saveDialog.mockResolvedValue('/notes/b.md');
    write.mockRejectedValue('This file is read-only.');

    await expect(saveDocAs(doc.id)).rejects.toBe('This file is read-only.');

    expect(doc.path).toBe('/notes/a.md');
    expect(doc.title).toBe('a.md');
    expect(doc.diskHash).toBe('h0');
  });
});

describe('closeDocWithPrompt', () => {
  function dirtyDoc(path: string | null = '/notes/a.md') {
    const doc = createDoc({ path, raw: 'a\n', hash: 'h0', mode: 'split' });
    doc.text = 'a\nb\n';
    return doc;
  }

  it('keeps a dirty doc open when the answer is Cancel', async () => {
    const doc = dirtyDoc();
    messageDialog.mockResolvedValue('Cancel');

    expect(await closeDocWithPrompt(doc.id)).toBe(false);
    expect(docs.has(doc.id)).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it('asks about unsaved changes in words of their own, not the deleted-file question', async () => {
    const doc = dirtyDoc();
    messageDialog.mockResolvedValue('Cancel');

    await closeDocWithPrompt(doc.id);

    expect(messageDialog.mock.calls[0][0]).toBe('Do you want to save the changes you made to "a.md"?');
  });

  it('offers Save, Don\'t Save and Cancel, naming the doc', async () => {
    const doc = dirtyDoc();
    messageDialog.mockResolvedValue('Cancel');

    await closeDocWithPrompt(doc.id);

    expect(messageDialog).toHaveBeenCalledTimes(1);
    const [text, options] = messageDialog.mock.calls[0];
    expect(text).toContain('a.md');
    expect(options).toMatchObject({
      kind: 'warning',
      buttons: { yes: 'Save', no: "Don't Save", cancel: 'Cancel' },
    });
  });

  it('treats an unknown answer as Cancel', async () => {
    const doc = dirtyDoc();
    messageDialog.mockResolvedValue('Yes');

    expect(await closeDocWithPrompt(doc.id)).toBe(false);
    expect(docs.has(doc.id)).toBe(true);
  });

  it("discards edits and removes the doc on Don't Save", async () => {
    const doc = dirtyDoc();
    messageDialog.mockResolvedValue("Don't Save");

    expect(await closeDocWithPrompt(doc.id)).toBe(true);
    expect(docs.has(doc.id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('saves and removes the doc on Save', async () => {
    const doc = dirtyDoc();
    messageDialog.mockResolvedValue('Save');
    write.mockResolvedValue('h1');

    expect(await closeDocWithPrompt(doc.id)).toBe(true);
    expect(write).toHaveBeenCalledWith('/notes/a.md', 'a\nb\n', 'h0');
    expect(docs.has(doc.id)).toBe(false);
  });

  it('keeps an untitled doc open when Save As is cancelled', async () => {
    const doc = dirtyDoc(null);
    messageDialog.mockResolvedValue('Save');
    saveDialog.mockResolvedValue(null);

    expect(await closeDocWithPrompt(doc.id)).toBe(false);
    expect(docs.has(doc.id)).toBe(true);
  });

  it('shows the error and keeps the doc open when the save fails', async () => {
    const doc = dirtyDoc();
    messageDialog.mockResolvedValueOnce('Save').mockResolvedValueOnce('Ok');
    write.mockRejectedValue('Could not write /notes/a.md: disk full');

    expect(await closeDocWithPrompt(doc.id)).toBe(false);
    expect(docs.has(doc.id)).toBe(true);
    expect(messageDialog).toHaveBeenCalledTimes(2);
    expect(messageDialog.mock.calls[1][0]).toContain('disk full');
    expect(messageDialog.mock.calls[1][1]).toMatchObject({ kind: 'error' });
  });

  it('closes a clean doc without asking', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h0', mode: 'split' });

    expect(await closeDocWithPrompt(doc.id)).toBe(true);
    expect(messageDialog).not.toHaveBeenCalled();
    expect(docs.has(doc.id)).toBe(false);
  });
});

describe('a doc deleted on disk counts as unsaved (Ruling 357)', () => {
  function deleted(): DocState {
    const doc = createDoc({ path: '/notes/plan.md', raw: 'only copy\n', hash: 'h', mode: 'split' });
    doc.external = 'deleted';
    return doc;
  }

  it('is dirty though its text is unchanged', () => {
    expect(isDirty(deleted())).toBe(true);
  });

  it('asks before its tab closes, and Cancel keeps it', async () => {
    const doc = deleted();
    messageDialog.mockResolvedValue('Cancel');

    expect(await closeDocWithPrompt(doc.id)).toBe(false);

    expect(messageDialog).toHaveBeenCalledOnce();
    expect(docs.has(doc.id)).toBe(true);
  });

  it('is asked about when closing all', async () => {
    const doc = deleted();
    messageDialog.mockResolvedValue("Don't Save");

    expect(await confirmCloseAll([doc.id])).toBe(true);

    expect(messageDialog).toHaveBeenCalledWith(
      '"plan.md" was deleted on disk. Do you want to save it?',
      expect.objectContaining({ buttons: { yes: 'Save', no: "Don't Save", cancel: 'Cancel' } }),
    );
  });

  it('writes the file again on Save, then closes', async () => {
    const doc = deleted();
    messageDialog.mockResolvedValue('Save');
    write.mockResolvedValue('h1');

    expect(await closeDocWithPrompt(doc.id)).toBe(true);

    expect(write).toHaveBeenCalledWith('/notes/plan.md', 'only copy\n', 'h');
    expect(docs.has(doc.id)).toBe(false);
  });
});

describe('confirmCloseAll', () => {
  it('asks once per dirty doc, in the order given, and skips clean ones', async () => {
    const a = createDoc({ path: '/a.md', raw: '', hash: '', mode: 'split' });
    const b = createDoc({ path: '/b.md', raw: '', hash: '', mode: 'split' });
    const c = createDoc({ path: '/c.md', raw: '', hash: '', mode: 'split' });
    a.text = 'x';
    c.text = 'y';
    messageDialog.mockResolvedValue("Don't Save");
    const shown: string[] = [];

    expect(await confirmCloseAll([c.id, b.id, a.id], (id) => shown.push(id))).toBe(true);
    expect(shown).toEqual([c.id, a.id]);
    expect(messageDialog).toHaveBeenCalledTimes(2);
  });

  it('stops at the first Cancel and closes nothing', async () => {
    const a = createDoc({ path: '/a.md', raw: '', hash: '', mode: 'split' });
    const b = createDoc({ path: '/b.md', raw: '', hash: '', mode: 'split' });
    a.text = 'x';
    b.text = 'y';
    messageDialog.mockResolvedValueOnce("Don't Save").mockResolvedValueOnce('Cancel');

    expect(await confirmCloseAll([a.id, b.id])).toBe(false);
    expect(docs.has(a.id)).toBe(true);
    expect(docs.has(b.id)).toBe(true);
  });

  it('returns true at once when nothing is dirty', async () => {
    const a = createDoc({ path: '/a.md', raw: '', hash: '', mode: 'split' });

    expect(await confirmCloseAll([a.id])).toBe(true);
    expect(messageDialog).not.toHaveBeenCalled();
  });
});

describe('closing while a save is still writing', () => {
  function heldWrite() {
    let finish: (hash: string) => void = () => {};
    write.mockImplementationOnce(() => new Promise<string>((resolve) => (finish = resolve)));
    return (hash: string) => finish(hash);
  }

  it('keeps the doc open when edits made after Cmd+S are still unsaved', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'v0', hash: 'h0', mode: 'split' });
    doc.text = 'v1';
    const finish = heldWrite();
    const firstSave = saveDoc(doc.id);
    doc.text = 'v2';
    messageDialog.mockResolvedValue('Save');

    const closing = closeDocWithPrompt(doc.id);
    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    finish('h1');

    expect(await firstSave).toBe(true);
    expect(await closing).toBe(false);
    expect(docs.has(doc.id)).toBe(true);
    expect(isDirty(doc)).toBe(true);
  });

  it('stops a close-all at a doc that is still dirty after its save', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'v0', hash: 'h0', mode: 'split' });
    doc.text = 'v1';
    const finish = heldWrite();
    void saveDoc(doc.id);
    doc.text = 'v2';
    messageDialog.mockResolvedValue('Save');

    const closing = confirmCloseAll([doc.id]);
    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    finish('h1');

    expect(await closing).toBe(false);
  });
});

describe('saveDocAs path', () => {
  it('stores the normalised form of the chosen path', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'split' });
    doc.text = 'x';
    saveDialog.mockResolvedValue('/link/new.md');
    write.mockResolvedValue('h1');
    normalize.mockImplementation(async (path) => path.replace('/link/', '/real/'));

    expect(await saveDocAs(doc.id)).toBe(true);
    expect(doc.path).toBe('/real/new.md');
    expect(doc.title).toBe('new.md');
  });
});

describe('Save As and Open Recent', () => {
  it('records the normalised path chosen in Save As', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'split' });
    saveDialog.mockResolvedValue('/link/b.md');
    write.mockResolvedValue('h1');
    normalize.mockImplementation(async (path) => path.replace('/link/', '/real/'));

    await saveDocAs(doc.id);

    expect(recordRecent).toHaveBeenCalledExactlyOnceWith('/real/b.md');
  });

  it('records the first save of an untitled doc from Cmd+S and from the close prompt', async () => {
    write.mockResolvedValue('h1');
    const first = createDoc({ path: null, raw: '', hash: '', mode: 'split' });
    first.text = 'x';
    saveDialog.mockResolvedValueOnce('/notes/one.md');
    await saveDoc(first.id);

    const second = createDoc({ path: null, raw: '', hash: '', mode: 'split' });
    second.text = 'y';
    saveDialog.mockResolvedValueOnce('/notes/two.md');
    messageDialog.mockResolvedValue('Save');
    await closeDocWithPrompt(second.id);

    expect(vi.mocked(recordRecent).mock.calls).toEqual([['/notes/one.md'], ['/notes/two.md']]);
  });

  it('does not wait for the record, so a slow store never holds up the save', async () => {
    vi.mocked(recordRecent).mockReturnValue(new Promise(() => {}));
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'split' });
    saveDialog.mockResolvedValue('/notes/new.md');
    write.mockResolvedValue('h1');

    const done = await Promise.race([
      saveDocAs(doc.id),
      new Promise((resolve) => setTimeout(() => resolve('stuck'), 100)),
    ]);

    expect(done).toBe(true);
  });

  it('records nothing for a plain save, a cancelled Save As or a failed write', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h0', mode: 'split' });
    doc.text = 'b\n';
    write.mockResolvedValue('h1');
    await saveDoc(doc.id);

    saveDialog.mockResolvedValueOnce(null);
    await saveDocAs(doc.id);

    saveDialog.mockResolvedValueOnce('/notes/c.md');
    write.mockRejectedValue('This file is read-only.');
    await expect(saveDocAs(doc.id)).rejects.toBe('This file is read-only.');

    expect(recordRecent).not.toHaveBeenCalled();
  });
});

describe('the path registry (Ruling 185)', () => {
  it('removeDoc drops the doc and releases its path', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
    removeDoc(doc.id);
    expect(docs.has(doc.id)).toBe(false);
    expect(releasePath).toHaveBeenCalledWith('/notes/a.md');
  });

  it('removeDoc releases nothing for an untitled doc', () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    removeDoc(doc.id);
    expect(releasePath).not.toHaveBeenCalled();
  });

  it('removeDoc keeps the claim while another tab of this window has the path', () => {
    const a = createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
    createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
    removeDoc(a.id);
    expect(releasePath).not.toHaveBeenCalled();
  });

  it('closing a doc with the prompt releases its path', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
    expect(await closeDocWithPrompt(doc.id)).toBe(true);
    expect(releasePath).toHaveBeenCalledWith('/notes/a.md');
  });

  it('a cancelled close releases nothing', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
    doc.text = 'edited';
    messageDialog.mockResolvedValueOnce('Cancel');
    expect(await closeDocWithPrompt(doc.id)).toBe(false);
    expect(releasePath).not.toHaveBeenCalled();
  });

  it('Save As claims the new path and releases the old one', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/b.md');
    write.mockResolvedValueOnce('h2');

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(claimPath).toHaveBeenCalledWith('/notes/b.md');
    expect(releasePath).toHaveBeenCalledWith('/notes/a.md');
    expect(vi.mocked(claimPath).mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]);
  });

  it('Save As onto a file another window has open is refused before writing', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/b.md');
    vi.mocked(claimPath).mockResolvedValueOnce('w-1');

    expect(await saveDocAs(doc.id)).toBe(false);

    expect(write).not.toHaveBeenCalled();
    expect(doc.path).toBe('/notes/a.md');
    expect(releasePath).not.toHaveBeenCalled();
    expect(messageDialog).toHaveBeenCalledWith(
      expect.stringContaining('b.md is open in another window'),
      expect.objectContaining({ kind: 'error' }),
    );
  });

  it('Save As releases the new claim when the write fails', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/b.md');
    write.mockRejectedValueOnce(new Error('disk full'));

    await expect(saveDocAs(doc.id)).rejects.toThrow('disk full');

    expect(releasePath).toHaveBeenCalledWith('/notes/b.md');
    expect(releasePath).not.toHaveBeenCalledWith('/notes/a.md');
  });

  it('Save As onto its own path claims and releases nothing new', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/a.md');
    write.mockResolvedValueOnce('h2');

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(releasePath).not.toHaveBeenCalled();
  });

  it('an untitled doc claims its path on its first save', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    doc.text = 'new';
    saveDialog.mockResolvedValueOnce('/notes/new.md');
    write.mockResolvedValueOnce('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(claimPath).toHaveBeenCalledWith('/notes/new.md');
    expect(releasePath).not.toHaveBeenCalled();
  });

  it('claims the normalised spelling when it differs from the one chosen', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/tmp/new.md');
    write.mockResolvedValueOnce('h1');
    // The file does not exist until written, so only the second normalise succeeds.
    normalize.mockRejectedValueOnce(new Error('missing'));
    normalize.mockResolvedValueOnce('/private/tmp/new.md');

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(doc.path).toBe('/private/tmp/new.md');
    expect(claimPath).toHaveBeenCalledWith('/tmp/new.md');
    expect(claimPath).toHaveBeenCalledWith('/private/tmp/new.md');
    expect(releasePath).toHaveBeenCalledWith('/tmp/new.md');
  });
});

describe('Save As onto a file open in another tab of this window (Ruling 199)', () => {
  it('is refused, saying so, and that tab is shown (Ruling 217)', async () => {
    const show = vi.fn();
    setTabShower(show);
    const a = createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/notes/b.md', raw: 'b', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/a.md');

    expect(await saveDocAs(b.id)).toBe(false);

    expect(write).not.toHaveBeenCalled();
    expect(b.path).toBe('/notes/b.md');
    expect(show).toHaveBeenCalledWith(a.id);
    expect(messageDialog).toHaveBeenCalledWith(
      'a.md is already open in another tab.',
      expect.objectContaining({ kind: 'error' }),
    );
  });
});

describe('Save As and the paths being opened here (Ruling 216)', () => {
  it('marks the chosen path while it is claimed and written, and not after', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/b.md');
    const seen: boolean[] = [];
    vi.mocked(claimPath).mockImplementationOnce(async (path) => {
      seen.push(opening.has(path));
      return null;
    });
    write.mockImplementationOnce(async (path) => {
      seen.push(opening.has(path));
      return 'h2';
    });

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(seen).toEqual([true, true]);
    expect(opening.has('/notes/b.md')).toBe(false);
  });

  it('unmarks the path when Save As is refused or the write fails', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/b.md').mockResolvedValueOnce('/notes/c.md');
    vi.mocked(claimPath).mockResolvedValueOnce('w-1');
    expect(await saveDocAs(doc.id)).toBe(false);
    write.mockRejectedValueOnce(new Error('disk full'));
    await expect(saveDocAs(doc.id)).rejects.toThrow('disk full');

    expect(opening.size).toBe(0);
  });
});

describe('saveSettled (Ruling 197)', () => {
  it("waits for the doc's running save to finish", async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    let finish: (hash: string) => void = () => {};
    write.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    doc.text = 'one';
    void saveDoc(doc.id);
    let settled = false;
    const waiting = saveSettled(doc.id).then(() => (settled = true));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    finish('h1');
    await waiting;
    expect(doc.savedText).toBe('one');
    expect(doc.diskHash).toBe('h1');
  });

  it('resolves at once when no save is running', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    await saveSettled(doc.id);
  });
});

describe('removeDoc for a hand-over (Ruling 197)', () => {
  it('keeps the claim when asked, so it can be transferred', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
    removeDoc(doc.id, { keepClaim: true });
    expect(docs.has(doc.id)).toBe(false);
    expect(releasePath).not.toHaveBeenCalled();
  });
});

describe('adoptDoc (Ruling 186)', () => {
  it('inserts a handed-over doc as it is, unsaved edits and all', () => {
    const state = {
      id: 'moved-1',
      path: '/notes/a.md',
      name: { kind: 'file' as const, file: 'a.md' },
      title: 'a.md',
      text: 'edited',
      savedText: 'saved',
      lineEnding: '\r\n' as const,
      diskHash: 'h1',
      pinned: true,
      mode: 'read' as const,
      external: 'none' as const,
      diskText: null,
      lintConfigPath: null,
    };

    const doc = adoptDoc(state);

    expect(docs.get('moved-1')).toBe(doc);
    expect(doc).toEqual(state);
    expect(isDirty(doc)).toBe(true);
    expect(claimPath).not.toHaveBeenCalled();
  });
});

describe('restoreDoc (Ruling 204)', () => {
  beforeEach(() => {
    vi.mocked(claimPath).mockReset();
    vi.mocked(claimPath).mockResolvedValue(null);
    vi.mocked(releasePath).mockClear();
    vi.mocked(readTextFile).mockReset();
    vi.mocked(recordRecent).mockClear();
    messageDialog.mockReset();
  });

  it('opens the file under its saved id, with its pin and mode, and no Open Recent entry', async () => {
    vi.mocked(readTextFile).mockResolvedValue({ text: 'a\r\nb\r\n', hash: 'h1' });

    const { doc, large } = (await restoreDoc({ id: 'saved-id', path: '/a.md', mode: 'read', pinned: true }))!;

    expect(doc).toMatchObject({ id: 'saved-id', path: '/a.md', mode: 'read', pinned: true, text: 'a\nb\n' });
    expect(large).toBe(false);
    expect(docs.get('saved-id')).toBe(doc);
    expect(claimPath).toHaveBeenCalledWith('/a.md');
    expect(recordRecent).not.toHaveBeenCalled();
  });

  it('leaves a file this window already opened alone, as one opened from outside before a slow restore (Ruling 242)', async () => {
    vi.mocked(readTextFile).mockResolvedValue({ text: 'a', hash: 'h' });
    createDoc({ path: '/a.md', raw: 'a', hash: 'h', mode: 'split' });

    expect(await restoreDoc({ id: 'x', path: '/a.md', mode: 'split', pinned: false })).toBeNull();
    expect(docs.size).toBe(1);
    expect(readTextFile).not.toHaveBeenCalled();
  });

  it('opens a file over 2,000,000 bytes in Edit, whatever mode it had (Ruling 222)', async () => {
    vi.mocked(readTextFile).mockResolvedValue({ text: 'x'.repeat(2_000_001), hash: 'h' });

    const { doc, large } = (await restoreDoc({ id: 'big', path: '/big.md', mode: 'split', pinned: false }))!;

    expect(large).toBe(true);
    expect(doc.mode).toBe('edit');
  });

  it('keeps the saved mode at exactly 2,000,000 bytes', async () => {
    vi.mocked(readTextFile).mockResolvedValue({ text: 'x'.repeat(2_000_000), hash: 'h' });

    const { doc, large } = (await restoreDoc({ id: 'edge', path: '/edge.md', mode: 'read', pinned: false }))!;

    expect(large).toBe(false);
    expect(doc.mode).toBe('read');
  });

  it('leaves the file to the window that has it', async () => {
    vi.mocked(claimPath).mockResolvedValue('w-1');

    expect(await restoreDoc({ id: 'x', path: '/a.md', mode: 'split', pinned: false })).toBeNull();
    expect(readTextFile).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
  });

  it('lets go of the claim and shows no dialog when the file cannot be read', async () => {
    vi.mocked(readTextFile).mockRejectedValue(new Error('not UTF-8'));

    await expect(restoreDoc({ id: 'x', path: '/a.md', mode: 'split', pinned: false })).rejects.toThrow('not UTF-8');
    expect(releasePath).toHaveBeenCalledWith('/a.md');
    expect(messageDialog).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
  });
});

describe('watching files on disk (Ruling 257)', () => {
  const watch = vi.mocked(watchPath);
  const unwatch = vi.mocked(unwatchPath);

  it('watches an opened file with the hash it was read with, and never an untitled doc', () => {
    createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h-a', mode: 'edit' });
    createDoc({ path: null, raw: '', hash: '', mode: 'edit' });

    expect(watch.mock.calls).toEqual([['/notes/a.md', 'h-a']]);
  });

  it('watches a restored file with the hash just read', async () => {
    vi.mocked(readTextFile).mockResolvedValueOnce({ text: 'a', hash: 'h-read' });

    await restoreDoc({ id: 'd1', path: '/notes/a.md', mode: 'edit', pinned: false });

    expect(watch).toHaveBeenCalledWith('/notes/a.md', 'h-read');
  });

  it('watches a handed-over doc with the hash it carries, keeping its conflict', () => {
    const state = createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h-a', mode: 'edit' });
    docs.clear();
    watch.mockClear();

    const doc = adoptDoc({ ...state, external: 'conflict', diskText: 'disk', diskHash: 'h-disk' });

    expect(watch.mock.calls).toEqual([['/notes/a.md', 'h-disk']]);
    expect(doc.external).toBe('conflict');
    expect(doc.diskText).toBe('disk');
  });

  it('unwatches a closed file, and a file handed over, unless another tab has it', () => {
    const a = createDoc({ path: '/notes/a.md', raw: '', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/notes/b.md', raw: '', hash: 'h', mode: 'edit' });
    const b2 = createDoc({ path: '/notes/b.md', raw: '', hash: 'h', mode: 'edit' });

    removeDoc(a.id);
    removeDoc(b.id, { keepClaim: true });
    expect(unwatch.mock.calls).toEqual([['/notes/a.md']]);

    removeDoc(b2.id, { keepClaim: true });
    expect(unwatch.mock.calls).toEqual([['/notes/a.md'], ['/notes/b.md']]);
  });

  it('Save As watches the normalised new path with the new hash and unwatches the old', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    watch.mockClear();
    saveDialog.mockResolvedValueOnce('/tmp/b.md');
    write.mockResolvedValueOnce('h2');
    normalize.mockRejectedValueOnce(new Error('missing'));
    normalize.mockResolvedValueOnce('/private/tmp/b.md');

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(watch.mock.calls).toEqual([['/private/tmp/b.md', 'h2']]);
    expect(unwatch.mock.calls).toEqual([['/notes/a.md']]);
  });

  it('Save As onto its own path changes no watch', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    watch.mockClear();
    saveDialog.mockResolvedValueOnce('/notes/a.md');
    write.mockResolvedValueOnce('h2');

    expect(await saveDocAs(doc.id)).toBe(true);

    expect(watch).not.toHaveBeenCalled();
    expect(unwatch).not.toHaveBeenCalled();
  });

  it('the first save of an untitled doc watches its new file', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    doc.text = 'new';
    saveDialog.mockResolvedValueOnce('/notes/new.md');
    write.mockResolvedValueOnce('h1');

    expect(await saveDoc(doc.id)).toBe(true);

    expect(watch.mock.calls).toEqual([['/notes/new.md', 'h1']]);
    expect(unwatch).not.toHaveBeenCalled();
  });
});

describe('a watch that fails (Ruling 265)', () => {
  it('is reported, so the window can say live reload is off', async () => {
    const report = vi.fn();
    setWatchFailureReporter(report);
    vi.mocked(watchPath).mockRejectedValueOnce('Could not watch /notes: too many open files');

    createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h-a', mode: 'edit' });

    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('Could not watch /notes: too many open files'));
    setWatchFailureReporter(() => {});
  });
});

describe('an untitled title after a language change (Ruling 45)', () => {
  it('follows the language, and Save As offers it as the name', async () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    onTestFinished(() => setUiLanguage('en'));
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    expect(doc.title).toBe('Untitled-1');

    setUiLanguage('en-XA');

    expect(doc.title).toMatch(/^⟦Untitled-1~+⟧$/u);
    saveDialog.mockResolvedValue(null);
    await saveDocAs(doc.id);
    expect(saveDialog.mock.calls[0][0]?.defaultPath).toBe(`${doc.title}.md`);
  });
});

describe('store dialogs and titles in en-XA', () => {
  const WRAPPED = /^⟦[^]*⟧$/u;
  beforeEach(() => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
  });
  afterEach(() => setUiLanguage('en'));

  type Options = { title: string; buttons?: Record<string, string> };
  const lastDialog = () => messageDialog.mock.lastCall as [string, Options];
  // Answers with the button under `key`, whatever the language calls it.
  const choose = (key: string) =>
    messageDialog.mockImplementation(async (_text, options) => (options as Options).buttons![key] as never);

  it('names an untitled doc in the language in use, with its number ungrouped', () => {
    untitledCounter.n = 1233;
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });

    expect(doc.title).toMatch(WRAPPED);
    expect(doc.title).toContain('1234');
  });

  it('asks before replacing a newer file, and writes on the translated Replace', async () => {
    const doc = createDoc({ path: '/notes/plan.md', raw: 'base\n', hash: 'h', mode: 'split' });
    doc.text = 'mine\n';
    doc.external = 'conflict';
    write.mockResolvedValue('h2');
    choose('ok');

    expect(await saveDoc(doc.id)).toBe(true);

    const [text, options] = lastDialog();
    expect(text).toMatch(WRAPPED);
    expect(text).toContain('plan.md');
    expect(options.title).toBe('Lintel');
    expect(Object.values(options.buttons!).filter((b) => !WRAPPED.test(b))).toEqual([]);
  });

  it.each([
    ['unsaved edits', (doc: DocState) => void (doc.text = 'b\n')],
    ['a deleted file', (doc: DocState) => void (doc.external = 'deleted')],
  ])('asks about closing a doc with %s, and acts on the translated buttons', async (_, dirty) => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h', mode: 'split' });
    dirty(doc);
    choose('no');

    expect(await closeDocWithPrompt(doc.id)).toBe(true);

    const [text, options] = lastDialog();
    expect(text).toMatch(WRAPPED);
    expect(text).toContain('a.md');
    expect(Object.values(options.buttons!).filter((b) => !WRAPPED.test(b))).toEqual([]);
    expect(docs.has(doc.id)).toBe(false);
  });

  it('saves from the close prompt on the translated Save', async () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'a\n', hash: 'h', mode: 'split' });
    doc.text = 'b\n';
    write.mockResolvedValue('h2');
    choose('yes');

    expect(await closeDocWithPrompt(doc.id)).toBe(true);

    expect(write).toHaveBeenCalledWith('/notes/a.md', 'b\n', 'h');
  });

  it('names the Save As filter and refuses a taken name in the language in use', async () => {
    createDoc({ path: '/notes/a.md', raw: 'a', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/notes/b.md', raw: 'b', hash: 'h', mode: 'edit' });
    saveDialog.mockResolvedValueOnce('/notes/a.md').mockResolvedValueOnce('/notes/c.md');
    vi.mocked(claimPath).mockResolvedValueOnce('w-1');

    expect(await saveDocAs(b.id)).toBe(false);
    const inTab = lastDialog()[0];
    expect(await saveDocAs(b.id)).toBe(false);
    const inWindow = lastDialog()[0];

    const filters = saveDialog.mock.calls[0][0]!.filters!;
    expect(filters.map((f) => f.name).filter((name) => !WRAPPED.test(name))).toEqual([]);
    expect([inTab, inWindow].filter((text) => !WRAPPED.test(text))).toEqual([]);
    expect(inTab).toContain('a.md');
    expect(inWindow).toContain('c.md');
  });
});
