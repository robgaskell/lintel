import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render, within } from '@testing-library/svelte';
import { EditorView } from '@codemirror/view';
import { Text } from '@codemirror/state';
import { openSearchPanel, searchPanelOpen } from '@codemirror/search';
import { cursors, type Cursor } from './lib/docs/cursor.svelte';
import { listenForFileEvents, reportLiveReloadOff, setReloadNoticeShower } from './lib/docs/reload';
import { createDoc, docs, setWatchFailureReporter, untitledCounter, type ViewMode } from './lib/docs/store.svelte';
import { registerView, setEditorsLocked, setPendingGoTo, takePendingGoTo, viewPanelId } from './lib/editor/views';
import { undo } from '@codemirror/commands';
import { closeFollower, dispatchToDoc, followDoc } from './lib/editor/docState';
import { editorExtensions, runHistoryCommand } from './lib/editor/setup';
import { dropStalePrintRoot, listenBrowserPrint } from './lib/export/print';
import { findLintConfig, listFolder, readTextFile, watchFolder } from './lib/ipc';
import { fixAll, fixOne, type LintIssue } from './lib/lint/lint';
import { relint } from './lib/lint/lintExtension';
import { renderMarkdown } from './lib/render/markdown';
import { lintIssues } from './lib/lint/lintState.svelte';
import { outlineSources, type OutlineSource } from './lib/layout/outline.svelte';
import { listChildren, revealPath, selectedPath, setTreeRoot } from './lib/files/tree.svelte';
import { askInPage } from './lib/files/trashPrompt.svelte';
import type { FolderEntry, FolderListing } from './lib/files/types';
import { menuBlocked } from './lib/os/menuGate';
import { sidebar } from './lib/layout/sidebar.svelte';
import type { Workspace } from './lib/layout/workspace';
import {
  menuShortcuts,
  relabelAppMenu,
  setCloseFolderEnabled,
  setSidebarChecked,
  setSplitEnabled,
  setTabMenuState,
  syncAppMenu,
  takeAppMenu,
} from './lib/os/menu';
import { listenMenuKeys } from './lib/os/menuKeys';
import { keepUnhandledEscape } from './lib/os/escapeKey';
import { currentPlatform } from './lib/os/platform';
import { listenForAdoption, listenForDragOut, listenForReveal, tooLargeToMove } from './lib/os/windows';
import { listenForDrops, listenForOpenFiles, openPaths, setOpenNoticeShower } from './lib/os/open';
import { listenForQuitRequests } from './lib/os/quit';
import { knownRecent, recentMayHaveChanged, recordRecentFolder, refreshRecentFolders } from './lib/os/recent';
import { restoreAllWindows, restoreWindow, scheduleWindowSave } from './lib/os/session';
import { dismissUpdate, listenForRestartRequests, restartToUpdate, type UpdateState } from './lib/os/updater';
import { handleCloseRequested } from './lib/os/window';
import { syncWindowTitle } from './lib/os/windowTitle';
import { DEFAULT_SETTINGS, loadSettings, onSettingsChanged, settings } from './lib/settings/settings.svelte';
import { eventModule, fakeStore, listenCalls, updateState } from './test/fakes';
import { cssRule, readSource } from './test/source';
import { focusArea } from './lib/os/areas';
import { applyTheme } from './lib/theme/theme';
import { nextMisspelling } from './lib/spell/nextMisspelling';
import { nextLintProblem } from './lib/lint/nextLintProblem';
import { spellExtension } from './lib/spell/spellExtension';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { open } from '@tauri-apps/plugin-dialog';
import { closeFolder } from './lib/files/folder';
import type { MenuHandlers } from './lib/os/menu';
import App from './App.svelte';
import { registerLanguage, setUiLanguage, t, uiLanguage } from './lib/i18n/index.svelte';
import { en } from './lib/i18n/en';
import { pseudoLocalize } from './lib/i18n/pseudo';
import { langUnknown } from './lib/spell/langLabels';

// The real settings module drops a change no newer than one it heard, and it is never reset
// here, so every test's settings-changed event takes the next number, in any test order.
let settingsRevision = 0;
const nextSettingsRevision = () => ++settingsRevision;

// App's one live region for notices, apart from the text shown (Ruling 91).
const live = (container: HTMLElement) => container.querySelector<HTMLElement>('.announcer[role="status"]');

// App's own wiring is under test; everything it calls out to is faked.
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
  panels: [] as string[],
  refreshTab: vi.fn((_panelId: string) => {}),
}));

vi.mock('./lib/layout/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/layout/workspace')>();
  const { docIdOfPanel } = await import('./lib/editor/views');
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
    panelIdsInOrder = () => fake.panels;
    refreshTab = fake.refreshTab;
    refreshTabs() {}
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
vi.mock('./lib/os/menu', () => ({
  menuShortcuts: vi.fn(() => []),
  syncAppMenu: vi.fn(() => () => {}),
  relabelAppMenu: vi.fn(),
  setSidebarChecked: vi.fn(async () => {}),
  setCloseFolderEnabled: vi.fn(async () => {}),
  setSplitEnabled: vi.fn(async () => {}),
  setTabMenuState: vi.fn(async () => {}),
  setToolbarChecked: vi.fn(async () => {}),
  takeAppMenu: vi.fn(),
  runHistory: vi.fn(async () => {}),
}));
// Settings changes arrive as Rust's app-wide event, as another window's save sends it.
vi.mock('@tauri-apps/api/event', () => import('./test/fakes').then((f) => f.eventModule));
vi.mock('./lib/os/menuKeys', () => ({ listenMenuKeys: vi.fn(() => fake.stopMenuKeys) }));
vi.mock('./lib/os/escapeKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/os/escapeKey')>()),
  keepUnhandledEscape: vi.fn(() => fake.stopEscape),
}));
vi.mock('./lib/os/windows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/os/windows')>();
  return {
    listenForAdoption: vi.fn(() => () => {}),
    listenForDragOut: vi.fn(() => fake.stopDragOut),
    listenForReveal: vi.fn(() => () => {}),
    tooLargeByLength: actual.tooLargeByLength,
    tooLargeToMove: vi.fn(actual.tooLargeToMove),
  };
});
vi.mock('./lib/os/open', () => ({
  setWorkspace: vi.fn(),
  listenForOpenFiles: vi.fn(),
  listenForDrops: vi.fn(() => fake.stopDrops),
  setOpenNoticeShower: vi.fn(),
  openPaths: vi.fn(async () => {}),
  newUntitled: vi.fn(),
  largeFileNotices: new Set(),
  requireWorkspace: () => ({ toJSON: () => ({ grid: 'saved' }), panelIdsInOrder: () => [] }),
}));
// Only the real session test below reaches the store.
vi.mock('@tauri-apps/plugin-store', () => import('./test/fakes').then((f) => f.storeModule));
vi.mock('./lib/docs/store.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/docs/store.svelte')>()),
  setWatchFailureReporter: vi.fn(),
}));
vi.mock('./lib/docs/reload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/docs/reload')>()),
  listenForFileEvents: vi.fn(() => ({ ready: fake.fileEventsReady, stop: fake.stopFileEvents })),
  setReloadNoticeShower: vi.fn(),
}));
vi.mock('./lib/os/quit', () => ({ listenForQuitRequests: vi.fn(() => () => {}), quitApp: vi.fn() }));
vi.mock('./lib/os/window', () => ({ handleCloseRequested: vi.fn(async () => {}) }));
vi.mock('./lib/editor/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/editor/views')>()),
  setEditorsLocked: vi.fn(),
}));
// Rust's update service, as the window hears it.
const updates = vi.hoisted(() => ({ send: (_state: UpdateState) => {}, restartRequest: () => {} }));
vi.mock('./lib/os/updater', () => ({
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
vi.mock('./lib/os/session', async (importOriginal) => ({
  missingNotice: (await importOriginal<typeof import('./lib/os/session')>()).missingNotice,
  missingFolderNotice: (await importOriginal<typeof import('./lib/os/session')>()).missingFolderNotice,
  restoreWindow: vi.fn(async () => ({ restored: 0, missing: [] })),
  restoreAllWindows: vi.fn(async () => {}),
  scheduleWindowSave: vi.fn(),
  listenForForgets: vi.fn(() => () => {}),
}));
vi.mock('./lib/os/recent', () => ({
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
// What the sidebar's Files lists, by folder path.
const folders = vi.hoisted(() => ({
  listings: {} as Record<string, FolderListing>,
  // A folder's listing waits for its gate, when it has one.
  gates: {} as Record<string, Promise<void>>,
  fails: new Set<string>(),
}));
vi.mock('./lib/files/tree.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lib/files/tree.svelte')>();
  return { ...real, revealPath: vi.fn(real.revealPath) };
});
vi.mock('./lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/ipc')>()),
  findLintConfig: vi.fn(async () => null),
  readTextFile: vi.fn(),
  normalizePath: vi.fn(async (path: string) => path),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  watchFolder: vi.fn(async () => {}),
  unwatchFolder: vi.fn(async () => {}),
  listFolder: vi.fn(async (path: string) => {
    await folders.gates[path];
    if (folders.fails.delete(path)) throw new Error(`cannot list ${path}`);
    const found = folders.listings[path];
    if (!found) throw new Error(`no listing for ${path}`);
    return structuredClone(found);
  }),
}));
// Fix and Fix all reach markdownlint only through this module; the lint source is stubbed (Rulings 23, 275).
vi.mock('./lib/lint/lint', () => ({ fixAll: vi.fn(), fixOne: vi.fn() }));
// The real renderer, so a test can make a doc fail to render.
vi.mock('./lib/render/markdown', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lib/render/markdown')>();
  return { ...real, renderMarkdown: vi.fn(real.renderMarkdown) };
});
vi.mock('./lib/export/print', () => ({
  printDoc: vi.fn(),
  dropStalePrintRoot: vi.fn(),
  listenBrowserPrint: vi.fn(() => fake.stopPrint),
}));
vi.mock('./lib/lint/lintExtension', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/lint/lintExtension')>()),
  lintExtension: vi.fn(() => []),
  relint: vi.fn(),
}));
vi.mock('./lib/settings/settings.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/settings/settings.svelte')>()),
  loadSettings: vi.fn(async () => {}),
  onSettingsChanged: vi.fn(() => () => {}),
}));

function setActive(id: string | null) {
  fake.active = id;
  for (const cb of fake.activeListeners) cb(id);
  flushSync();
}

function setCursor(id: string, cursor: Cursor) {
  (cursors as Map<string, Cursor>).set(id, cursor);
  flushSync();
}

const statusText = (container: HTMLElement) =>
  container.querySelector('footer')?.textContent?.replace(/\s+/g, ' ').trim() ?? null;

beforeEach(() => {
  docs.clear();
  (cursors as Map<string, Cursor>).clear();
  (lintIssues as Map<string, LintIssue[] | null>).clear();
  fake.active = null;
  fake.activeListeners.clear();
  fake.layoutListeners.clear();
  fake.focusHandler = null;
  fake.label = 'main';
  fake.focused = true;
  fake.fileEventsReady = Promise.resolve();
  fake.realWorkspace = false;
  fake.workspace = null;
  fake.panels = [];
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.width = 210;
  sidebar.mode = 'outline';
  sidebar.folder = null;
  setTreeRoot(null);
  selectedPath.current = null;
  outlineSources.clear();
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  delete document.documentElement.dataset.theme;
  // Each window starts titled Lintel; put back the title the last test left behind.
  syncWindowTitle('Lintel');
  vi.clearAllMocks();
});

afterEach(() => vi.useRealTimers());

