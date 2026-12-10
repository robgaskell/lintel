import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  classifyPaths,
  claimPath,
  countMarkdown,
  FILE_CHANGED,
  FILE_REMOVED,
  listFolder,
  NoAnswerError,
  onSpellingWordsChanged,
  popupMenu,
  renameEntry,
  spellAddWord,
  spellCheck,
  SPELLING_WORDS_CHANGED,
  spellRemoveWord,
  spellSuggest,
  spellWords,
  trashEntry,
  unwatchFolder,
  watchFolder,
  WATCH_FAILED,
  windowAt,
  writeTextFile,
} from './ipc';
import { en } from './i18n/en';
import { registerLanguage, setUiLanguage } from './i18n/index.svelte';
import { pseudoLocalize } from './i18n/pseudo';
import { uiErrorText } from './i18n/uiError';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn(async () => () => {}) }));

beforeEach(() => vi.clearAllMocks());

// Critic M3.2 finding 3: any caller that words it with uiErrorText gets text, never a blank.
describe('NoAnswerError', () => {
  it('words itself from the catalog when shown, in the UI language then', () => {
    const err = new NoAnswerError();
    expect(uiErrorText(err)).toBe('Lintel did not answer. Try again.');

    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
    onTestFinished(() => setUiLanguage('en'));
    expect(uiErrorText(err)).toMatch(/^⟦Lintel did not answer\. Try again\.~+⟧$/);
  });
});

describe('claimPath', () => {
  it('lets Rust reveal the doc in its owner by default', async () => {
    await claimPath('/notes/a.md');
    expect(invoke).toHaveBeenCalledWith('claim_path', { path: '/notes/a.md' });
  });

  it('asks Rust not to reveal it when told so (Ruling 322)', async () => {
    await claimPath('/notes/a.md', { reveal: false });
    expect(invoke).toHaveBeenCalledWith('claim_path', { path: '/notes/a.md', reveal: false });
  });
});

describe('listFolder and classifyPaths', () => {
  it('asks Rust for one level of a folder', async () => {
    const listing = { entries: [{ name: 'a.md', path: '/n/a.md', kind: 'file', link: false }], truncated: false };
    vi.mocked(invoke).mockResolvedValueOnce(listing);
    expect(await listFolder('/n')).toEqual(listing);
    expect(invoke).toHaveBeenCalledWith('list_folder', { path: '/n' });
  });

  it('asks Rust what each path is, in order', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(['file', 'unknown']);
    expect(await classifyPaths(['/n/a.md', '/share/b'])).toEqual(['file', 'unknown']);
    expect(invoke).toHaveBeenCalledWith('classify_paths', { paths: ['/n/a.md', '/share/b'] });
  });
});

describe('renameEntry (sidebar spec item 10)', () => {
  it('asks Rust to rename the entry and gives back its new path', async () => {
    vi.mocked(invoke).mockResolvedValueOnce('/n/Notes.md');
    expect(await renameEntry('/n/notes.md', 'Notes.md')).toBe('/n/Notes.md');
    expect(invoke).toHaveBeenCalledWith('rename_entry', { path: '/n/notes.md', newName: 'Notes.md' });
  });
});

describe('countMarkdown and trashEntry (sidebar spec item 14)', () => {
  it('asks Rust how many Markdown files a folder holds', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ count: 3, complete: false });
    expect(await countMarkdown('/n/drafts')).toEqual({ count: 3, complete: false });
    expect(invoke).toHaveBeenCalledWith('count_markdown', { path: '/n/drafts' });
  });

  it('asks Rust to move the entry to the Trash', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await trashEntry('/n/drafts');
    expect(invoke).toHaveBeenCalledWith('trash_entry', { path: '/n/drafts' });
  });
});

describe('watchFolder and unwatchFolder (sidebar spec item 9)', () => {
  it("asks Rust to watch a folder for this window, in place of its last", async () => {
    await watchFolder('/notes');
    expect(invoke).toHaveBeenCalledWith('watch_folder', { path: '/notes' });
  });

  it("asks Rust to stop watching this window's folder", async () => {
    await unwatchFolder();
    expect(invoke).toHaveBeenCalledWith('unwatch_folder');
  });
});

describe('windowAt', () => {
  it('asks Rust for the window under the point', async () => {
    await windowAt(1500.5, 300);
    expect(invoke).toHaveBeenCalledWith('window_at', { x: 1500.5, y: 300 });
  });
});

