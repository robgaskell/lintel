import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { setReloadNoticeShower } from '../docs/reload';
import { createDoc, docs, type DocState, type ViewMode } from '../docs/store.svelte';
import { activeFind } from '../editor/views';
import type { LintIssue } from '../lint/lint';
import { lintIssues } from '../lint/lintState.svelte';
import { cancelNew, cancelRename, startNew, startRename } from '../files/fileActions';
import { findNode, setTreeRoot, toggleFolder } from '../files/tree.svelte';
import type { FolderListing } from '../files/types';
import { listFolder } from '../ipc';
import { outlineSources } from '../layout/outline.svelte';
import { sidebar } from '../layout/sidebar.svelte';
import type { Workspace } from '../layout/workspace';
import { getRecent, getRecentFolders, knownRecent, knownRecentFolders } from '../os/recent';
import { syncWindowTitle } from '../os/windowTitle';
import type { UpdateState } from '../os/updater';
import { DEFAULT_SETTINGS, settings } from '../settings/settings.svelte';
import { updateState } from '../../test/fakes';
import { fakePreviewLayout } from '../../test/layout';
import App from '../../App.svelte';
import LintList from '../ui/LintList.svelte';
import Outline from '../ui/Outline.svelte';
import { registerLanguage, setUiLanguage, t } from './index.svelte';
import { en } from './en';
import { pseudoLocalize } from './pseudo';

// The document window in en-XA shows nothing outside ⟦…⟧ (spec item 3, Ruling 39).
// Mocks copied from App.test.ts: App's own wiring runs, what it calls out to is faked.
const fake = vi.hoisted(() => ({
  active: null as string | null,
  activeListeners: new Set<(id: string | null) => void>(),
  layoutListeners: new Set<() => void>(),
  focusHandler: null as ((event: { payload: boolean }) => void) | null,
  closeHandler: null as ((event: { preventDefault(): void }) => unknown) | null,
  label: 'main',
  focused: true,
  stopDrops: (() => {}) as () => void,
  stopDragOut: (() => {}) as () => void,
  stopMenuKeys: (() => {}) as () => void,
  stopEscape: (() => {}) as () => void,
  stopPrint: (() => {}) as () => void,
  fileEventsReady: Promise.resolve(),
  stopFileEvents: (() => {}) as () => void,
  realWorkspace: false,
  workspace: null as unknown,
  setTitle: vi.fn(async (_title: string) => {}),
}));