describe('App status bar (Ruling 120)', () => {
  it('shows the active doc at mount and follows tab changes', () => {
    const a = createDoc({ path: '/a.md', raw: 'one two', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: null, raw: 'x y z', hash: '', mode: 'edit' });
    setCursor(a.id, { line: 3, col: 4 });
    fake.active = a.id;
    const { container } = render(App);

    expect(statusText(container)).toContain('Ln 3, Col 4 · 2 words · Saved');

    setActive(b.id);
    expect(statusText(container)).toContain('Ln 1, Col 1 · 3 words · Not saved yet');

    b.text = 'x y z w';
    flushSync();
    expect(statusText(container)).toContain('Unsaved');
  });

  it('counts words after the debounce on edit, and at once on a tab switch', () => {
    vi.useFakeTimers();
    const a = createDoc({ path: '/a.md', raw: 'one two', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/b.md', raw: 'solo', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);

    a.text = 'one two three';
    flushSync();
    vi.advanceTimersByTime(149);
    flushSync();
    expect(statusText(container)).toContain('2 words');
    vi.advanceTimersByTime(1);
    flushSync();
    expect(statusText(container)).toContain('3 words');

    setActive(b.id);
    expect(statusText(container)).toContain('1 word ·');
  });

  it('times the word count debounce without encoding the document on each edit', () => {
    vi.useFakeTimers();
    const a = createDoc({ path: '/a.md', raw: 'one two', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    onTestFinished(() => encode.mockRestore());

    a.text = 'one two three';
    flushSync();
    vi.advanceTimersByTime(150);
    flushSync();

    expect(statusText(container)).toContain('3 words');
    expect(encode).not.toHaveBeenCalledWith(a.text);
  });

  it('counts each of several debounced edits', () => {
    vi.useFakeTimers();
    const a = createDoc({ path: '/a.md', raw: 'one two', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);

    for (const words of [3, 4, 5]) {
      dispatchToDoc(a.id, { changes: { from: 0, insert: 'more ' } });
      flushSync();
      vi.advanceTimersByTime(150);
      flushSync();
      expect(statusText(container)).toContain(`${words} words`);
    }
  });

  it('shows reading time in Read mode', () => {
    const a = createDoc({ path: '/a.md', raw: 'one two', hash: 'h', mode: 'read' });
    fake.active = a.id;
    const { container } = render(App);

    expect(statusText(container)).toContain('2 words · 1 min read');
    expect(statusText(container)).not.toContain('Ln');
  });
});

describe('App window title (spec item 2)', () => {
  const lastTitle = () => fake.setTitle.mock.lastCall?.[0];

  it('says a restored tab title once at mount, with no Lintel first', async () => {
    const a = createDoc({ path: '/notes.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    render(App);
    await vi.waitFor(() => expect(lastTitle()).toBe('notes.md — Lintel'));
    expect(fake.setTitle.mock.calls).toEqual([['notes.md — Lintel']]);
  });

  it('leaves an empty window titled Lintel without setting it', async () => {
    render(App);
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.setTitle).not.toHaveBeenCalled();
  });

  it('titles the window after the active tab and follows tab switches', async () => {
    const a = createDoc({ path: '/notes.md', raw: 'one', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/todo.md', raw: 'two', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    render(App);
    await vi.waitFor(() => expect(lastTitle()).toBe('notes.md — Lintel'));

    setActive(b.id);
    expect(lastTitle()).toBe('todo.md — Lintel');
  });

  it("renames an untitled tab's window title when the language changes (Ruling 45)", async () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    onTestFinished(() => setUiLanguage('en'));
    const a = createDoc({ path: null, raw: 'one', hash: '', mode: 'edit' });
    fake.active = a.id;
    render(App);
    const n = a.title.replace('Untitled-', '');
    await vi.waitFor(() => expect(lastTitle()).toBe(`Untitled-${n} — Lintel`));

    setUiLanguage('en-XA');
    flushSync();

    expect(lastTitle()).toContain(`⟦Untitled-${n}~`);
  });

  it('follows the tab title after Save As', async () => {
    const a = createDoc({ path: null, raw: 'one', hash: '', mode: 'edit' });
    fake.active = a.id;
    render(App);
    await vi.waitFor(() => expect(lastTitle()).toBe(`${a.title} — Lintel`));

    // runSaveAs ends by naming the doc after the new path.
    a.name = { kind: 'file', file: 'saved.md' };
    flushSync();
    expect(lastTitle()).toBe('saved.md — Lintel');
  });

  it('is just Lintel when the last tab closes', async () => {
    const a = createDoc({ path: '/notes.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    render(App);
    await vi.waitFor(() => expect(lastTitle()).toBe('notes.md — Lintel'));

    docs.delete(a.id);
    setActive(null);
    expect(lastTitle()).toBe('Lintel');
  });

  it('does not set the title again when it has not changed', async () => {
    const a = createDoc({ path: '/notes.md', raw: 'one', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/other/notes.md', raw: 'two', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    render(App);
    await vi.waitFor(() => expect(lastTitle()).toBe('notes.md — Lintel'));

    flushSync();
    setCursor(a.id, { line: 1, col: 2 });
    a.text = 'one two';
    flushSync();
    // A second view of the same doc, or another doc of the same name, has the same title.
    setActive(viewPanelId(a.id, 2));
    setActive(b.id);
    expect(fake.setTitle).toHaveBeenCalledTimes(1);
  });
});

describe('App lint count (M6.1)', () => {
  const issue = (fixable: boolean) => ({ rule: 'MD004', fixable }) as LintIssue;
  const setIssues = (id: string, issues: LintIssue[] | null) => {
    (lintIssues as Map<string, LintIssue[] | null>).set(id, issues);
    flushSync();
  };

  it("shows the active doc's warnings, with Fix all only when one is fixable", () => {
    const a = createDoc({ path: '/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/b.md', raw: 'y', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container, queryByRole } = render(App);
    expect(statusText(container)).not.toContain('lint');

    setIssues(a.id, [issue(true), issue(false)]);
    expect(statusText(container)).toContain('2 lint warnings');
    expect(queryByRole('button', { name: 'Fix all' })).not.toBeNull();

    setIssues(b.id, [issue(false)]);
    setActive(b.id);
    expect(statusText(container)).toContain('1 lint warning');
    expect(queryByRole('button', { name: 'Fix all' })).toBeNull();

    setIssues(b.id, null);
    expect(statusText(container)).not.toContain('lint');
  });

  // A registered stand-in needs scrollSnapshot too: App relabels every editor's phrases at start.
  it("fixes the active doc's issues in its own editor, linting again if they are stale", async () => {
    const a = createDoc({ path: '/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    const view = { dispatch: vi.fn(), scrollSnapshot: vi.fn() } as unknown as Parameters<typeof registerView>[2];
    const stop = registerView(a.id, a.id, view);
    fake.active = a.id;
    const { getByRole } = render(App);
    const issues = [issue(true)];
    setIssues(a.id, issues);

    await fireEvent.click(getByRole('button', { name: 'Fix all' }));

    await vi.waitFor(() => expect(fixAll).toHaveBeenCalledWith(view, issues, { default: true }));
    stop();
  });

  const repoConfig = (text: string) => ({ path: '/repo/.markdownlint.json', format: 'json' as const, text, hash: `hash of ${text}` });

  it("lints a stale Fix all again with the doc's config file (Ruling 282)", async () => {
    vi.mocked(findLintConfig).mockResolvedValue(repoConfig('{ "MD004": { "style": "asterisk" } }'));
    const a = createDoc({ path: '/repo/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    const view = { dispatch: vi.fn(), scrollSnapshot: vi.fn() } as unknown as Parameters<typeof registerView>[2];
    const stop = registerView(a.id, a.id, view);
    fake.active = a.id;
    const { getByRole } = render(App);
    await vi.waitFor(() => expect(a.lintConfigPath).toBe('/repo/.markdownlint.json'));
    const issues = [issue(true)];
    setIssues(a.id, issues);

    await fireEvent.click(getByRole('button', { name: 'Fix all' }));

    await vi.waitFor(() => expect(fixAll).toHaveBeenCalledWith(view, issues, { MD004: { style: 'asterisk' } }));
    stop();
  });

  it('shows a broken config file in the status bar, with the error behind its button (Ruling 287, spec item 5)', async () => {
    vi.mocked(findLintConfig).mockResolvedValue(repoConfig('{ "MD004": }'));
    const a = createDoc({ path: '/repo/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { findByRole } = render(App);

    const status = await findByRole('button', { name: 'Lint config error: .markdownlint.json' });
    expect(status.hasAttribute('title')).toBe(false);
    await fireEvent.click(status);
    expect(document.getElementById('lint-config-details')?.textContent).toBe('Value expected on line 1.');
  });

  it('looks for config files again when the window gains focus (Ruling 284)', async () => {
    const a = createDoc({ path: '/repo/a.md', raw: 'x', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    render(App);
    await vi.waitFor(() => expect(fake.focusHandler).not.toBeNull());
    vi.mocked(findLintConfig).mockClear();

    fake.focusHandler!({ payload: false });
    expect(findLintConfig).not.toHaveBeenCalled();
    fake.focusHandler!({ payload: true });
    fake.focusHandler!({ payload: true });

    // The second focus is within 5 s of the first (Ruling 298).
    expect(findLintConfig).toHaveBeenCalledExactlyOnceWith('/repo/a.md');
  });

  it("looks up the config of each doc that arrives after the window opened", async () => {
    render(App);
    vi.mocked(findLintConfig).mockClear();

    createDoc({ path: '/repo/new.md', raw: 'x', hash: 'h', mode: 'edit' });

    expect(findLintConfig).toHaveBeenCalledExactlyOnceWith('/repo/new.md');
  });
});

describe('App empty state (Ruling 120)', () => {
  it('shows Open, New and recent files when there are no tabs, and no status bar', async () => {
    const { container, findByRole, queryByText } = render(App);

    const recent = await findByRole('button', { name: /^b\.md/ });
    expect(knownRecent).toHaveBeenCalledWith(5);
    expect(container.querySelector('footer')).toBeNull();

    await fireEvent.click(recent);
    await vi.waitFor(() => expect(openPaths).toHaveBeenCalledWith(['/notes/b.md']));
    // Through the menu's handler, which also refreshes the recent list.
    await vi.waitFor(() => expect(recentMayHaveChanged).toHaveBeenCalled());

    createDoc({ path: '/c.md', raw: '', hash: 'h', mode: 'edit' });
    flushSync();
    expect(queryByText('Recent')).toBeNull();
  });

  // The doc leaves the store before its pane leaves the page, so focus is still in the pane at mount.
  it('focuses Open a file once the last tab closes (spec item 4, Ruling 31)', async () => {
    fake.realWorkspace = true;
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"][aria-label="Window"]')).not.toBeNull());
    const ws = fake.workspace as Workspace;
    const a = createDoc({ path: '/notes/a.md', raw: '# a\n', hash: 'h', mode: 'edit' });
    ws.openDoc(a);
    await vi.waitFor(() => expect(document.activeElement?.closest(`[data-doc-pane="${a.id}"]`)).not.toBeNull());

    await ws.closeDoc(a.id);

    await vi.waitFor(() => expect(document.activeElement).toBe(getByRole('button', { name: 'Open a file' })));
  });
});

describe('App update ready (Ruling 343)', () => {
  const ready = updateState({ status: 'ready', version: '0.1.1', lastChecked: 1, revision: 3 });

  it('shows "Update ready: restart" in the status bar, which restarts through the quit prompts', async () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { getByRole, queryByRole } = render(App);
    expect(queryByRole('button', { name: 'Update ready: restart' })).toBeNull();

    updates.send({ ...ready, status: 'downloading' });
    flushSync();
    expect(queryByRole('button', { name: 'Update ready: restart' })).toBeNull();
    updates.send(ready);
    flushSync();
    await fireEvent.click(getByRole('button', { name: 'Update ready: restart' }));

    expect(restartToUpdate).toHaveBeenCalledOnce();
  });

  it('locks every editor under an overlay while the update installs, and unlocks if it fails (Ruling 349)', () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { queryByText } = render(App);
    updates.send(ready);
    flushSync();
    expect(setEditorsLocked).toHaveBeenLastCalledWith(false);

    updates.send({ ...ready, status: 'installing', revision: 4 });
    flushSync();
    expect(queryByText('Installing update…')).toBeTruthy();
    expect(setEditorsLocked).toHaveBeenLastCalledWith(true);

    updates.send({ ...ready, revision: 5 });
    flushSync();
    expect(queryByText('Installing update…')).toBeNull();
    expect(setEditorsLocked).toHaveBeenLastCalledWith(false);
  });

  // jsdom does not reflect inert to the attribute, so this reads the property Svelte sets (Ruling 30).
  it('makes everything under the install overlay inert, with the overlay outside it (spec item 4)', () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container, getByText } = render(App);
    const root = container.querySelector<HTMLElement>('.app')!;
    updates.send(ready);
    flushSync();
    expect(root.inert).toBeFalsy();

    updates.send({ ...ready, status: 'installing', revision: 4 });
    flushSync();
    expect(root.inert).toBe(true);
    expect(getByText('Installing update…').closest('.app')).toBeNull();

    updates.send({ ...ready, revision: 5 });
    flushSync();
    expect(root.inert).toBeFalsy();
  });

  it('shows the Move to Trash prompt outside .app, with .app inert and the menu blocked until it is answered (Ruling 133)', async () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container, getByRole, queryByRole } = render(App);
    const root = container.querySelector<HTMLElement>('.app')!;
    expect(menuBlocked()).toBe(false);

    const answer = askInPage({ title: 'Move “a.md” to the Trash?', message: '', confirm: 'Move to Trash' });
    flushSync();
    const prompt = getByRole('alertdialog', { name: 'Move “a.md” to the Trash?' });
    expect(prompt.closest('.app')).toBeNull();
    expect(root.inert).toBe(true);
    expect(menuBlocked()).toBe(true);
    expect(document.activeElement).toBe(within(prompt).getByRole('button', { name: 'Cancel' }));

    await fireEvent.keyDown(prompt, { key: 'Escape' });
    flushSync();
    await expect(answer).resolves.toBe(false);
    expect(queryByRole('alertdialog')).toBeNull();
    expect(root.inert).toBeFalsy();
    expect(menuBlocked()).toBe(false);
  });

  it('reads Installing update… through the announcer, which stays outside the inert content (spec item 5)', async () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    updates.send(ready);
    flushSync();
    await vi.waitFor(() => expect(live(container)?.textContent).toBe('Lintel 0.1.1 is ready to install.'));

    updates.send({ ...ready, status: 'installing', revision: 4 });
    flushSync();

    await vi.waitFor(() => expect(live(container)?.textContent).toBe('Installing update…'));
    expect(container.querySelector<HTMLElement>('.app')!.inert).toBe(true);
    expect(live(container)!.closest('.app')).toBeNull();
    expect(container.querySelector('.installing')?.getAttribute('role')).toBeNull();
  });

  // A browser blurs whatever had focus when .app turns inert; jsdom does not, so the test does.
  it('gives focus back to the control that had it when an install fails (Ruling 39)', async () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { findByRole } = render(App);
    const split = await findByRole('button', { name: 'Split Down' });
    updates.send(ready);
    flushSync();
    split.focus();

    updates.send({ ...ready, status: 'installing', revision: 4 });
    flushSync();
    split.blur();
    updates.send({ ...ready, revision: 5 });
    flushSync();

    await vi.waitFor(() => expect(document.activeElement).toBe(split));
  });

  it('focuses the shown view when an install fails and the control that had focus has gone (Ruling 39)', async () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    const view = {
      dispatch: vi.fn(),
      scrollSnapshot: vi.fn(),
      focus: vi.fn(),
      scrollDOM: document.createElement('div'),
      state: { doc: { length: 3 }, facet: () => [] },
    } as unknown as EditorView;
    onTestFinished(registerView(a.id, a.id, view));
    fake.active = a.id;
    const { getByRole } = render(App);
    updates.send(ready);
    flushSync();
    // Shown only while the update is ready, so it is gone once the install starts.
    getByRole('button', { name: 'Update ready: restart' }).focus();

    updates.send({ ...ready, status: 'installing', revision: 4 });
    flushSync();
    updates.send({ ...ready, revision: 5 });
    flushSync();

    await vi.waitFor(() => expect(view.focus).toHaveBeenCalledOnce());
  });

  it('refuses to close the window while the update installs, and closes again if it fails (Ruling 353)', async () => {
    render(App);
    updates.send({ ...ready, status: 'installing', revision: 4 });
    flushSync();
    const refused = { preventDefault: vi.fn() };
    await fake.closeHandler!(refused);
    expect(refused.preventDefault).toHaveBeenCalledOnce();
    expect(handleCloseRequested).not.toHaveBeenCalled();

    updates.send({ ...ready, revision: 5 });
    flushSync();
    const allowed = { preventDefault: vi.fn() };
    await fake.closeHandler!(allowed);
    expect(allowed.preventDefault).not.toHaveBeenCalled();
    expect(handleCloseRequested).toHaveBeenCalledWith(allowed, expect.anything());
  });

  it("never clips the empty window's link: the notice gives way (spec item 4c)", () => {
    const css = readSource('src/App.svelte');
    expect(css).toMatch(/\.update \{[^}]*flex: none/);
    expect(css).toMatch(/\.notice-text \{[^}]*min-width: 0[^}]*overflow: hidden[^}]*white-space: nowrap[^}]*text-overflow: ellipsis/);
  });

  it("makes the empty window's Update ready: restart at least 24 px tall, as in the status bar (Ruling 195)", () => {
    expect(cssRule(readSource('src/App.svelte'), '.update')).toMatch(/min-height: 24px;/);
  });

  it("keeps a 24 px target when the empty window's notice is a button (Ruling 57)", () => {
    expect(readSource('src/App.svelte')).toMatch(/button\.notice-text \{[^}]*min-width: 24px/);
  });

  it('shows it in the empty window too, which has no status bar', async () => {
    const { container, getByRole } = render(App);
    expect(container.querySelector('footer')).toBeNull();

    updates.send(ready);
    flushSync();
    const button = getByRole('button', { name: 'Update ready: restart' });
    expect(button.closest('footer')?.classList.contains('notice-bar')).toBe(true);
    await fireEvent.click(button);

    expect(restartToUpdate).toHaveBeenCalledOnce();
  });
});

describe('App update bar (spec item 4)', () => {
  const ready = updateState({ status: 'ready', version: '0.2.1', appVersion: '0.2.0', lastChecked: 1, revision: 3 });
  const bar = (container: HTMLElement) => container.querySelector('.update-banner');
  const link = { name: 'Update ready: restart' };

  function docWindow() {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    return render(App);
  }

  beforeEach(() => {
    vi.mocked(restartToUpdate).mockClear();
    vi.mocked(dismissUpdate).mockClear();
  });

  it('shows the version above the work area once the update is ready', () => {
    const { container } = docWindow();
    updates.send({ ...ready, status: 'downloading' });
    flushSync();
    expect(bar(container)).toBeNull();

    updates.send({ ...ready, revision: 4 });
    flushSync();

    expect(bar(container)?.textContent).toContain('Lintel 0.2.1 is ready to install.');
    expect(bar(container)?.nextElementSibling?.classList.contains('work')).toBe(true);
  });

  it('Restart now runs the same path as the status-bar link, and Cancel leaves both', async () => {
    const { container, getByRole } = docWindow();
    updates.send(ready);
    flushSync();

    await fireEvent.click(getByRole('button', { name: 'Restart now' }));
    await fireEvent.click(getByRole('button', link));

    expect(restartToUpdate).toHaveBeenCalledTimes(2);
    const [fromBar, fromLink] = vi.mocked(restartToUpdate).mock.calls;
    expect(fromBar[0]).toBeDefined();
    expect(fromBar).toEqual(fromLink);
    // The round was cancelled: the state stays ready, so the bar and link stay.
    expect(bar(container)).not.toBeNull();
    expect(getByRole('button', link)).toBeTruthy();
  });

  it('Later asks Rust to hide the bar; once it says so the bar goes and the link stays', async () => {
    const { container, getByRole } = docWindow();
    updates.send(ready);
    flushSync();

    await fireEvent.click(getByRole('button', { name: 'Later' }));
    expect(dismissUpdate).toHaveBeenCalledOnce();
    expect(restartToUpdate).not.toHaveBeenCalled();
    updates.send({ ...ready, dismissed: true, revision: 4 });
    flushSync();

    expect(bar(container)).toBeNull();
    expect(getByRole('button', link)).toBeTruthy();
  });

  it('a window opened after Later shows no bar, only the link', () => {
    const { container, getByRole } = docWindow();

    updates.send({ ...ready, dismissed: true });
    flushSync();

    expect(bar(container)).toBeNull();
    expect(getByRole('button', link)).toBeTruthy();
  });

  it('shows the bar in the empty window too, above its notice-bar link', async () => {
    const { container, getByRole } = render(App);

    updates.send(ready);
    flushSync();
    await fireEvent.click(getByRole('button', { name: 'Restart now' }));

    expect(bar(container)).not.toBeNull();
    expect(getByRole('button', link).closest('footer')?.classList.contains('notice-bar')).toBe(true);
    expect(restartToUpdate).toHaveBeenCalledOnce();
  });

  // Every restartToUpdate call joins one round, as the real one does, until finish().
  function holdRestart(): () => void {
    let finish = () => {};
    const round = new Promise<void>((resolve) => (finish = resolve));
    const release = () => void vi.mocked(restartToUpdate).mockImplementation(async () => {});
    vi.mocked(restartToUpdate).mockImplementation(() => round);
    onTestFinished(release);
    return () => {
      release();
      finish();
    };
  }

  it('turns Restart now off while its round runs, whichever way the round was asked for', async () => {
    const finish = holdRestart();
    const { getByRole } = docWindow();
    updates.send(ready);
    flushSync();
    const restart = () => getByRole('button', { name: 'Restart now' }) as HTMLButtonElement;

    await fireEvent.click(restart());
    expect(restart().disabled).toBe(true);
    await fireEvent.click(getByRole('button', link));
    updates.restartRequest();
    flushSync();
    expect(restart().disabled).toBe(true);

    finish();
    await vi.waitFor(() => expect(restart().disabled).toBe(false));
    vi.mocked(restartToUpdate).mockClear();
    await fireEvent.click(restart());
    expect(restartToUpdate).toHaveBeenCalledOnce();
  });

  it("turns Restart now off in the empty window while its link's round runs", async () => {
    const finish = holdRestart();
    const { getByRole } = render(App);
    updates.send(ready);
    flushSync();
    const emptyLink = () => getByRole('button', link);
    const restart = () => getByRole('button', { name: 'Restart now' }) as HTMLButtonElement;
    expect(emptyLink().closest('footer')?.classList.contains('notice-bar')).toBe(true);

    await fireEvent.click(emptyLink());
    expect(restart().disabled).toBe(true);

    finish();
    await vi.waitFor(() => expect(restart().disabled).toBe(false));
    vi.mocked(restartToUpdate).mockClear();
    await fireEvent.click(emptyLink());
    expect(restartToUpdate).toHaveBeenCalledOnce();
  });

  it("runs the restart when Settings' Restart now picks this window, by its own label", () => {
    fake.label = 'w-3';
    docWindow();
    expect(listenForRestartRequests).toHaveBeenCalledWith('w-3', expect.any(Function));

    updates.restartRequest();

    expect(restartToUpdate).toHaveBeenCalledOnce();
    expect(vi.mocked(restartToUpdate).mock.calls[0][0]).toBeDefined();
  });
});

describe('App Show Sidebar tick (Ruling 120)', () => {
  it('ticks Show Sidebar to match this window when it gains focus', async () => {
    render(App);
    await vi.waitFor(() => expect(fake.focusHandler).not.toBeNull());

    sidebar.visible = false;
    fake.focusHandler!({ payload: false });
    expect(setSidebarChecked).not.toHaveBeenCalled();

    fake.focusHandler!({ payload: true });
    expect(setSidebarChecked).toHaveBeenCalledWith(false);
  });
});

describe('App with several windows (M4.3)', () => {
  it('listens for moved docs and for reveals once the workspace is mounted', () => {
    render(App);

    expect(listenForAdoption).toHaveBeenCalledOnce();
    expect(listenForReveal).toHaveBeenCalledOnce();
    expect(vi.mocked(listenForReveal).mock.calls[0][0]).toHaveProperty('activeDocId');
  });

  it('moves tabs dragged out of the window, and stops when the window goes (M5.2)', () => {
    fake.stopDragOut = vi.fn();
    const { unmount } = render(App);
    expect(listenForDragOut).toHaveBeenCalledOnce();

    unmount();
    expect(fake.stopDragOut).toHaveBeenCalledOnce();
  });

  it("reads the menu's shortcuts from the page, and stops when the window goes (v0.2 Ruling 58)", () => {
    const table = [{ id: 'save', accelerator: 'CmdOrCtrl+S', action: () => {} }];
    vi.mocked(menuShortcuts).mockReturnValueOnce(table);
    fake.stopMenuKeys = vi.fn();
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)');
    onTestFinished(() => agent.mockRestore());
    const { unmount } = render(App);
    const [handlers, platform] = vi.mocked(menuShortcuts).mock.calls[0];
    expect(handlers).toHaveProperty('save');
    expect(platform).toBe('linux');
    expect(listenMenuKeys).toHaveBeenCalledExactlyOnceWith(table, 'linux');

    unmount();
    expect(fake.stopMenuKeys).toHaveBeenCalledOnce();
  });

  it("removes the lint list's Escape listener when the window goes", () => {
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(App);
    const keydowns = added.mock.calls.filter(([type]) => type === 'keydown').map(([, fn]) => fn);
    expect(keydowns.length).toBeGreaterThan(0);

    unmount();
    const gone = removed.mock.calls.filter(([type]) => type === 'keydown').map(([, fn]) => fn);
    for (const fn of keydowns) expect(gone).toContain(fn);
  });

  it('keeps an unhandled Escape from leaving full screen, and stops when the window goes (Ruling 73)', () => {
    fake.stopEscape = vi.fn();
    const { unmount } = render(App);
    expect(keepUnhandledEscape).toHaveBeenCalledExactlyOnceWith(currentPlatform());

    unmount();
    expect(fake.stopEscape).toHaveBeenCalledOnce();
  });

  it.each([
    ['Mozilla/5.0 (X11; Linux x86_64)', 'Linux'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Windows'],
  ])('fills browser-started prints with the active doc on %s, and stops when the window goes (Ruling 10)', (ua) => {
    fake.stopPrint = vi.fn();
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
    onTestFinished(() => agent.mockRestore());
    const { unmount } = render(App);
    expect(listenBrowserPrint).toHaveBeenCalledOnce();
    expect(vi.mocked(listenBrowserPrint).mock.calls[0][0]()).toBeUndefined();
    // v0.2.2 Ruling 25: no active pane, so no preview to copy.
    expect(vi.mocked(listenBrowserPrint).mock.calls[0][1]!()).toBeNull();

    unmount();
    expect(fake.stopPrint).toHaveBeenCalledOnce();
  });

  it('does not listen for browser prints on macOS, where WebKit prints through printDoc', () => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    onTestFinished(() => agent.mockRestore());
    const { unmount } = render(App);
    expect(listenBrowserPrint).not.toHaveBeenCalled();
    unmount();
  });

  it('takes the app menu when the window gains focus, not when it loses it (Ruling 188)', async () => {
    render(App);
    await vi.waitFor(() => expect(fake.focusHandler).not.toBeNull());

    fake.focusHandler!({ payload: false });
    expect(takeAppMenu).not.toHaveBeenCalled();
    fake.focusHandler!({ payload: true });
    expect(takeAppMenu).toHaveBeenCalledOnce();
  });
});

describe('App sidebar (v0.2 items 7, 8; sidebar spec item 1)', () => {
  const column = (container: HTMLElement) => container.querySelector<HTMLElement>('.sidebar');
  function headings(id: string, text: string) {
    outlineSources.set(id, { headings: [{ level: 1, text, id: 'h', line: 1 }], activeLine: 1, pick: vi.fn() });
  }

  it("puts the sidebar first in the work area, left of the dock, for the active tab's headings", () => {
    const a = createDoc({ path: '/a.md', raw: '# A\n', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/b.md', raw: '# B\n', hash: 'h', mode: 'edit' });
    headings(a.id, 'A');
    headings(b.id, 'B');
    fake.active = a.id;
    const { container } = render(App);

    const work = container.querySelector('.work')!;
    expect(work.firstElementChild).toBe(column(container));
    expect(column(container)?.nextElementSibling?.firstElementChild?.classList.contains('dock')).toBe(true);
    expect(column(container)?.textContent).toContain('A');

    setActive(b.id);
    expect(column(container)?.textContent).toContain('B');
  });

  // Replaces Ruling 9 of the v0.2 ledger, which hid the column in an empty window.
  it('keeps the sidebar in an empty window, with the empty state wholly right of it (frames 3, 4)', async () => {
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(getByRole('button', { name: 'Open a file' })).toBeTruthy());

    const side = column(container)!;
    expect(side).not.toBeNull();
    expect(side.textContent).toContain('Open a document to see its outline.');
    const empty = container.querySelector('.empty-state')!;
    const wrapper = side.nextElementSibling!;
    expect(empty.parentElement).toBe(wrapper);
    expect(wrapper.parentElement?.classList.contains('work')).toBe(true);
    expect(wrapper.querySelector('.dock')).not.toBeNull();
    expect(side.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(side.contains(empty)).toBe(false);
  });

  it('gives the dock and the empty state one box that takes the rest of the row', () => {
    const css = readSource('src/App.svelte').replace(/\r\n/g, '\n');
    const rule = cssRule(css, '.main-area');
    expect(rule).toMatch(/position: relative;/);
    expect(rule).toMatch(/flex: 1;/);
    expect(rule).toMatch(/min-width: 0;/);
  });

  it('starts at the top of the work area with the toolbar hidden too', () => {
    settings.showToolbar = false;
    const a = createDoc({ path: '/a.md', raw: '# A\n', hash: 'h', mode: 'edit' });
    headings(a.id, 'A');
    fake.active = a.id;
    const { container } = render(App);

    expect(container.querySelector('.app')?.firstElementChild?.classList.contains('work')).toBe(true);
    expect(container.querySelector('.work')?.firstElementChild).toBe(column(container));
  });

  it('keeps Sidebar pressed while the sidebar is folded (Ruling 9 of the v0.2 ledger)', async () => {
    const a = createDoc({ path: '/a.md', raw: '# A\n', hash: 'h', mode: 'edit' });
    headings(a.id, 'A');
    fake.active = a.id;
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"][aria-label="Window"]')).not.toBeNull());

    await fireEvent.click(getByRole('button', { name: 'Fold Sidebar' }));

    expect(getByRole('button', { name: 'Unfold Sidebar' })).toBeTruthy();
    const pressed = container.querySelector('[aria-label="Window"] button[aria-label="Sidebar"]');
    expect(pressed?.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('App View > Files and Outline (sidebar spec item 3)', () => {
  it("shows a hidden, folded sidebar in Outline, unfolded in Files, focuses Files' stop and ticks Show Sidebar", async () => {
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(vi.mocked(menuShortcuts).mock.lastCall).toBeDefined());
    Object.assign(sidebar, { visible: false, folded: true, mode: 'outline' });
    flushSync();
    expect(container.querySelector('.sidebar')).toBeNull();

    vi.mocked(menuShortcuts).mock.lastCall![0].showFiles();

    await vi.waitFor(() => expect(document.activeElement).toBe(getByRole('button', { name: 'Open Folder…' })));
    expect({ visible: sidebar.visible, folded: sidebar.folded, mode: sidebar.mode }).toEqual({
      visible: true,
      folded: false,
      mode: 'files',
    });
    expect(setSidebarChecked).toHaveBeenLastCalledWith(true);
  });

  it('focuses the current heading from View > Outline', async () => {
    const a = createDoc({ path: '/a.md', raw: '# A\n', hash: 'h', mode: 'edit' });
    outlineSources.set(a.id, { headings: [{ level: 1, text: 'Intro', id: 'h', line: 1 }], activeLine: 1, pick: vi.fn() });
    fake.active = a.id;
    const { getByRole } = render(App);
    await vi.waitFor(() => expect(vi.mocked(menuShortcuts).mock.lastCall).toBeDefined());
    Object.assign(sidebar, { folded: true, mode: 'files' });
    flushSync();

    vi.mocked(menuShortcuts).mock.lastCall![0].showOutline();

    await vi.waitFor(() => expect(document.activeElement).toBe(getByRole('link', { name: 'Intro, heading level 1' })));
    expect({ folded: sidebar.folded, mode: sidebar.mode }).toEqual({ folded: false, mode: 'outline' });
  });
});

describe('App outline column beside real tab groups (v0.2 items 7, 8)', () => {
  const column = () => document.querySelector<HTMLElement>('.app .sidebar');
  const link = (text: string) => [...(column()?.querySelectorAll('a') ?? [])].find((a) => a.textContent === text);
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  };

  beforeEach(() => {
    fake.realWorkspace = true;
  });

  async function app() {
    const view = render(App);
    await vi.waitFor(() => expect(view.container.querySelector('[role="toolbar"][aria-label="Window"]')).not.toBeNull());
    const ws = fake.workspace as Workspace;
    return { ...view, ws };
  }

  function doc(name: string, raw = `# ${name}\n\ntext\n\n## ${name} two\n`) {
    return createDoc({ path: `/notes/${name}.md`, raw, hash: 'h', mode: 'split' });
  }

  it('after Split Down, is one outline left of the dock and below the toolbar, in no pane', async () => {
    const { container, getByRole, ws } = await app();
    const [a, b] = [doc('a'), doc('b')];
    ws.openDoc(a);
    ws.openDoc(b);
    await vi.waitFor(() => expect(getByRole('button', { name: 'Split Down' }).getAttribute('aria-disabled')).toBe('false'));

    await fireEvent.click(getByRole('button', { name: 'Split Down' }));
    await vi.waitFor(() => expect(ws.groupCount()).toBe(2));
    await vi.waitFor(() => expect(link('b two')).toBeDefined());

    const outlines = container.querySelectorAll('nav[aria-label="Outline"]');
    expect(outlines).toHaveLength(1);
    const col = outlines[0].closest('.sidebar')!;
    expect(col.parentElement?.classList.contains('work')).toBe(true);
    expect(col.nextElementSibling?.firstElementChild?.classList.contains('dock')).toBe(true);
    expect(col.parentElement?.previousElementSibling?.getAttribute('aria-label')).toBe('Window');
    expect(col.closest('[data-doc-pane], .dv-groupview')).toBeNull();
  });

  // v0.2.2 M3.2, Ruling 25: otherwise print renders the doc again, without its diagrams.
  it('gives browser prints the active preview only in Read or Split, up to date and in the light theme', async () => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)');
    onTestFinished(() => agent.mockRestore());
    onTestFinished(() => applyTheme({ ...settings, theme: 'light' }, false));
    applyTheme({ ...settings, theme: 'light' }, false);
    const { ws } = await app();
    const a = doc('a');
    ws.openDoc(a);
    const printable = vi.mocked(listenBrowserPrint).mock.calls[0][1]!;
    const preview = () => document.querySelector<HTMLElement>(`[data-doc-pane="${ws.activePanelId()}"] .preview`);
    await vi.waitFor(() => expect(preview()).not.toBeNull());
    expect(printable()).toBe(preview());

    // Split renders an edit after a pause; until then the preview shows the old text.
    a.text += 'more\n';
    flushSync();
    expect(printable()).toBeNull();
    await vi.waitFor(() => expect(printable()).toBe(preview()));

    a.mode = 'edit';
    flushSync();
    expect(printable()).toBeNull();
    a.mode = 'read';
    flushSync();
    expect(printable()).toBe(preview());

    applyTheme({ ...settings, theme: 'dark' }, false);
    expect(printable()).toBeNull();
  });

  it('follows the active tab from group to group', async () => {
    const { ws } = await app();
    const [a, b] = [doc('a'), doc('b')];
    ws.openDoc(a);
    ws.openDoc(b);
    ws.split(b.id, 'right');
    await vi.waitFor(() => expect(link('b two')).toBeDefined());

    ws.activate(a.id);
    await vi.waitFor(() => expect(link('a two')).toBeDefined());
    expect(link('b two')).toBeUndefined();

    ws.activate(b.id);
    await vi.waitFor(() => expect(link('b two')).toBeDefined());
  });

  // Without Ruling 195's guards: the column is outside every group, so dockview never sees these.
  it('picks a heading in the active doc and leaves the active group alone', async () => {
    const { ws } = await app();
    const [a, b] = [doc('a'), doc('b')];
    ws.openDoc(a);
    ws.openDoc(b, { referenceId: a.id, direction: 'right' });
    await vi.waitFor(() => expect(link('b two')).toBeDefined());
    const target = link('b two')!;

    // As a browser does: a press focuses the link unless its mousedown is cancelled.
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    target.dispatchEvent(down);
    if (!down.defaultPrevented) target.focus();
    await settle();
    (link('b two') ?? target).click();
    await settle();

    expect(ws.activeDocId()).toBe(b.id);
    const editor = document.querySelector(`[data-doc-pane="${b.id}"] .cm-editor`) as HTMLElement;
    const view = EditorView.findFromDOM(editor)!;
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it('leaves the active group alone when the keyboard moves into the column', async () => {
    const { ws } = await app();
    const [a, b] = [doc('a'), doc('b')];
    ws.openDoc(a);
    ws.openDoc(b);
    ws.split(b.id, 'right');
    await vi.waitFor(() => expect(link('b two')).toBeDefined());

    link('b two')!.focus();
    await settle();

    expect(ws.activeDocId()).toBe(b.id);
    expect(link('b two')).toBeDefined();
  });
});

describe('App View > Split (spec item 11)', () => {
  it('enables Split Right and Split Down on a tab alone in its group, and greys them out with no tab (spec item 11)', async () => {
    fake.realWorkspace = true;
    render(App);
    await vi.waitFor(() => expect(fake.workspace).not.toBeNull());
    expect(setSplitEnabled).toHaveBeenLastCalledWith(false);
    const ws = fake.workspace as Workspace;
    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });

    ws.openDoc(a);
    await vi.waitFor(() => expect(setSplitEnabled).toHaveBeenLastCalledWith(true));

    await ws.closeDoc(a.id);
    await vi.waitFor(() => expect(setSplitEnabled).toHaveBeenLastCalledWith(false));
  });

  it('greys them out with no tab open, and sets them again when the window gains focus', async () => {
    render(App);
    expect(setSplitEnabled).toHaveBeenLastCalledWith(false);
    await vi.waitFor(() => expect(fake.focusHandler).not.toBeNull());
    vi.mocked(setSplitEnabled).mockClear();

    fake.focusHandler!({ payload: true });
    expect(setSplitEnabled).toHaveBeenCalledWith(false);
  });
});

describe('App Window menu tab items (spec item 8)', () => {
  const fileTab = { hasTab: true, hasPath: true, pinned: false, hasRight: false, tooLarge: false };

  it('follows the active tab, the tabs to its right and its pin (Ruling 81)', async () => {
    fake.realWorkspace = true;
    render(App);
    await vi.waitFor(() => expect(fake.workspace).not.toBeNull());
    expect(setTabMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ hasTab: false }));
    const ws = fake.workspace as Workspace;
    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });

    ws.openDoc(a);
    ws.openDoc(b);
    await vi.waitFor(() => expect(setTabMenuState).toHaveBeenLastCalledWith({ ...fileTab, hasPath: false }));
    ws.activate(a.id);
    await vi.waitFor(() => expect(setTabMenuState).toHaveBeenLastCalledWith({ ...fileTab, hasRight: true }));
    ws.setPinned(a.id, true);
    await vi.waitFor(() =>
      expect(setTabMenuState).toHaveBeenLastCalledWith({ ...fileTab, hasRight: true, pinned: true }),
    );
    // The active tab stays; only the layout changes.
    await ws.closeDoc(b.id);
    await vi.waitFor(() => expect(setTabMenuState).toHaveBeenLastCalledWith({ ...fileTab, pinned: true }));
    await ws.closeDoc(a.id);
    await vi.waitFor(() => expect(setTabMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ hasTab: false })));
  });

  it('keeps focus in the editor of a tab that Pin Tab moves (Ruling 94)', async () => {
    fake.realWorkspace = true;
    render(App);
    await vi.waitFor(() => expect(fake.workspace).not.toBeNull());
    const ws = fake.workspace as Workspace;
    const [a, b, c] = ['a', 'b', 'c'].map((name) =>
      createDoc({ path: `/notes/${name}.md`, raw: `# ${name}\n`, hash: 'h', mode: 'edit' }),
    );
    ws.openDoc(a);
    ws.openDoc(b);
    ws.openDoc(c);
    const inC = () => document.activeElement?.closest(`[data-doc-pane="${c.id}"] .cm-editor`) ?? null;
    await vi.waitFor(() => expect(inC()).not.toBeNull());

    vi.mocked(menuShortcuts).mock.lastCall![0].tabAction('tab-pin');

    await vi.waitFor(() => expect(c.pinned).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inC()).not.toBeNull();
  });

  describe('Pin Tab and focus (Ruling 99)', () => {
    async function threeTabs(mode: ViewMode) {
      fake.realWorkspace = true;
      const view = render(App);
      await vi.waitFor(() => expect(fake.workspace).not.toBeNull());
      const ws = fake.workspace as Workspace;
      const [a, b, c] = ['a', 'b', 'c'].map((name) =>
        createDoc({ path: `/notes/${name}.md`, raw: `# ${name}\n`, hash: 'h', mode }),
      );
      for (const doc of [a, b, c]) ws.openDoc(doc);
      const inC = (inside: string) => document.activeElement?.closest(`[data-doc-pane="${c.id}"] ${inside}`) ?? null;
      return { ...view, ws, c, inC };
    }
    const afterMoves = () => new Promise((resolve) => setTimeout(resolve, 20));

    it('puts focus in the shown view when the right-click menu pins the focused tab, which moves', async () => {
      const { ws, c, inC } = await threeTabs('edit');
      await vi.waitFor(() => expect(inC('.cm-editor')).not.toBeNull());
      const tab = document.querySelector<HTMLElement>(`.lintel-tab[data-doc-id="${c.id}"]`)!.closest<HTMLElement>('.dv-tab')!;
      tab.focus();
      expect(document.activeElement).toBe(tab);

      ws.setPinned(c.id, true); // as the right-click menu's Pin Tab does
      await afterMoves();

      expect(inC('.cm-editor')).not.toBeNull();
    });

    it('leaves focus on a status bar button when the active tab is pinned', async () => {
      const { ws, c, inC, getByRole } = await threeTabs('edit');
      await vi.waitFor(() => expect(inC('.cm-editor')).not.toBeNull());
      (lintIssues as Map<string, LintIssue[] | null>).set(c.id, []);
      const lint = await vi.waitFor(() => getByRole('button', { name: '0 lint warnings' }));
      lint.focus();

      ws.setPinned(c.id, true);
      await afterMoves();

      expect(document.activeElement).toBe(lint);
    });

    it('keeps focus in the preview of a tab in Read that Pin Tab moves', async () => {
      const { c, inC } = await threeTabs('read');
      await vi.waitFor(() => expect(inC('')).not.toBeNull());
      expect(inC('.cm-editor')).toBeNull();
      const before = document.activeElement;

      vi.mocked(menuShortcuts).mock.lastCall![0].tabAction('tab-pin');
      await vi.waitFor(() => expect(c.pinned).toBe(true));
      await afterMoves();

      expect(document.activeElement).toBe(before);
    });
  });

  describe('Open in New Window above the move limit (Ruling 95)', () => {
    const LIMIT = 10_000_000;
    function activeDoc() {
      const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
      fake.active = a.id;
      render(App);
      return a;
    }

    it('works out a small doc from its length, without encoding it, as you type', async () => {
      const a = activeDoc();
      vi.mocked(tooLargeToMove).mockClear();

      a.text = 'one';
      a.text = 'one two';
      flushSync();

      expect(tooLargeToMove).not.toHaveBeenCalled();
      expect(setTabMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ hasTab: true, tooLarge: false }));
    });

    it('never encodes a small doc, even after the pause in typing', async () => {
      const a = activeDoc();
      vi.mocked(tooLargeToMove).mockClear();

      a.text = 'one two';
      flushSync();
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(tooLargeToMove).not.toHaveBeenCalled();
    });

    it('greys it out at once, without encoding, once the text is longer than the limit', async () => {
      const a = activeDoc();
      vi.mocked(tooLargeToMove).mockClear();

      a.text = 'x'.repeat(LIMIT + 1);
      flushSync();

      expect(setTabMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ tooLarge: true }));
      expect(tooLargeToMove).not.toHaveBeenCalled();
    });

    it('encodes a doc near the limit once, 250 ms after the last change, and greys the item out', async () => {
      const a = activeDoc();
      vi.mocked(tooLargeToMove).mockClear();
      vi.mocked(tooLargeToMove).mockReturnValue(true);
      onTestFinished(() => void vi.mocked(tooLargeToMove).mockReset());

      a.text = 'x'.repeat(4_000_000);
      flushSync();
      a.text = 'x'.repeat(4_000_001);
      flushSync();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(tooLargeToMove).not.toHaveBeenCalled();
      expect(setTabMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ tooLarge: false }));

      await vi.waitFor(() => expect(setTabMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ tooLarge: true })));
      expect(tooLargeToMove).toHaveBeenCalledOnce();
    });

    it('stops its check when the window closes', async () => {
      const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
      fake.active = a.id;
      const { unmount } = render(App);
      vi.mocked(tooLargeToMove).mockClear();

      a.text = 'x'.repeat(4_000_000);
      flushSync();
      unmount();
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(tooLargeToMove).not.toHaveBeenCalled();
    });
  });

  it('focuses the active editor after Close Other Tabs, and Open a file after Close All Tabs (Ruling 84)', async () => {
    fake.realWorkspace = true;
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(container.querySelector('[role="toolbar"][aria-label="Window"]')).not.toBeNull());
    const ws = fake.workspace as Workspace;
    const a = createDoc({ path: '/notes/a.md', raw: '# a\n', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/notes/b.md', raw: '# b\n', hash: 'h', mode: 'edit' });
    ws.openDoc(a);
    ws.openDoc(b);
    await vi.waitFor(() => expect(document.activeElement?.closest(`[data-doc-pane="${b.id}"]`)).not.toBeNull());
    const h = vi.mocked(menuShortcuts).mock.lastCall![0];
    const elsewhere = container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Window"] button')!;

    elsewhere.focus();
    h.tabAction('tab-close-others');
    await vi.waitFor(() => expect(docs.has(a.id)).toBe(false));
    await vi.waitFor(() => expect(document.activeElement?.closest(`[data-doc-pane="${b.id}"]`)).not.toBeNull());

    elsewhere.focus();
    h.tabAction('tab-close-all');
    await vi.waitFor(() => expect(document.activeElement).toBe(getByRole('button', { name: 'Open a file' })));
  });
});

