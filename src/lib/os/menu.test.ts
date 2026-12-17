import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CheckMenuItem, Menu, MenuItem } from '@tauri-apps/api/menu';
import { history } from '@codemirror/commands';
import { openSearchPanel, search } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createDoc } from '../docs/store.svelte';
import { sidebar } from '../layout/sidebar.svelte';
import { registerFind, registerView, setActiveDocSource, setEditorsLocked, viewPanelId } from '../editor/views';
import { closeFollower, dispatchToDoc, followDoc } from '../editor/docState';
import { editorExtensions } from '../editor/setup';
import { eventModule, events, listenCalls, resetFakes } from '../../test/fakes';
import { byId, flatten, handlers, type Entry } from '../../test/menu';
import { loadSettings, settings, updateSettings } from '../settings/settings.svelte';
import {
  buildAppMenu,
  menuEntries,
  menuShortcuts,
  relabelAppMenu,
  runHistory,
  setCloseFolderEnabled,
  setSidebarChecked,
  setSplitEnabled,
  setTabMenuState,
  setToolbarChecked,
  syncAppMenu,
  takeAppMenu,
} from './menu';
import { setMenuBlocked } from './menuGate';
import { listenMenuKeys, PAIR_MS } from './menuKeys';
import { currentPlatform, type Platform } from './platform';
import { getRecent, getRecentFolders, knownRecent, knownRecentFolders } from './recent';
import { focusedSettingsWindow } from '../../settings/settingsWindow';
import { nextMisspelling } from '../spell/nextMisspelling';
import { misspellingAt, spellExtension, type SpellConfig } from '../spell/spellExtension';
import { nextLintProblem } from '../lint/nextLintProblem';
import { lintExtension, lintSource } from '../lint/lintExtension';
import { setDiagnostics } from '@codemirror/lint';
import { registerLanguage, setUiLanguage, t } from '../i18n/index.svelte';
import { en } from '../i18n/en';
import { pseudoLocalize } from '../i18n/pseudo';
import type { Translation } from '../i18n/types';

const WRAPPED = /^⟦[^]*⟧$/u;

function usePseudoLanguage(): void {
  beforeEach(() => registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) }));
  afterEach(() => setUiLanguage('en'));
}

// Models Tauri: one app-wide id -> handler map; a later item with the same id replaces
// the handler, and closing a menu removes its ids whoever owns them now.
const tauri = vi.hoisted(() => ({
  channels: new Map<string, (id: string) => void>(),
  appMenu: null as unknown,
}));

type Built = { id?: string; action?: (id: string) => void; items?: Built[] };

function eachItem(items: Built[], visit: (item: Built) => void): void {
  for (const item of items) {
    visit(item);
    eachItem(item.items ?? [], visit);
  }
}

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: {
    new: vi.fn(async ({ items }: { items: Built[] }) => {
      eachItem(items, (item) => {
        if (item.id && item.action) tauri.channels.set(item.id, item.action);
      });
      const menu = {
        setAsAppMenu: vi.fn(async () => {
          const previous = tauri.appMenu;
          tauri.appMenu = menu;
          return previous;
        }),
        close: vi.fn(async () => {
          eachItem(items, (item) => item.id && tauri.channels.delete(item.id));
        }),
      };
      return menu;
    }),
  },
  CheckMenuItem: {
    new: vi.fn(async (opts: { id: string; action: (id: string) => void; checked: boolean }) => {
      tauri.channels.set(opts.id, opts.action);
      return {
        id: opts.id,
        checked: opts.checked,
        setChecked: vi.fn(async function (this: { checked: boolean }, checked: boolean) {
          this.checked = checked;
        }),
        isChecked: vi.fn(async function (this: { checked: boolean }) {
          return this.checked;
        }),
        close: vi.fn(async () => {}),
      };
    }),
  },
  MenuItem: {
    new: vi.fn(async (opts: { id: string; text: string; action: (id: string) => void; enabled?: boolean }) => {
      tauri.channels.set(opts.id, opts.action);
      return {
        id: opts.id,
        text: opts.text,
        enabled: opts.enabled ?? true,
        setEnabled: vi.fn(async function (this: { enabled: boolean }, enabled: boolean) {
          this.enabled = enabled;
        }),
        setText: vi.fn(async function (this: { text: string }, text: string) {
          this.text = text;
        }),
        close: vi.fn(async () => {}),
      };
    }),
  },
}));

vi.mock('../../settings/settingsWindow', () => ({ focusedSettingsWindow: vi.fn(async () => null) }));
const thisWindow = vi.hoisted(() => ({ label: 'main', isFocused: vi.fn(async () => true) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => thisWindow }));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/event', () => import('../../test/fakes').then((f) => f.eventModule));
vi.mock('@tauri-apps/api/core', () => import('../../test/fakes').then((f) => f.coreModule));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(async () => '9.8.7') }));
vi.mock('../spell/nextMisspelling', () => ({ nextMisspelling: vi.fn(async () => true) }));
vi.mock('../lint/nextLintProblem', () => ({ nextLintProblem: vi.fn(async () => true) }));
const recentList = vi.hoisted(() => ({ changed: new Set<() => void>() }));
vi.mock('./recent', () => ({
  getRecent: vi.fn(),
  knownRecent: vi.fn(),
  knownRecentFolders: vi.fn(),
  getRecentFolders: vi.fn(),
  onRecentChanged: (cb: () => void) => {
    recentList.changed.add(cb);
    return () => recentList.changed.delete(cb);
  },
}));

beforeEach(async () => {
  resetFakes();
  recentList.changed.clear();
  vi.mocked(getRecent).mockReset();
  vi.mocked(getRecent).mockImplementation(async (limit) => ['/notes/a.md'].slice(0, limit));
  vi.mocked(knownRecent).mockReset();
  vi.mocked(knownRecent).mockImplementation(async (limit) => ['/notes/a.md'].slice(0, limit));
  vi.mocked(knownRecentFolders).mockReset();
  vi.mocked(knownRecentFolders).mockResolvedValue([]);
  vi.mocked(getRecentFolders).mockReset();
  await loadSettings();
  vi.mocked(Menu.new).mockClear();
  vi.mocked(CheckMenuItem.new).mockClear();
  await setSplitEnabled(true);
  await setCloseFolderEnabled(false);
  await setTabMenuState(NO_TAB);
  vi.mocked(MenuItem.new).mockClear();
  vi.mocked(focusedSettingsWindow).mockResolvedValue(null);
  sidebar.visible = true;
  thisWindow.label = 'main';
  thisWindow.isFocused.mockReset();
  thisWindow.isFocused.mockResolvedValue(true);
  // A test may leave the menu with another window.
  takeAppMenu();
});

const NO_TAB = { hasTab: false, hasPath: false, pinned: false, hasRight: false, tooLarge: false };