vi.mock('../layout/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../layout/workspace')>();
  const { docIdOfPanel } = await import('../editor/views');
  class FakeWorkspace {
    activePanelId = () => fake.active;
    activeDocId = () => (fake.active === null ? null : docIdOfPanel(fake.active));
    onActiveChange(cb: (id: string | null) => void) {
      fake.activeListeners.add(cb);
      return () => fake.activeListeners.delete(cb);
    }
    onLayoutChange(cb: () => void) {
      fake.layoutListeners.add(cb);
      return () => fake.layoutListeners.delete(cb);
    }
    isVisible = (id: string) => fake.active !== null && docIdOfPanel(fake.active) === id;
    panelIdsToSide = () => [];
    dispose() {}
  }
  return {
    // A few tests need dockview's real groups and panes beside App's own layout.
    Workspace: class {
      constructor(el: HTMLElement) {
        const ws = fake.realWorkspace ? new actual.Workspace(el) : new FakeWorkspace();
        fake.workspace = ws;
        return ws;
      }
    },
  };
});
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: fake.label,
    onCloseRequested: async (handler: (event: { preventDefault(): void }) => unknown) => {
      fake.closeHandler = handler;
      return () => {};
    },
    onFocusChanged: async (handler: (event: { payload: boolean }) => void) => {
      fake.focusHandler = handler;
      return () => {};
    },
    setTheme: async () => {},
    isFocused: async () => fake.focused,
    setTitle: fake.setTitle,
  }),
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ setBackgroundColor: async () => {} }),
  // No Settings window, so the toolbar's Split buttons act here.
  WebviewWindow: { getByLabel: async () => null },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock('../os/menu', () => ({
  menuShortcuts: vi.fn(() => []),
  syncAppMenu: vi.fn(() => () => {}),
  relabelAppMenu: vi.fn(),
  setSidebarChecked: vi.fn(async () => {}),
  setSplitEnabled: vi.fn(async () => {}),
  setCloseFolderEnabled: vi.fn(async () => {}),
  setTabMenuState: vi.fn(async () => {}),
  setToolbarChecked: vi.fn(async () => {}),
  takeAppMenu: vi.fn(),
  runHistory: vi.fn(async () => {}),
}));
// Settings changes arrive as Rust's app-wide event, as another window's save sends it.
vi.mock('@tauri-apps/api/event', () => import('../../test/fakes').then((f) => f.eventModule));
vi.mock('../os/menuKeys', () => ({ listenMenuKeys: vi.fn(() => fake.stopMenuKeys) }));
vi.mock('../os/escapeKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../os/escapeKey')>()),
  keepUnhandledEscape: vi.fn(() => fake.stopEscape),
}));
vi.mock('../os/windows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../os/windows')>();
  return {
    listenForAdoption: vi.fn(() => () => {}),
    listenForDragOut: vi.fn(() => fake.stopDragOut),
    listenForReveal: vi.fn(() => () => {}),
    tooLargeByLength: actual.tooLargeByLength,
    tooLargeToMove: vi.fn(actual.tooLargeToMove),
  };
});
vi.mock('../os/open', () => ({
  setWorkspace: vi.fn(),
  listenForOpenFiles: vi.fn(),
  listenForDrops: vi.fn(() => fake.stopDrops),
  setOpenNoticeShower: vi.fn(),
  openPaths: vi.fn(async () => {}),
  newUntitled: vi.fn(),
  largeFileNotices: new Set(),
}));
vi.mock('../docs/store.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../docs/store.svelte')>()),
  setWatchFailureReporter: vi.fn(),
}));
vi.mock('../docs/reload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../docs/reload')>()),
  listenForFileEvents: vi.fn(() => ({ ready: fake.fileEventsReady, stop: fake.stopFileEvents })),
  setReloadNoticeShower: vi.fn(),
}));
vi.mock('../os/quit', () => ({ listenForQuitRequests: vi.fn(() => () => {}), quitApp: vi.fn() }));
vi.mock('../os/window', () => ({ handleCloseRequested: vi.fn(async () => {}) }));
vi.mock('../editor/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../editor/views')>()),
  setEditorsLocked: vi.fn(),
}));
// Rust's update service, as the window hears it.
const updates = vi.hoisted(() => ({ send: (_state: UpdateState) => {}, restartRequest: () => {} }));
vi.mock('../os/updater', () => ({
  followUpdates: vi.fn((onState: (state: UpdateState) => void) => {
    updates.send = onState;
    return () => {};
  }),
  // Resolves with the update still ready, as after Cancel in a quit prompt.
  restartToUpdate: vi.fn(async () => {}),
  dismissUpdate: vi.fn(async () => {}),
  listenForRestartRequests: vi.fn((_label: string, onRestart: () => void) => {
    updates.restartRequest = onRestart;
    return () => {};
  }),
}));
vi.mock('../os/session', async (importOriginal) => ({
  missingNotice: (await importOriginal<typeof import('../os/session')>()).missingNotice,
  restoreWindow: vi.fn(async () => ({ restored: 0, missing: [] })),
  restoreAllWindows: vi.fn(async () => {}),
  scheduleWindowSave: vi.fn(),
  listenForForgets: vi.fn(() => () => {}),
}));
vi.mock('../os/recent', () => ({
  knownRecent: vi.fn(async () => ['/notes/a.md', '/notes/b.md']),
  getRecent: vi.fn(async () => ['/notes/a.md', '/notes/b.md']),
  onRecentChanged: () => () => {},
  recentMayHaveChanged: vi.fn(),
  recordRecent: vi.fn(),
  clearRecent: vi.fn(),
  recordRecentFolder: vi.fn(async () => {}),
  refreshRecentFolders: vi.fn(async () => {}),
  getRecentFolders: vi.fn(async () => []),
  knownRecentFolders: vi.fn(async () => []),
}));
vi.mock('@tauri-apps/api/path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/path')>()),
  homeDir: vi.fn(async () => '/Users/me'),
}));
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  findLintConfig: vi.fn(async () => null),
  readTextFile: vi.fn(),
  listFolder: vi.fn(),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  watchFolder: vi.fn(async () => {}),
  unwatchFolder: vi.fn(async () => {}),
}));
// Fix and Fix all reach markdownlint only through this module; the lint source is stubbed (Rulings 23, 275).
vi.mock('../lint/lint', () => ({ fixAll: vi.fn(), fixOne: vi.fn() }));
// The real renderer, so a test can make a doc fail to render.
vi.mock('../render/markdown', async (importOriginal) => {
  const real = await importOriginal<typeof import('../render/markdown')>();
  return { ...real, renderMarkdown: vi.fn(real.renderMarkdown) };
});
vi.mock('../export/print', () => ({
  printDoc: vi.fn(),
  dropStalePrintRoot: vi.fn(),
  listenBrowserPrint: vi.fn(() => fake.stopPrint),
}));
vi.mock('../lint/lintExtension', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lint/lintExtension')>()),
  lintExtension: vi.fn(() => []),
  relint: vi.fn(),
}));
vi.mock('../settings/settings.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings/settings.svelte')>()),
  loadSettings: vi.fn(async () => {}),
  onSettingsChanged: vi.fn(() => () => {}),
}));