describe('App window toolbar (v0.2 items 5, 6)', () => {
  const toolbar = (container: HTMLElement) => container.querySelector('[role="toolbar"][aria-label="Window"]');
  const button = (container: HTMLElement, name: string) =>
    toolbar(container)?.querySelector(`button[aria-label="${name}"]`) as HTMLButtonElement | null;

  it('puts the toolbar in its own row above the tab groups', async () => {
    const { container } = render(App);

    await vi.waitFor(() => expect(toolbar(container)).not.toBeNull());
    expect(container.querySelector('.app')?.firstElementChild).toBe(toolbar(container));
    expect(toolbar(container)?.nextElementSibling?.classList.contains('work')).toBe(true);
  });

  it('enables the split buttons on a lone tab, exactly when View > Split Right and Split Down are', async () => {
    fake.realWorkspace = true;
    const { container } = render(App);
    await vi.waitFor(() => expect(toolbar(container)).not.toBeNull());
    const splitsEnabled = () => [button(container, 'Split Right')!, button(container, 'Split Down')!].map((b) => b.getAttribute('aria-disabled') !== 'true');
    const ws = fake.workspace as Workspace;
    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
    expect(splitsEnabled()).toEqual([false, false]);

    ws.openDoc(a);
    await vi.waitFor(() => expect(splitsEnabled()).toEqual([true, true]));
    expect(setSplitEnabled).toHaveBeenLastCalledWith(true);

    await ws.closeDoc(a.id);
    await vi.waitFor(() => expect(splitsEnabled()).toEqual([false, false]));
    expect(setSplitEnabled).toHaveBeenLastCalledWith(false);
  });

  it('presses Sidebar while this window shows its sidebar, and toggles it (sidebar spec item 2)', async () => {
    const { container } = render(App);
    await vi.waitFor(() => expect(toolbar(container)).not.toBeNull());
    expect(button(container, 'Sidebar')?.getAttribute('aria-pressed')).toBe('true');

    sidebar.visible = false;
    flushSync();
    expect(button(container, 'Sidebar')?.getAttribute('aria-pressed')).toBe('false');

    await fireEvent.click(button(container, 'Sidebar')!);
    await vi.waitFor(() => expect(sidebar.visible).toBe(true));
    expect(button(container, 'Sidebar')?.getAttribute('aria-pressed')).toBe('true');
    expect(setSidebarChecked).toHaveBeenLastCalledWith(true);
  });

  it('hides the toolbar while Show Toolbar is off, and follows a change saved in another window', async () => {
    const actual = await vi.importActual<typeof import('./lib/settings/settings.svelte')>(
      './lib/settings/settings.svelte',
    );
    vi.mocked(onSettingsChanged).mockImplementation(actual.onSettingsChanged);
    onTestFinished(() => {
      vi.mocked(onSettingsChanged).mockImplementation(() => () => {});
    });
    const { container } = render(App);
    await vi.waitFor(() => expect(toolbar(container)).not.toBeNull());
    await vi.waitFor(() => expect(onSettingsChanged).toHaveBeenCalled());
    await eventModule.emit('lintel://settings-changed', { revision: nextSettingsRevision(), changes: { showToolbar: false } });
    await vi.waitFor(() => expect(toolbar(container)).toBeNull());
    expect(settings.showToolbar).toBe(false);

    await eventModule.emit('lintel://settings-changed', { revision: nextSettingsRevision(), changes: { showToolbar: true } });
    await vi.waitFor(() => expect(toolbar(container)).not.toBeNull());
  });
});