// Edit commands first ask which window is focused (Ruling 142).
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('menuEntries', () => {
  it('puts the app menu first on macOS, with a Quit that asks about unsaved docs', () => {
    const h = handlers();
    const entries = menuEntries(h, [], 'macos') as Entry[];

    expect(entries.map((e) => e.text)).toEqual(['Lintel', 'File', 'Edit', 'View', 'Window', 'Help']);
    const quit = entries[0].items!.at(-1)!;
    expect(quit.text).toBe('Quit Lintel');
    quit.action!();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('ends File with an Exit that calls the same quit on Windows and Linux', () => {
    const h = handlers();
    const entries = menuEntries(h, [], 'windows') as Entry[];

    expect(entries.map((e) => e.text)).toEqual(['File', 'Edit', 'View', 'Window', 'Help']);
    const exit = entries[0].items!.at(-1)!;
    expect(exit.text).toBe('Exit');
    exit.action!();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('gives Linux a Window menu with only the area and tab items, as GTK cannot minimize or maximize', () => {
    const entries = menuEntries(handlers(), [], 'linux') as Entry[];

    expect(entries.map((e) => e.text)).toEqual(['File', 'Edit', 'View', 'Window', 'Help']);
    expect(entries[3].items!.map((e) => e.text ?? e.item)).toEqual([
      'Focus Next Area',
      'Focus Previous Area',
      'Separator',
      'Show Next Tab',
      'Show Previous Tab',
      'Separator',
      'Pin Tab',
      'Separator',
      'Close Other Tabs',
      'Close Tabs to the Right',
      'Close All Tabs',
      'Separator',
      'Open in New Window',
      'Copy Path',
      'Show in Folder',
    ]);
    const predefined = flatten(entries).map((e) => e.item);
    expect(predefined).not.toContain('Minimize');
    expect(predefined).not.toContain('Maximize');
  });

  it.each([
    ['macos', 'CmdOrCtrl+Shift+]', 'CmdOrCtrl+Shift+['],
    ['windows', 'Ctrl+Tab', 'Ctrl+Shift+Tab'],
    ['linux', 'Ctrl+Tab', 'Ctrl+Shift+Tab'],
  ] as const)('puts Show Next and Show Previous Tab in the Window menu on %s (Ruling 167)', (platform, next, previous) => {
    const h = handlers();
    const entries = menuEntries(h, [], platform) as Entry[];
    const window = entries.find((e) => e.text === 'Window')!;

    const nextItem = byId(window.items!, 'next-tab');
    const previousItem = byId(window.items!, 'previous-tab');
    expect([nextItem.text, nextItem.accelerator]).toEqual(['Show Next Tab', next]);
    expect([previousItem.text, previousItem.accelerator]).toEqual(['Show Previous Tab', previous]);
    nextItem.action!();
    previousItem.action!();
    expect(h.nextTab).toHaveBeenCalledOnce();
    expect(h.previousTab).toHaveBeenCalledOnce();
  });

  it.each(['macos', 'windows', 'linux'] as const)(
    'puts Focus Next Area (F6) and Focus Previous Area (Shift+F6) in the Window menu on %s (spec item 8)',
    (platform) => {
      const h = handlers();
      const window = (menuEntries(h, [], platform) as Entry[]).find((e) => e.text === 'Window')!;

      expect(window.items!.map((e) => e.id)).toEqual(expect.arrayContaining(['focus-next-area', 'focus-previous-area']));
      const next = byId(window.items!, 'focus-next-area');
      const previous = byId(window.items!, 'focus-previous-area');
      expect([next.text, next.accelerator]).toEqual(['Focus Next Area', 'F6']);
      expect([previous.text, previous.accelerator]).toEqual(['Focus Previous Area', 'Shift+F6']);
      next.action!('focus-next-area');
      expect([vi.mocked(h.focusNextArea).mock.calls.length, vi.mocked(h.focusPreviousArea).mock.calls.length]).toEqual([1, 0]);
      previous.action!('focus-previous-area');
      expect(h.focusPreviousArea).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['macos', 'Reveal in Finder'],
    ['windows', 'Show in Explorer'],
    ['linux', 'Show in Folder'],
  ] as const)('puts the tab actions in the Window menu on %s, each for the active tab (spec item 8)', (platform, reveal) => {
    const h = handlers();
    const window = (menuEntries(h, [], platform) as Entry[]).find((e) => e.text === 'Window')!;
    const ids = [
      'tab-pin',
      'tab-close-others',
      'tab-close-right',
      'tab-close-all',
      'tab-new-window',
      'tab-copy-path',
      'tab-reveal',
    ] as const;

    expect(ids.map((id) => byId(window.items!, id).text)).toEqual([
      'Pin Tab',
      'Close Other Tabs',
      'Close Tabs to the Right',
      'Close All Tabs',
      'Open in New Window',
      'Copy Path',
      reveal,
    ]);
    for (const id of ids) {
      const item = byId(window.items!, id);
      // No key of their own, so nothing for runOncePerPress to pair.
      expect(item.accelerator).toBeUndefined();
      item.action!();
      expect(h.tabAction).toHaveBeenLastCalledWith(id);
    }
    expect(h.tabAction).toHaveBeenCalledTimes(ids.length);
  });

  it.each([
    ['macos', ['lintel-github', 'third-party-notices']],
    ['windows', ['About', 'Separator', 'lintel-github', 'third-party-notices']],
    ['linux', ['About', 'Separator', 'lintel-github', 'third-party-notices']],
  ] as const)('puts Third-Party Notices in the Help menu on %s (Ruling 328)', (platform, expected) => {
    const h = handlers();
    const help = (menuEntries(h, [], platform) as Entry[]).find((e) => e.text === 'Help')!;

    const kinds = help.items!.map((e) => e.id ?? (typeof e.item === 'string' ? e.item : Object.keys(e.item!)[0]));
    expect(kinds).toEqual(expected);
    const item = byId(help.items!, 'third-party-notices');
    expect(item.text).toBe('Third-Party Notices');
    item.action!();
    expect(h.openNotices).toHaveBeenCalledOnce();
  });

  it.each(['macos', 'windows', 'linux'] as const)('puts Lintel on GitHub in the Help menu on %s (spec 13a)', (platform) => {
    const h = handlers();
    const help = (menuEntries(h, [], platform) as Entry[]).find((e) => e.text === 'Help')!;

    const item = byId(help.items!, 'lintel-github');
    expect(item.text).toBe('Lintel on GitHub');
    item.action!();
    expect(h.openGithub).toHaveBeenCalledOnce();
  });

  it('gives the macOS About the version once and the repo address as text (Ruling 4)', () => {
    const app = (menuEntries(handlers(), [], 'macos', '9.8.7') as Entry[])[0];

    expect(app.items![0].item).toEqual({
      About: { name: 'Lintel', version: '9.8.7', shortVersion: '', credits: 'https://github.com/robgaskell/lintel' },
    });
  });

  it.each(['windows', 'linux'] as const)('gives the %s About the version and the repo address (Ruling 4)', (platform) => {
    const help = (menuEntries(handlers(), [], platform, '9.8.7') as Entry[]).find((e) => e.text === 'Help')!;

    expect(help.items![0].item).toEqual({
      About: { name: 'Lintel', version: '9.8.7', website: 'https://github.com/robgaskell/lintel' },
    });
  });

  it('has no predefined Quit, Close Window, Undo or Redo on any platform', () => {
    for (const platform of ['macos', 'windows', 'linux'] as const) {
      const predefined = flatten(menuEntries(handlers(), [], platform) as Entry[]).map((e) => e.item);
      for (const kind of ['Quit', 'CloseWindow', 'Undo', 'Redo']) {
        expect(predefined).not.toContain(kind);
      }
    }
  });

  const kindOf = (e: Entry) => (typeof e.item === 'string' ? e.item : Object.keys(e.item as object)[0]);
  const predefinedTexts = (platform: Platform) =>
    flatten(menuEntries(handlers(), [], platform) as Entry[])
      .filter((e) => e.item !== undefined && e.item !== 'Separator')
      .map((e) => [kindOf(e), e.text]);

  // muda's own English labels, which it never translates; & marks the Windows and Linux access key.
  it('names each predefined item as muda would, in words Lintel can translate (Ruling 31)', () => {
    expect(predefinedTexts('macos')).toEqual([
      ['About', 'About Lintel'],
      ['Services', 'Services'],
      ['Hide', 'Hide Lintel'],
      ['HideOthers', 'Hide Others'],
      ['ShowAll', 'Show All'],
      ['Cut', 'Cu&t'],
      ['Copy', '&Copy'],
      ['Paste', '&Paste'],
      ['SelectAll', 'Select &All'],
      ['Minimize', '&Minimize'],
      ['Maximize', 'Zoom'],
      ['BringAllToFront', 'Bring All to Front'],
    ]);
    const editAndWindow = [
      ['Cut', 'Cu&t'],
      ['Copy', '&Copy'],
      ['Paste', '&Paste'],
      ['SelectAll', 'Select &All'],
    ];
    expect(predefinedTexts('windows')).toEqual([
      ...editAndWindow,
      ['Minimize', '&Minimize'],
      ['Maximize', 'Ma&ximize'],
      ['About', '&About'],
    ]);
    expect(predefinedTexts('linux')).toEqual([...editAndWindow, ['About', '&About']]);
  });

  // Pins each item's key, which the en-XA test cannot: any wrapped key passes there.
  it('names every item with an id in English as before', () => {
    const named = (platform: Platform) =>
      Object.fromEntries(
        flatten(menuEntries(handlers(), [], platform) as Entry[])
          .filter((e) => e.id)
          .map((e) => [e.id, e.text]),
      );
    const common = {
      new: 'New',
      open: 'Open…',
      'open-folder': 'Open Folder…',
      'open-recent': 'Open Recent',
      'clear-recent': 'Clear Menu',
      save: 'Save',
      'save-as': 'Save As…',
      'close-tab': 'Close Tab',
      'close-folder': 'Close Folder',
      print: 'Print…',
      'export-pdf': 'Export as PDF…',
      'export-html': 'Export as HTML…',
      'export-docx': 'Export as Word…',
      settings: 'Settings…',
      undo: 'Undo',
      redo: 'Redo',
      find: 'Find…',
      'find-replace': 'Find and Replace…',
      'next-lint-problem': 'Next Lint Problem',
      'show-fixes': 'Show Fixes at Cursor',
      'next-misspelling': 'Next Misspelling',
      'mode-edit': 'Edit',
      'mode-split': 'Split',
      'mode-read': 'Read',
      'toggle-sidebar': 'Show Sidebar',
      'show-files': 'Files',
      'show-outline': 'Outline',
      'show-toolbar': 'Show Toolbar',
      'split-right': 'Split Right',
      'split-down': 'Split Down',
      'focus-next-area': 'Focus Next Area',
      'focus-previous-area': 'Focus Previous Area',
      'next-tab': 'Show Next Tab',
      'previous-tab': 'Show Previous Tab',
      'tab-pin': 'Pin Tab',
      'tab-close-others': 'Close Other Tabs',
      'tab-close-right': 'Close Tabs to the Right',
      'tab-close-all': 'Close All Tabs',
      'tab-new-window': 'Open in New Window',
      'tab-copy-path': 'Copy Path',
      __tauri_window_menu__: 'Window',
      __tauri_help_menu__: 'Help',
      'lintel-github': 'Lintel on GitHub',
      'third-party-notices': 'Third-Party Notices',
    };
    expect(named('macos')).toEqual({ ...common, quit: 'Quit Lintel', 'tab-reveal': 'Reveal in Finder' });
    expect(named('windows')).toEqual({ ...common, quit: 'Exit', 'tab-reveal': 'Show in Explorer' });
    expect(named('linux')).toEqual({ ...common, quit: 'Exit', 'tab-reveal': 'Show in Folder' });
  });

  describe('in en-XA', () => {
    usePseudoLanguage();

    it.each(['macos', 'windows', 'linux'] as const)('takes every item and menu name from the catalog on %s', (platform) => {
      setUiLanguage('en-XA');
      const entries = menuEntries(handlers(), ['/notes/a.md'], platform, '1.0') as Entry[];

      const unwrapped = flatten(entries)
        // The app menu is named for the product, and macOS shows the app's own name there.
        .filter((e) => !(entries[0] === e && platform === 'macos'))
        .filter((e) => e.text !== '/notes/a.md' && e.item !== 'Separator')
        .filter((e) => !WRAPPED.test(e.text ?? ''))
        .map((e) => e.text ?? kindOf(e));
      expect(unwrapped).toEqual([]);
    });
  });

  it('takes no label from the tab menu keys (Ruling 41)', () => {
    const tabKeys = Object.keys(en).filter((key) => key.startsWith('menu.tab.'));
    registerLanguage({
      tag: 'en-XB',
      nativeName: 'XB',
      messages: Object.fromEntries(tabKeys.map((key) => [key, `<${key}>`])) as Translation,
    });
    setUiLanguage('en-XB');
    onTestFinished(() => setUiLanguage('en'));

    for (const platform of ['macos', 'windows', 'linux'] as const) {
      const texts = flatten(menuEntries(handlers(), [], platform) as Entry[]).map((e) => e.text ?? '');
      expect(texts.filter((text) => text.startsWith('<menu.tab.'))).toEqual([]);
    }
  });

  it('enables Export as Word along with the other items', () => {
    const entries = menuEntries(handlers(), [], 'macos') as Entry[];
    const ready = [
      ...['settings', 'new', 'open', 'save', 'save-as', 'close-tab', 'undo', 'redo', 'find', 'toggle-sidebar'],
      ...['show-files', 'show-outline', 'split-right', 'split-down', 'print', 'export-pdf', 'export-html', 'export-docx'],
    ];
    for (const id of [...ready, 'mode-edit', 'mode-split', 'mode-read']) {
      expect(byId(entries, id).enabled).not.toBe(false);
    }
  });

  it('sets the mode from View > Edit, Split and Read, on Mod-1, 2 and 3', () => {
    const h = handlers();
    const entries = menuEntries(h, [], 'macos') as Entry[];
    const cases = [
      ['mode-edit', 'edit', 'CmdOrCtrl+1'],
      ['mode-split', 'split', 'CmdOrCtrl+2'],
      ['mode-read', 'read', 'CmdOrCtrl+3'],
    ] as const;
    for (const [id, mode, accelerator] of cases) {
      const item = byId(entries, id);
      expect(item.accelerator).toBe(accelerator);
      item.action!();
      expect(h.setMode).toHaveBeenLastCalledWith(mode);
    }
  });

  it.each(['macos', 'windows', 'linux'] as const)(
    'puts Split Right on CmdOrCtrl+\\ and Split Down in View on %s (Ruling 180)',
    (platform) => {
      const h = handlers();
      const view = (menuEntries(h, [], platform) as Entry[]).find((e) => e.text === 'View')!;

      const right = byId(view.items!, 'split-right');
      const down = byId(view.items!, 'split-down');
      expect([right.text, right.accelerator]).toEqual(['Split Right', 'CmdOrCtrl+\\']);
      expect([down.text, down.accelerator]).toEqual(['Split Down', undefined]);
      right.action!();
      expect(h.split).toHaveBeenLastCalledWith('right');
      down.action!();
      expect(h.split).toHaveBeenLastCalledWith('below');
    },
  );

  it('makes View > Show Sidebar a check item with no key that follows the sidebar and toggles it (sidebar spec item 2)', () => {
    const h = handlers();
    const item = byId(menuEntries(h, [], 'macos') as Entry[], 'toggle-sidebar') as Entry & {
      checked?: boolean;
    };
    expect([item.text, item.accelerator, item.checked]).toEqual(['Show Sidebar', undefined, true]);

    item.action!();
    expect(h.toggleSidebar).toHaveBeenCalledOnce();

    sidebar.visible = false;
    const hidden = byId(menuEntries(h, [], 'macos') as Entry[], 'toggle-sidebar') as { checked?: boolean };
    expect(hidden.checked).toBe(false);
  });

  it.each(['macos', 'windows', 'linux'] as const)(
    'lists Show Sidebar, Files, Outline, then Show Toolbar after the mode items in View on %s (sidebar spec item 3)',
    (platform) => {
      const h = handlers();
      const view = (menuEntries(h, [], platform) as Entry[]).find((e) => e.text === 'View')!;
      const ids = view.items!.map((e) => e.id);
      const start = ids.indexOf('mode-read') + 2;
      expect(view.items![start - 1]).toMatchObject({ item: 'Separator' });
      expect(ids.slice(start, start + 4)).toEqual(['toggle-sidebar', 'show-files', 'show-outline', 'show-toolbar']);

      const files = byId(view.items!, 'show-files');
      const outline = byId(view.items!, 'show-outline');
      expect([files.text, files.accelerator]).toEqual(['Files', 'CmdOrCtrl+Shift+E']);
      expect([outline.text, outline.accelerator]).toEqual(['Outline', 'CmdOrCtrl+Shift+O']);
      files.action!();
      expect(h.showFiles).toHaveBeenCalledOnce();
      outline.action!();
      expect(h.showOutline).toHaveBeenCalledOnce();
      expect(h.toggleSidebar).not.toHaveBeenCalled();
    },
  );

  it.each(['macos', 'windows', 'linux'] as const)(
    'makes Show Toolbar a check item that follows the setting on %s',
    (platform) => {
      const h = handlers();
      const item = byId(menuEntries(h, [], platform) as Entry[], 'show-toolbar') as Entry & { checked?: boolean };
      expect([item.text, item.accelerator, item.checked]).toEqual(['Show Toolbar', undefined, true]);

      item.action!();
      expect(h.toggleToolbar).toHaveBeenCalledOnce();
      expect(h.toggleSidebar).not.toHaveBeenCalled();

      settings.showToolbar = false;
      const hidden = byId(menuEntries(h, [], platform) as Entry[], 'show-toolbar') as { checked?: boolean };
      expect(hidden.checked).toBe(false);
    },
  );

  it('exports runHistory, which undoes and redoes the active editor as Edit > Undo and Redo do, in Read too', async () => {
    const doc = createDoc({ path: null, raw: 'a', hash: '', mode: 'edit' });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'a', extensions: [history()] }),
    });
    const forget = registerView(doc.id, doc.id, view);
    setActiveDocSource({ activePanelId: () => doc.id });
    view.dispatch({ changes: { from: 1, insert: 'b' } });

    await runHistory('undo');
    expect(view.state.doc.toString()).toBe('a');
    await runHistory('redo');
    expect(view.state.doc.toString()).toBe('ab');

    // Read can edit now (task boxes), so its Undo is the doc's as well (Ruling 17, not 97).
    doc.mode = 'read';
    await runHistory('undo');
    expect(view.state.doc.toString()).toBe('a');

    forget();
    setActiveDocSource(null);
    view.destroy();
  });

  it('in Read, does nothing with nothing to undo, and refuses while editors are locked (Ruling 17)', async () => {
    const doc = createDoc({ path: null, raw: 'a', hash: '', mode: 'read' });
    const view = followDoc(doc, document.body, editorExtensions());
    onTestFinished(() => closeFollower(view));
    onTestFinished(registerView(doc.id, doc.id, view));
    setActiveDocSource({ activePanelId: () => doc.id });
    onTestFinished(() => setActiveDocSource(null));
    onTestFinished(() => setEditorsLocked(false));

    await runHistory('undo');
    expect(doc.text).toBe('a');

    dispatchToDoc(doc.id, { changes: { from: 1, insert: 'b' } });
    setEditorsLocked(true);
    await runHistory('undo');
    expect(doc.text).toBe('ab');
    setEditorsLocked(false);
    await runHistory('undo');
    expect(doc.text).toBe('a');
    await runHistory('redo');
    expect(doc.text).toBe('ab');
  });

  it("undoes the doc while a search panel option has focus: a checkbox has no undo of its own", async () => {
    const doc = createDoc({ path: null, raw: 'a', hash: '', mode: 'split' });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'a', extensions: [history(), search()] }),
    });
    onTestFinished(registerView(doc.id, doc.id, view));
    setActiveDocSource({ activePanelId: () => doc.id });
    onTestFinished(() => {
      setActiveDocSource(null);
      view.destroy();
    });
    view.dispatch({ changes: { from: 1, insert: 'b' } });
    openSearchPanel(view);
    const option = view.dom.querySelector<HTMLInputElement>('.cm-search input[type=checkbox]')!;
    option.focus();
    expect(document.activeElement).toBe(option);

    await runHistory('undo');

    expect(view.state.doc.toString()).toBe('a');
  });

  it("undoes the active editor while a preview task box has focus, which has no undo of its own (v0.2.2 M1.3)", async () => {
    const doc = createDoc({ path: null, raw: 'a', hash: '', mode: 'split' });
    const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: 'a', extensions: [history()] }) });
    const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
    document.body.append(box);
    onTestFinished(registerView(doc.id, doc.id, view));
    setActiveDocSource({ activePanelId: () => doc.id });
    onTestFinished(() => {
      setActiveDocSource(null);
      view.destroy();
      box.remove();
    });
    view.dispatch({ changes: { from: 1, insert: 'b' } });
    box.focus();

    await runHistory('undo');

    expect(view.state.doc.toString()).toBe('a');
  });

  it("undoes and redoes the doc's one history from its active view, the edit made in another (M4.2)", async () => {
    const doc = createDoc({ path: null, raw: 'ab', hash: '', mode: 'edit' });
    const panel2 = viewPanelId(doc.id, 2);
    const one = followDoc(doc, document.body, editorExtensions());
    const two = followDoc(doc, document.body, editorExtensions());
    onTestFinished(() => [one, two].forEach(closeFollower));
    onTestFinished(registerView(doc.id, doc.id, one));
    onTestFinished(registerView(panel2, doc.id, two));
    setActiveDocSource({ activePanelId: () => panel2 });
    onTestFinished(() => setActiveDocSource(null));
    one.dispatch({ changes: { from: 2, insert: 'c' }, userEvent: 'input.type' });

    await runHistory('undo');
    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(['ab', 'ab', 'ab']);
    await runHistory('redo');
    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(['abc', 'abc', 'abc']);
  });

  it("runs Undo, Redo and Find in the active panel's editor, not the doc's last used one (M4.1)", async () => {
    const doc = createDoc({ path: '/v.md', raw: 'a', hash: 'h', mode: 'split' });
    const editor = () =>
      new EditorView({ parent: document.body, state: EditorState.create({ doc: 'a', extensions: [history(), search()] }) });
    const active = editor();
    const other = editor();
    const panel2 = viewPanelId(doc.id, 2);
    const forget = [registerView(panel2, doc.id, active), registerView(doc.id, doc.id, other)];
    other.focus();
    setActiveDocSource({ activePanelId: () => panel2 });
    active.dispatch({ changes: { from: 1, insert: 'b' } });
    other.dispatch({ changes: { from: 1, insert: 'c' } });
    const entries = menuEntries(handlers(), [], 'macos') as Entry[];

    byId(entries, 'undo').action!();
    await settle();
    expect([active.state.doc.toString(), other.state.doc.toString()]).toEqual(['a', 'ac']);
    byId(entries, 'redo').action!();
    await settle();
    expect([active.state.doc.toString(), other.state.doc.toString()]).toEqual(['ab', 'ac']);
    byId(entries, 'find').action!();
    await settle();
    expect(active.dom.querySelector('.cm-search')).not.toBeNull();
    expect(other.dom.querySelector('.cm-search')).toBeNull();

    forget.forEach((f) => f());
    setActiveDocSource(null);
    [active, other].forEach((v) => v.destroy());
  });

  it('opens Settings from Settings… on Cmd+, in the app menu on macOS and in File elsewhere (Ruling 141)', () => {
    for (const platform of ['macos', 'windows', 'linux'] as const) {
      const h = handlers();
      const entries = menuEntries(h, [], platform) as Entry[];
      const item = byId(entries, 'settings');
      expect(item.text).toBe('Settings…');
      expect(item.accelerator).toBe('CmdOrCtrl+,');
      item.action!();
      expect(h.openSettings).toHaveBeenCalledOnce();
      const home = platform === 'macos' ? entries[0] : entries.find((e) => e.text === 'File')!;
      expect(home.items!.some((e) => e.id === 'settings')).toBe(true);
    }
  });

  it('leaves the editor alone while Settings is focused: Undo, Redo and Find do nothing (Ruling 142)', async () => {
    const doc = createDoc({ path: '/s.md', raw: 'a', hash: 'h', mode: 'split' });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'a', extensions: [history(), search()] }),
    });
    const forget = registerView(doc.id, doc.id, view);
    setActiveDocSource({ activePanelId: () => doc.id });
    view.dispatch({ changes: { from: 1, insert: 'b' } });
    const entries = menuEntries(handlers(), [], 'macos') as Entry[];
    vi.mocked(focusedSettingsWindow).mockResolvedValue({} as never);

    byId(entries, 'undo').action!();
    byId(entries, 'find').action!();
    await settle();
    expect(view.state.doc.toString()).toBe('ab');
    expect(view.dom.querySelector('.cm-search')).toBeNull();

    vi.mocked(focusedSettingsWindow).mockResolvedValue(null);
    byId(entries, 'undo').action!();
    await settle();
    expect(view.state.doc.toString()).toBe('a');

    forget();
    setActiveDocSource(null);
    view.destroy();
  });

  it("runs Undo and Redo on the doc in Read (v0.2.2 Ruling 17), but Find opens the active panel's find bar (Ruling 97, v0.2.1 M1.3)", async () => {
    const doc = createDoc({ path: '/r.md', raw: 'a', hash: 'h', mode: 'read' });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'a', extensions: [history(), search()] }),
    });
    const openBar = vi.fn();
    const openOtherBar = vi.fn();
    const forget = [
      registerView(doc.id, doc.id, view),
      registerFind(doc.id, openBar),
      registerFind(viewPanelId(doc.id, 2), openOtherBar),
    ];
    setActiveDocSource({ activePanelId: () => doc.id });
    view.dispatch({ changes: { from: 1, insert: 'b' } });
    const entries = menuEntries(handlers(), [], 'macos') as Entry[];

    byId(entries, 'undo').action!();
    await settle();
    expect(view.state.doc.toString()).toBe('a');
    byId(entries, 'redo').action!();
    byId(entries, 'find').action!();
    await settle();
    expect(view.state.doc.toString()).toBe('ab');
    expect(view.dom.querySelector('.cm-search')).toBeNull();
    expect(openBar).toHaveBeenCalledOnce();
    expect(openOtherBar).not.toHaveBeenCalled();

    doc.mode = 'split';
    byId(entries, 'undo').action!();
    await settle();
    expect(view.state.doc.toString()).toBe('a');
    byId(entries, 'redo').action!();
    await settle();
    expect(view.state.doc.toString()).toBe('ab');
    byId(entries, 'find').action!();
    await settle();
    expect(view.dom.querySelector('.cm-search')).not.toBeNull();
    expect(openBar).toHaveBeenCalledOnce();

    doc.mode = 'read';
    byId(entries, 'undo').action!();
    await settle();
    expect(view.state.doc.toString()).toBe('a');

    forget.forEach((f) => f());
    setActiveDocSource(null);
    view.destroy();
  });

  it('opens no find bar in Read while Settings is focused (Ruling 142)', async () => {
    const doc = createDoc({ path: '/q.md', raw: 'a', hash: 'h', mode: 'read' });
    const openBar = vi.fn();
    const forget = registerFind(doc.id, openBar);
    setActiveDocSource({ activePanelId: () => doc.id });
    vi.mocked(focusedSettingsWindow).mockResolvedValue({} as never);

    byId(menuEntries(handlers(), [], 'macos') as Entry[], 'find').action!();
    await settle();
    expect(openBar).not.toHaveBeenCalled();

    forget();
    setActiveDocSource(null);
  });

  it.each([
    ['macos', 'Cmd+;'],
    ['windows', 'F7'],
    ['linux', 'F7'],
  ] as const)('puts Next Misspelling in Edit > Spelling, last, after Lint, with %s key %s', (platform, key) => {
    const edit = (menuEntries(handlers(), [], platform) as Entry[]).find((e) => e.text === 'Edit')!;
    const texts = edit.items!.map((e) => e.text ?? e.item);
    expect(texts.slice(-4)).toEqual(['Find and Replace…', 'Separator', t('lint.lintMenu'), t('spell.spellingMenu')]);
    const spelling = edit.items!.at(-1)!;
    expect(spelling.items!.map((e) => [e.id, e.text, e.accelerator])).toEqual([
      ['next-misspelling', t('spell.nextMisspelling'), key],
    ]);
    expect([t('spell.spellingMenu'), t('spell.nextMisspelling')]).toEqual(['Spelling', 'Next Misspelling']);
  });

  it.each([
    ['macos', "Cmd+'"],
    ['windows', 'F8'],
    ['linux', 'F8'],
  ] as const)('puts Next Lint Problem and Show Fixes at Cursor in Edit > Lint, before Spelling, on %s (Ruling 89)', (platform, key) => {
    const edit = (menuEntries(handlers(), [], platform) as Entry[]).find((e) => e.text === 'Edit')!;
    const lint = edit.items!.at(-2)!;
    expect(lint.text).toBe('Lint');
    expect(lint.items!.map((e) => [e.id, e.text, e.accelerator])).toEqual([
      ['next-lint-problem', 'Next Lint Problem', key],
      ['show-fixes', 'Show Fixes at Cursor', 'Alt+Enter'],
    ]);
    expect([t('lint.lintMenu'), t('lint.nextLintProblem'), t('lint.showFixes')]).toEqual([
      'Lint',
      'Next Lint Problem',
      'Show Fixes at Cursor',
    ]);
  });

  it('runs Next Lint Problem on the active editor, but not in Read, with no document or while Settings is focused', async () => {
    const doc = createDoc({ path: '/l.md', raw: 'a ', hash: 'h', mode: 'edit' });
    const view = new EditorView({ parent: document.body, doc: 'a ' });
    onTestFinished(() => view.destroy());
    const forget = registerView(doc.id, doc.id, view);
    onTestFinished(forget);
    setActiveDocSource({ activePanelId: () => doc.id });
    onTestFinished(() => setActiveDocSource(null));
    const next = vi.mocked(nextLintProblem);
    next.mockClear();
    // Never answers: the menu action must not wait for the lint.
    next.mockReturnValue(new Promise(() => {}));
    onTestFinished(() => void next.mockImplementation(async () => true));
    const item = byId(menuEntries(handlers(), [], 'windows') as Entry[], 'next-lint-problem');

    item.action!();
    await settle();
    expect(next).toHaveBeenCalledExactlyOnceWith(view, expect.any(Function));
    const shown = next.mock.calls[0][1]!;
    expect(shown()).toBe(true);

    doc.mode = 'read';
    expect(shown()).toBe(false);
    item.action!();
    await settle();
    doc.mode = 'split';
    expect(shown()).toBe(true);
    vi.mocked(focusedSettingsWindow).mockResolvedValue({} as never);
    item.action!();
    await settle();
    vi.mocked(focusedSettingsWindow).mockResolvedValue(null);
    forget();
    item.action!();
    await settle();
    expect(next).toHaveBeenCalledOnce();
  });

  it('runs Show Fixes at Cursor on the active editor, opening the card there, but not in Read', async () => {
    const config = () => ({ default: false, MD009: true });
    const doc = createDoc({ path: '/f.md', raw: 'a \n', hash: 'h', mode: 'read' });
    const view = new EditorView({
      state: EditorState.create({ doc: 'a \n', extensions: lintExtension(config, () => {}) }),
      parent: document.body,
    });
    onTestFinished(() => view.destroy());
    view.dispatch(setDiagnostics(view.state, await lintSource(config, () => {})(view)));
    view.dispatch({ selection: { anchor: 1 } });
    onTestFinished(registerView(doc.id, doc.id, view));
    setActiveDocSource({ activePanelId: () => doc.id });
    onTestFinished(() => setActiveDocSource(null));
    const item = byId(menuEntries(handlers(), [], 'macos') as Entry[], 'show-fixes');
    const card = () => view.dom.querySelector('.cm-lintCard-keyboard');

    item.action!();
    await settle();
    expect(card()).toBeNull();

    doc.mode = 'edit';
    item.action!();
    await settle();
    expect(card()?.textContent).toContain('MD009');
  });

  it('runs Next Misspelling on the active editor, but not in Read, with no document or while Settings is focused', async () => {
    const doc = createDoc({ path: '/n.md', raw: 'teh', hash: 'h', mode: 'edit' });
    const view = new EditorView({ parent: document.body, doc: 'teh' });
    onTestFinished(() => view.destroy());
    const forget = registerView(doc.id, doc.id, view);
    onTestFinished(forget);
    setActiveDocSource({ activePanelId: () => doc.id });
    onTestFinished(() => setActiveDocSource(null));
    const next = vi.mocked(nextMisspelling);
    next.mockClear();
    // Never answers: the menu action must not wait for the search (Ruling 86).
    next.mockReturnValue(new Promise(() => {}));
    onTestFinished(() => void next.mockImplementation(async () => true));
    const item = byId(menuEntries(handlers(), [], 'windows') as Entry[], 'next-misspelling');

    item.action!();
    await settle();
    expect(next).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledWith(view, expect.any(Function));
    const shown = next.mock.calls[0][1]!;
    expect(shown()).toBe(true);

    doc.mode = 'read';
    expect(shown()).toBe(false);
    item.action!();
    await settle();
    doc.mode = 'split';
    expect(shown()).toBe(true);
    vi.mocked(focusedSettingsWindow).mockResolvedValue({} as never);
    item.action!();
    await settle();
    vi.mocked(focusedSettingsWindow).mockResolvedValue(null);
    forget();
    item.action!();
    await settle();
    expect(next).toHaveBeenCalledOnce();
  });

  describe('Next Misspelling with the real search', () => {
    // Each lookup waits until the test lets it answer.
    const waiting: (() => void)[] = [];
    const config: SpellConfig = {
      enabled: () => true,
      language: () => 'en-GB',
      lookup: () => async (words) => {
        await new Promise<void>((resolve) => waiting.push(resolve));
        return words.map((word) => word !== 'teh');
      },
      ignored: () => new Set(),
      onError: () => {},
      suggest: async () => [],
      addWord: async () => {},
      ignore: () => {},
    };

    async function setup(mode: 'split' | 'edit') {
      const real = await vi.importActual<typeof import('../spell/nextMisspelling')>('../spell/nextMisspelling');
      vi.mocked(nextMisspelling).mockImplementation(real.nextMisspelling);
      onTestFinished(() => void vi.mocked(nextMisspelling).mockImplementation(async () => true));
      const doc = createDoc({ path: '/s.md', raw: 'a teh', hash: 'h', mode });
      const view = new EditorView({
        state: EditorState.create({ doc: 'a teh', extensions: [editorExtensions(), spellExtension(config)] }),
        parent: document.body,
      });
      onTestFinished(() => view.destroy());
      onTestFinished(registerView(doc.id, doc.id, view));
      setActiveDocSource({ activePanelId: () => doc.id });
      onTestFinished(() => setActiveDocSource(null));
      const item = byId(menuEntries(handlers(), [], 'macos') as Entry[], 'next-misspelling');
      // Answers every lookup asked so far, the editor's own check and the search's.
      const release = async () => {
        for (let i = 0; i < 20; i++) {
          while (waiting.length > 0) waiting.shift()!();
          await settle();
        }
      };
      return { doc, view, item, release };
    }

    it('guard: selects the word and opens its card in the editor pane in Split (Ruling 93)', async () => {
      const { view, item, release } = await setup('split');

      item.action!();
      await release();

      expect(view.state.selection.main).toMatchObject({ from: 2, to: 5 });
      expect(misspellingAt(view.state, 2)).not.toBeNull();
      expect(view.dom.querySelector('.cm-lintCard-keyboard')?.textContent).toContain(t('spell.cardMessage', { word: 'teh' }));
    });

    it('guard: drops the result when another tab becomes active during the search (Ruling 90)', async () => {
      const { view, item, release } = await setup('edit');

      item.action!();
      await settle();
      setActiveDocSource({ activePanelId: () => 'another-panel' });
      await release();

      expect(view.state.selection.main.head).toBe(0);
      expect(view.dom.querySelector('.cm-lintCard-keyboard')).toBeNull();
    });

    it('drops the result when the tab switches to Read during the search (Ruling 90)', async () => {
      const { doc, view, item, release } = await setup('split');

      item.action!();
      await settle();
      doc.mode = 'read';
      await release();

      expect(view.state.selection.main.head).toBe(0);
      expect(view.dom.querySelector('.cm-lintCard-keyboard')).toBeNull();
    });
  });

  it('lists recent paths, and disables Open Recent when there are none', () => {
    const h = handlers();
    expect(byId(menuEntries(h, [], 'macos') as Entry[], 'open-recent').enabled).toBe(false);

    const recent = byId(menuEntries(h, ['/notes/a.md'], 'macos') as Entry[], 'open-recent');
    expect(recent.enabled).toBe(true);
    recent.items![0].action!();
    expect(h.openRecent).toHaveBeenCalledWith('/notes/a.md');
  });

  it('keeps recent paths in the order given, newest first', () => {
    const recent = byId(menuEntries(handlers(), ['/b.md', '/a.md'], 'macos') as Entry[], 'open-recent');
    expect(recent.items!.slice(0, 2).map((e) => e.text)).toEqual(['/b.md', '/a.md']);
  });

  it('doubles & in a path label so it is not read as a mnemonic, and opens the real path', () => {
    const h = handlers();
    const recent = byId(menuEntries(h, ['/R&D/a.md'], 'macos') as Entry[], 'open-recent');

    expect(recent.items![0].text).toBe('/R&&D/a.md');
    recent.items![0].action!();
    expect(h.openRecent).toHaveBeenCalledWith('/R&D/a.md');
  });

  describe('recent folders (sidebar spec item 13)', () => {
    const shown = (recent: Entry) => recent.items!.map((e) => e.text ?? String(e.item));

    it('lists the files, a separator, the folders, a separator, then Clear Menu', () => {
      const lists = { files: ['/notes/a.md'], folders: ['/Users/rob/notes', '/work'] };
      const recent = byId(menuEntries(handlers(), lists, 'macos') as Entry[], 'open-recent');

      expect(shown(recent)).toEqual(['/notes/a.md', 'Separator', '/Users/rob/notes/', '/work/', 'Separator', 'Clear Menu']);
    });

    it('ends each folder with the Windows separator on Windows, once', () => {
      const lists = { files: [], folders: ['C:\\Users\\rob\\notes', 'D:\\'] };
      const recent = byId(menuEntries(handlers(), lists, 'windows') as Entry[], 'open-recent');

      expect(shown(recent)).toEqual(['C:\\Users\\rob\\notes\\', 'D:\\', 'Separator', 'Clear Menu']);
    });

    it('doubles & in a folder label and opens the real folder', () => {
      const h = handlers();
      const recent = byId(menuEntries(h, { files: [], folders: ['/R&D'] }, 'linux') as Entry[], 'open-recent');

      expect(recent.items![0].text).toBe('/R&&D/');
      recent.items![0].action!();
      expect(h.openRecentFolder).toHaveBeenCalledWith('/R&D');
      expect(h.openRecent).not.toHaveBeenCalled();
    });

    it('is enabled when either list has entries, with no separator left dangling', () => {
      const entry = (files: string[], folders: string[]) =>
        byId(menuEntries(handlers(), { files, folders }, 'macos') as Entry[], 'open-recent');

      expect(entry([], ['/notes']).enabled).toBe(true);
      expect(shown(entry([], ['/notes']))).toEqual(['/notes/', 'Separator', 'Clear Menu']);
      expect(entry(['/a.md'], []).enabled).toBe(true);
      expect(shown(entry(['/a.md'], []))).toEqual(['/a.md', 'Separator', 'Clear Menu']);
      expect(entry([], []).enabled).toBe(false);
      expect(shown(entry([], []))).toEqual(['Clear Menu']);
    });
  });

  it('leaves Open Recent out when the list is null (recentLimit 0)', () => {
    for (const platform of ['macos', 'windows', 'linux'] as const) {
      const ids = flatten(menuEntries(handlers(), null, platform) as Entry[]).map((e) => e.id);
      expect(ids).not.toContain('open-recent');
      expect(ids).not.toContain('clear-recent');
      expect(ids).toContain('open');
    }
  });
});