const FIXTURE_NAME = 'fixture-name.md';
const FIXTURE_PATH = `/${FIXTURE_NAME}`;
const FIXTURE_TEXT = 'fixture content';
// A folder in Files: its path is the header's title, and its name and its sub-folder's are rows.
const FIXTURE_FOLDER = '/fixture-folder';
const FIXTURE_FOLDER_NAMES = new Set(['fixture-folder', 'fixture-dir']);

// What may stay outside ⟦…⟧, each with its reason. Anything else is English the catalog missed.
const GLYPHS = new Set(['B', 'I', 'H', '×', '↑', '↓', '·', '●']);
// Brackets, plus signs, macOS symbols and one key; a key name such as Ctrl is a catalog entry.
const SHORTCUT = /^\(?[+⇧⌥⌃⌘]*[A-Z0-9\\]?\)?$/u;
const EXCEPTIONS: { reason: string; allows: (token: string, where: Where) => boolean }[] = [
  {
    reason: 'formatting glyphs: B, I, H on the formatting buttons, × close marks, ↑ ↓ find arrows, · separators, ● unsaved marks',
    allows: (token, where) => where.kind === 'text' && GLYPHS.has(token),
  },
  {
    reason: "what is left of tip()'s shortcut, such as (⌘N) or ( +N) around ⟦Ctrl⟧: symbols and a key (Ruling 55)",
    allows: (token, where) => where.kind === 'title' && SHORTCUT.test(token),
  },
  {
    reason: 'a file path as a title: data, not text',
    allows: (_token, where) => where.kind === 'title' && where.whole === FIXTURE_PATH,
  },
  {
    reason: "the open folder's path as the Files header's title: data, not text",
    allows: (_token, where) => where.kind === 'title' && where.whole === FIXTURE_FOLDER,
  },
  {
    reason: "a recent folder's path under its name: data, not text",
    allows: (token, where) => where.kind === 'text' && token === FIXTURE_FOLDER,
  },
  {
    reason: 'the fixture folder and sub-folder names in the Files header, tree and recent folders: data, not text',
    allows: (token, where) => where.kind === 'text' && FIXTURE_FOLDER_NAMES.has(token),
  },
  {
    reason: "a lint rule's id and alias in the lint list: markdownlint's names, not text",
    allows: (token, where) => where.kind === 'text' && (token === issue.rule || token === issue.alias),
  },
  {
    reason: 'tabName joins the title and its states with ", " (Ruling 8)',
    allows: (token, where) => where.kind === 'aria-label' && where.role === 'tab' && token === ',',
  },
];