describe('App theme (Ruling 128)', () => {
  it('leaves the restored theme alone until the stored settings load, then applies them (Ruling 150)', async () => {
    let finishLoad = () => {};
    vi.mocked(loadSettings).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishLoad = () => {
            settings.theme = 'dark';
            settings.fontSize = 20;
            resolve(settings);
          };
        }),
    );
    render(App);
    const root = document.documentElement;
    // No defaults painted over what main.ts restored: a forced theme would flash.
    expect(root.dataset.theme).toBeUndefined();
    expect(root.style.getPropertyValue('--size-read')).toBe('');

    finishLoad();

    await vi.waitFor(() => expect(root.dataset.theme).toBe('dark'));
    expect(root.style.getPropertyValue('--bg')).toBe('#181817');
    expect(root.style.getPropertyValue('--size-edit')).toBe('18px');
  });
});

describe('App UI language (spec items 4 and 5)', () => {
  const xa = pseudoLocalize(en);

  beforeEach(() => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: xa });
    // An earlier test may leave a load that never ends.
    vi.mocked(loadSettings).mockImplementation(async () => settings);
  });
  afterEach(() => setUiLanguage('en'));

  async function realSettingsEvents() {
    const actual = await vi.importActual<typeof import('./lib/settings/settings.svelte')>('./lib/settings/settings.svelte');
    vi.mocked(onSettingsChanged).mockImplementation(actual.onSettingsChanged);
    onTestFinished(() => {
      vi.mocked(onSettingsChanged).mockImplementation(() => () => {});
    });
    return actual;
  }

  const chooseLanguage = (language: string) =>
    eventModule.emit('lintel://settings-changed', { revision: nextSettingsRevision(), changes: { ui: { language } } });

  it("relabels an open doc's editor in place when the language changes in any window", async () => {
    await realSettingsEvents();
    fake.realWorkspace = true;
    const { getByRole } = render(App);
    await vi.waitFor(() => expect(onSettingsChanged).toHaveBeenCalled());
    const a = createDoc({ path: '/a.md', raw: '# A\n', hash: 'h', mode: 'edit' });
    (fake.workspace as Workspace).openDoc(a);
    const editor = await vi.waitFor(() => getByRole('textbox', { name: 'a.md, Markdown source' }));
    const pseudoName = (xa['a11y.editorName'] as string).replace('{title}', 'a.md');

    // Emitted until heard: App subscribes once its settings load.
    await vi.waitFor(async () => {
      await chooseLanguage('en-XA');
      expect(getByRole('textbox', { name: pseudoName })).toBe(editor);
    });
    expect(document.documentElement.lang).toBe('en-XA');
  });

  it("relabels an open editor's search panel when the language changes in any window (Ruling 49)", async () => {
    await realSettingsEvents();
    fake.realWorkspace = true;
    const { getByRole } = render(App);
    await vi.waitFor(() => expect(onSettingsChanged).toHaveBeenCalled());
    const a = createDoc({ path: '/a.md', raw: '# A\n', hash: 'h', mode: 'edit' });
    (fake.workspace as Workspace).openDoc(a);
    const editor = await vi.waitFor(() => getByRole('textbox', { name: 'a.md, Markdown source' }));
    const view = EditorView.findFromDOM(editor.closest<HTMLElement>('.cm-editor')!)!;
    openSearchPanel(view);
    const nextButton = () => view.dom.querySelector('.cm-search button[name=next]')?.textContent;
    expect(nextButton()).toBe('next');

    await vi.waitFor(async () => {
      await chooseLanguage('en-XA');
      expect(nextButton()).toBe(xa['cm.next']);
    });
  });

  it('asks the menu bar to relabel in the new language when it changes in any window (Ruling 30)', async () => {
    await realSettingsEvents();
    const heardIn: string[] = [];
    vi.mocked(relabelAppMenu).mockImplementation(() => void heardIn.push(uiLanguage.tag));
    onTestFinished(() => void vi.mocked(relabelAppMenu).mockReset());
    render(App);
    await vi.waitFor(() => expect(syncAppMenu).toHaveBeenCalled());

    await vi.waitFor(async () => {
      await chooseLanguage('en-XA');
      expect(heardIn).toContain('en-XA');
    });
  });

  // dockview speaks its own stored copy of the title, not the live one.
  it('names each closed Untitled tab, in every group, in the new language after a switch', async () => {
    await realSettingsEvents();
    fake.realWorkspace = true;
    render(App);
    await vi.waitFor(() => expect(onSettingsChanged).toHaveBeenCalled());
    untitledCounter.n = 0;
    const untitled = () => createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    const [a, b, c] = [untitled(), untitled(), untitled()];
    const ws = fake.workspace as Workspace;
    ws.openDoc(a);
    ws.openDoc(b);
    // In a second group, and active, so a refresh of only one group or tab misses some.
    ws.openDoc(c, { referenceId: ws.panelIdsInOrder()[0], direction: 'right' });
    expect(ws.groupCount()).toBe(2);

    await vi.waitFor(async () => {
      await chooseLanguage('de');
      expect(uiLanguage.tag).toBe('de');
    });
    flushSync();

    const heard: (string | null | undefined)[] = [];
    for (const doc of [a, b, c]) {
      await ws.closeDoc(doc.id);
      heard.push(document.querySelector('.dv-live-region[aria-live="polite"]')?.textContent);
    }
    expect(heard).toEqual(['Unbenannt-1 geschlossen', 'Unbenannt-2 geschlossen', 'Unbenannt-3 geschlossen']);
  });

  it('uses the stored language once settings load, not before', async () => {
    let finishLoad = () => {};
    vi.mocked(loadSettings).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLoad = () => {
            settings.ui.language = 'en-XA';
            resolve(settings);
          };
        }),
    );
    render(App);
    expect(uiLanguage.tag).toBe('en');

    finishLoad();

    await vi.waitFor(() => expect(uiLanguage.tag).toBe('en-XA'));
    expect(document.documentElement.lang).toBe('en-XA');
  });

  it('hears a language change saved while its settings load', async () => {
    await realSettingsEvents();
    let finishLoad = () => {};
    vi.mocked(loadSettings).mockImplementationOnce(() => new Promise((resolve) => (finishLoad = () => resolve(settings))));
    render(App);

    await vi.waitFor(async () => {
      await chooseLanguage('en-XA');
      expect(uiLanguage.tag).toBe('en-XA');
    });
    finishLoad();
    // The load's own apply must not undo the change heard while loading.
    await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBeDefined());

    expect(uiLanguage.tag).toBe('en-XA');
  });

  it("follows the system's languages, not just the first, even after a failed load", async () => {
    Object.defineProperty(navigator, 'languages', { value: ['fr-FR', 'en-XA'], configurable: true });
    onTestFinished(() => {
      delete (navigator as { languages?: unknown }).languages;
    });
    vi.mocked(loadSettings).mockRejectedValueOnce(new Error('unreadable'));

    render(App);

    await vi.waitFor(() => expect(uiLanguage.tag).toBe('en-XA'));
  });

  it('stops following the language once the window closes', async () => {
    const actual = await realSettingsEvents();
    const { unmount } = render(App);
    await vi.waitFor(async () => {
      await chooseLanguage('en-XA');
      expect(uiLanguage.tag).toBe('en-XA');
    });
    unmount();
    const heard = vi.fn();
    onTestFinished(actual.onSettingsChanged(heard));

    await vi.waitFor(async () => {
      await chooseLanguage('en');
      expect(heard).toHaveBeenCalled();
    });

    expect(uiLanguage.tag).toBe('en-XA');
  });
});