describe('popupMenu', () => {
  // A page point would be read against the window, not the page (v0.2 Ruling 61).
  it('asks Rust to show the menu at the mouse, with no point', async () => {
    await popupMenu(7);
    expect(invoke).toHaveBeenCalledWith('popup_menu', { rid: 7 });
  });

  it('resolves only once Rust answers, after the menu has closed', async () => {
    let close: (value: unknown) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((resolve) => (close = resolve)));
    let closed = false;
    const shown = popupMenu(7).then(() => (closed = true));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closed).toBe(false);
    close(null);
    await shown;
    expect(closed).toBe(true);
  });

  // Tauri's Menu.popup holds a lock that hangs Windows when a menu call lands meanwhile.
  it('is the only way the app opens a menu (v0.2 Ruling 56)', () => {
    const sources = (readdirSync('src', { recursive: true }) as string[])
      .filter((file) => /\.(ts|js|svelte)$/.test(file) && !/\.test\.ts$/.test(file))
      .filter((file) => !file.split(/[\\/]/).includes('test'));
    expect(sources).toContain(join('lib', 'ipc.ts'));
    // Menu.popup by name or by index, or its command invoked directly.
    const calls = ['.popup(', "['popup']", '["popup"]', 'plugin:menu|popup'];
    const callers = sources.filter((file) => {
      const text = readFileSync(join('src', file), 'utf8');
      return calls.some((call) => text.includes(call));
    });
    expect(callers).toEqual([]);
  });
});

describe('writeTextFile', () => {
  // Ruling 357: Rust compares the disk with this hash before it writes.
  it('hands the expected hash to Rust as expectedHash', async () => {
    await writeTextFile('/notes/a.md', 'mine\n', 'h0');
    expect(invoke).toHaveBeenCalledWith('write_text_file', {
      path: '/notes/a.md',
      text: 'mine\n',
      expectedHash: 'h0',
    });
  });

  it('sends null when there is nothing to compare', async () => {
    await writeTextFile('/notes/a.md', 'mine\n');
    expect(invoke).toHaveBeenCalledWith('write_text_file', {
      path: '/notes/a.md',
      text: 'mine\n',
      expectedHash: null,
    });
  });
});

// Ruling 359: a renamed event on either side would leave the window deaf to it.
describe('event names', () => {
  it('match the name Rust sends from spelling.rs', () => {
    const rust = readFileSync('src-tauri/src/spelling.rs', 'utf8');
    expect(rust).toContain(`pub const SPELLING_WORDS_CHANGED: &str = "${SPELLING_WORDS_CHANGED}";`);
  });

  it('match the names Rust sends from watch.rs', () => {
    const rust = readFileSync('src-tauri/src/watch.rs', 'utf8');
    for (const [name, value] of Object.entries({ FILE_CHANGED, FILE_REMOVED, WATCH_FAILED })) {
      expect(rust).toContain(`pub const ${name}: &str = "${value}";`);
    }
  });
});

describe('spelling', () => {
  it('checks a batch of words in one call', async () => {
    vi.mocked(invoke).mockResolvedValueOnce([true, false]);
    expect(await spellCheck('en-GB', ['colour', 'color'])).toEqual([true, false]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('spell_check', { lang: 'en-GB', words: ['colour', 'color'] });
  });

  it('asks Rust for suggestions, and adds, removes and lists saved words', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(['the', 'tea']);
    expect(await spellSuggest('en-US', 'teh')).toEqual(['the', 'tea']);
    expect(invoke).toHaveBeenLastCalledWith('spell_suggest', { lang: 'en-US', word: 'teh' });
    await spellAddWord('Lintel');
    expect(invoke).toHaveBeenLastCalledWith('spell_add_word', { word: 'Lintel' });
    await spellRemoveWord('Lintel');
    expect(invoke).toHaveBeenLastCalledWith('spell_remove_word', { word: 'Lintel' });
    vi.mocked(invoke).mockResolvedValueOnce(['Lintel']);
    expect(await spellWords()).toEqual(['Lintel']);
    expect(invoke).toHaveBeenLastCalledWith('spell_words');
  });

  it('hands each words-changed payload to the callback, and can stop', async () => {
    const stop = vi.fn();
    vi.mocked(listen).mockResolvedValueOnce(stop);
    const heard: unknown[] = [];
    const unlisten = await onSpellingWordsChanged((change) => heard.push(change));
    expect(listen).toHaveBeenCalledWith(SPELLING_WORDS_CHANGED, expect.any(Function));

    const handler = vi.mocked(listen).mock.calls[0][1];
    handler({ event: SPELLING_WORDS_CHANGED, id: 1, payload: { added: ['Lintel'], removed: [] } });
    expect(heard).toEqual([{ added: ['Lintel'], removed: [] }]);
    unlisten();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