// Text never scanned: styles; the editor's document text and line numbers, which are the
// fixture's content (the editor's name is still checked); and dockview's live region, which
// keeps what it said before the switch (workspace.test.ts checks it speaks the UI language).
const SKIPPED = 'style, script, .cm-content, .cm-gutters, .dv-live-region';

// Every attribute whose text a user sees or hears.
const ATTRIBUTES = ['aria-label', 'aria-valuetext', 'aria-description', 'aria-roledescription', 'title', 'placeholder', 'alt'] as const;

type Where = { kind: 'text' | (typeof ATTRIBUTES)[number]; whole: string; role: string | null };

// Brackets go innermost first: a wrapped title can sit inside a wrapped window title.
function outsideBrackets(text: string): string {
  // The find bar's marks split the fixture text, which the scan then spaces apart.
  let rest = text.split(FIXTURE_NAME).join(' ').replace(/fixture\s+content/g, ' ');
  for (let before = ''; before !== rest; ) {
    before = rest;
    rest = rest.replace(/⟦[^⟦⟧]*⟧/g, ' ');
  }
  return rest;
}

/** Every token outside ⟦…⟧ that no exception allows, with where it was found. */
function leaks(root: HTMLElement): string[] {
  const found: string[] = [];
  const check = (value: string, where: Where) => {
    const rest = outsideBrackets(value);
    for (const token of rest.split(/\s+/).filter(Boolean)) {
      if (EXCEPTIONS.some((exception) => exception.allows(token, where))) continue;
      const at = rest.indexOf(token);
      const near = rest.slice(Math.max(0, at - 30), at + token.length + 30).replace(/\s+/g, ' ');
      found.push(`${where.kind}: ${JSON.stringify(token)} near ${JSON.stringify(near)}`);
    }
  };
  // One string, spaced at each node, so a sentence split by markup (tParts) is still one ⟦…⟧.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) text += ` ${node.nodeValue}`;
  check(text, { kind: 'text', whole: text, role: null });
  for (const kind of ATTRIBUTES) {
    for (const el of root.querySelectorAll(`[${kind}]`)) {
      const value = el.getAttribute(kind)!;
      check(value, { kind, whole: value, role: el.getAttribute('role') });
    }
  }
  return found;
}

function scanned(root: HTMLElement): string {
  const text = root.textContent ?? '';
  expect(text.replace(/\s/g, '').length, 'the scan found no text at all').toBeGreaterThan(0);
  expect(text).toContain('⟦');
  return text;
}

const issue: LintIssue = {
  rule: 'MD009',
  alias: 'no-trailing-spaces',
  line: 1,
  from: 0,
  to: 1,
  description: 'Trailing spaces',
  detail: null,
  fixable: true,
  raw: null,
};

const lastTitle = () => fake.setTitle.mock.calls.at(-1)?.[0];

let restoreLayout: () => void = () => {};

beforeEach(() => {
  docs.clear();
  (lintIssues as Map<string, LintIssue[] | null>).clear();
  fake.active = null;
  fake.activeListeners.clear();
  fake.layoutListeners.clear();
  fake.label = 'main';
  fake.focused = true;
  fake.fileEventsReady = Promise.resolve();
  fake.realWorkspace = true;
  fake.workspace = null;
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.width = 210;
  sidebar.mode = 'outline';
  sidebar.folder = null;
  setTreeRoot(null);
  outlineSources.clear();
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
  syncWindowTitle('Lintel');
  vi.clearAllMocks();
  registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
  restoreLayout = fakePreviewLayout();
});