describe('App session (Rulings 205, 209, 212)', () => {
  beforeEach(() => {
    vi.mocked(loadSettings).mockImplementation(async () => settings);
  });

  it('restores this window after the settings load, and main reopens the other windows', async () => {
    let finishLoad = () => {};
    vi.mocked(loadSettings).mockImplementation(() => new Promise((resolve) => (finishLoad = () => resolve(settings))));
    render(App);
    expect(restoreWindow).not.toHaveBeenCalled();

    finishLoad();

    await vi.waitFor(() => expect(restoreAllWindows).toHaveBeenCalled());
    expect(restoreWindow).toHaveBeenCalledWith('main');
    expect(listenForQuitRequests).toHaveBeenCalled();
  });

  it('takes files opened from outside once this window has restored, before the other windows open (Ruling 230)', async () => {
    render(App);

    await vi.waitFor(() => expect(restoreAllWindows).toHaveBeenCalled());
    expect(listenForOpenFiles).toHaveBeenCalledOnce();
    const order = (fn: unknown) => vi.mocked(fn as () => void).mock.invocationCallOrder[0];
    expect(order(restoreWindow)).toBeLessThan(order(listenForOpenFiles));
    expect(order(listenForOpenFiles)).toBeLessThan(order(restoreAllWindows));
  });

  it('takes files opened from outside even when the restore fails', async () => {
    vi.mocked(restoreWindow).mockRejectedValueOnce(new Error('store gone'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(App);

    await vi.waitFor(() => expect(listenForOpenFiles).toHaveBeenCalledOnce());
    quiet.mockRestore();
  });

  it('takes files opened from outside after 2 s when the restore never settles (Ruling 242)', async () => {
    vi.useFakeTimers();
    vi.mocked(restoreWindow).mockReturnValueOnce(new Promise(() => {}));
    render(App);
    await vi.advanceTimersByTimeAsync(1999);
    expect(listenForOpenFiles).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(listenForOpenFiles).toHaveBeenCalledOnce();
  });

  it('shows files from outside that did not open in the status bar, with the reasons behind its button (Ruling 238, spec item 5)', async () => {
    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    const show = vi.mocked(setOpenNoticeShower).mock.calls[0][0];

    show({ text: 'Could not open 1 file: b.bin', details: 'Could not open /b.bin: not UTF-8' });
    flushSync();

    const status = container.querySelector<HTMLElement>('footer .notice-text');
    expect(status?.textContent).toBe('Could not open 1 file: b.bin');
    expect(status?.tagName).toBe('BUTTON');
    expect(status?.hasAttribute('title')).toBe(false);
    await fireEvent.click(status!);
    expect(document.getElementById('notice-details')?.textContent).toBe('Could not open /b.bin: not UTF-8');
  });

  it('shows them with no tab open too', async () => {
    const { container } = render(App);
    vi.mocked(setOpenNoticeShower).mock.calls[0][0]({ text: 'Could not open 1 file: b.bin', details: 'why' });
    flushSync();

    const status = container.querySelector<HTMLElement>('.notice-bar .notice-text');
    expect(status?.tagName).toBe('BUTTON');
    expect(status?.hasAttribute('title')).toBe(false);
    await fireEvent.click(status!);
    expect(document.getElementById('notice-details')?.textContent).toBe('why');
  });

  it('opens dropped files, and stops listening when the window goes', () => {
    fake.stopDrops = vi.fn();
    const { unmount } = render(App);
    expect(listenForDrops).toHaveBeenCalledOnce();

    unmount();
    expect(fake.stopDrops).toHaveBeenCalledOnce();
  });

  it('reopens no other windows from a second window', async () => {
    fake.label = 'w-1';
    render(App);
    await vi.waitFor(() => expect(restoreWindow).toHaveBeenCalledWith('w-1'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(restoreAllWindows).not.toHaveBeenCalled();
  });

  it('shows how many files were not found until Escape, in the status bar', async () => {
    vi.mocked(restoreWindow).mockResolvedValueOnce({ restored: 1, missing: ['/gone.md'] });
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);

    await vi.waitFor(() => expect(statusText(container)).toContain('1 file from last session was not found'));
    await fireEvent.keyDown(window, { key: 'a' });
    expect(statusText(container)).toContain('not found');
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(statusText(container)).not.toContain('not found');
  });

  it('clears the notice after 10 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.mocked(restoreWindow).mockResolvedValueOnce({ restored: 1, missing: ['/x.md', '/y.md'] });
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(statusText(container)).toContain('2 files from last session were not found');

    await vi.advanceTimersByTimeAsync(10_000);
    flushSync();
    expect(statusText(container)).not.toContain('not found');
  });

  it('saves the session after a layout, pin, mode or sidebar change, fold and width included', () => {
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    render(App);
    flushSync();
    const save = vi.mocked(scheduleWindowSave);
    save.mockClear();

    for (const cb of fake.layoutListeners) cb();
    expect(save).toHaveBeenCalledTimes(1);
    a.pinned = true;
    flushSync();
    expect(save).toHaveBeenCalledTimes(2);
    a.mode = 'read';
    flushSync();
    expect(save).toHaveBeenCalledTimes(3);
    sidebar.visible = false;
    flushSync();
    expect(save).toHaveBeenCalledTimes(4);
    sidebar.folded = true;
    flushSync();
    expect(save).toHaveBeenCalledTimes(5);
    sidebar.width = 300;
    flushSync();
    expect(save).toHaveBeenCalledTimes(6);
    a.text = 'typing is not a session change';
    flushSync();
    expect(save).toHaveBeenCalledTimes(6);
    expect(save).toHaveBeenLastCalledWith('main');
  });

  it('saves the session after a sidebar mode change (sidebar spec item 12)', () => {
    createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    render(App);
    flushSync();
    const save = vi.mocked(scheduleWindowSave);
    save.mockClear();

    sidebar.mode = 'files';
    flushSync();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenLastCalledWith('main');
  });
});

describe('App after a restore (Ruling 235)', () => {
  beforeEach(() => {
    vi.mocked(loadSettings).mockImplementation(async () => settings);
  });

  it('shows the not-found notice in an empty window, where there is no status bar', async () => {
    vi.mocked(restoreWindow).mockResolvedValueOnce({ restored: 0, missing: ['/gone.md'] });
    const { container } = render(App);

    await vi.waitFor(() =>
      expect(container.querySelector('.notice-bar .notice-text')?.textContent).toBe(
        '1 file from last session was not found',
      ),
    );
    await vi.waitFor(() => expect(live(container)?.textContent).toBe('1 file from last session was not found'));
  });

  it('names a gone folder in the notice (sidebar spec item 12)', async () => {
    vi.mocked(restoreWindow).mockResolvedValueOnce({ restored: 1, missing: [], missingFolder: '/Users/me/notes' });
    const { container } = render(App);

    await vi.waitFor(() => expect(live(container)?.textContent).toBe('The folder notes from last session was not found.'));
  });

  it('shows gone files and a gone folder in one notice, files first (Ruling 63)', async () => {
    vi.mocked(restoreWindow).mockResolvedValueOnce({ restored: 0, missing: ['/a.md', '/b.md'], missingFolder: '/Users/me/notes' });
    const { container } = render(App);

    await vi.waitFor(() =>
      expect(live(container)?.textContent).toBe(
        '2 files from last session were not found. The folder notes from last session was not found.',
      ),
    );
  });

  it('ticks View > Show Sidebar with the sidebar the restore brought back', async () => {
    vi.mocked(restoreWindow).mockImplementationOnce(async () => {
      sidebar.visible = false;
      return { restored: 1, missing: [] };
    });
    render(App);

    await vi.waitFor(() => expect(setSidebarChecked).toHaveBeenLastCalledWith(false));
  });

  it('leaves the tick to the focused window when this one is in the background', async () => {
    fake.focused = false;
    vi.mocked(restoreWindow).mockImplementationOnce(async () => {
      sidebar.visible = false;
      return { restored: 1, missing: [] };
    });
    render(App);
    await vi.waitFor(() => expect(restoreWindow).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(setSidebarChecked).not.toHaveBeenCalledWith(false);
  });
});

describe('App live reload (M5.3)', () => {
  beforeEach(() => {
    vi.mocked(loadSettings).mockImplementation(async () => settings);
  });

  it("listens for this window's file changes before it restores any doc, and stops when it goes", async () => {
    let listening = () => {};
    fake.fileEventsReady = new Promise((resolve) => (listening = resolve));
    fake.stopFileEvents = vi.fn();
    fake.label = 'w-1';
    const { unmount } = render(App);
    expect(listenForFileEvents).toHaveBeenCalledWith('w-1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(restoreWindow).not.toHaveBeenCalled();

    listening();
    await vi.waitFor(() => expect(restoreWindow).toHaveBeenCalledWith('w-1'));
    unmount();
    expect(fake.stopFileEvents).toHaveBeenCalledOnce();
  });

  it('shows "<name> reloaded from disk" in the status bar', () => {
    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);

    vi.mocked(setReloadNoticeShower).mock.calls[0][0]('a.md reloaded from disk');
    flushSync();

    const status = container.querySelector('footer .notice-text');
    expect(status?.textContent).toBe('a.md reloaded from disk');
    expect(status?.hasAttribute('title')).toBe(false);
  });

  it('clears the Updated mark of the tab that becomes active', () => {
    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
    a.external = 'updated';
    render(App);

    setActive(a.id);

    expect(a.external).toBe('none');
  });
});

describe('App live reload switched off (Ruling 265)', () => {
  it('hands the store the reporter, and announces the window once the file listeners are ready', () => {
    render(App);

    expect(setWatchFailureReporter).toHaveBeenCalledWith(reportLiveReloadOff);
    expect(listenForAdoption).toHaveBeenCalledWith(fake.fileEventsReady);
  });
});

describe('App print root', () => {
  it('checks the print root against the active doc on a tab change or an edit (Ruling 302)', () => {
    const a = createDoc({ path: '/a.md', raw: 'a', hash: 'h', mode: 'read' });
    const b = createDoc({ path: '/b.md', raw: 'b', hash: 'h', mode: 'read' });
    fake.active = a.id;
    render(App);
    expect(dropStalePrintRoot).toHaveBeenLastCalledWith(a);
    const checks = vi.mocked(dropStalePrintRoot).mock.calls.length;

    a.text = 'a, edited';
    flushSync();
    expect(dropStalePrintRoot).toHaveBeenCalledTimes(checks + 1);
    expect(dropStalePrintRoot).toHaveBeenLastCalledWith(a);

    setActive(b.id);
    expect(dropStalePrintRoot).toHaveBeenLastCalledWith(b);

    docs.delete(b.id);
    setActive(null);
    expect(dropStalePrintRoot).toHaveBeenLastCalledWith(undefined);
  });
});

describe('App lint list (spec item 9a, Ruling 23)', () => {
  // markdownlint reports by rule, then line: lines 5, 9, 3, 8, 9. Only MD001 has no fix.
  const TEXT = '# Title\n\nTrailing \n\n### Skipped\n\n- one\n- two\n* three\n';
  const real = () => vi.importActual<typeof import('./lib/lint/lint')>('./lib/lint/lint');
  const setIssues = (id: string, issues: LintIssue[] | null) => {
    (lintIssues as Map<string, LintIssue[] | null>).set(id, issues);
    flushSync();
  };
  const panel = () => document.querySelector<HTMLElement>('#lint-list');
  const row = (rule: string) => within(panel()!).getByRole('button', { name: new RegExp(`^Ln \\d+ ${rule}`) });
  // Enough of an EditorView for the list's Fix and go-to paths.
  const standInView = () =>
    ({
      dispatch: vi.fn(),
      scrollSnapshot: vi.fn(),
      focus: vi.fn(),
      scrollDOM: document.createElement('div'),
      state: { doc: { length: TEXT.length }, facet: () => [] },
    }) as unknown as EditorView;

  describe('with a stand-in editor', () => {
    async function app() {
      const a = createDoc({ path: '/a.md', raw: TEXT, hash: 'h', mode: 'edit' });
      const view = standInView();
      onTestFinished(registerView(a.id, a.id, view));
      fake.active = a.id;
      const rendered = render(App);
      const issues = (await real()).lintText(TEXT, { default: true });
      setIssues(a.id, issues);
      const toggle = rendered.getByRole('button', { name: '5 lint warnings' });
      return { ...rendered, a, view, issues, toggle };
    }

    it('opens from the status text, focused on the first row, and closes from it again', async () => {
      const { toggle, view } = await app();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');

      await fireEvent.click(toggle);
      expect(panel()?.textContent).toContain('5 warnings, 4 fixable');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(row('MD009'));

      // As a browser sends a click: the press first, which must not count as outside.
      await fireEvent.pointerDown(toggle);
      await fireEvent.click(toggle);
      expect(panel()).toBeNull();
      expect(view.focus).toHaveBeenCalledOnce();
    });

    it('closes on Escape back to the status text that opened it, and on a press outside to the editor (Ruling 29)', async () => {
      const { toggle, view, container } = await app();
      await fireEvent.click(toggle);
      await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(toggle);
      expect(view.focus).not.toHaveBeenCalled();

      await fireEvent.click(toggle);
      await fireEvent.pointerDown(container.querySelector('main.dock')!);
      expect(panel()).toBeNull();
      expect(view.focus).toHaveBeenCalledOnce();
    });

    it('closes from its Close button back to the status text that opened it (v0.2.2 M1.1, Ruling 29)', async () => {
      const { toggle, view } = await app();
      await fireEvent.click(toggle);
      const close = within(panel()!).getByRole('button', { name: 'Close' });

      await fireEvent.pointerDown(close);
      await fireEvent.click(close);
      expect(panel()).toBeNull();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(toggle);
      expect(view.focus).not.toHaveBeenCalled();
    });

    it("applies Fix all through App's fixAllActive, in markdownlint's order", async () => {
      const { toggle, view, issues } = await app();
      await fireEvent.click(toggle);

      // Settings loading lints every editor once.
      await vi.waitFor(() => expect(relint).toHaveBeenCalled());
      vi.mocked(relint).mockClear();

      await fireEvent.click(within(panel()!).getByRole('button', { name: 'Fix all' }));

      await vi.waitFor(() => expect(fixAll).toHaveBeenCalledWith(view, issues, { default: true }));
      expect(vi.mocked(fixAll).mock.lastCall![1].map((issue) => issue.line)).toEqual([5, 9, 3, 8, 9]);
      // Lints at once, so the list's Fix buttons wait as short a time as they can (Ruling 26).
      expect(relint).toHaveBeenCalledWith(view);
    });

    it("fixes in the active doc's editor after a tab switch", async () => {
      const { view, getByRole } = await app();
      const b = createDoc({ path: '/b.md', raw: TEXT, hash: 'h', mode: 'edit' });
      const viewB = standInView();
      onTestFinished(registerView(b.id, b.id, viewB));
      setIssues(b.id, (await real()).lintText(TEXT, { default: true }));
      setActive(b.id);
      await fireEvent.click(getByRole('button', { name: '5 lint warnings' }));

      await fireEvent.click(within(panel()!).getByRole('button', { name: 'Fix MD009 on line 3' }));

      await vi.waitFor(() => expect(fixOne).toHaveBeenCalledOnce());
      expect(vi.mocked(fixOne).mock.lastCall![0]).toBe(viewB);
      expect(fixOne).not.toHaveBeenCalledWith(view, expect.anything());
    });

    it('drops a pending Read go-to when the active tab changes (Ruling 26)', async () => {
      const { a } = await app();
      const b = createDoc({ path: '/b.md', raw: TEXT, hash: 'h', mode: 'edit' });
      setPendingGoTo(a.id, 5);

      setActive(b.id);

      expect(takePendingGoTo(a.id)).toBeUndefined();
    });

    it('marks Fix and Fix all as unavailable while an update installs', async () => {
      const { toggle } = await app();
      await fireEvent.click(toggle);
      const fixes = () => within(panel()!).getAllByRole('button', { name: /^Fix/ });
      expect(fixes().every((b) => b.getAttribute('aria-disabled') === 'false')).toBe(true);

      updates.send(updateState({ status: 'installing', version: '0.1.1', lastChecked: 1 }));
      flushSync();

      expect(fixes().length).toBe(5);
      expect(fixes().every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true);
    });

    it("follows the active doc's results while open, and closes when they go", async () => {
      const { toggle, a, issues } = await app();
      await fireEvent.click(toggle);

      setIssues(a.id, issues.slice(0, 2));
      expect(panel()?.textContent).toContain('2 warnings, 1 fixable');

      setIssues(a.id, []);
      expect(panel()?.textContent).toContain('No lint warnings');

      setIssues(a.id, null);
      expect(panel()).toBeNull();

      // Closed, not hidden: results coming back leave it shut.
      setIssues(a.id, issues);
      expect(panel()).toBeNull();
    });
  });

  describe('with two panels of one doc (M4.1)', () => {
    async function app(mode: ViewMode = 'edit') {
      const a = createDoc({ path: '/a.md', raw: TEXT, hash: 'h', mode });
      const panel2 = viewPanelId(a.id, 2);
      const one = standInView();
      const two = standInView();
      // The active panel registers first, so the doc's last used view is the other one.
      onTestFinished(registerView(panel2, a.id, two));
      onTestFinished(registerView(a.id, a.id, one));
      fake.active = panel2;
      const rendered = render(App);
      const issues = (await real()).lintText(TEXT, { default: true });
      setIssues(a.id, issues);
      await fireEvent.click(rendered.getByRole('button', { name: '5 lint warnings' }));
      return { ...rendered, a, panel2, one, two, issues };
    }

    it("applies Fix all in the active panel's editor", async () => {
      const { one, two, issues } = await app();

      await fireEvent.click(within(panel()!).getByRole('button', { name: 'Fix all' }));

      await vi.waitFor(() => expect(fixAll).toHaveBeenCalledWith(two, issues, { default: true }));
      expect(fixAll).not.toHaveBeenCalledWith(one, expect.anything(), expect.anything());
    });

    it("applies a row's Fix in the active panel's editor", async () => {
      const { two } = await app();

      await fireEvent.click(within(panel()!).getByRole('button', { name: 'Fix MD009 on line 3' }));

      await vi.waitFor(() => expect(fixOne).toHaveBeenCalledOnce());
      expect(vi.mocked(fixOne).mock.lastCall![0]).toBe(two);
    });

    it("goes to a row in the active panel's editor and focuses it on close", async () => {
      const { one, two } = await app();

      // Every editor also gets the font at mount, so look for the jump's selection only.
      const jumps = (view: EditorView) =>
        vi.mocked(view.dispatch).mock.calls.filter(([spec]) => spec && 'selection' in spec);

      await fireEvent.click(row('MD004'));

      expect(jumps(two)).toHaveLength(1);
      expect(two.focus).toHaveBeenCalled();
      expect(jumps(one)).toHaveLength(0);
      expect(one.focus).not.toHaveBeenCalled();
    });

    it("focuses the active panel's preview when closed from the status text in Read", async () => {
      const { a, panel2, container, getByRole } = await app('read');
      const dock = container.querySelector('main.dock')!;
      const previewOf = (panelId: string) => {
        const pane = document.createElement('div');
        pane.dataset.docPane = panelId;
        const preview = document.createElement('div');
        preview.className = 'preview';
        preview.tabIndex = -1;
        pane.append(preview);
        dock.append(pane);
        return preview;
      };
      previewOf(a.id);
      const shown = previewOf(panel2);

      await fireEvent.click(getByRole('button', { name: '5 lint warnings' }));

      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(shown);
    });

    it('from Read, sets the go-to for the active panel', async () => {
      const { a, panel2, issues } = await app('read');
      const md004 = issues.find((issue) => issue.rule === 'MD004')!;

      await fireEvent.keyDown(row('MD004'), { key: 'Enter' });

      await vi.waitFor(() => expect(a.mode).toBe('split'));
      expect(takePendingGoTo(a.id)).toBeUndefined();
      expect(takePendingGoTo(panel2)).toBe(md004.from);
    });
  });

  describe('with two views of one doc sharing its buffer (M4.2, Ruling 31 h)', () => {
    it('applies Fix and Fix all to the document once, so either view undoes them', async () => {
      const lint = await real();
      vi.mocked(fixOne).mockImplementation(lint.fixOne);
      vi.mocked(fixAll).mockImplementation(lint.fixAll);
      const a = createDoc({ path: '/a.md', raw: TEXT, hash: 'h', mode: 'edit' });
      const panel2 = viewPanelId(a.id, 2);
      const one = followDoc(a, document.body, editorExtensions());
      const two = followDoc(a, document.body, editorExtensions());
      onTestFinished(() => [one, two].forEach(closeFollower));
      onTestFinished(registerView(panel2, a.id, two));
      onTestFinished(registerView(a.id, a.id, one));
      fake.active = panel2;
      const rendered = render(App);
      setIssues(a.id, lint.lintText(TEXT, { default: true }));
      await fireEvent.click(rendered.getByRole('button', { name: '5 lint warnings' }));

      await fireEvent.click(within(panel()!).getByRole('button', { name: 'Fix MD009 on line 3' }));
      const fixed = TEXT.replace('Trailing ', 'Trailing');
      await vi.waitFor(() => expect(a.text).toBe(fixed));
      expect(one.state.doc.toString()).toBe(fixed);
      runHistoryCommand(one, undo);
      expect([a.text, two.state.doc.toString()]).toEqual([TEXT, TEXT]);

      setIssues(a.id, lint.lintText(TEXT, { default: true }));
      await fireEvent.click(within(panel()!).getByRole('button', { name: 'Fix all' }));
      await vi.waitFor(() => expect(a.text).not.toBe(TEXT));
      expect(one.state.doc.toString()).toBe(a.text);
      runHistoryCommand(one, undo);
      expect([a.text, one.state.doc.toString(), two.state.doc.toString()]).toEqual([TEXT, TEXT, TEXT]);
    });
  });

  describe('beside real tab groups', () => {
    beforeEach(() => {
      fake.realWorkspace = true;
    });

    async function app(mode: ViewMode) {
      const rendered = render(App);
      await vi.waitFor(() => expect(rendered.container.querySelector('[role="toolbar"][aria-label="Window"]')).not.toBeNull());
      const ws = fake.workspace as Workspace;
      const a = createDoc({ path: '/notes/a.md', raw: TEXT, hash: 'h', mode });
      ws.openDoc(a);
      await vi.waitFor(() => expect(document.querySelector(`[data-doc-pane="${a.id}"] .cm-editor`)).not.toBeNull());
      const view = EditorView.findFromDOM(document.querySelector(`[data-doc-pane="${a.id}"] .cm-editor`) as HTMLElement)!;
      const issues = (await real()).lintText(TEXT, { default: true });
      setIssues(a.id, issues);
      await fireEvent.click(rendered.getByRole('button', { name: '5 lint warnings' }));
      return { ...rendered, a, view, issues };
    }

    // scrollIntoView's target is not public; its range says where the editor is sent.
    const scrollTargets = (dispatch: { mock: { calls: unknown[][] } }) =>
      dispatch.mock.calls.flatMap(([spec]) =>
        [(spec as { effects?: unknown }).effects]
          .flat()
          .map((effect) => (effect as { value?: { range?: { head: number } } } | undefined)?.value?.range?.head)
          .filter((head) => head !== undefined),
      );

    // The editor is 600 px tall and the open list covers its bottom 240 px.
    const coverBottom = (view: EditorView) => {
      const box = (top: number, bottom: number) =>
        ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} }) as DOMRect;
      vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockReturnValue(box(0, 600));
      vi.spyOn(panel()!, 'getBoundingClientRect').mockReturnValue(box(360, 600));
    };
    const lastScroll = (dispatch: { mock: { calls: unknown[][] } }) =>
      dispatch.mock.calls
        .flatMap(([spec]) => [(spec as { effects?: unknown }).effects].flat())
        .map((effect) => (effect as { value?: { y?: string; yMargin?: number } } | undefined)?.value)
        .filter((value) => value?.y !== undefined)
        .at(-1);

    it('scrolls a clicked row into the top third above the open list, not under it', async () => {
      const { view } = await app('edit');
      coverBottom(view);
      const dispatch = vi.spyOn(view, 'dispatch');

      await fireEvent.click(row('MD004'));

      expect(lastScroll(dispatch)).toMatchObject({ y: 'start', yMargin: 120 });
    });

    it('tells the editor the open list covers its bottom, so every scroll keeps the caret above it', async () => {
      const { view } = await app('edit');
      coverBottom(view);
      // The gutter reports a covered left side too.
      const covered = () =>
        view.state
          .facet(EditorView.coveredMargins)
          .map((margin) => margin(view))
          .filter((margin) => margin?.bottom !== undefined);

      expect(covered()).toEqual([{ bottom: 360, elt: panel() }]);
      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });
      expect(covered()).toEqual([]);
    });

    it('keeps the list height as bottom space while open, so the last issue can go above it', async () => {
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(240);
      const { view, issues } = await app('edit');
      const space = () => document.documentElement.style.getPropertyValue('--lint-list-space');
      expect(space()).toBe('240px');
      coverBottom(view);
      const dispatch = vi.spyOn(view, 'dispatch');
      const last = issues.reduce((a, b) => (b.from > a.from ? b : a));

      await fireEvent.click(row(last.rule));

      expect(view.state.selection.main.head).toBe(last.from);
      expect(lastScroll(dispatch)).toMatchObject({ y: 'start', yMargin: 120 });
      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });
      expect(space()).toBe('');
    });

    it('does the same for a jump from Read, after the switch to Split', async () => {
      const { a, view } = await app('read');
      coverBottom(view);
      const dispatch = vi.spyOn(view, 'dispatch');

      await fireEvent.keyDown(row('MD004'), { key: 'Enter' });
      await vi.waitFor(() => expect(a.mode).toBe('split'));

      await vi.waitFor(() => expect(lastScroll(dispatch)).toMatchObject({ y: 'start', yMargin: 120 }));
    });

    it("applies a row's Fix to the active doc", async () => {
      vi.mocked(fixOne).mockImplementation((await real()).fixOne);
      const { a, view } = await app('edit');

      vi.mocked(relint).mockClear();

      await fireEvent.click(within(panel()!).getByRole('button', { name: 'Fix MD009 on line 3' }));

      await vi.waitFor(() => expect(a.text).toBe(TEXT.replace('Trailing ', 'Trailing')));
      expect(fixOne).toHaveBeenCalledWith(view, expect.objectContaining({ rule: 'MD009', line: 3 }));
      // Lints at once, so the list's Fix buttons wait as short a time as they can (Ruling 26).
      expect(relint).toHaveBeenCalledWith(view);
    });

    it('moves the cursor to a clicked row, scrolls it into view, stays open and focuses the editor', async () => {
      const { view, issues } = await app('edit');
      const dispatch = vi.spyOn(view, 'dispatch');
      const md004 = issues.find((issue) => issue.rule === 'MD004')!;

      await fireEvent.click(row('MD004'));

      expect(view.state.selection.main.head).toBe(md004.from);
      expect(scrollTargets(dispatch).at(-1)).toBe(md004.from);
      expect(panel()).not.toBeNull();
      expect(row('MD004').getAttribute('aria-current')).toBe('true');
      expect(row('MD009').getAttribute('aria-current')).toBeNull();
      expect(document.activeElement).toBe(view.contentDOM);
    });

    it('closes an open list on an Escape in the editor that nothing else used', async () => {
      const { view } = await app('edit');
      await fireEvent.click(row('MD004'));
      expect(panel()).not.toBeNull();
      expect(document.activeElement).toBe(view.contentDOM);

      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });

      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(view.contentDOM);
    });

    it('closes on an unused Escape in the editor with the real macOS Escape guard installed', async () => {
      const actual = await vi.importActual<typeof import('./lib/os/escapeKey')>('./lib/os/escapeKey');
      vi.mocked(keepUnhandledEscape).mockImplementationOnce((_platform, target) =>
        actual.keepUnhandledEscape('macos', target),
      );
      const { view } = await app('edit');
      await fireEvent.click(row('MD004'));

      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });

      expect(panel()).toBeNull();
    });

    it('closes on one Escape with a selection in the editor, and the selection stays (spec item 12)', async () => {
      const { view } = await app('edit');
      await fireEvent.click(row('MD004'));
      view.dispatch({ selection: { anchor: 0, head: 5 } });

      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });

      expect(panel()).toBeNull();
      expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 5 });
    });

    it('with the find panel open too, closes the panel on the first Escape and the list on the next', async () => {
      const { view } = await app('edit');
      await fireEvent.click(row('MD004'));
      openSearchPanel(view);
      view.contentDOM.focus();

      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });
      expect([searchPanelOpen(view.state), panel() !== null]).toEqual([false, true]);

      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });
      expect(panel()).toBeNull();
    });

    it('lets CodeMirror collapse the selection on Escape when the list is closed', async () => {
      const { view, getByRole } = await app('edit');
      await fireEvent.click(getByRole('button', { name: '5 lint warnings' }));
      expect(panel()).toBeNull();
      view.dispatch({ selection: { anchor: 0, head: 5 } });

      await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });

      expect(view.state.selection.main.empty).toBe(true);
    });

    it('keeps the list open for an Escape another handler used, or one that ends a composition', async () => {
      const { view } = await app('edit');
      await fireEvent.click(row('MD004'));

      const used = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      used.preventDefault();
      view.contentDOM.dispatchEvent(used);
      await fireEvent.keyDown(view.contentDOM, { key: 'Escape', isComposing: true });

      expect(panel()).not.toBeNull();
    });

    it("in Read, switches to Split first and jumps after the switch's own scroll", async () => {
      const { a, view, issues } = await app('read');
      const dispatch = vi.spyOn(view, 'dispatch');
      const md004 = issues.find((issue) => issue.rule === 'MD004')!;

      await fireEvent.keyDown(row('MD004'), { key: 'Enter' });
      expect(panel()).not.toBeNull();

      await vi.waitFor(() => expect(a.mode).toBe('split'));
      await vi.waitFor(() => expect(document.activeElement).toBe(view.contentDOM));
      // The switch scrolls to the line being read (1) first; the jump comes after.
      expect(scrollTargets(dispatch)).toEqual([0, md004.from]);
      expect(view.state.selection.main.head).toBe(md004.from);
      expect(panel()).not.toBeNull();
    });

    it('does not use a Read go-to whose Split was skipped on a later, unrelated switch (Ruling 28)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { a, view } = await app('read');
      // Menu-style document commands do nothing while the Settings window has focus.
      const settingsFocused = vi
        .spyOn(WebviewWindow, 'getByLabel')
        .mockResolvedValue({ isFocused: async () => true } as unknown as WebviewWindow);

      await fireEvent.keyDown(row('MD004'), { key: 'Enter' });
      await vi.waitFor(() => expect(settingsFocused).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(a.mode).toBe('read');
      settingsFocused.mockRestore();

      vi.setSystemTime(Date.now() + 1001);
      a.mode = 'edit';
      flushSync();

      expect(view.state.selection.main.head).toBe(0);
    });

    it('ignores a row that is out of range for the text, and lints again', async () => {
      const { view } = await app('edit');
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# T\n' } });

      // An error in a click listener never leaves click(); jsdom reports it on the window.
      const errors: unknown[] = [];
      const onError = (event: ErrorEvent) => errors.push(event.error);
      window.addEventListener('error', onError);
      onTestFinished(() => window.removeEventListener('error', onError));
      row('MD004').click();
      flushSync();

      expect(errors).toEqual([]);
      expect(view.state.selection.main.head).toBe(0);
      expect(panel()).not.toBeNull();
      expect(relint).toHaveBeenCalledWith(view);
    });

    it('focuses the preview when closed from the status text in Read, where the editor is inert', async () => {
      const { a, getByRole } = await app('read');

      await fireEvent.click(getByRole('button', { name: '5 lint warnings' }));

      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(document.querySelector(`[data-doc-pane="${a.id}"] .preview`));
    });

    it('focuses the editor again when closed from the status text', async () => {
      const { view, getByRole } = await app('edit');
      expect(panel()!.contains(document.activeElement)).toBe(true);

      await fireEvent.click(getByRole('button', { name: '5 lint warnings' }));

      expect(document.activeElement).toBe(view.contentDOM);
    });

    it.each(['edit', 'read'] as const)(
      'returns focus to the status text that opened it on Escape in %s (Ruling 29)',
      async (mode) => {
        const { getByRole } = await app(mode);
        expect(panel()!.contains(document.activeElement)).toBe(true);

        await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

        expect(panel()).toBeNull();
        expect(document.activeElement).toBe(getByRole('button', { name: '5 lint warnings' }));
      },
    );

    it.each([
      ['edit', '.cm-content'],
      ['read', '.preview'],
    ] as const)('guard: returns focus to the shown view on Escape in %s when the status text has gone', async (mode, shown) => {
      const { a, getByRole } = await app(mode);
      getByRole('button', { name: '5 lint warnings' }).remove();

      await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(document.querySelector(`[data-doc-pane="${a.id}"] ${shown}`));
    });

    // Escape outside the list is App's window listener; the user stays where they are (Ruling 40).
    it.each([
      ['edit', '.cm-content'],
      ['read', '.preview'],
    ] as const)('closes on an Escape with nothing focused in %s and focuses the shown view', async (mode, shown) => {
      const { a } = await app(mode);
      (document.activeElement as HTMLElement).blur();

      await fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(document.querySelector(`[data-doc-pane="${a.id}"] ${shown}`));
    });

    it('focuses the error message on an Escape outside the list in a Read doc that could not render (Ruling 42)', async () => {
      const real = (await vi.importActual<typeof import('./lib/render/markdown')>('./lib/render/markdown')).renderMarkdown;
      vi.mocked(renderMarkdown).mockImplementation(() => {
        throw new Error('could not render');
      });
      onTestFinished(() => void vi.mocked(renderMarkdown).mockImplementation(real));
      const { a } = await app('read');
      const error = document.querySelector(`[data-doc-pane="${a.id}"] .render-error`);
      expect(error).not.toBeNull();
      (document.activeElement as HTMLElement).blur();

      await fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(error);
    });

    it('closes on an Escape in the Read preview and keeps focus in the preview', async () => {
      const { a } = await app('read');
      const preview = document.querySelector<HTMLElement>(`[data-doc-pane="${a.id}"] .preview`)!;
      preview.focus();

      await fireEvent.keyDown(preview, { key: 'Escape' });

      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(preview);
    });
  });
});