describe('buildAppMenu', () => {
  function click(base: string): void {
    const hits = [...tauri.channels].filter(([id]) => id.split('#')[0] === base);
    expect(hits).toHaveLength(1);
    const [id, action] = hits[0];
    action(id);
  }

  type LiveCheck = {
    id: string;
    checked: boolean;
    setChecked: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };

  // Each build makes one live check item per base id; `build` 0 is the first since the last clear.
  async function checkItems(base: string): Promise<LiveCheck[]> {
    const all = (await Promise.all(
      vi.mocked(CheckMenuItem.new).mock.results.map((r) => r.value),
    )) as unknown as LiveCheck[];
    return all.filter((item) => item.id.split('#')[0] === base);
  }

  it("stamps every id with this window's label, so windows never share an id (Ruling 188)", async () => {
    await buildAppMenu(handlers(), []);

    const ids = [...tauri.channels.keys()];
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) expect(id).toMatch(/^[a-z-]+#main#\d+$/);
  });

  it("pairs a built item's run with the page's key run, though Tauri calls it by its stamped id (v0.2 Ruling 62)", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 100 * PAIR_MS);
    onTestFinished(() => void vi.useRealTimers());
    const h = handlers();
    await buildAppMenu(h, []);
    onTestFinished(listenMenuKeys(menuShortcuts(h, 'windows'), 'windows'));
    const press = (key: string, code: string) =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true }));

    press('s', 'KeyS');
    click('save');
    expect(h.save).toHaveBeenCalledOnce();

    click('split-right');
    press('\\', 'Backslash');
    expect(h.split).toHaveBeenCalledOnce();
  });

  it("puts the app's own version in the About item", async () => {
    await buildAppMenu(handlers(), []);

    const items = vi.mocked(Menu.new).mock.lastCall![0]!.items as Entry[];
    const about = flatten(items).find((e) => typeof e.item === 'object' && 'About' in e.item!);
    expect(about?.item).toMatchObject({ About: { version: '9.8.7' } });
  });

  it('keeps every item working after a rebuild closes the old menu', async () => {
    const h = handlers();

    await buildAppMenu(h, []);
    await buildAppMenu(h, ['/notes/a.md']);
    click('quit');
    click('save');

    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.save).toHaveBeenCalledOnce();
    expect(vi.mocked(Menu.new)).toHaveBeenCalledTimes(2);
  });

  it('builds Show Sidebar as a check item and ticks it without a rebuild (Ruling 110)', async () => {
    const h = handlers();
    await buildAppMenu(h, []);
    const first = await vi.mocked(CheckMenuItem.new).mock.results[0].value;
    expect(first.checked).toBe(true);
    // The live item itself goes into the menu, or ticking it would change nothing on screen.
    const view = (vi.mocked(Menu.new).mock.lastCall![0]!.items as Built[]).find(
      (entry) => (entry as { text?: string }).text === 'View',
    );
    expect(view?.items).toContain(first);

    await setSidebarChecked(false);

    expect(first.setChecked).toHaveBeenLastCalledWith(false);
    expect(Menu.new).toHaveBeenCalledOnce();
  });

  it('greys out View > Split Right and Split Down without a rebuild (Ruling 192)', async () => {
    await buildAppMenu(handlers(), []);
    const live = await Promise.all(vi.mocked(MenuItem.new).mock.results.map((r) => r.value));
    const splits = live.filter((item) => /^split-(right|down)#/.test(item.id));
    expect(splits).toHaveLength(2);
    const view = (vi.mocked(Menu.new).mock.lastCall![0]!.items as Built[]).find(
      (entry) => (entry as { text?: string }).text === 'View',
    );
    for (const item of splits) expect(view?.items).toContain(item);

    await setSplitEnabled(false);
    for (const item of splits) expect(item.enabled).toBe(false);
    await setSplitEnabled(true);
    for (const item of splits) expect(item.enabled).toBe(true);
    expect(Menu.new).toHaveBeenCalledOnce();
  });

  it('builds the splits greyed when the active tab is already alone, and keeps a change made mid-build', async () => {
    await setSplitEnabled(false);
    await buildAppMenu(handlers(), []);
    const splitsBuilt = async () =>
      (await Promise.all(vi.mocked(MenuItem.new).mock.results.map((r) => r.value))).filter((item) =>
        /^split-(right|down)#/.test(item.id),
      );
    const first = await splitsBuilt();
    expect(first.map((item) => item.enabled)).toEqual([false, false]);

    vi.mocked(MenuItem.new).mockClear();
    const real = vi.mocked(MenuItem.new).getMockImplementation()!;
    vi.mocked(MenuItem.new).mockImplementationOnce(async (opts) => {
      const item = await real(opts);
      void setSplitEnabled(true); // the active tab changes mid-build
      return item;
    });
    await buildAppMenu(handlers(), []);
    const second = await splitsBuilt();
    expect(second.map((item) => item.enabled)).toEqual([true, true]);
    for (const item of first) expect(item.close).toHaveBeenCalled();
  });

  describe('File > Open Folder… and Close Folder (sidebar spec item 6)', () => {
    const closeFolderBuilt = async () =>
      (await Promise.all(vi.mocked(MenuItem.new).mock.results.map((r) => r.value))).filter((item) =>
        /^close-folder#/.test(item.id),
      );

    it.each(['macos', 'windows', 'linux'] as const)('puts Open Folder… after Open… and Close Folder after Close Tab, with no shortcut, on %s', (platform) => {
      const h = handlers();
      const entries = menuEntries(h, ['/notes/a.md'], platform) as Entry[];
      const fileIds = entries.find((e) => e.text === 'File')!.items!.map((e) => e.id);

      expect(fileIds.indexOf('open-folder')).toBe(fileIds.indexOf('open') + 1);
      expect(fileIds.indexOf('close-folder')).toBe(fileIds.indexOf('close-tab') + 1);
      expect(byId(entries, 'open-folder').accelerator).toBeUndefined();
      expect(byId(entries, 'close-folder').accelerator).toBeUndefined();

      byId(entries, 'open-folder').action!();
      byId(entries, 'close-folder').action!();
      expect(h.openFolder).toHaveBeenCalledOnce();
      expect(h.closeFolder).toHaveBeenCalledOnce();
    });

    it('greys out Close Folder with no folder, and enables it without a rebuild once one opens', async () => {
      expect(byId(menuEntries(handlers(), [], 'macos'), 'close-folder').enabled).toBe(false);
      expect(byId(menuEntries(handlers(), [], 'macos'), 'open-folder').enabled).not.toBe(false);
      await buildAppMenu(handlers(), []);
      const [item] = await closeFolderBuilt();
      expect(item.enabled).toBe(false);

      await setCloseFolderEnabled(true);
      expect(item.enabled).toBe(true);
      await setCloseFolderEnabled(false);
      expect(item.enabled).toBe(false);
      expect(Menu.new).toHaveBeenCalledOnce();
    });

    it('builds Close Folder enabled when the window has a folder, and keeps a change made mid-build', async () => {
      await setCloseFolderEnabled(true);
      await buildAppMenu(handlers(), []);
      const [first] = await closeFolderBuilt();
      expect(first.enabled).toBe(true);

      vi.mocked(MenuItem.new).mockClear();
      const real = vi.mocked(MenuItem.new).getMockImplementation()!;
      vi.mocked(MenuItem.new).mockImplementationOnce(async (opts) => {
        const item = await real(opts);
        void setCloseFolderEnabled(false); // the folder closes mid-build
        return item;
      });
      await buildAppMenu(handlers(), []);
      const [second] = await closeFolderBuilt();
      expect(second.enabled).toBe(false);
      expect(first.close).toHaveBeenCalled();
    });
  });

  describe('the Window menu tab items (spec item 8)', () => {
    const fileTab = { hasTab: true, hasPath: true, pinned: false, hasRight: true, tooLarge: false };
    type LiveItem = { id: string; text: string; enabled: boolean; close: ReturnType<typeof vi.fn> };
    async function tabItems(): Promise<Record<string, LiveItem>> {
      const live: LiveItem[] = await Promise.all(vi.mocked(MenuItem.new).mock.results.map((r) => r.value));
      return Object.fromEntries(live.filter((item) => /^tab-/.test(item.id)).map((item) => [item.id.split('#')[0], item]));
    }
    const enabled = (items: Record<string, LiveItem>) =>
      Object.fromEntries(Object.entries(items).map(([id, item]) => [id, item.enabled]));
    const allOn = {
      'tab-pin': true,
      'tab-close-others': true,
      'tab-close-right': true,
      'tab-close-all': true,
      'tab-new-window': true,
      'tab-copy-path': true,
      'tab-reveal': true,
    };

    it('builds them live in the Window menu, greyed out with no tab', async () => {
      await buildAppMenu(handlers(), []);
      const items = await tabItems();
      const window = (vi.mocked(Menu.new).mock.lastCall![0]!.items as Built[]).find(
        (entry) => (entry as { text?: string }).text === 'Window',
      );

      expect(Object.keys(items)).toHaveLength(7);
      for (const item of Object.values(items)) {
        expect(window?.items).toContain(item);
        expect(item.enabled).toBe(false);
      }
    });

    it('greys out Copy Path and Reveal for an untitled doc, and Close Tabs to the Right with none there, without a rebuild', async () => {
      await setTabMenuState(fileTab);
      await buildAppMenu(handlers(), []);
      const items = await tabItems();
      expect(enabled(items)).toEqual(allOn);

      await setTabMenuState({ ...fileTab, hasPath: false });
      expect(enabled(items)).toEqual({ ...allOn, 'tab-copy-path': false, 'tab-reveal': false });
      await setTabMenuState({ ...fileTab, hasRight: false });
      expect(enabled(items)).toEqual({ ...allOn, 'tab-close-right': false });
      await setTabMenuState(NO_TAB);
      for (const on of Object.values(enabled(items))) expect(on).toBe(false);
      expect(Menu.new).toHaveBeenCalledOnce();
    });

    it('reads Unpin Tab while the active tab is pinned, and follows the pin', async () => {
      await setTabMenuState(fileTab);
      await buildAppMenu(handlers(), []);
      const pin = (await tabItems())['tab-pin'];
      expect(pin.text).toBe('Pin Tab');

      await setTabMenuState({ ...fileTab, pinned: true });
      expect(pin.text).toBe('Unpin Tab');
      await setTabMenuState({ ...fileTab, pinned: false });
      expect(pin.text).toBe('Pin Tab');
    });

    it('greys out Open in New Window above the move limit and says why, as the tab menu does (Ruling 82)', async () => {
      await setTabMenuState(fileTab);
      await buildAppMenu(handlers(), []);
      const item = (await tabItems())['tab-new-window'];

      await setTabMenuState({ ...fileTab, tooLarge: true });

      expect([item.text, item.enabled]).toEqual(['Open in New Window (too large)', false]);
    });

    it('relabels Pin and Open in New Window live from the Window menu keys, not the tab menu keys (Ruling 41)', async () => {
      const tabKeys = Object.keys(en).filter((key) => key.startsWith('menu.tab.'));
      registerLanguage({
        tag: 'en-XB',
        nativeName: 'XB',
        messages: Object.fromEntries(tabKeys.map((key) => [key, `<${key}>`])) as Translation,
      });
      setUiLanguage('en-XB');
      onTestFinished(() => setUiLanguage('en'));
      await setTabMenuState(fileTab);
      await buildAppMenu(handlers(), []);
      const items = await tabItems();

      await setTabMenuState({ ...fileTab, pinned: true, tooLarge: true });
      const relabelled = [items['tab-pin'].text, items['tab-new-window'].text];
      await setTabMenuState(fileTab);
      relabelled.push(items['tab-pin'].text, items['tab-new-window'].text);

      expect(relabelled).toEqual(['Unpin Tab', 'Open in New Window (too large)', 'Pin Tab', 'Open in New Window']);
    });

    it('keeps the state across a rebuild, and a change made mid-build', async () => {
      const h = handlers();
      await setTabMenuState({ ...fileTab, pinned: true, hasPath: false });
      await buildAppMenu(h, []);
      const first = await tabItems();
      expect(first['tab-pin'].text).toBe('Unpin Tab');
      expect(enabled(first)).toEqual({ ...allOn, 'tab-copy-path': false, 'tab-reveal': false });

      vi.mocked(MenuItem.new).mockClear();
      const real = vi.mocked(MenuItem.new).getMockImplementation()!;
      vi.mocked(MenuItem.new).mockImplementationOnce(async (opts) => {
        const item = await real(opts);
        void setTabMenuState({ ...fileTab, hasRight: false }); // the active tab changes mid-build
        return item;
      });
      await buildAppMenu(h, ['/notes/a.md']);
      const second = await tabItems();

      expect(second['tab-pin'].text).toBe('Pin Tab');
      expect(enabled(second)).toEqual({ ...allOn, 'tab-close-right': false });
      for (const item of Object.values(first)) expect(item.close).toHaveBeenCalled();
      click('tab-close-all');
      expect(h.tabAction).toHaveBeenCalledWith('tab-close-all');
    });

    it('keeps a change made while the first build waits for the app version (Ruling 97)', async () => {
      vi.resetModules();
      const fresh = await import('./menu');
      const { getVersion } = await import('@tauri-apps/api/app');
      const menuApi = await import('@tauri-apps/api/menu');
      let giveVersion = (_: string) => {};
      vi.mocked(getVersion).mockReturnValueOnce(new Promise((resolve) => (giveVersion = resolve)));
      const real = vi.mocked(menuApi.MenuItem.new).getMockImplementation()!;
      let builtFirst = false;
      vi.mocked(menuApi.MenuItem.new).mockImplementation(async (opts) => {
        const item = await real(opts);
        if (!builtFirst) {
          builtFirst = true;
          // Back to how it was when the build started, once the entries are made.
          void fresh.setTabMenuState(NO_TAB);
          void fresh.setSplitEnabled(true);
        }
        return item;
      });
      onTestFinished(() => void vi.mocked(menuApi.MenuItem.new).mockImplementation(real));
      vi.mocked(menuApi.MenuItem.new).mockClear();

      const building = fresh.buildAppMenu(handlers(), []);
      await settle();
      await fresh.setTabMenuState(fileTab);
      await fresh.setSplitEnabled(false);
      giveVersion('9.8.7');
      await building;

      const live: LiveItem[] = await Promise.all(vi.mocked(menuApi.MenuItem.new).mock.results.map((r) => r.value));
      for (const item of live) expect([item.id, item.enabled]).toEqual([item.id, /^split-/.test(item.id)]);
    });

    it('starts greyed out before App has said which tab is active', async () => {
      vi.resetModules();
      const fresh = await import('./menu');
      const window = (fresh.menuEntries(handlers(), [], 'macos') as Entry[]).find((e) => e.text === 'Window')!;

      expect(byId(window.items!, 'tab-pin').enabled).toBe(false);
      expect(byId(window.items!, 'tab-close-all').enabled).toBe(false);
    });
  });

  it('re-ticks the item when the sidebar is toggled while the menu is being built', async () => {
    const real = vi.mocked(CheckMenuItem.new).getMockImplementation()!;
    vi.mocked(CheckMenuItem.new).mockImplementationOnce(async (opts) => {
      const item = await real(opts);
      sidebar.visible = false; // a toggle lands mid-build
      return item;
    });

    await buildAppMenu(handlers(), []);

    const item = await vi.mocked(CheckMenuItem.new).mock.results[0].value;
    expect(item.checked).toBe(false);
    expect(item.setChecked).toHaveBeenCalledWith(false);
  });

  it('moves the tick to the new item after a rebuild, which starts with the current value', async () => {
    const h = handlers();
    await buildAppMenu(h, []);
    const [first] = await checkItems('toggle-sidebar');
    sidebar.visible = false;

    await buildAppMenu(h, ['/notes/a.md']);
    const [, second] = await checkItems('toggle-sidebar');
    expect(second.checked).toBe(false);
    expect(first.close).toHaveBeenCalled();

    click('toggle-sidebar');
    expect(h.toggleSidebar).toHaveBeenCalledOnce();
    await setSidebarChecked(true);
    expect(second.setChecked).toHaveBeenLastCalledWith(true);
    expect(first.setChecked).not.toHaveBeenCalledWith(true);
  });

  it('builds Show Toolbar as a second check item and ticks it without a rebuild', async () => {
    await buildAppMenu(handlers(), []);
    const [item] = await checkItems('show-toolbar');
    expect(item.checked).toBe(true);
    const view = (vi.mocked(Menu.new).mock.lastCall![0]!.items as Built[]).find(
      (entry) => (entry as { text?: string }).text === 'View',
    );
    expect(view?.items).toContain(item);
    expect(await checkItems('toggle-sidebar')).toHaveLength(1);

    await setToolbarChecked(false);

    expect(item.setChecked).toHaveBeenLastCalledWith(false);
    expect(Menu.new).toHaveBeenCalledOnce();
  });

  it('builds Show Toolbar from the setting, re-ticks it after a change mid-build, and moves the tick on a rebuild', async () => {
    const h = handlers();
    settings.showToolbar = false;
    await buildAppMenu(h, []);
    const [first] = await checkItems('show-toolbar');
    expect(first.checked).toBe(false);

    const real = vi.mocked(CheckMenuItem.new).getMockImplementation()!;
    vi.mocked(CheckMenuItem.new).mockImplementation(async (opts) => {
      const item = await real(opts);
      settings.showToolbar = true; // another window changes it mid-build
      return item;
    });
    await buildAppMenu(h, ['/notes/a.md']);
    vi.mocked(CheckMenuItem.new).mockImplementation(real);
    const [, second] = await checkItems('show-toolbar');
    expect(second.setChecked).toHaveBeenCalledWith(true);
    expect(second.checked).toBe(true);
    expect(first.close).toHaveBeenCalled();

    click('show-toolbar');
    expect(h.toggleToolbar).toHaveBeenCalledOnce();
    await setToolbarChecked(false);
    expect(second.setChecked).toHaveBeenLastCalledWith(false);
    expect(first.setChecked).not.toHaveBeenCalled();
  });
  it('closes the unused Show Sidebar and Show Toolbar items when a build is given up (Rulings 37, 198)', async () => {
    const h = handlers();
    await buildAppMenu(h, []);
    thisWindow.isFocused.mockResolvedValue(false);

    await buildAppMenu(h, ['/notes/a.md']);

    const [shownSidebar, unusedSidebar] = await checkItems('toggle-sidebar');
    const [shownToolbar, unusedToolbar] = await checkItems('show-toolbar');
    expect(unusedSidebar.close).toHaveBeenCalled();
    expect(unusedToolbar.close).toHaveBeenCalled();
    expect(shownSidebar.close).not.toHaveBeenCalled();
    expect(shownToolbar.close).not.toHaveBeenCalled();
    // The shown menu's items still take the ticks.
    await setSidebarChecked(false);
    await setToolbarChecked(false);
    expect(shownSidebar.setChecked).toHaveBeenLastCalledWith(false);
    expect(shownToolbar.setChecked).toHaveBeenLastCalledWith(false);
  });
});