afterEach(() => {
  setUiLanguage('en');
  restoreLayout();
});

async function openWindow(init: { raw: string; mode: ViewMode }): Promise<{ container: HTMLElement; doc: DocState }> {
  const { container } = render(App);
  await vi.waitFor(() => expect(container.querySelector('.window-toolbar')).not.toBeNull());
  const doc = createDoc({ path: FIXTURE_PATH, raw: init.raw, hash: 'h', mode: init.mode });
  (fake.workspace as Workspace).openDoc(doc);
  await vi.waitFor(() => expect(container.querySelector(`[data-doc-pane="${doc.id}"] .cm-editor`)).not.toBeNull());
  return { container, doc };
}

const ready: UpdateState = updateState({ status: 'ready', version: '9.9.9', lastChecked: 1, revision: 3 });

describe('The document window in en-XA (spec item 3, Ruling 39)', () => {
  it('shows tabs, toolbars, the editor, the preview, the outline, a banner, the lint list and a notice only from the catalog', async () => {
    const { container, doc } = await openWindow({ raw: FIXTURE_TEXT, mode: 'split' });
    doc.pinned = true;
    doc.text = `${FIXTURE_TEXT}\n`;
    doc.external = 'conflict';
    (lintIssues as Map<string, LintIssue[] | null>).set(doc.id, [issue]);
    flushSync();
    await fireEvent.click(container.querySelector<HTMLElement>('.status-bar button.lint')!);
    expect(container.querySelector('#lint-list')).not.toBeNull();
    updates.send(ready);

    // Switched after the window is built, so text read once at first render shows up too.
    setUiLanguage('en-XA');
    flushSync();
    vi.mocked(setReloadNoticeShower).mock.calls[0]![0](t('notice.reloaded', { title: FIXTURE_NAME }));
    flushSync();

    expect(container.querySelector('.banner')).not.toBeNull();
    expect(container.querySelector('.sidebar nav .label')?.textContent).toContain(FIXTURE_NAME);
    expect(container.querySelector('.sidebar [role="tablist"]')).not.toBeNull();
    expect(container.querySelector('.formatting')).not.toBeNull();
    scanned(container);
    expect(leaks(container)).toEqual([]);
    expect(lastTitle()).toMatch(/^⟦fixture-name\.md — Lintel~+⟧$/);
  });

  it('shows Read, the find bar, the folded sidebar and the remote-images banner only from the catalog', async () => {
    const { container } = await openWindow({ raw: `![${FIXTURE_TEXT}](https://example.com/a.png)`, mode: 'read' });
    sidebar.folded = true;
    setUiLanguage('en-XA');
    flushSync();
    activeFind()!();
    flushSync();
    await fireEvent.input(container.querySelector<HTMLInputElement>('.find-bar input')!, { target: { value: 'zzz' } });

    expect(container.querySelector('.find-bar')).not.toBeNull();
    expect(container.querySelector('.remote-images')).not.toBeNull();
    expect(container.querySelectorAll('.sidebar .strip button')).toHaveLength(3);
    scanned(container);
    expect(leaks(container)).toEqual([]);
  });

  it('shows the empty window, its recent files and the update banner only from the catalog', async () => {
    vi.mocked(knownRecent).mockResolvedValue([FIXTURE_PATH]);
    vi.mocked(getRecent).mockResolvedValue([FIXTURE_PATH]);
    const { container } = render(App);
    await vi.waitFor(() => expect(container.querySelector('.empty-state .recent')).not.toBeNull());
    updates.send(ready);
    setUiLanguage('en-XA');
    flushSync();

    expect(container.querySelector('.update-banner')).not.toBeNull();
    expect(container.querySelector('.sidebar [role="tabpanel"]')?.textContent).toMatch(/^\s*⟦Open a document to see its outline\.~+⟧\s*$/u);
    scanned(container);
    expect(leaks(container)).toEqual([]);
    expect(lastTitle()).toMatch(/^⟦Lintel~+⟧$/);
  });

  it('shows the sidebar in Files, open and folded, only from the catalog (sidebar spec item 16)', async () => {
    sidebar.mode = 'files';
    // Another test's recent files would show as data in the empty state.
    vi.mocked(knownRecent).mockResolvedValue([]);
    vi.mocked(getRecent).mockResolvedValue([]);
    const { container } = render(App);
    await vi.waitFor(() => expect(container.querySelector('.empty-state')).not.toBeNull());
    setUiLanguage('en-XA');
    flushSync();

    expect(container.querySelector('.sidebar [role="tabpanel"]')?.textContent).toMatch(/^\s*⟦No folder open\.~+⟧\s*⟦Open Folder…~+⟧\s*$/u);
    scanned(container);
    expect(leaks(container)).toEqual([]);

    sidebar.folded = true;
    flushSync();
    expect(container.querySelector('.sidebar .strip')).not.toBeNull();
    expect(leaks(container)).toEqual([]);
  });

  it('shows Files with a folder, a failed sub-folder, the cap row, an empty folder, a root error and a gone folder only from the catalog (sidebar spec item 16)', async () => {
    const listings: Record<string, FolderListing> = {
      [FIXTURE_FOLDER]: {
        entries: [
          { name: 'fixture-dir', path: `${FIXTURE_FOLDER}/fixture-dir`, kind: 'folder', link: false },
          { name: FIXTURE_NAME, path: `${FIXTURE_FOLDER}/${FIXTURE_NAME}`, kind: 'file', link: false },
        ],
        truncated: true,
      },
    };
    let rootFailure = 'folders.timedOut';
    vi.mocked(listFolder).mockImplementation(async (path) => {
      const found = listings[path];
      if (found) return structuredClone(found);
      throw { code: path === FIXTURE_FOLDER ? rootFailure : 'folders.unreadable', args: { name: 'fixture-dir' }, message: 'Rust English' };
    });
    vi.mocked(knownRecent).mockResolvedValue([]);
    vi.mocked(getRecent).mockResolvedValue([]);
    sidebar.mode = 'files';
    sidebar.folder = FIXTURE_FOLDER;
    const { container } = render(App);
    await vi.waitFor(() => expect(container.querySelector('.sidebar [role="tree"]')).not.toBeNull());
    await toggleFolder(findNode(`${FIXTURE_FOLDER}/fixture-dir`)!);
    setUiLanguage('en-XA');
    flushSync();

    expect(container.querySelector('.sidebar .head [title]')?.getAttribute('title')).toBe(FIXTURE_FOLDER);
    expect(container.querySelector('.sidebar [role="tree"] .error button')).not.toBeNull();
    expect(container.querySelector('.sidebar [role="tree"] .more')).not.toBeNull();
    scanned(container);
    expect(leaks(container)).toEqual([]);

    listings[FIXTURE_FOLDER] = { entries: [], truncated: false };
    setTreeRoot(FIXTURE_FOLDER);
    await vi.waitFor(() => expect(container.querySelector('.sidebar .note')?.textContent).toMatch(/⟦No Markdown files in this folder\.~+⟧/u));
    flushSync();
    expect(leaks(container)).toEqual([]);

    delete listings[FIXTURE_FOLDER];
    setTreeRoot(FIXTURE_FOLDER);
    await vi.waitFor(() => expect(container.querySelector('.sidebar .error button')).not.toBeNull());
    flushSync();
    expect(container.querySelector('.sidebar [role="tree"]')).toBeNull();
    expect(leaks(container)).toEqual([]);

    rootFailure = 'folders.notFound';
    setTreeRoot(FIXTURE_FOLDER);
    await vi.waitFor(() => expect(container.querySelector('.sidebar .note')?.textContent).toMatch(/⟦This folder is no longer there\.~+⟧/u));
    flushSync();
    expect(leaks(container)).toEqual([]);
  });

  it('shows Files with no folder and its recent folders only from the catalog (sidebar spec item 16)', async () => {
    sidebar.mode = 'files';
    vi.mocked(knownRecent).mockResolvedValue([]);
    vi.mocked(getRecent).mockResolvedValue([]);
    vi.mocked(getRecentFolders).mockResolvedValue([FIXTURE_FOLDER]);
    vi.mocked(knownRecentFolders).mockResolvedValue([FIXTURE_FOLDER]);
    onTestFinished(() => {
      vi.mocked(getRecentFolders).mockResolvedValue([]);
      vi.mocked(knownRecentFolders).mockResolvedValue([]);
    });
    const { container } = render(App);
    await vi.waitFor(() => expect(container.querySelector('.sidebar .recent button')).not.toBeNull());
    setUiLanguage('en-XA');
    flushSync();

    expect(container.querySelector('.sidebar .recent button')?.getAttribute('title')).toBe(FIXTURE_FOLDER);
    scanned(container);
    expect(leaks(container)).toEqual([]);
    expect(container.querySelector('.sidebar .recent-head')?.textContent).toMatch(/^⟦Recent folders~+⟧$/u);
  });

  it('shows the New fields, both fields with an error, an unsaved row and an empty folder under a field only from the catalog (sidebar spec item 16)', async () => {
    const listings: Record<string, FolderListing> = {
      [FIXTURE_FOLDER]: {
        entries: [
          { name: 'fixture-dir', path: `${FIXTURE_FOLDER}/fixture-dir`, kind: 'folder', link: false },
          { name: FIXTURE_NAME, path: `${FIXTURE_FOLDER}/${FIXTURE_NAME}`, kind: 'file', link: false },
        ],
        truncated: false,
      },
    };
    vi.mocked(listFolder).mockImplementation(async (path) => structuredClone(listings[path] ?? { entries: [], truncated: false }));
    vi.mocked(knownRecent).mockResolvedValue([]);
    vi.mocked(getRecent).mockResolvedValue([]);
    sidebar.mode = 'files';
    sidebar.folder = FIXTURE_FOLDER;
    const doc = createDoc({ path: `${FIXTURE_FOLDER}/${FIXTURE_NAME}`, raw: FIXTURE_TEXT, hash: 'h', mode: 'edit' });
    doc.text = `${FIXTURE_TEXT}\n`;
    const { container } = render(App);
    await vi.waitFor(() => expect(container.querySelector('.sidebar [role="tree"]')).not.toBeNull());
    // Before the fields open, so a refusal is worded in en-XA.
    setUiLanguage('en-XA');
    flushSync();

    expect(container.querySelector('.sidebar [role="treeitem"] .unsaved')).not.toBeNull();
    scanned(container);
    expect(leaks(container)).toEqual([]);

    for (const kind of ['file', 'folder'] as const) {
      startNew(kind, null);
      flushSync();
      expect(container.querySelector('.sidebar [role="tree"] .new input')).not.toBeNull();
      expect(leaks(container)).toEqual([]);
      cancelNew(false);
      flushSync();
    }

    startNew('file', null);
    flushSync();
    await fireEvent.input(container.querySelector<HTMLInputElement>('.sidebar .new input')!, { target: { value: FIXTURE_NAME } });
    expect(container.querySelector('.sidebar .new .problem')?.textContent).not.toBe('');
    expect(leaks(container)).toEqual([]);
    cancelNew(false);
    flushSync();

    startRename(findNode(`${FIXTURE_FOLDER}/${FIXTURE_NAME}`)!);
    flushSync();
    await fireEvent.input(container.querySelector<HTMLInputElement>('.sidebar input.rename')!, { target: { value: 'fixture/dir' } });
    expect(container.querySelector('.sidebar .problem')?.textContent).toMatch(/^⟦.+~+⟧$/u);
    expect(leaks(container)).toEqual([]);
    cancelRename(false);

    // An empty folder shows its note under the New field (Ruling 93).
    listings[FIXTURE_FOLDER] = { entries: [], truncated: false };
    setTreeRoot(FIXTURE_FOLDER);
    await vi.waitFor(() => expect(container.querySelector('.sidebar .note')).not.toBeNull());
    startNew('file', null);
    flushSync();
    expect(container.querySelector('.sidebar [role="tree"] .new input')).not.toBeNull();
    expect(container.querySelector('.sidebar [role="tree"] + .note')).not.toBeNull();
    expect(leaks(container)).toEqual([]);
    cancelNew(false);
  });

  it('shows the front matter card, an outline row, a refused image, a find count and an empty lint list only from the catalog', async () => {
    const raw = `---\n${FIXTURE_NAME}: ${FIXTURE_TEXT}\n---\n# ${FIXTURE_TEXT}\n\n![${FIXTURE_TEXT}](ftp://example.com/a.png)\n\n${FIXTURE_TEXT}\n`;
    const { container, doc } = await openWindow({ raw, mode: 'read' });
    (lintIssues as Map<string, LintIssue[] | null>).set(doc.id, [issue]);
    flushSync();
    await fireEvent.click(container.querySelector<HTMLElement>('.status-bar button.lint')!);
    (lintIssues as Map<string, LintIssue[] | null>).set(doc.id, []);
    setUiLanguage('en-XA');
    flushSync();
    activeFind()!();
    flushSync();
    await fireEvent.input(container.querySelector<HTMLInputElement>('.find-bar input')!, { target: { value: 'content' } });

    expect(container.querySelector('.front-matter')).not.toBeNull();
    expect(container.querySelector('.sidebar .row')).not.toBeNull();
    expect(container.querySelector('.image-alt-reason:not(.sr-only)')).not.toBeNull();
    expect(container.querySelector('.find-bar .count')?.textContent).toMatch(/^⟦1 of \d+~+⟧$/u);
    expect(container.querySelector('#lint-list .row')).toBeNull();
    scanned(container);
    expect(leaks(container)).toEqual([]);
  });

  it('shows the lint list and the outline past their row limits only from the catalog', () => {
    setUiLanguage('en-XA');
    const lint = render(LintList, {
      issues: Array.from({ length: 501 }, (_, i) => ({ ...issue, line: i + 1 })),
      onFix: vi.fn(),
      onFixAll: vi.fn(),
      onGoTo: vi.fn(),
      onClose: vi.fn(),
    });
    const headings = Array.from({ length: 5001 }, (_, i) => ({ level: 1 as const, text: FIXTURE_TEXT, id: `h-${i}`, line: i + 1 }));
    const nav = render(Outline, { title: FIXTURE_NAME, headings, activeLine: 1, onPick: vi.fn() });

    for (const { container } of [lint, nav]) {
      expect(container.querySelector('.more')?.textContent).toMatch(/⟦.*1.*~+⟧/u);
      scanned(container);
      expect(leaks(container)).toEqual([]);
    }
  });

  // A regression guard: titles followed the language before M2.3 (Ruling 37).
  it('wraps the window title, and changes it with the language', async () => {
    await openWindow({ raw: FIXTURE_TEXT, mode: 'edit' });
    await vi.waitFor(() => expect(lastTitle()).toBe(`${FIXTURE_NAME} — Lintel`));

    setUiLanguage('en-XA');
    flushSync();

    expect(lastTitle()).toMatch(/^⟦fixture-name\.md — Lintel~+⟧$/);
  });

  it('allows only what its exception list names', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button title="⟦New~⟧ (⌘N)" aria-label="⟦New~⟧">B</button><span>Leak ⟦ok~⟧</span>';
    expect(leaks(root)).toEqual(['text: "Leak" near " B Leak "']);
  });
});