describe('App with two panels of one doc (M4.1)', () => {
  it("shows the active panel's cursor and outline, and the doc's words", () => {
    const a = createDoc({ path: '/a.md', raw: 'one two', hash: 'h', mode: 'edit' });
    const panel2 = viewPanelId(a.id, 2);
    setCursor(a.id, { line: 1, col: 2 });
    setCursor(panel2, { line: 1, col: 5 });
    const outlineOf = (text: string): OutlineSource => ({ headings: [{ level: 1, text, id: 'h', line: 1 }], activeLine: 1, pick: vi.fn() });
    outlineSources.set(a.id, outlineOf('First view'));
    outlineSources.set(panel2, outlineOf('Second view'));
    fake.active = a.id;
    const { container } = render(App);
    const column = () => container.querySelector('.sidebar')?.textContent;

    expect(statusText(container)).toContain('Ln 1, Col 2 · 2 words · Saved');
    expect(column()).toContain('First view');

    setActive(panel2);
    expect(statusText(container)).toContain('Ln 1, Col 5 · 2 words · Saved');
    expect(column()).toContain('Second view');

    setActive(a.id);
    expect(statusText(container)).toContain('Ln 1, Col 2 · 2 words · Saved');
  });
});

describe('App spelling language picker (M2.3, spec item 7)', () => {
  function app(raw: string, mode: ViewMode = 'edit') {
    const a = createDoc({ path: '/a.md', raw, hash: 'h', mode });
    const view = followDoc(a, document.body, editorExtensions());
    onTestFinished(() => closeFollower(view));
    onTestFinished(registerView(a.id, a.id, view));
    fake.active = a.id;
    const rendered = render(App);
    const picker = () => rendered.getByRole('button', { name: /^Spelling language: / }) as HTMLButtonElement;
    return { ...rendered, a, view, picker };
  }

  it('writes the chosen language into the open document, and the status bar then shows it', async () => {
    settings.spelling.language = 'en-GB';
    const { a, picker, getByRole, container } = app('# Notes\n');
    expect(picker().textContent).toBe('English (UK)');

    await fireEvent.click(picker());
    await fireEvent.click(getByRole('menuitemradio', { name: 'English (US)' }));

    expect(a.text).toBe('---\nlang: en-US\n---\n# Notes\n');
    flushSync();
    expect(picker().textContent).toBe('English (US)');
    expect(statusText(container)).toContain('Unsaved');

    await fireEvent.click(picker());
    await fireEvent.click(getByRole('menuitemradio', { name: 'Use the app default' }));
    expect(a.text).toBe('# Notes\n');
    flushSync();
    expect(picker().textContent).toBe('English (UK)');
  });

  it('follows an edit in the status bar without copying the whole text on each key (spec: Large files)', () => {
    vi.useFakeTimers();
    settings.spelling.language = 'en-GB';
    const { view, picker, container } = app('---\nlang: en-US\n---\none two\n');
    const built = vi.spyOn(Text.prototype, 'toString');
    onTestFinished(() => built.mockRestore());

    view.dispatch({ changes: { from: 10, to: 15, insert: 'en-GB' } });
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'three\n' } });
    flushSync();
    expect(picker().textContent).toBe('English (UK)');
    expect(statusText(container)).toContain('Unsaved');
    expect(built).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);
    flushSync();
    expect(statusText(container)).toContain('3 words');
    expect(built).toHaveBeenCalledTimes(1);
  });

  it('follows the system language for Automatic, and says so for a lang it does not know', () => {
    const { picker } = app('---\nlang: de\n---\n');

    expect(picker().textContent).toBe(langUnknown(navigator.language === 'en-US' ? 'en-US' : 'en-GB', 'de'));
  });

  it('works in Read, where the editor stays behind the preview (Ruling 100)', async () => {
    const { a, picker, getByRole } = app('Text\n', 'read');

    expect(picker().disabled).toBe(false);
    await fireEvent.click(picker());
    await fireEvent.click(getByRole('menuitemradio', { name: 'English (UK)' }));
    expect(a.text).toBe('---\nlang: en-GB\n---\nText\n');
  });

  it('is disabled while an update installs', () => {
    const { picker } = app('Text\n');
    expect(picker().disabled).toBe(false);

    updates.send(updateState({ status: 'installing', version: '0.1.1', lastChecked: 1 }));
    flushSync();

    expect(picker().disabled).toBe(true);
  });

  it('shows no picker while spelling is off', () => {
    settings.spelling.enabled = false;
    const { queryByRole } = app('Text\n');

    expect(queryByRole('button', { name: /^Spelling language: / })).toBeNull();
    settings.spelling.enabled = true;
    flushSync();
    expect(queryByRole('button', { name: /^Spelling language: / })).not.toBeNull();
  });

  it.each([
    ['does not parse', '---\ntitle: [oops\n---\nText\n'],
    ['would read differently after the edit', '---\n{title: x, lang: en-GB}\n---\nText\n'],
    ['has no closing ---', '---\ntitle: x\nText\n'],
    ['ends with ... (Ruling 104)', '---\ntitle: x\n...\nText\n'],
  ])('tells the user when the front matter cannot take the language, and leaves it alone: %s', async (_, raw) => {
    const { a, picker, getByRole, container } = app(raw);

    await fireEvent.click(picker());
    await fireEvent.click(getByRole('menuitemradio', { name: 'English (US)' }));

    expect(a.text).toBe(raw);
    expect(container.querySelector('footer .notice-text')?.textContent).toBe(t('spell.langNotChanged'));
  });
});