describe('syncAppMenu', () => {
  type Built = { id?: string; text?: string; items?: Built[] };

  function lastBuild(): Built[] {
    const items = vi.mocked(Menu.new).mock.lastCall?.[0]?.items as Built[] | undefined;
    if (!items) throw new Error('no menu built');
    return items;
  }

  function openRecentIn(items: Built[]): Built | undefined {
    const all: Built[] = [];
    eachItem(items, (item) => all.push(item));
    return all.find((item) => item.id === 'open-recent');
  }

  function recentTexts(): string[] | undefined {
    return openRecentIn(lastBuild())?.items?.map((e) => e.text ?? '');
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }

  it('builds the menu with the newest recentLimit paths, once when the check changes nothing', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());

    await vi.waitFor(() => expect(getRecent).toHaveBeenCalledWith(5));
    await settle();
    expect(Menu.new).toHaveBeenCalledOnce();
    expect(knownRecent).toHaveBeenCalledWith(5);
    expect(recentTexts()?.[0]).toBe('/notes/a.md');
    stop();
  });

  it('builds at once from the stored list while the disk check is slow, then refines it', async () => {
    const check = deferred<string[]>();
    vi.mocked(getRecent).mockReturnValueOnce(check.promise);
    const stop = syncAppMenu(handlers(), vi.fn());

    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
    expect(recentTexts()?.[0]).toBe('/notes/a.md');

    check.resolve([]);
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
    expect(recentTexts()).toEqual(['Clear Menu']);
    stop();
  });

  it('rebuilds when the recent list changes', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());

    vi.mocked(knownRecent).mockResolvedValue(['/notes/b.md', '/notes/a.md']);
    vi.mocked(getRecent).mockResolvedValue(['/notes/b.md', '/notes/a.md']);
    for (const cb of recentList.changed) cb();

    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
    expect(recentTexts()?.[0]).toBe('/notes/b.md');
    stop();
  });

  it('rebuilds once for a burst of changes', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());
    await vi.waitFor(() => expect(getRecent).toHaveBeenCalledOnce());
    // Fake time: on a busy runner, real 20 ms sleeps can add up past the 100 ms window.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());

    // Spaced out like the writes of a multi-file open, so each would finish on its own.
    for (let i = 0; i < 3; i++) {
      for (const cb of recentList.changed) cb();
      await vi.advanceTimersByTimeAsync(20);
    }
    await vi.advanceTimersByTimeAsync(1000);

    expect(getRecent).toHaveBeenCalledTimes(2);
    expect(Menu.new).toHaveBeenCalledTimes(2);
    stop();
  });

  it('hides Open Recent at once when recentLimit becomes 0 (Ruling 53)', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
    expect(openRecentIn(lastBuild())).toBeDefined();

    await updateSettings({ recentLimit: 0 });

    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
    expect(openRecentIn(lastBuild())).toBeUndefined();
    expect(getRecent).toHaveBeenCalledOnce();
    stop();
  });

  // The menu never waits on the disk for folders (Ruling 67): only the Files list checks them.
  it('shows the stored recent folders, at most 5 and at most recentLimit, unchecked', async () => {
    vi.mocked(knownRecentFolders).mockImplementation(async (limit) => ['/notes', '/work'].slice(0, limit));
    await updateSettings({ recentLimit: 20 });
    const stop = syncAppMenu(handlers(), vi.fn());

    const end = currentPlatform() === 'windows' ? '\\' : '/';

    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalled());
    await settle();
    expect(knownRecentFolders).toHaveBeenLastCalledWith(5);
    expect(recentTexts()).toEqual(['/notes/a.md', '', `/notes${end}`, `/work${end}`, '', 'Clear Menu']);

    await updateSettings({ recentLimit: 1 });
    await vi.waitFor(() => expect(knownRecentFolders).toHaveBeenLastCalledWith(1));
    await settle();
    expect(recentTexts()).toEqual(['/notes/a.md', '', `/notes${end}`, '', 'Clear Menu']);
    expect(getRecentFolders).not.toHaveBeenCalled();
    stop();
  });

  it('keeps the folders when the check drops a gone recent file', async () => {
    vi.mocked(knownRecentFolders).mockResolvedValue(['/notes']);
    vi.mocked(getRecent).mockResolvedValue([]);
    const end = currentPlatform() === 'windows' ? '\\' : '/';
    const stop = syncAppMenu(handlers(), vi.fn());

    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
    expect(recentTexts()).toEqual([`/notes${end}`, '', 'Clear Menu']);
    stop();
  });

  it('ticks Show Toolbar, without a rebuild, when any window changes the setting', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
    const item = (await vi.mocked(CheckMenuItem.new).mock.results.at(-1)!.value) as unknown as {
      id: string;
      setChecked: ReturnType<typeof vi.fn>;
    };
    expect(item.id).toMatch(/^show-toolbar#/);

    // As Rust tells every window after another one saves the change.
    await eventModule.emit('lintel://settings-changed', {
      revision: 1_000_000 + Date.now(),
      changes: { showToolbar: false },
    });

    await vi.waitFor(() => expect(item.setChecked).toHaveBeenLastCalledWith(false));
    await settle();
    expect(Menu.new).toHaveBeenCalledOnce();
    stop();
  });

  it('puts the Show Toolbar tick right on the next change after this listener missed one (Ruling 12)', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());
    // Another listener in this window takes a change before this one is registered, so the
    // first build ticks from the new value while this listener never heard of it.
    settings.showToolbar = false;
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
    const item = (await vi.mocked(CheckMenuItem.new).mock.results.at(-1)!.value) as unknown as {
      id: string;
      checked: boolean;
    };
    expect(item.id).toMatch(/^show-toolbar#/);
    expect(item.checked).toBe(false);

    // The next toggle, saved in another window.
    await eventModule.emit('lintel://settings-changed', {
      revision: 1_000_000 + Date.now(),
      changes: { showToolbar: true },
    });

    await vi.waitFor(() => expect(item.checked).toBe(true));
    stop();
  });

  it('leaves the Show Toolbar tick alone when another setting changes', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
    const item = (await vi.mocked(CheckMenuItem.new).mock.results.at(-1)!.value) as unknown as {
      id: string;
      setChecked: ReturnType<typeof vi.fn>;
    };
    expect(item.id).toMatch(/^show-toolbar#/);

    await updateSettings({ fontSize: 18 });
    await settle();
    expect(item.setChecked).not.toHaveBeenCalled();

    await updateSettings({ showToolbar: false });
    await vi.waitFor(() => expect(item.setChecked).toHaveBeenCalledWith(false));
    await updateSettings({ theme: 'dark' });
    await settle();
    expect(item.setChecked).toHaveBeenCalledOnce();
    stop();
  });

  it('does not rebuild for a setting that does not touch the menu', async () => {
    const stop = syncAppMenu(handlers(), vi.fn());
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());

    await updateSettings({ fontSize: 18 });
    await updateSettings({ recentLimit: 3 });

    await vi.waitFor(() => expect(getRecent).toHaveBeenLastCalledWith(3));
    await settle();
    expect(Menu.new).toHaveBeenCalledTimes(2);
    stop();
  });

  it('ignores a slow list check once a later change has rebuilt the menu', async () => {
    const check = deferred<string[]>();
    vi.mocked(getRecent).mockReturnValueOnce(check.promise);
    const stop = syncAppMenu(handlers(), vi.fn());
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());

    await updateSettings({ recentLimit: 0 });
    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
    check.resolve(['/notes/old.md']);
    await settle();

    expect(Menu.new).toHaveBeenCalledTimes(2);
    expect(openRecentIn(lastBuild())).toBeUndefined();
    stop();
  });

  it('still builds the menu, with an empty Open Recent, when the list cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(knownRecent).mockRejectedValue(new Error('store gone'));
    vi.mocked(getRecent).mockRejectedValue(new Error('store gone'));
    const onError = vi.fn();
    const stop = syncAppMenu(handlers(), onError);

    await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
    await settle();
    expect(Menu.new).toHaveBeenCalledOnce();
    expect(recentTexts()).toEqual(['Clear Menu']);
    expect(onError).not.toHaveBeenCalled();
    stop();
    error.mockRestore();
  });

  describe('with several document windows (Ruling 188)', () => {
    const otherWindowTakesTheMenu = async () => {
      await eventModule.emit('lintel://menu-owner', 'w-2');
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    it('tells the other windows when this one installs the menu', async () => {
      const listener = vi.fn();
      await eventModule.listen('lintel://menu-owner', listener);

      await buildAppMenu(handlers(), []);

      await vi.waitFor(() => expect(listener).toHaveBeenCalledWith(expect.objectContaining({ payload: 'main' })));
    });

    it('leaves the menu alone on a recent-list change once another window has it', async () => {
      const stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
      await settle();
      await otherWindowTakesTheMenu();

      for (const cb of recentList.changed) cb();
      await updateSettings({ recentLimit: 3 });
      await settle();

      expect(Menu.new).toHaveBeenCalledOnce();
      stop();
    });

    it('rebuilds the menu when this window gains focus after another had it', async () => {
      const stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
      await settle();
      await otherWindowTakesTheMenu();

      takeAppMenu();

      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
      for (const cb of recentList.changed) cb();
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(3));
      stop();
    });

    async function installedCount(): Promise<number> {
      let count = 0;
      for (const result of vi.mocked(Menu.new).mock.results) {
        const menu = (await result.value) as unknown as { setAsAppMenu: ReturnType<typeof vi.fn> };
        count += menu.setAsAppMenu.mock.calls.length;
      }
      return count;
    }

    it('gives up a rebuild once this window has lost focus, leaving the shown menu (Ruling 198)', async () => {
      const stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
      await settle();
      thisWindow.isFocused.mockResolvedValue(false);

      for (const cb of recentList.changed) cb();
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
      await settle();

      expect(await installedCount()).toBe(1);
      const unused = (await vi.mocked(Menu.new).mock.results[1].value) as unknown as {
        close: ReturnType<typeof vi.fn>;
      };
      expect(unused.close).toHaveBeenCalled();

      thisWindow.isFocused.mockResolvedValue(true);
      takeAppMenu();
      await vi.waitFor(async () => expect(await installedCount()).toBe(2));
      stop();
    });

    it("hears Rust's menu hand-over only when it names this window (Rulings 198, 213)", async () => {
      const stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(() =>
        expect(listenCalls).toContainEqual({
          event: 'lintel://menu-claim',
          options: { target: { kind: 'WebviewWindow', label: 'main' } },
        }),
      );
      stop();
    });

    it('takes the menu at once when Rust hands it over, focused or not (Ruling 198)', async () => {
      const stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
      await settle();
      await otherWindowTakesTheMenu();
      thisWindow.isFocused.mockResolvedValue(false);

      await eventModule.emit('lintel://menu-claim');

      await vi.waitFor(async () => expect(await installedCount()).toBe(2));
      stop();
    });

    it("builds the main window's first menu while it is still hidden, but not a new window's", async () => {
      thisWindow.isFocused.mockResolvedValue(false);
      let stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(async () => expect(await installedCount()).toBe(1));
      stop();
      await settle();

      thisWindow.label = 'w-1';
      await otherWindowTakesTheMenu();
      takeAppMenu();
      vi.mocked(Menu.new).mockClear();
      stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalled());
      await settle();
      expect(await installedCount()).toBe(0);
      stop();
    });

    it('does not rebuild on focus while its own menu is still the one shown', async () => {
      const stop = syncAppMenu(handlers(), vi.fn());
      await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
      await settle();

      takeAppMenu();
      await settle();

      expect(Menu.new).toHaveBeenCalledOnce();
      stop();
    });

    describe('on a language change (Ruling 30)', () => {
      usePseudoLanguage();

      const topNames = () => lastBuild().map((e) => e.text);

      it('rebuilds the menu once in the new language, though this window is not focused', async () => {
        onTestFinished(syncAppMenu(handlers(), vi.fn()));
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
        await settle();
        thisWindow.isFocused.mockResolvedValue(false);

        setUiLanguage('en-XA');
        relabelAppMenu();

        await vi.waitFor(async () => expect(await installedCount()).toBe(2));
        await settle();
        expect(Menu.new).toHaveBeenCalledTimes(2);
        expect(topNames()).toContain('⟦File~~⟧');
      });

      it('builds nothing for a second change to the same language', async () => {
        onTestFinished(syncAppMenu(handlers(), vi.fn()));
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
        await settle();
        setUiLanguage('en-XA');
        relabelAppMenu();
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
        await settle();

        setUiLanguage('en-XA');
        relabelAppMenu();
        await settle();

        expect(Menu.new).toHaveBeenCalledTimes(2);
      });

      it('builds nothing when the language is the one the first build used, as at the first settings load', async () => {
        setUiLanguage('en-XA');
        onTestFinished(syncAppMenu(handlers(), vi.fn()));
        relabelAppMenu();
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
        await settle();

        relabelAppMenu();
        await settle();

        expect(Menu.new).toHaveBeenCalledOnce();
        expect(topNames()).toContain('⟦File~~⟧');
      });

      it('builds nothing once syncAppMenu has been stopped', async () => {
        const stop = syncAppMenu(handlers(), vi.fn());
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
        await settle();
        stop();

        setUiLanguage('en-XA');
        relabelAppMenu();
        await settle();

        expect(Menu.new).toHaveBeenCalledOnce();
      });

      it('gives up the forced build when another window takes the menu meanwhile (Ruling 45)', async () => {
        onTestFinished(syncAppMenu(handlers(), vi.fn()));
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
        await settle();
        thisWindow.isFocused.mockResolvedValue(false);
        const build = vi.mocked(Menu.new).getMockImplementation()!;
        const gate = deferred<void>();
        vi.mocked(Menu.new).mockImplementationOnce(async (opts) => {
          await gate.promise;
          return build(opts);
        });
        const owners: unknown[] = [];
        await eventModule.listen('lintel://menu-owner', ({ payload }: { payload: unknown }) => void owners.push(payload));

        setUiLanguage('en-XA');
        relabelAppMenu();
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
        await otherWindowTakesTheMenu();
        gate.resolve();
        await settle();

        expect(await installedCount()).toBe(1);
        const unused = (await vi.mocked(Menu.new).mock.results[1].value) as unknown as { close: ReturnType<typeof vi.fn> };
        expect(unused.close).toHaveBeenCalled();
        expect(owners).toEqual(['w-2']);
      });

      it('builds nothing before syncAppMenu has built a menu', async () => {
        setUiLanguage('en-XA');
        relabelAppMenu();
        await settle();

        expect(Menu.new).not.toHaveBeenCalled();
      });

      it('leaves the menu to the window that has it, then builds in the new language on taking it', async () => {
        onTestFinished(syncAppMenu(handlers(), vi.fn()));
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
        await settle();
        await otherWindowTakesTheMenu();

        setUiLanguage('en-XA');
        relabelAppMenu();
        await settle();
        expect(Menu.new).toHaveBeenCalledOnce();

        takeAppMenu();
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
        expect(topNames()).toContain('⟦File~~⟧');
      });

      it('keeps each shortcut to one run per press after the rebuild', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 100 * PAIR_MS);
        onTestFinished(() => void vi.useRealTimers());
        const h = handlers();
        onTestFinished(syncAppMenu(h, vi.fn()));
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledOnce());
        await settle();
        setUiLanguage('en-XA');
        relabelAppMenu();
        await vi.waitFor(() => expect(Menu.new).toHaveBeenCalledTimes(2));
        await settle();
        onTestFinished(listenMenuKeys(menuShortcuts(h, 'windows'), 'windows'));

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }));
        const saves = [...tauri.channels].filter(([id]) => id.split('#')[0] === 'save');
        expect(saves).toHaveLength(1);
        saves[0][1](saves[0][0]);

        expect(h.save).toHaveBeenCalledOnce();
      });
    });
  });

  it('reports a settings listener that could not be registered', async () => {
    events.failNextListen = new Error('event plugin down');
    const onError = vi.fn();
    const stop = syncAppMenu(handlers(), onError);

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(new Error('event plugin down')));
    stop();
  });
});