describe('App Next Misspelling (M2.2)', () => {
  const spelling = (enabled: boolean) =>
    spellExtension({
      enabled: () => enabled,
      language: () => 'en-GB',
      lookup: () => async (words) => words.map(() => true),
      ignored: () => new Set(),
      onError: () => {},
      suggest: async () => [],
      addWord: async () => {},
      ignore: () => {},
    });

  it.each([
    [true, 'noMoreMisspellings'],
    [false, 'spellingOff'],
  ] as const)('shows why it found no word in the status bar, as a status a screen reader reads (spelling on: %s)', async (on, key) => {
    const a = createDoc({ path: '/a.md', raw: 'the cat', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    const view = new EditorView({ doc: 'the cat', extensions: [editorExtensions(() => {}), spelling(on)], parent: document.body });
    onTestFinished(() => view.destroy());

    expect(await nextMisspelling(view)).toBe(false);
    flushSync();

    expect(container.querySelector('footer .notice-text')?.textContent).toBe(t(`spell.${key}`));
    await vi.waitFor(() => expect(live(container)?.textContent).toBe(t(`spell.${key}`)));
  });
});

describe('App Next Lint Problem (M3.2)', () => {
  // lintExtension is mocked out here, so the editor has no lint and the notice is "Lint is off".
  it('says why it moved nowhere in the status bar, as a status a screen reader reads', async () => {
    const a = createDoc({ path: '/a.md', raw: 'the cat', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    const view = new EditorView({ doc: 'the cat', extensions: [editorExtensions(() => {})], parent: document.body });
    onTestFinished(() => view.destroy());

    expect(await nextLintProblem(view)).toBe(false);
    flushSync();

    expect(container.querySelector('footer .notice-text')?.textContent).toBe(t('lint.lintOff'));
    await vi.waitFor(() => expect(live(container)?.textContent).toBe(t('lint.lintOff')));
  });
});

describe('App notice live region (Ruling 91)', () => {
  it('stays in the page, empty while there is no notice, with or without a document', () => {
    const empty = render(App);
    expect(empty.container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(live(empty.container)?.textContent).toBe('');
    empty.unmount();

    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(live(container)?.textContent).toBe('');
  });

  it('guard: is the only live region while a notice shows, and is not hidden from screen readers', () => {
    for (const withDoc of [false, true]) {
      docs.clear();
      if (withDoc) fake.active = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' }).id;
      const { container, unmount } = render(App);
      vi.mocked(setReloadNoticeShower).mock.lastCall![0]('a.md reloaded from disk');
      flushSync();

      expect(container.querySelector('.notice-text')?.textContent).toBe('a.md reloaded from disk');
      expect([...container.querySelectorAll('[role="status"]')]).toEqual([live(container)]);
      expect(live(container)!.closest('[aria-hidden="true"], [hidden]')).toBeNull();
      unmount();
    }
  });

  it('empties, then fills a moment later, so the same notice twice is read again; Escape empties it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const a = createDoc({ path: '/a.md', raw: '', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    const { container } = render(App);
    const show = vi.mocked(setReloadNoticeShower).mock.calls[0][0];
    const region = live(container)!;

    show('a.md reloaded from disk');
    flushSync();
    expect(region.textContent).toBe('');
    vi.advanceTimersByTime(0);
    flushSync();
    expect(region.textContent).toBe('a.md reloaded from disk');

    show('a.md reloaded from disk');
    flushSync();
    expect(region.textContent).toBe('');
    vi.advanceTimersByTime(0);
    flushSync();
    expect(region.textContent).toBe('a.md reloaded from disk');
    expect(live(container)).toBe(region);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    flushSync();
    expect(region.textContent).toBe('');
    expect(container.querySelector('footer .notice-text')?.textContent).toBe('Markdown · UTF-8');
  });

  it('takes back only its own text when it clears, so a banner that came in the same moment is read (Ruling 67)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { container } = render(App);
    vi.mocked(setReloadNoticeShower).mock.calls[0][0]('a.md reloaded from disk');
    vi.advanceTimersByTime(0);
    flushSync();

    updates.send(updateState({ status: 'ready', version: '0.3.0', lastChecked: 1, revision: 3 }));
    flushSync();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    vi.advanceTimersByTime(0);
    flushSync();

    expect(live(container)?.textContent).toBe('Lintel 0.3.0 is ready to install.');
  });

  it('never fills with a notice already gone', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { container } = render(App);

    vi.mocked(setReloadNoticeShower).mock.calls[0][0]('a.md reloaded from disk');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    vi.advanceTimersByTime(0);
    flushSync();
    expect(live(container)?.textContent).toBe('');
  });
});

describe('App notices stay until a key, an edit or Escape (spec item 5)', () => {
  const TEXT = 'Could not open 1 file: b.bin';
  const DETAILS = 'Could not open /b.bin: not UTF-8';
  const IDLE = 'Markdown · UTF-8';

  function app() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const a = createDoc({ path: '/a.md', raw: 'one', hash: 'h', mode: 'edit' });
    const view = {
      dispatch: vi.fn(),
      scrollSnapshot: vi.fn(),
      focus: vi.fn(),
      state: { doc: { length: 3 }, facet: () => [] },
    } as unknown as EditorView;
    onTestFinished(registerView(a.id, a.id, view));
    fake.active = a.id;
    const rendered = render(App);
    const show = vi.mocked(setReloadNoticeShower).mock.calls[0][0];
    const showOpen = vi.mocked(setOpenNoticeShower).mock.calls[0][0];
    const shown = () => rendered.container.querySelector('footer .notice-text')?.textContent;
    const button = () => rendered.getByRole('button', { name: TEXT });
    const panel = () => document.getElementById('notice-details');
    return { ...rendered, a, view, show, showOpen, shown, button, panel };
  }

  async function wait(ms: number) {
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
  }

  it('stays after a modifier key alone, a pointer move and a click', async () => {
    const { show, shown } = app();
    show('a.md reloaded from disk');
    flushSync();

    for (const key of ['Shift', 'Control', 'Alt', 'Meta']) await fireEvent.keyDown(document.body, { key });
    await fireEvent.pointerMove(document.body);
    await fireEvent.pointerDown(document.body);
    await fireEvent.click(document.body);

    expect(shown()).toBe('a.md reloaded from disk');
  });

  it('counts 10 s again from each other key, and clears 10 s after the last', async () => {
    const { show, shown } = app();
    show('a.md reloaded from disk');
    flushSync();

    await wait(6000);
    await fireEvent.keyDown(document.body, { key: 'a' });
    await wait(6000);
    expect(shown()).toBe('a.md reloaded from disk');
    await wait(3999);
    expect(shown()).toBe('a.md reloaded from disk');
    await wait(1);
    expect(shown()).toBe(IDLE);
  });

  it('waits while the status bar holds focus itself, and Escape there puts focus in the document (Ruling 119)', async () => {
    const { show, shown, view, container } = app();
    show('a.md reloaded from disk');
    flushSync();
    const bar = container.querySelector<HTMLElement>('.status-bar')!;
    bar.focus();

    await wait(20_000);
    expect(shown()).toBe('a.md reloaded from disk');

    await fireEvent.keyDown(bar, { key: 'Escape' });
    expect(shown()).toBe(IDLE);
    expect(view.focus).toHaveBeenCalled();
  });

  it('guard: clears on Escape', async () => {
    const { show, shown } = app();
    show('a.md reloaded from disk');
    flushSync();

    await fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(shown()).toBe(IDLE);
  });

  it('clears on an edit to the shown doc, but not on a tab switch', () => {
    const { a, show, shown } = app();
    const b = createDoc({ path: '/b.md', raw: 'two', hash: 'h', mode: 'edit' });
    show('a.md reloaded from disk');
    flushSync();

    setActive(b.id);
    setActive(a.id);
    expect(shown()).toBe('a.md reloaded from disk');

    a.text = 'one more';
    flushSync();
    expect(shown()).toBe(IDLE);
  });

  it('guard: is replaced by a new notice, which counts its own 10 s', async () => {
    const { show, shown } = app();
    show('first');
    flushSync();
    await wait(6000);

    show('second');
    flushSync();
    expect(shown()).toBe('second');
    await wait(6000);
    expect(shown()).toBe('second');
    await wait(4000);
    expect(shown()).toBe(IDLE);
  });

  it('gives screen readers the text, then each detail line as a sentence (Ruling 56)', async () => {
    const { showOpen, container } = app();
    showOpen({
      text: 'Could not open 2 files: b.bin, c.bin',
      details: 'Could not open /b.bin: not UTF-8\nCould not open /c.bin: Lintel opens UTF-8 text files only.',
    });
    await wait(0);

    expect(live(container)?.textContent).toBe(
      'Could not open 2 files: b.bin, c.bin. Could not open /b.bin: not UTF-8. Could not open /c.bin: Lintel opens UTF-8 text files only.',
    );
  });

  it('does not count the 10 s again for a modifier key alone (Ruling 57)', async () => {
    const { show, shown } = app();
    show('a.md reloaded from disk');
    flushSync();

    await wait(6000);
    for (const key of ['Shift', 'Control', 'Alt', 'Meta']) await fireEvent.keyDown(document.body, { key });
    await wait(4000);
    expect(shown()).toBe(IDLE);
  });

  it('keeps the notice on an Escape that cancels an input method (Ruling 55)', async () => {
    const { show, shown } = app();
    show('a.md reloaded from disk');
    flushSync();

    await fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true });
    expect(shown()).toBe('a.md reloaded from disk');
  });

  it('closes only the details panel on Escape in it, back to its button; the next Escape clears the notice (Ruling 44)', async () => {
    const { showOpen, shown, button, panel, view } = app();
    showOpen({ text: TEXT, details: DETAILS });
    flushSync();
    await fireEvent.click(button());
    expect(document.activeElement).toBe(panel());

    const notHandled = await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    // Handled, so App's Escape does not close the lint list too.
    expect(notHandled).toBe(false);
    expect(panel()).toBeNull();
    expect(shown()).toBe(TEXT);
    expect(document.activeElement).toBe(button());

    await fireEvent.keyDown(button(), { key: 'Escape' });
    expect(shown()).toBe(IDLE);
    expect(view.focus).toHaveBeenCalledOnce();
  });

  it('holds the 10 s while focus is on the notice button, and counts again once it leaves (Ruling 44)', async () => {
    const { showOpen, shown, button, view } = app();
    showOpen({ text: TEXT, details: DETAILS });
    flushSync();
    button().focus();

    await wait(30_000);
    expect(shown()).toBe(TEXT);

    button().blur();
    await wait(9999);
    expect(shown()).toBe(TEXT);
    await wait(1);
    expect(shown()).toBe(IDLE);
    expect(view.focus).not.toHaveBeenCalled();
  });

  it('puts focus in the shown view when a new notice replaces one whose button has focus (Ruling 44)', () => {
    const { showOpen, show, shown, button, view } = app();
    showOpen({ text: TEXT, details: DETAILS });
    flushSync();
    button().focus();

    show('a.md reloaded from disk');
    flushSync();

    expect(shown()).toBe('a.md reloaded from disk');
    expect(view.focus).toHaveBeenCalledOnce();
  });
});

describe('App notices: an Escape another control takes keeps the notice (Ruling 55)', () => {
  function app() {
    settings.spelling.enabled = true;
    const a = createDoc({ path: '/a.md', raw: 'one\n', hash: 'h', mode: 'edit' });
    const view = followDoc(a, document.body, editorExtensions());
    onTestFinished(() => closeFollower(view));
    onTestFinished(registerView(a.id, a.id, view));
    fake.active = a.id;
    const rendered = render(App);
    vi.mocked(setReloadNoticeShower).mock.calls[0][0]('a.md reloaded from disk');
    flushSync();
    const shown = () => rendered.container.querySelector('footer .notice-text')?.textContent;
    return { ...rendered, a, view, shown };
  }

  it('keeps it when Escape closes Find', async () => {
    const { view, shown } = app();
    openSearchPanel(view);
    const field = view.dom.querySelector<HTMLElement>('.cm-search input')!;
    field.focus();

    await fireEvent.keyDown(field, { key: 'Escape' });

    expect(searchPanelOpen(view.state)).toBe(false);
    expect(shown()).toBe('a.md reloaded from disk');
  });

  it('keeps it when Escape closes the language list', async () => {
    const { getByRole, queryByRole, shown } = app();
    await fireEvent.click(getByRole('button', { name: /^Spelling language: / }));
    expect(queryByRole('menu')).not.toBeNull();

    await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    expect(queryByRole('menu')).toBeNull();
    expect(shown()).toBe('a.md reloaded from disk');
  });

  it('keeps it when Escape closes the lint list, from in the list', async () => {
    const { a, getByRole, shown } = app();
    const issue: LintIssue = { rule: 'MD009', alias: 'no-trailing-spaces', line: 1, from: 0, to: 1, description: 'Trailing spaces', detail: null, fixable: false, raw: null };
    (lintIssues as Map<string, LintIssue[] | null>).set(a.id, [issue]);
    flushSync();
    await fireEvent.click(getByRole('button', { name: '1 lint warning' }));
    const list = document.querySelector<HTMLElement>('#lint-list')!;

    await fireEvent.keyDown(document.activeElement ?? list, { key: 'Escape' });

    expect(document.querySelector('#lint-list')).toBeNull();
    expect(shown()).toBe('a.md reloaded from disk');
  });

  it('keeps it when a window-level Escape closes the lint list (Ruling 58)', async () => {
    const { a, getByRole, shown } = app();
    const issue: LintIssue = { rule: 'MD009', alias: 'no-trailing-spaces', line: 1, from: 0, to: 1, description: 'Trailing spaces', detail: null, fixable: false, raw: null };
    (lintIssues as Map<string, LintIssue[] | null>).set(a.id, [issue]);
    flushSync();
    await fireEvent.click(getByRole('button', { name: '1 lint warning' }));
    expect(document.querySelector('#lint-list')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    flushSync();

    expect(document.querySelector('#lint-list')).toBeNull();
    expect(shown()).toBe('a.md reloaded from disk');
  });

  it('guard: clears it on an Escape in the editor that nothing else takes', async () => {
    const { view, shown } = app();
    view.contentDOM.focus();

    await fireEvent.keyDown(view.contentDOM, { key: 'Escape' });

    expect(shown()).toBe('Markdown · UTF-8');
  });

  it('stays after a real reload from disk, which changes the text just before its notice comes (Ruling 57)', async () => {
    const a = createDoc({ path: '/a.md', raw: 'one\n', hash: 'h', mode: 'edit' });
    const view = followDoc(a, document.body, editorExtensions());
    onTestFinished(() => closeFollower(view));
    onTestFinished(registerView(a.id, a.id, view));
    fake.active = a.id;
    const { container } = render(App);
    const reload = await vi.importActual<typeof import('./lib/docs/reload')>('./lib/docs/reload');
    reload.setReloadNoticeShower(vi.mocked(setReloadNoticeShower).mock.calls[0][0]);
    onTestFinished(() => reload.setReloadNoticeShower(() => {}));
    vi.mocked(readTextFile).mockResolvedValueOnce({ text: 'two\n', hash: 'h2' });

    await reload.handleFileChanged({ path: '/a.md', hash: 'h2' });
    flushSync();

    expect(a.text).toBe('two\n');
    expect(container.querySelector('footer .notice-text')?.textContent).toBe('a.md reloaded from disk');
  });
});

describe('App notices in an empty window keep focus in the page (Ruling 54)', () => {
  function app() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const rendered = render(App);
    vi.mocked(setOpenNoticeShower).mock.calls[0][0]({ text: 'Could not open 1 file: b.bin', details: 'why' });
    flushSync();
    const button = () => rendered.getByRole('button', { name: 'Could not open 1 file: b.bin' });
    const openFile = () => rendered.getByRole('button', { name: 'Open a file' });
    return { ...rendered, button, openFile };
  }

  it('names the notice bar "Status bar" and lets it take focus, for F6 (spec item 8, Ruling 102)', () => {
    const { getByRole } = app();
    const bar = getByRole('contentinfo', { name: 'Status bar' });

    expect(bar.classList.contains('notice-bar')).toBe(true);
    expect(bar.getAttribute('tabindex')).toBe('-1');
    const ring = cssRule(readSource('src/App.svelte'), '.notice-bar:focus-visible');
    expect(ring).toMatch(/outline: 2px solid var\(--accent\)/);
    expect(ring).toMatch(/outline-offset: -2px/);
  });

  it('keeps a text-only notice while its bar holds focus, and puts focus on Open a file when it goes (Ruling 119)', async () => {
    const { container, openFile } = app();
    vi.mocked(setReloadNoticeShower).mock.calls[0][0]('Live reload is off: gone');
    flushSync();
    const bar = container.querySelector<HTMLElement>('.notice-bar')!;
    bar.focus();

    await vi.advanceTimersByTimeAsync(20_000);
    flushSync();
    expect(container.querySelector('.notice-bar .notice-text')?.textContent).toBe('Live reload is off: gone');

    await fireEvent.keyDown(bar, { key: 'Escape' });
    expect(container.querySelector('.notice-bar')).toBeNull();
    expect(document.activeElement).toBe(openFile());
  });

  it('makes Open a file and the notice bar the F6 stops of an empty window (Rulings 102, 121)', () => {
    const { button, openFile, container } = app();
    const root = container.querySelector<HTMLElement>('.app')!;
    openFile().focus();

    focusArea(1, root, null);
    expect(document.activeElement).toBe(button());
    focusArea(-1, root, null);
    expect(document.activeElement).toBe(openFile());
  });

  it('puts focus on Open a file when Escape on the notice button clears it', async () => {
    const { button, openFile, container } = app();
    button().focus();

    await fireEvent.keyDown(button(), { key: 'Escape' });

    expect(container.querySelector('.notice-bar')).toBeNull();
    expect(document.activeElement).toBe(openFile());
  });

  it('puts focus on Open a file when a notice with no details replaces it', () => {
    const { button, openFile, container } = app();
    button().focus();

    vi.mocked(setReloadNoticeShower).mock.calls[0][0]('Live reload is off: gone');
    flushSync();

    expect(container.querySelector('.notice-bar .notice-text')?.tagName).toBe('SPAN');
    expect(document.activeElement).toBe(openFile());
  });
});

describe('App Files shows the active file (sidebar spec item 8)', () => {
  const entry = (dir: string, name: string, kind: 'file' | 'folder'): FolderEntry => ({ name, path: `${dir}/${name}`, kind, link: false });
  // plan.md is three folders deep: journal, y2026 and q4.
  const PLAN = '/notes/journal/y2026/q4/plan.md';
  let scroll: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    folders.listings = {
      '/notes': { entries: [entry('/notes', 'journal', 'folder'), entry('/notes', 'todo.md', 'file')], truncated: false },
      '/notes/journal': { entries: [entry('/notes/journal', 'y2026', 'folder')], truncated: false },
      '/notes/journal/y2026': { entries: [entry('/notes/journal/y2026', 'q4', 'folder')], truncated: false },
      '/notes/journal/y2026/q4': { entries: [entry('/notes/journal/y2026/q4', 'plan.md', 'file')], truncated: false },
      '/other': { entries: [entry('/other', 'b.md', 'file')], truncated: false },
    };
    folders.gates = {};
    folders.fails.clear();
    scroll = vi.fn();
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = scroll as unknown as Element['scrollIntoView'];
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
  });

  const selectedRow = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]');
  const selectedName = (container: HTMLElement) => selectedRow(container)?.querySelector(':scope > .row .name')?.textContent;

  async function expectPlanRevealed(container: HTMLElement) {
    await vi.waitFor(() => expect(selectedName(container)).toBe('plan.md'));
    await vi.waitFor(() => expect(scroll.mock.contexts).toContain(selectedRow(container)!.querySelector(':scope > .row')));
    const open = [...container.querySelectorAll('[role="treeitem"][aria-expanded="true"]')].map((el) => el.querySelector(':scope > .row .name')?.textContent);
    expect(open).toEqual(['journal', 'y2026', 'q4']);
  }

  function planOpen() {
    const doc = createDoc({ path: PLAN, raw: '# Plan\n', hash: 'h', mode: 'edit' });
    fake.active = doc.id;
    sidebar.folder = '/notes';
    return doc;
  }

  it('reveals a file three folders deep when its tab becomes active, without moving focus', async () => {
    const todo = createDoc({ path: '/notes/todo.md', raw: '# Todo\n', hash: 'h', mode: 'edit' });
    const plan = createDoc({ path: PLAN, raw: '# Plan\n', hash: 'h', mode: 'edit' });
    fake.active = todo.id;
    Object.assign(sidebar, { mode: 'files', folder: '/notes' });
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(selectedName(container)).toBe('todo.md'));
    const before = getByRole('button', { name: 'Fold Sidebar' });
    before.focus();

    setActive(plan.id);

    await expectPlanRevealed(container);
    expect(document.activeElement).toBe(before);
  });

  it('reveals it when the Files tab is chosen from Outline', async () => {
    planOpen();
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(getByRole('tab', { name: 'Files' })).toBeTruthy());

    await fireEvent.click(getByRole('tab', { name: 'Files' }));

    await expectPlanRevealed(container);
  });

  it('reveals it when the sidebar unfolds in Files', async () => {
    planOpen();
    Object.assign(sidebar, { mode: 'files', folded: true });
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(getByRole('button', { name: 'Unfold Sidebar' })).toBeTruthy());

    await fireEvent.click(getByRole('button', { name: 'Unfold Sidebar' }));

    await expectPlanRevealed(container);
  });

  it('reveals it when a hidden sidebar in Files is shown', async () => {
    planOpen();
    Object.assign(sidebar, { mode: 'files', visible: false });
    const { container } = render(App);
    await vi.waitFor(() => expect(vi.mocked(menuShortcuts).mock.lastCall).toBeDefined());
    expect(container.querySelector('.sidebar')).toBeNull();

    sidebar.visible = true;
    flushSync();

    await expectPlanRevealed(container);
  });

  it('reveals it when Files gets a new folder while shown', async () => {
    planOpen();
    Object.assign(sidebar, { mode: 'files', folder: '/other' });
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(getByRole('treeitem', { name: 'b.md' })).toBeTruthy());

    sidebar.folder = '/notes';
    flushSync();

    await expectPlanRevealed(container);
  });

  const listed = (path: string) => vi.mocked(listFolder).mock.calls.filter(([p]) => p === path).length;

  it('selects nothing when an untitled tab becomes active, and stops the reveal under way', async () => {
    const todo = createDoc({ path: '/notes/todo.md', raw: '# Todo\n', hash: 'h', mode: 'edit' });
    const plan = createDoc({ path: PLAN, raw: '# Plan\n', hash: 'h', mode: 'edit' });
    const untitled = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    fake.active = todo.id;
    Object.assign(sidebar, { mode: 'files', folder: '/notes' });
    const { container } = render(App);
    await vi.waitFor(() => expect(selectedName(container)).toBe('todo.md'));
    let open!: () => void;
    folders.gates['/notes/journal'] = new Promise((resolve) => (open = resolve));

    setActive(plan.id);
    await vi.waitFor(() => expect(listed('/notes/journal')).toBe(1));
    setActive(untitled.id);
    open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();

    expect(selectedRow(container)).toBeNull();
    expect(listed('/notes/journal/y2026')).toBe(0);
  });

  it.each([
    ['hidden', { visible: false }],
    ['folded', { folded: true }],
    ['in Outline', { mode: 'outline' }],
  ])('reveals nothing while the sidebar is %s', async (_name, state) => {
    planOpen();
    Object.assign(sidebar, { mode: 'files' }, state);
    render(App);
    await vi.waitFor(() => expect(vi.mocked(menuShortcuts).mock.lastCall).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(revealPath).not.toHaveBeenCalled();
    expect(listFolder).not.toHaveBeenCalled();
  });

  it('reveals once per change it watches, not again when the tree lists its root again', async () => {
    const todo = createDoc({ path: '/notes/todo.md', raw: '# Todo\n', hash: 'h', mode: 'edit' });
    const plan = planOpen();
    fake.active = todo.id;
    Object.assign(sidebar, { mode: 'files' });
    const { container } = render(App);
    await vi.waitFor(() => expect(selectedName(container)).toBe('todo.md'));
    // Once when Files is shown, once more when its root is listed.
    expect(vi.mocked(revealPath).mock.calls.length).toBeLessThanOrEqual(2);
    vi.mocked(revealPath).mockClear();

    setActive(plan.id);
    await expectPlanRevealed(container);
    await listChildren(null);
    flushSync();
    expect(revealPath).toHaveBeenCalledTimes(1);

    // Dropping the tree changes what App watches, once; making it again must not count.
    vi.mocked(revealPath).mockClear();
    setTreeRoot(null);
    flushSync();
    await expectPlanRevealed(container);
    expect(revealPath).toHaveBeenCalledTimes(2);
  });

  it('reveals the active file once Try Again lists a root that failed', async () => {
    planOpen();
    sidebar.mode = 'files';
    folders.fails.add('/notes');
    const { container, getByRole } = render(App);
    await vi.waitFor(() => expect(getByRole('button', { name: 'Try Again' })).toBeTruthy());
    expect(selectedRow(container)).toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Try Again' }));

    await expectPlanRevealed(container);
  });
});

// Ruling 74 (F1, F3): with a folder open or Files hidden too, so a gone folder leaves the menu.
describe('App recent folders (sidebar spec item 13)', () => {
  it('checks the recent folders at start and each time the window gains focus', async () => {
    vi.mocked(refreshRecentFolders).mockClear();
    sidebar.folder = '/notes';
    render(App);
    await vi.waitFor(() => expect(fake.focusHandler).not.toBeNull());
    expect(refreshRecentFolders).toHaveBeenCalledOnce();

    fake.focusHandler!({ payload: false });
    expect(refreshRecentFolders).toHaveBeenCalledOnce();
    fake.focusHandler!({ payload: true });
    expect(refreshRecentFolders).toHaveBeenCalledTimes(2);
  });
});

describe('App watching the open folder (sidebar spec item 9)', () => {
  const entry = (dir: string, name: string): FolderEntry => ({ name, path: `${dir}/${name}`, kind: 'file', link: false });
  const listed = (path: string) => vi.mocked(listFolder).mock.calls.filter(([p]) => p === path).length;
  const FAILED = 'Lintel cannot watch this folder for changes (no access). It updates the list when you return to the window.';

  beforeEach(() => {
    folders.listings = { '/notes': { entries: [entry('/notes', 'todo.md')], truncated: false } };
    folders.gates = {};
    folders.fails.clear();
  });

  it('after a watch failure says so once, and re-lists the folder each time the window gains focus', async () => {
    Object.assign(sidebar, { mode: 'files', folder: '/notes' });
    const { container } = render(App);
    await vi.waitFor(() => expect(listed('/notes')).toBe(1));
    await vi.waitFor(() => expect(fake.focusHandler).not.toBeNull());
    fake.focusHandler!({ payload: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listed('/notes')).toBe(1);

    const failure = { code: 'folders.watchFailed', args: { reason: 'no access' }, message: 'Rust English' };
    await eventModule.emit('lintel://folder-watch-failed', { root: '/notes', error: failure });
    await vi.waitFor(() => expect(statusText(container)).toContain(FAILED));

    fake.focusHandler!({ payload: false });
    fake.focusHandler!({ payload: true });
    await vi.waitFor(() => expect(listed('/notes')).toBe(2));
    fake.focusHandler!({ payload: true });
    await vi.waitFor(() => expect(listed('/notes')).toBe(3));
  });
});

describe('App Open Folder and Close Folder (sidebar spec item 6)', () => {
  const entry = (dir: string, name: string, kind: 'file' | 'folder'): FolderEntry => ({ name, path: `${dir}/${name}`, kind, link: false });

  beforeEach(() => {
    // The menu is built once the settings load; another test may have left the load waiting.
    vi.mocked(loadSettings).mockImplementation(async () => settings);
    folders.listings = {
      '/notes': { entries: [entry('/notes', 'drafts', 'folder'), entry('/notes', 'todo.md', 'file')], truncated: false },
      '/notes/drafts': { entries: [entry('/notes/drafts', 'plan.md', 'file')], truncated: false },
      '/other': { entries: [entry('/other', 'b.md', 'file')], truncated: false },
    };
    folders.gates = {};
    folders.fails.clear();
    Element.prototype.scrollIntoView = vi.fn() as unknown as Element['scrollIntoView'];
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
  });

  async function menuHandlers(): Promise<MenuHandlers> {
    await vi.waitFor(() => expect(syncAppMenu).toHaveBeenCalled());
    return vi.mocked(syncAppMenu).mock.lastCall![0];
  }

  it('ticks View > Show Sidebar when File > Open Folder… shows a hidden sidebar (Ruling 60)', async () => {
    sidebar.visible = false;
    render(App);
    const h = await menuHandlers();
    vi.mocked(setSidebarChecked).mockClear();
    vi.mocked(open).mockResolvedValueOnce('/notes');

    await h.openFolder();

    expect(sidebar).toMatchObject({ visible: true, mode: 'files', folder: '/notes' });
    await vi.waitFor(() => expect(setSidebarChecked).toHaveBeenLastCalledWith(true));
  });

  it("reveals the active tab's file in the new tree when a folder opens while Files is shown", async () => {
    const plan = createDoc({ path: '/notes/drafts/plan.md', raw: '# Plan\n', hash: 'h', mode: 'edit' });
    fake.active = plan.id;
    Object.assign(sidebar, { mode: 'files', folder: '/other' });
    const { container } = render(App);
    const h = await menuHandlers();
    await vi.waitFor(() => expect(container.querySelector('[role="tree"]')).not.toBeNull());
    vi.mocked(open).mockResolvedValueOnce('/notes');

    await h.openFolder();

    await vi.waitFor(() =>
      expect(container.querySelector('[role="treeitem"][aria-selected="true"] > .row .name')?.textContent).toBe('plan.md'),
    );
  });

  it('enables File > Close Folder as a folder opens and closes, and again when the window gains focus (Ruling 59)', async () => {
    render(App);
    const h = await menuHandlers();
    await vi.waitFor(() => expect(setCloseFolderEnabled).toHaveBeenLastCalledWith(false));
    vi.mocked(open).mockResolvedValueOnce('/notes');

    await h.openFolder();
    await vi.waitFor(() => expect(setCloseFolderEnabled).toHaveBeenLastCalledWith(true));

    closeFolder();
    await vi.waitFor(() => expect(setCloseFolderEnabled).toHaveBeenLastCalledWith(false));

    sidebar.folder = '/notes';
    flushSync();
    vi.mocked(setCloseFolderEnabled).mockClear();
    fake.focusHandler!({ payload: true });
    expect(setCloseFolderEnabled).toHaveBeenCalledWith(true);
  });

  it('closes the folder from File > Close Folder, keeping the tabs, and Files says no folder is open', async () => {
    const a = createDoc({ path: '/notes/todo.md', raw: '# Todo\n', hash: 'h', mode: 'edit' });
    fake.active = a.id;
    Object.assign(sidebar, { mode: 'files', folder: '/notes' });
    const { container } = render(App);
    const h = await menuHandlers();

    h.closeFolder();

    await vi.waitFor(() => expect(sidebar.folder).toBeNull());
    flushSync();
    expect(docs.has(a.id)).toBe(true);
    expect(container.querySelector('.files .note')?.textContent?.trim()).toBe('No folder open.');
  });

  it('writes the folder to session.json 1 s after it opens, and none 1 s after it closes (Ruling 64)', async () => {
    const real = await vi.importActual<typeof import('./lib/os/session')>('./lib/os/session');
    vi.mocked(restoreWindow).mockImplementationOnce(real.restoreWindow);
    vi.mocked(scheduleWindowSave).mockImplementation(real.scheduleWindowSave);
    onTestFinished(() => void vi.mocked(scheduleWindowSave).mockReset());
    const stored = () => fakeStore('session.json').data.get('window:main') as { folder?: string | null } | undefined;
    render(App);
    await vi.waitFor(() => expect(restoreAllWindows).toHaveBeenCalled());
    vi.useFakeTimers();

    sidebar.folder = '/notes';
    flushSync();
    await vi.advanceTimersByTimeAsync(999);
    expect(stored()?.folder).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(stored()?.folder).toBe('/notes');

    closeFolder();
    flushSync();
    await vi.advanceTimersByTimeAsync(1000);
    expect(stored()?.folder).toBeNull();
  });

  it('saves the session when a folder opens or closes (Ruling 58)', async () => {
    render(App);
    flushSync();
    const save = vi.mocked(scheduleWindowSave);
    save.mockClear();

    sidebar.folder = '/notes';
    flushSync();
    expect(save).toHaveBeenCalledTimes(1);

    closeFolder();
    flushSync();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith('main');
  });
});

describe('App following a rename (sidebar spec item 10)', () => {
  const PATHS_MOVED = 'lintel://paths-moved';
  const pathsMovedListens = () => listenCalls.filter((c) => c.event === PATHS_MOVED);

  beforeEach(() => {
    listenCalls.length = 0;
    folders.listings = {
      '/n/notes/drafts': { entries: [], truncated: false },
      '/n/ideas/drafts': { entries: [], truncated: false },
    };
    folders.gates = {};
    folders.fails.clear();
  });

  it('listens for moves sent to this window only, once per mount', async () => {
    fake.label = 'window-3';
    const { unmount } = render(App);
    await vi.waitFor(() => expect(pathsMovedListens()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(pathsMovedListens()).toEqual([
      { event: PATHS_MOVED, options: { target: { kind: 'WebviewWindow', label: 'window-3' } } },
    ]);
    unmount();
  });

  it('stops following moves once unmounted', async () => {
    const a = createDoc({ path: '/n/notes/a.md', raw: 'a\n', hash: 'h', mode: 'edit' });
    const { unmount } = render(App);
    await vi.waitFor(() => expect(pathsMovedListens()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await eventModule.emit(PATHS_MOVED, { moves: [{ from: '/n/notes/a.md', to: '/n/notes/c.md' }] });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(a.path).toBe('/n/notes/a.md');
  });

  it("retitles each of the doc's tabs and the window, and saves the session", async () => {
    const a = createDoc({ path: '/n/notes/a.md', raw: 'a\n', hash: 'h', mode: 'edit' });
    const b = createDoc({ path: '/n/other/b.md', raw: 'b\n', hash: 'h', mode: 'edit' });
    fake.panels = [a.id, b.id, `${a.id}~2`];
    setActive(a.id);
    render(App);
    await vi.waitFor(() => expect(pathsMovedListens()).toHaveLength(1));
    vi.mocked(scheduleWindowSave).mockClear();

    await eventModule.emit(PATHS_MOVED, { moves: [{ from: '/n/notes/a.md', to: '/n/notes/c.md' }] });

    await vi.waitFor(() => expect(a.path).toBe('/n/notes/c.md'));
    expect(fake.refreshTab.mock.calls).toEqual([[a.id], [`${a.id}~2`]]);
    expect(scheduleWindowSave).toHaveBeenCalledWith('main');
    flushSync();
    await vi.waitFor(() => expect(fake.setTitle).toHaveBeenLastCalledWith('c.md — Lintel'));
  });

  it('switches a folder inside the moved one, watches it there, and keeps the mode, fold and recent folders', async () => {
    Object.assign(sidebar, { mode: 'files', folded: true, folder: '/n/notes/drafts' });
    render(App);
    await vi.waitFor(() => expect(pathsMovedListens()).toHaveLength(1));
    vi.mocked(watchFolder).mockClear();

    await eventModule.emit(PATHS_MOVED, { moves: [{ from: '/n/notes', to: '/n/ideas' }] });

    await vi.waitFor(() => expect(sidebar.folder).toBe('/n/ideas/drafts'));
    expect(watchFolder).toHaveBeenCalledExactlyOnceWith('/n/ideas/drafts');
    expect(sidebar).toMatchObject({ mode: 'files', folded: true });
    expect(recordRecentFolder).not.toHaveBeenCalled();
  });
});