describe('the About version', () => {
  // menu.ts keeps the version for the window's life, so each test loads its own copy.
  async function freshMenu() {
    vi.resetModules();
    const { getVersion } = await import('@tauri-apps/api/app');
    const api = await import('@tauri-apps/api/menu');
    return { getVersion: vi.mocked(getVersion), newMenu: vi.mocked(api.Menu.new), menu: await import('./menu') };
  }

  function about(newMenu: ReturnType<typeof vi.mocked<typeof Menu.new>>): Entry {
    const items = newMenu.mock.lastCall![0]!.items as Entry[];
    return flatten(items).find((e) => typeof e.item === 'object' && 'About' in e.item!)!;
  }

  it('builds the menu without a version, and logs why, when the version cannot be read', async () => {
    const { getVersion, newMenu, menu } = await freshMenu();
    getVersion.mockRejectedValueOnce(new Error('no app version'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());

    await menu.buildAppMenu(handlers(), []);

    expect(newMenu).toHaveBeenCalledOnce();
    expect(about(newMenu).item).toMatchObject({ About: { name: 'Lintel', version: undefined } });
    expect(log).toHaveBeenCalledWith('Could not read the app version for About:', new Error('no app version'));
  });

  it('reads the version once, however often the menu is rebuilt', async () => {
    const { getVersion, newMenu, menu } = await freshMenu();

    await menu.buildAppMenu(handlers(), []);
    await menu.buildAppMenu(handlers(), ['/notes/a.md']);
    await menu.buildAppMenu(handlers(), []);

    expect(newMenu).toHaveBeenCalledTimes(3);
    expect(getVersion).toHaveBeenCalledOnce();
    expect(about(newMenu).item).toMatchObject({ About: { version: '9.8.7' } });
  });
});

describe('the menu while an in-page prompt is open (Ruling 133)', () => {
  it('runs no item, by click or by key, until the prompt closes', () => {
    let blocked = true;
    setMenuBlocked(() => blocked);
    onTestFinished(() => setMenuBlocked(() => false));
    const h = handlers();
    const entries = menuEntries(h, ['/a.md'], 'macos');
    const closeTab = menuShortcuts(h, 'macos').find((s) => s.id === 'close-tab')!;

    byId(entries, 'save').action!('save');
    byId(entries, 'close-folder').action!('close-folder');
    flatten(entries).find((e) => e.text === '/a.md')!.action!();
    closeTab.action();
    expect(h.save).not.toHaveBeenCalled();
    expect(h.closeFolder).not.toHaveBeenCalled();
    expect(h.openRecent).not.toHaveBeenCalled();
    expect(h.closeTab).not.toHaveBeenCalled();

    blocked = false;
    byId(entries, 'close-folder').action!('close-folder');
    expect(h.closeFolder).toHaveBeenCalledOnce();
  });
});
