import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { message, open } from '@tauri-apps/plugin-dialog';
import { getAllWebviewWindows } from '@tauri-apps/api/webviewWindow';
import { docs, saveDoc, saveDocAs, type DocState } from '../docs/store.svelte';
import { setMenuBlocked } from './menuGate';
import { listenTabSwitchKeys, makeMenuHandlers, tabSwitchKey, type MenuHandlerDeps } from './menuHandlers';
import { newUntitled, openPaths } from './open';
import { isMac, type Platform } from './platform';
import { quitApp } from './quit';
import { clearRecent, recentMayHaveChanged } from './recent';
import { closeTabOrWindow } from './window';
import { focusedSettingsWindow, openSettingsWindow } from '../../settings/settingsWindow';
import { printDoc } from '../export/print';
import { exportHtml } from '../export/html';
import { exportDocx } from '../export/docx';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import { copyNotices } from '../ipc';
import { settings, updateSettings } from '../settings/settings.svelte';
import { runTabAction } from '../layout/tabMenu';
import { focusArea } from './areas';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { en } from '../i18n/en';
import { pseudoLocalize } from '../i18n/pseudo';
import { chooseFolder, closeFolder, openRecentFolder } from '../files/folder';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), open: vi.fn() }));
vi.mock('../docs/store.svelte', () => ({ docs: new Map(), saveDoc: vi.fn(), saveDocAs: vi.fn() }));
vi.mock('./open', () => ({ newUntitled: vi.fn(), openPaths: vi.fn() }));
vi.mock('./platform', () => ({ isMac: vi.fn(() => true) }));
vi.mock('./quit', () => ({ quitApp: vi.fn() }));
vi.mock('./recent', () => ({ clearRecent: vi.fn(), recentMayHaveChanged: vi.fn() }));
vi.mock('./window', () => ({ closeTabOrWindow: vi.fn() }));
vi.mock('../export/print', () => ({ printDoc: vi.fn(async () => {}) }));
vi.mock('../export/html', () => ({ exportHtml: vi.fn(async () => {}) }));
vi.mock('../export/docx', () => ({ exportDocx: vi.fn(async () => {}) }));
vi.mock('../ipc', () => ({
  copyNotices: vi.fn(async () => '/Users/me/Library/Caches/com.robgaskell.lintel/THIRD_PARTY_NOTICES.md'),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: vi.fn(async () => {}), openUrl: vi.fn(async () => {}) }));
vi.mock('../settings/settings.svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../settings/settings.svelte')>();
  return { ...actual, updateSettings: vi.fn(async (patch: object) => void Object.assign(actual.settings, patch)) };
});
vi.mock('../layout/tabMenu', () => ({ runTabAction: vi.fn(async () => {}) }));
vi.mock('./areas', () => ({ focusArea: vi.fn() }));
vi.mock('../files/folder', () => ({ chooseFolder: vi.fn(async () => {}), closeFolder: vi.fn(), openRecentFolder: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getAllWebviewWindows: vi.fn(async () => [] as unknown[]) }));
vi.mock('../../settings/settingsWindow', () => ({
  SETTINGS_LABEL: 'settings',
  focusedSettingsWindow: vi.fn(async () => null),
  openSettingsWindow: vi.fn(async () => {}),
}));

const mainWindow = {
  label: 'main',
  destroy: vi.fn(async () => {}),
  unminimize: vi.fn(async () => {}),
  show: vi.fn(async () => {}),
  setFocus: vi.fn(async () => {}),
  isFocused: vi.fn(async () => true),
};

function deps(): MenuHandlerDeps {
  const sidebar = { visible: true };
  return {
    workspace: {
      activeDocId: vi.fn(() => 'doc-1'),
      activePanelId: vi.fn(() => 'doc-1'),
      panelIdsInOrder: vi.fn(() => ['doc-1']),
      closeView: vi.fn(),
      refreshTab: vi.fn(),
      docIdsInOrder: vi.fn(() => []),
      activateDoc: vi.fn(),
      nextTab: vi.fn(),
      previousTab: vi.fn(),
      split: vi.fn(),
      closeOthers: vi.fn(async () => {}),
      closeToSide: vi.fn(async () => {}),
      panelIdsToSide: vi.fn(() => []),
      closeAll: vi.fn(async () => {}),
      setPinned: vi.fn(),
    },
    currentWindow: vi.fn(() => mainWindow),
    sidebar,
    revealSidebar: vi.fn(() => {
      sidebar.visible = true;
    }),
    setSidebarChecked: vi.fn(async () => {}),
    setToolbarChecked: vi.fn(async () => {}),
    focusActiveView: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mainWindow.isFocused.mockResolvedValue(true);
  vi.mocked(getAllWebviewWindows).mockResolvedValue([] as never);
  vi.mocked(focusedSettingsWindow).mockResolvedValue(null);
  docs.clear();
  settings.showToolbar = true;
});

describe('Focus Next and Previous Area (spec item 8)', () => {
  function appRoot() {
    const app = document.body.appendChild(document.createElement('div'));
    app.className = 'app';
    onTestFinished(() => app.remove());
    return app;
  }

  it.each([
    ['focusNextArea', 1],
    ['focusPreviousArea', -1],
  ] as const)("%s moves round the window's areas from the active tab", async (handler, direction) => {
    const app = appRoot();
    const d = deps();
    vi.mocked(d.workspace.activePanelId).mockReturnValue('doc-1~2');

    makeMenuHandlers(d)[handler]();

    await vi.waitFor(() => expect(focusArea).toHaveBeenCalledWith(direction, app, 'doc-1~2'));
    expect(focusArea).toHaveBeenCalledOnce();
  });

  it.each(['focusNextArea', 'focusPreviousArea'] as const)('%s does nothing while the Settings window has focus', async (handler) => {
    appRoot();
    vi.mocked(focusedSettingsWindow).mockResolvedValue({} as never);

    makeMenuHandlers(deps())[handler]();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(focusedSettingsWindow).toHaveBeenCalled();
    expect(focusArea).not.toHaveBeenCalled();
  });
});

describe('Window menu tab actions (spec item 8)', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('runs the action on the active tab and its doc', async () => {
    const d = deps();
    vi.mocked(d.workspace.activePanelId).mockReturnValue('doc-1~2');
    const doc = { id: 'doc-1', path: '/notes/a.md' } as DocState;
    docs.set(doc.id, doc);

    makeMenuHandlers(d).tabAction('tab-close-right');

    await vi.waitFor(() => expect(runTabAction).toHaveBeenCalledWith('tab-close-right', d.workspace, doc, 'doc-1~2'));
  });

  it('does nothing while the Settings window has focus, or with no tab', async () => {
    const d = deps();
    docs.set('doc-1', { id: 'doc-1' } as DocState);
    vi.mocked(focusedSettingsWindow).mockResolvedValueOnce({} as never);
    const h = makeMenuHandlers(d);

    h.tabAction('tab-close-all');
    await settle();
    vi.mocked(d.workspace.activePanelId).mockReturnValue(null);
    h.tabAction('tab-close-all');
    await settle();

    expect(runTabAction).not.toHaveBeenCalled();
    expect(d.focusActiveView).not.toHaveBeenCalled();
  });

  // The shared macOS menu bar can take a click before its window has rebuilt it (Ruling 96).
  it('on macOS, does nothing unless its own window is focused', async () => {
    const d = deps();
    docs.set('doc-1', { id: 'doc-1' } as DocState);
    mainWindow.isFocused.mockResolvedValue(false);

    makeMenuHandlers(d).tabAction('tab-close-all');
    await settle();
    await settle();

    expect(mainWindow.isFocused).toHaveBeenCalled();
    expect(runTabAction).not.toHaveBeenCalled();
  });

  // There isFocused can be false while WebView2 has the keys (Ruling 17), so the items would go dead.
  it('on Windows and Linux, acts even when isFocused says the window is not focused (Ruling 98)', async () => {
    const d = deps();
    const doc = { id: 'doc-1' } as DocState;
    docs.set(doc.id, doc);
    mainWindow.isFocused.mockResolvedValue(false);
    vi.mocked(isMac).mockReturnValue(false);
    onTestFinished(() => void vi.mocked(isMac).mockReturnValue(true));

    makeMenuHandlers(d).tabAction('tab-close-all');

    await vi.waitFor(() => expect(runTabAction).toHaveBeenCalledWith('tab-close-all', d.workspace, doc, 'doc-1'));
  });

  it.each(['tab-close-others', 'tab-close-right', 'tab-close-all'] as const)(
    'focuses the shown view, or Open a file, once %s has closed its tabs (Ruling 84)',
    async (id) => {
      const d = deps();
      docs.set('doc-1', { id: 'doc-1' } as DocState);
      let finish = () => {};
      vi.mocked(runTabAction).mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));

      makeMenuHandlers(d).tabAction(id);
      await vi.waitFor(() => expect(runTabAction).toHaveBeenCalled());
      await settle();
      expect(d.focusActiveView).not.toHaveBeenCalled();
      finish();

      await vi.waitFor(() => expect(d.focusActiveView).toHaveBeenCalledOnce());
    },
  );

  // Pin moves the tab; the workspace keeps focus then (Ruling 94).
  it('leaves focus alone after an action that closes and moves nothing', async () => {
    const d = deps();
    docs.set('doc-1', { id: 'doc-1' } as DocState);
    const h = makeMenuHandlers(d);

    for (const id of ['tab-new-window', 'tab-copy-path', 'tab-reveal'] as const) h.tabAction(id);
    await vi.waitFor(() => expect(runTabAction).toHaveBeenCalledTimes(3));
    await settle();

    expect(d.focusActiveView).not.toHaveBeenCalled();
  });
});

describe('makeMenuHandlers', () => {
  it('quits through quitApp with the workspace', async () => {
    const d = deps();
    makeMenuHandlers(d).quit();
    await vi.waitFor(() => expect(quitApp).toHaveBeenCalledWith(d.workspace));
  });

  it('maps New, Close Tab and Open Recent to their actions', async () => {
    const d = deps();
    const h = makeMenuHandlers(d);

    h.newDoc();
    h.closeTab();
    h.openRecent('/notes/a.md');

    await vi.waitFor(() => {
      expect(newUntitled).toHaveBeenCalledOnce();
      expect(closeTabOrWindow).toHaveBeenCalledWith(d.workspace, expect.anything());
      expect(openPaths).toHaveBeenCalledWith(['/notes/a.md']);
    });
  });

  it('leaves every tab alone on Close Tab while a native panel such as About is key on macOS (Rulings 13, 17)', async () => {
    const d = deps();
    mainWindow.isFocused.mockResolvedValue(false);

    makeMenuHandlers(d).closeTab();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mainWindow.isFocused).toHaveBeenCalled();
    expect(closeTabOrWindow).not.toHaveBeenCalled();
    expect(mainWindow.destroy).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();

    mainWindow.isFocused.mockResolvedValue(true);
    makeMenuHandlers(d).closeTab();
    await vi.waitFor(() => expect(closeTabOrWindow).toHaveBeenCalledWith(d.workspace, mainWindow));
  });

  it.each(['Windows', 'Linux'])(
    'closes the tab on %s even while the window reports no focus (Ruling 17)',
    async () => {
      vi.mocked(isMac).mockReturnValue(false);
      onTestFinished(() => {
        vi.mocked(isMac).mockReturnValue(true);
      });
      const d = deps();
      mainWindow.isFocused.mockResolvedValue(false);

      makeMenuHandlers(d).closeTab();

      await vi.waitFor(() => expect(closeTabOrWindow).toHaveBeenCalledWith(d.workspace, mainWindow));
      expect(message).not.toHaveBeenCalled();
    },
  );

  it('re-reads the recent list after an Open Recent attempt, so a dead entry is pruned', async () => {
    let finishOpen: () => void = () => {};
    vi.mocked(openPaths).mockReturnValueOnce(new Promise<void>((resolve) => (finishOpen = resolve)));
    makeMenuHandlers(deps()).openRecent('/notes/gone.md');

    await vi.waitFor(() => expect(openPaths).toHaveBeenCalledWith(['/notes/gone.md']));
    expect(recentMayHaveChanged).not.toHaveBeenCalled();
    finishOpen();

    await vi.waitFor(() => expect(recentMayHaveChanged).toHaveBeenCalledOnce());
  });

  it('empties the recent list from Clear Menu', async () => {
    makeMenuHandlers(deps()).clearRecent();
    await vi.waitFor(() => expect(clearRecent).toHaveBeenCalledOnce());
    expect(message).not.toHaveBeenCalled();
  });

  it('saves the active doc and refreshes its tab', async () => {
    const d = deps();
    vi.mocked(saveDoc).mockResolvedValue(true);
    vi.mocked(saveDocAs).mockResolvedValue(true);
    const h = makeMenuHandlers(d);

    h.save();
    h.saveAs();

    await vi.waitFor(() => {
      expect(saveDoc).toHaveBeenCalledWith('doc-1');
      expect(saveDocAs).toHaveBeenCalledWith('doc-1');
      expect(d.workspace.refreshTab).toHaveBeenCalledTimes(2);
    });
  });

  it("saves the active view's doc, refreshes each of its tabs, and splits the active view (M4.1)", async () => {
    const d = deps();
    vi.mocked(d.workspace.activePanelId).mockReturnValue('doc-1~2');
    vi.mocked(d.workspace.panelIdsInOrder).mockReturnValue(['doc-1', 'doc-2', 'doc-1~2']);
    vi.mocked(saveDoc).mockResolvedValue(true);
    const h = makeMenuHandlers(d);

    h.save();
    await vi.waitFor(() => expect(vi.mocked(d.workspace.refreshTab).mock.calls).toEqual([['doc-1'], ['doc-1~2']]));
    expect(saveDoc).toHaveBeenCalledWith('doc-1');

    h.split('right');
    await vi.waitFor(() => expect(d.workspace.split).toHaveBeenLastCalledWith('doc-1~2', 'right'));
  });

  it('opens the folder picker from File > Open Folder… and closes the folder from Close Folder (sidebar spec item 6)', async () => {
    const h = makeMenuHandlers(deps());

    await h.openFolder();
    expect(chooseFolder).toHaveBeenCalledOnce();

    h.closeFolder();
    await vi.waitFor(() => expect(closeFolder).toHaveBeenCalledOnce());
    expect(message).not.toHaveBeenCalled();
  });

  // Ruling 96: on macOS the shared menu bar can take a click before this window's rebuild.
  it('leaves the folder alone on macOS when another window is focused', async () => {
    vi.mocked(getAllWebviewWindows).mockResolvedValue([{ label: 'w-1', isFocused: async () => true }] as never);
    mainWindow.isFocused.mockResolvedValue(false);
    const h = makeMenuHandlers(deps());

    await h.openFolder();
    h.closeFolder();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(chooseFolder).not.toHaveBeenCalled();
    expect(closeFolder).not.toHaveBeenCalled();
  });

  it('acts on Windows and Linux even when isFocused says no (Ruling 17)', async () => {
    vi.mocked(isMac).mockReturnValue(false);
    onTestFinished(() => void vi.mocked(isMac).mockReturnValue(true));
    mainWindow.isFocused.mockResolvedValue(false);
    const h = makeMenuHandlers(deps());

    await h.openFolder();
    h.closeFolder();

    await vi.waitFor(() => expect(closeFolder).toHaveBeenCalledOnce());
    expect(chooseFolder).toHaveBeenCalledOnce();
  });

  describe('File > Open… (Ruling 96)', () => {
    beforeEach(() => void vi.mocked(open).mockResolvedValue(null));

    it('on macOS, does nothing when another window is focused', async () => {
    vi.mocked(getAllWebviewWindows).mockResolvedValue([{ label: 'w-1', isFocused: async () => true }] as never);
      mainWindow.isFocused.mockResolvedValue(false);

      await makeMenuHandlers(deps()).open();

      expect(mainWindow.isFocused).toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });

    it('on macOS, opens the picker when this window is focused', async () => {
      await makeMenuHandlers(deps()).open();

      expect(open).toHaveBeenCalledOnce();
    });

    it('on Windows and Linux, opens the picker even when isFocused says no (Ruling 17)', async () => {
      vi.mocked(isMac).mockReturnValue(false);
      onTestFinished(() => void vi.mocked(isMac).mockReturnValue(true));
      mainWindow.isFocused.mockResolvedValue(false);

      await makeMenuHandlers(deps()).open();

      expect(open).toHaveBeenCalledOnce();
    });
  });

  describe('macOS, this window unfocused (Ruling 96)', () => {
    const windows = (otherFocused: boolean, settingsFocused = false) =>
      vi.mocked(getAllWebviewWindows).mockResolvedValue([
        mainWindow,
        { label: 'w-1', isFocused: async () => otherFocused },
        { label: 'settings', isFocused: async () => settingsFocused },
      ] as never);

    beforeEach(() => {
      vi.mocked(open).mockResolvedValue(null);
      mainWindow.isFocused.mockResolvedValue(false);
    });

    it('brings this window forward and acts when no document window is focused', async () => {
      windows(false);
      const h = makeMenuHandlers(deps());

      await h.open();
      await h.openFolder();

      expect(mainWindow.setFocus).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledOnce();
      expect(chooseFolder).toHaveBeenCalledOnce();
    });

    it('does nothing when another document window is focused', async () => {
      windows(true);
      const h = makeMenuHandlers(deps());

      await h.open();
      await h.openFolder();

      expect(open).not.toHaveBeenCalled();
      expect(chooseFolder).not.toHaveBeenCalled();
      expect(mainWindow.setFocus).not.toHaveBeenCalled();
    });

    it('does not count the Settings window as another document window', async () => {
      windows(false, true);

      await makeMenuHandlers(deps()).open();

      expect(open).toHaveBeenCalledOnce();
    });
  });

  describe('Windows and Linux, this window unfocused and another document window focused (Ruling 17)', () => {
    it('Open… and Open Folder… still act here and never move focus', async () => {
      vi.mocked(isMac).mockReturnValue(false);
      onTestFinished(() => void vi.mocked(isMac).mockReturnValue(true));
      vi.mocked(open).mockResolvedValue(null);
      mainWindow.isFocused.mockResolvedValue(false);
      vi.mocked(getAllWebviewWindows).mockResolvedValue([{ label: 'w-1', isFocused: async () => true }] as never);
      const h = makeMenuHandlers(deps());

      await h.open();
      await h.openFolder();

      expect(open).toHaveBeenCalledOnce();
      expect(chooseFolder).toHaveBeenCalledOnce();
      expect(mainWindow.setFocus).not.toHaveBeenCalled();
      expect(mainWindow.unminimize).not.toHaveBeenCalled();
    });
  });

  it('shows a failed Open Folder… in a dialog', async () => {
    vi.mocked(chooseFolder).mockRejectedValueOnce(new Error('no picker'));

    await makeMenuHandlers(deps()).openFolder();

    expect(message).toHaveBeenCalledWith('no picker', { title: 'Lintel', kind: 'error' });
  });

  // Ruling 69: in this window, as Open Folder… is. Ruling 74: opened as recorded, and dropped if gone.
  it('opens a recent folder in this window, then asks for the list to be read again (sidebar spec item 13)', async () => {
    await makeMenuHandlers(deps()).openRecentFolder('/notes');

    expect(openRecentFolder).toHaveBeenCalledWith('/notes');
    expect(recentMayHaveChanged).toHaveBeenCalledOnce();
    expect(message).not.toHaveBeenCalled();
  });

  it('shows a recent folder that fails to open in a dialog, and still asks for the list again', async () => {
    vi.mocked(openRecentFolder).mockRejectedValueOnce(new Error('folder gone'));

    await makeMenuHandlers(deps()).openRecentFolder('/gone');

    expect(message).toHaveBeenCalledWith('folder gone', { title: 'Lintel', kind: 'error' });
    expect(recentMayHaveChanged).toHaveBeenCalledOnce();
  });

  it('leaves a recent folder unopened on macOS when another window is focused', async () => {
    vi.mocked(getAllWebviewWindows).mockResolvedValue([{ label: 'w-1', isFocused: async () => true }] as never);
    mainWindow.isFocused.mockResolvedValue(false);

    await makeMenuHandlers(deps()).openRecentFolder('/notes');

    expect(openRecentFolder).not.toHaveBeenCalled();
  });

  it('opens several Markdown files, with no All files filter on macOS', async () => {
    vi.mocked(open).mockResolvedValue(['/a.md', '/b.md']);
    makeMenuHandlers(deps()).open();

    await vi.waitFor(() => expect(openPaths).toHaveBeenCalledWith(['/a.md', '/b.md']));
    expect(open).toHaveBeenCalledWith({
      multiple: true,
      directory: false,
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    });
  });

  it('adds an All files filter elsewhere', async () => {
    vi.mocked(isMac).mockReturnValue(false);
    onTestFinished(() => void vi.mocked(isMac).mockReturnValue(true));
    vi.mocked(open).mockResolvedValue(null);
    makeMenuHandlers(deps()).open();

    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    expect(vi.mocked(open).mock.calls[0][0]?.filters).toContainEqual({
      name: 'All files',
      extensions: ['*'],
    });
  });

  it('names the Open filters in the language in use', async () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
    onTestFinished(() => setUiLanguage('en'));
    vi.mocked(isMac).mockReturnValue(false);
    onTestFinished(() => void vi.mocked(isMac).mockReturnValue(true));
    vi.mocked(open).mockResolvedValue(null);
    makeMenuHandlers(deps()).open();

    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    const names = vi.mocked(open).mock.calls[0][0]!.filters!.map((filter) => filter.name);
    expect(names).toEqual([expect.stringMatching(/^⟦Markdown~+⟧$/u), expect.stringMatching(/^⟦All files~+⟧$/u)]);
  });

  it('sets the mode of the active doc only', async () => {
    const active = { id: 'doc-1', mode: 'split' } as DocState;
    const other = { id: 'doc-2', mode: 'split' } as DocState;
    docs.set(active.id, active);
    docs.set(other.id, other);

    makeMenuHandlers(deps()).setMode('read');

    await vi.waitFor(() => expect(active.mode).toBe('read'));
    expect(other.mode).toBe('split');
    expect(message).not.toHaveBeenCalled();
  });

  it('does nothing to modes when no doc is active', async () => {
    const doc = { id: 'doc-1', mode: 'split' } as DocState;
    docs.set(doc.id, doc);
    const d = deps();
    vi.mocked(d.workspace.activeDocId).mockReturnValue(null);

    makeMenuHandlers(d).setMode('edit');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(doc.mode).toBe('split');
    expect(message).not.toHaveBeenCalled();
  });

  it('toggles the sidebar and ticks Show Sidebar to match (sidebar spec item 2)', async () => {
    const d = deps();
    const h = makeMenuHandlers(d);

    h.toggleSidebar();
    await vi.waitFor(() => expect(d.setSidebarChecked).toHaveBeenLastCalledWith(false));
    expect(d.sidebar.visible).toBe(false);

    h.toggleSidebar();
    await vi.waitFor(() => expect(d.setSidebarChecked).toHaveBeenLastCalledWith(true));
    expect(d.sidebar.visible).toBe(true);
    expect(message).not.toHaveBeenCalled();
  });

  // A menu item leaves focus where it was, which the hidden sidebar no longer shows (Ruling 84).
  it.each([
    ['in the sidebar', true],
    ['elsewhere', false],
  ])('gives focus to the document on hiding the sidebar only when focus was %s', async (_where, inside) => {
    const d = deps();
    const h = makeMenuHandlers(d);
    const side = document.body.appendChild(document.createElement('div'));
    side.className = 'sidebar';
    const control = (inside ? side : document.body).appendChild(document.createElement('button'));
    onTestFinished(() => {
      side.remove();
      control.remove();
    });
    control.focus();

    h.toggleSidebar();
    await vi.waitFor(() => expect(d.setSidebarChecked).toHaveBeenLastCalledWith(false));

    expect(d.focusActiveView).toHaveBeenCalledTimes(inside ? 1 : 0);
  });

  it.each([
    ['showFiles', 'files'],
    ['showOutline', 'outline'],
  ] as const)('reveals the sidebar in its mode from %s, and ticks Show Sidebar (sidebar spec item 3)', async (handler, mode) => {
    const d = deps();
    d.sidebar.visible = false;

    makeMenuHandlers(d)[handler]();

    await vi.waitFor(() => expect(d.setSidebarChecked).toHaveBeenLastCalledWith(true));
    expect(d.revealSidebar).toHaveBeenCalledExactlyOnceWith(mode);
    expect(message).not.toHaveBeenCalled();
  });

  it('flips Settings.showToolbar for every window and ticks Show Toolbar to the saved value', async () => {
    const d = deps();
    const h = makeMenuHandlers(d);

    h.toggleToolbar();
    await vi.waitFor(() => expect(d.setToolbarChecked).toHaveBeenLastCalledWith(false));
    expect(updateSettings).toHaveBeenLastCalledWith({ showToolbar: false });

    h.toggleToolbar();
    await vi.waitFor(() => expect(d.setToolbarChecked).toHaveBeenLastCalledWith(true));
    expect(updateSettings).toHaveBeenLastCalledWith({ showToolbar: true });
    expect(message).not.toHaveBeenCalled();
  });

  it('puts the Show Toolbar tick back and shows why when the change cannot be saved', async () => {
    vi.mocked(updateSettings).mockRejectedValueOnce(new Error('Settings could not be loaded'));
    const d = deps();

    makeMenuHandlers(d).toggleToolbar();

    await vi.waitFor(() =>
      expect(message).toHaveBeenCalledWith('Settings could not be loaded', { title: 'Lintel', kind: 'error' }),
    );
    expect(d.setToolbarChecked).toHaveBeenLastCalledWith(true);
    expect(settings.showToolbar).toBe(true);
  });

  it('toggles the toolbar from a focused Settings window too, as the setting is app-wide', async () => {
    vi.mocked(focusedSettingsWindow).mockResolvedValue({} as never);
    mainWindow.isFocused.mockResolvedValue(false);
    const d = deps();

    makeMenuHandlers(d).toggleToolbar();

    await vi.waitFor(() => expect(d.setToolbarChecked).toHaveBeenLastCalledWith(false));
    expect(updateSettings).toHaveBeenCalledWith({ showToolbar: false });
  });

  it('prints the active doc, with the PDF hint for Export as PDF (Ruling 292)', async () => {
    const doc = { id: 'doc-1', mode: 'split' } as DocState;
    docs.set(doc.id, doc);
    const h = makeMenuHandlers(deps());

    h.print();
    h.exportPdf();

    await vi.waitFor(() => expect(printDoc).toHaveBeenCalledTimes(2));
    expect(printDoc).toHaveBeenNthCalledWith(1, doc, { pdfHint: false });
    expect(printDoc).toHaveBeenNthCalledWith(2, doc, { pdfHint: true });
  });

  it('shows a failed print in an error dialog (Ruling 303)', async () => {
    docs.set('doc-1', { id: 'doc-1', mode: 'split' } as DocState);
    vi.mocked(printDoc).mockRejectedValueOnce(new Error('print is not allowed'));

    makeMenuHandlers(deps()).print();

    await vi.waitFor(() =>
      expect(message).toHaveBeenCalledWith('print is not allowed', { title: 'Lintel', kind: 'error' }),
    );
  });

  it('prints nothing with no doc open', async () => {
    const d = deps();
    vi.mocked(d.workspace.activeDocId).mockReturnValue(null);
    const h = makeMenuHandlers(d);

    h.print();
    h.exportPdf();

    await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(printDoc).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();
  });

  it('exports the active doc as HTML, and nothing with no doc open (Ruling 305)', async () => {
    const doc = { id: 'doc-1', mode: 'read' } as DocState;
    docs.set(doc.id, doc);
    const d = deps();
    makeMenuHandlers(d).exportHtml();
    await vi.waitFor(() => expect(exportHtml).toHaveBeenCalledWith(doc));

    vi.mocked(d.workspace.activeDocId).mockReturnValue(null);
    makeMenuHandlers(d).exportHtml();
    await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(exportHtml).toHaveBeenCalledTimes(1);
  });

  it('shows a failed HTML export in an error dialog', async () => {
    docs.set('doc-1', { id: 'doc-1', mode: 'read' } as DocState);
    vi.mocked(exportHtml).mockRejectedValueOnce(new Error('This file is read-only.'));

    makeMenuHandlers(deps()).exportHtml();

    await vi.waitFor(() =>
      expect(message).toHaveBeenCalledWith('This file is read-only.', { title: 'Lintel', kind: 'error' }),
    );
  });

  it('exports the active doc as Word, and nothing with no doc open', async () => {
    const doc = { id: 'doc-1', mode: 'read' } as DocState;
    docs.set(doc.id, doc);
    const d = deps();
    makeMenuHandlers(d).exportDocx();
    await vi.waitFor(() => expect(exportDocx).toHaveBeenCalledWith(doc));

    vi.mocked(d.workspace.activeDocId).mockReturnValue(null);
    makeMenuHandlers(d).exportDocx();
    await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(exportDocx).toHaveBeenCalledTimes(1);
  });

  it('shows a failed Word export in an error dialog', async () => {
    docs.set('doc-1', { id: 'doc-1', mode: 'read' } as DocState);
    vi.mocked(exportDocx).mockRejectedValueOnce(new Error('This file is read-only.'));

    makeMenuHandlers(deps()).exportDocx();

    await vi.waitFor(() =>
      expect(message).toHaveBeenCalledWith('This file is read-only.', { title: 'Lintel', kind: 'error' }),
    );
  });

  it('opens Settings, at a section when one is given (Rulings 141, 144)', async () => {
    const h = makeMenuHandlers(deps());

    h.openSettings();
    h.openSettings('files');

    await vi.waitFor(() => expect(openSettingsWindow).toHaveBeenCalledTimes(2));
    expect(openSettingsWindow).toHaveBeenNthCalledWith(1, undefined);
    expect(openSettingsWindow).toHaveBeenNthCalledWith(2, 'files');
  });

  it('opens a read-only copy of the notices, never the bundled file (Rulings 328, 332)', async () => {
    makeMenuHandlers(deps()).openNotices();

    await vi.waitFor(() =>
      expect(openPath).toHaveBeenCalledWith('/Users/me/Library/Caches/com.robgaskell.lintel/THIRD_PARTY_NOTICES.md'),
    );
    expect(copyNotices).toHaveBeenCalledOnce();
    expect(openPath).toHaveBeenCalledOnce();
  });

  it('opens the repo page in the browser for Lintel on GitHub (spec 13a)', async () => {
    makeMenuHandlers(deps()).openGithub();

    await vi.waitFor(() => expect(openUrl).toHaveBeenCalledWith('https://github.com/robgaskell/lintel'));
    expect(openUrl).toHaveBeenCalledOnce();
  });

  it('shows a failure to open the repo page in a dialog', async () => {
    vi.mocked(openUrl).mockRejectedValueOnce(new Error('No browser.'));

    makeMenuHandlers(deps()).openGithub();

    await vi.waitFor(() => expect(message).toHaveBeenCalledWith('No browser.', { title: 'Lintel', kind: 'error' }));
  });

  it('opens nothing when the copy cannot be made, and says why', async () => {
    vi.mocked(copyNotices).mockRejectedValueOnce({
      code: 'notices.notOpened',
      args: { reason: 'disk full' },
      message: 'Could not open the third-party notices: disk full',
    });

    makeMenuHandlers(deps()).openNotices();

    await vi.waitFor(() =>
      expect(message).toHaveBeenCalledWith('Could not open the third-party notices: disk full', {
        title: 'Lintel',
        kind: 'error',
      }),
    );
    expect(openPath).not.toHaveBeenCalled();
  });

  it('shows a failure to open the notices in a dialog', async () => {
    vi.mocked(openPath).mockRejectedValueOnce(new Error('No application knows how to open it.'));

    makeMenuHandlers(deps()).openNotices();

    await vi.waitFor(() =>
      expect(message).toHaveBeenCalledWith('No application knows how to open it.', {
        title: 'Lintel',
        kind: 'error',
      }),
    );
  });

  describe('with Settings focused (Ruling 142)', () => {
    const settingsWindow = { destroy: vi.fn(async () => {}) };
    beforeEach(() => {
      vi.mocked(focusedSettingsWindow).mockResolvedValue(settingsWindow as never);
      // As in the app: the document window that owns the menu is not the focused one.
      mainWindow.isFocused.mockResolvedValue(false);
    });

    // The menu bar still belongs to a document window, which runs this.
    it('still opens the repo page for Lintel on GitHub', async () => {
      makeMenuHandlers(deps()).openGithub();

      await vi.waitFor(() => expect(openUrl).toHaveBeenCalledWith('https://github.com/robgaskell/lintel'));
    });

    it('leaves the main window alone for document commands', async () => {
      const doc = { id: 'doc-1', mode: 'split' } as DocState;
      docs.set(doc.id, doc);
      const d = deps();
      const h = makeMenuHandlers(d);

      for (const command of [h.save, h.saveAs, h.print, h.exportPdf]) command();
      h.setMode('read');

      await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalledTimes(5));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(saveDoc).not.toHaveBeenCalled();
      expect(saveDocAs).not.toHaveBeenCalled();
      expect(printDoc).not.toHaveBeenCalled();
      expect(doc.mode).toBe('split');
      expect(message).not.toHaveBeenCalled();
    });

    it('keeps the sidebar on Show Sidebar and puts back the tick the menu flipped (Ruling 157)', async () => {
      const d = deps();
      const h = makeMenuHandlers(d);

      h.toggleSidebar();
      await vi.waitFor(() => expect(d.setSidebarChecked).toHaveBeenCalledWith(true));
      expect(d.sidebar.visible).toBe(true);

      d.sidebar.visible = false;
      h.toggleSidebar();
      await vi.waitFor(() => expect(d.setSidebarChecked).toHaveBeenLastCalledWith(false));
      expect(d.sidebar.visible).toBe(false);
      expect(message).not.toHaveBeenCalled();
    });

    it('changes nothing for View > Files and Outline (sidebar spec item 3)', async () => {
      const d = deps();
      d.sidebar.visible = false;
      const h = makeMenuHandlers(d);

      h.showFiles();
      h.showOutline();

      await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(d.revealSidebar).not.toHaveBeenCalled();
      expect(d.setSidebarChecked).not.toHaveBeenCalled();
      expect(d.sidebar.visible).toBe(false);
      expect(message).not.toHaveBeenCalled();
    });

    it('leaves the tabs alone for Show Next and Show Previous Tab', async () => {
      const d = deps();
      const h = makeMenuHandlers(d);

      h.nextTab();
      h.previousTab();

      await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(d.workspace.nextTab).not.toHaveBeenCalled();
      expect(d.workspace.previousTab).not.toHaveBeenCalled();
    });

    it('leaves the tabs alone for Split Right and Split Down', async () => {
      const d = deps();
      const h = makeMenuHandlers(d);

      h.split('right');
      h.split('below');

      await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(d.workspace.split).not.toHaveBeenCalled();
    });

    it('closes Settings on Close Tab, not a tab', async () => {
      makeMenuHandlers(deps()).closeTab();

      await vi.waitFor(() => expect(settingsWindow.destroy).toHaveBeenCalledOnce());
      expect(closeTabOrWindow).not.toHaveBeenCalled();
      expect(mainWindow.destroy).not.toHaveBeenCalled();
    });

    it('unminimises, shows and focuses the main window for New, Open and Open Recent, then acts there (Ruling 156)', async () => {
      const order: string[] = [];
      mainWindow.unminimize.mockImplementation(async () => void order.push('unminimize'));
      mainWindow.show.mockImplementation(async () => void order.push('show'));
      mainWindow.setFocus.mockImplementation(async () => void order.push('focus'));
      vi.mocked(newUntitled).mockImplementation(() => void order.push('new') as never);
      vi.mocked(open).mockResolvedValue(null);
      const h = makeMenuHandlers(deps());

      h.newDoc();
      await vi.waitFor(() => expect(order).toEqual(['unminimize', 'show', 'focus', 'new']));
      h.open();
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
      h.openRecent('/notes/a.md');
      await vi.waitFor(() => expect(openPaths).toHaveBeenCalledWith(['/notes/a.md']));

      expect(mainWindow.unminimize).toHaveBeenCalledTimes(3);
      expect(mainWindow.show).toHaveBeenCalledTimes(3);
      expect(mainWindow.setFocus).toHaveBeenCalledTimes(3);
    });

    // The folder is the document window's, so it comes forward to show the change.
    it('brings the main window forward for Open Folder… and Close Folder, then acts there', async () => {
      const order: string[] = [];
      mainWindow.setFocus.mockImplementation(async () => void order.push('focus'));
      vi.mocked(chooseFolder).mockImplementation(async () => void order.push('choose'));
      vi.mocked(closeFolder).mockImplementation(() => void order.push('close'));
      const h = makeMenuHandlers(deps());

      await h.openFolder();
      h.closeFolder();

      await vi.waitFor(() => expect(order).toEqual(['focus', 'choose', 'focus', 'close']));
    });
  });

  it('shows the next and previous tab of the workspace', async () => {
    const d = deps();
    const h = makeMenuHandlers(d);

    h.nextTab();
    await vi.waitFor(() => expect(d.workspace.nextTab).toHaveBeenCalledOnce());
    h.previousTab();
    await vi.waitFor(() => expect(d.workspace.previousTab).toHaveBeenCalledOnce());
  });

  it('splits the active tab right or below (Ruling 180)', async () => {
    const d = deps();
    const h = makeMenuHandlers(d);

    h.split('right');
    await vi.waitFor(() => expect(d.workspace.split).toHaveBeenLastCalledWith('doc-1', 'right'));
    h.split('below');
    await vi.waitFor(() => expect(d.workspace.split).toHaveBeenLastCalledWith('doc-1', 'below'));
  });

  it('splits nothing when no tab is open', async () => {
    const d = deps();
    vi.mocked(d.workspace.activeDocId).mockReturnValue(null);
    vi.mocked(d.workspace.activePanelId).mockReturnValue(null);

    makeMenuHandlers(d).split('right');

    await vi.waitFor(() => expect(focusedSettingsWindow).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(d.workspace.split).not.toHaveBeenCalled();
  });

  it('shows an error from a handler in a dialog', async () => {
    vi.mocked(quitApp).mockRejectedValue(new Error('ipc down'));
    makeMenuHandlers(deps()).quit();
    await vi.waitFor(() =>
      expect(String(vi.mocked(message).mock.calls[0]?.[0])).toContain('ipc down'),
    );
  });
});

describe('tab switching keys (Ruling 167)', () => {
  const key = (key: string, mods: Partial<KeyboardEventInit> = {}) =>
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods });

  it('reads Ctrl+Tab and Ctrl+Shift+Tab on macOS', () => {
    expect(tabSwitchKey(key('Tab', { ctrlKey: true }), 'macos')).toBe('next');
    expect(tabSwitchKey(key('Tab', { ctrlKey: true, shiftKey: true }), 'macos')).toBe('previous');
    expect(tabSwitchKey(key('Tab'), 'macos')).toBeNull();
    expect(tabSwitchKey(key('Tab', { ctrlKey: true, metaKey: true }), 'macos')).toBeNull();
    expect(tabSwitchKey(key('PageDown', { ctrlKey: true }), 'macos')).toBeNull();
  });

  it.each(['windows', 'linux'] as const)('reads Ctrl+PageDown and Ctrl+PageUp on %s', (platform) => {
    expect(tabSwitchKey(key('PageDown', { ctrlKey: true }), platform)).toBe('next');
    expect(tabSwitchKey(key('PageUp', { ctrlKey: true }), platform)).toBe('previous');
    expect(tabSwitchKey(key('PageDown'), platform)).toBeNull();
    expect(tabSwitchKey(key('PageDown', { ctrlKey: true, shiftKey: true }), platform)).toBeNull();
    // Ctrl+Tab is the Window menu's own accelerator here.
    expect(tabSwitchKey(key('Tab', { ctrlKey: true }), platform)).toBeNull();
  });

  it("leaves each Window menu chord to the menu, so one press switches once (Ruling 174)", async () => {
    const menuChords = {
      macos: [
        key('}', { code: 'BracketRight', metaKey: true, shiftKey: true }),
        key('{', { code: 'BracketLeft', metaKey: true, shiftKey: true }),
        key(']', { code: 'BracketRight', metaKey: true, shiftKey: true }),
      ],
      windows: [key('Tab', { ctrlKey: true }), key('Tab', { ctrlKey: true, shiftKey: true })],
      linux: [key('Tab', { ctrlKey: true }), key('Tab', { ctrlKey: true, shiftKey: true })],
    };
    for (const [platform, chords] of Object.entries(menuChords)) {
      for (const chord of chords) expect(tabSwitchKey(chord, platform as Platform), `${platform} ${chord.key}`).toBeNull();
    }

    const d = deps();
    const stop = listenTabSwitchKeys(makeMenuHandlers(d), 'macos');
    document.body.dispatchEvent(key('Tab', { ctrlKey: true }));
    stop();
    await vi.waitFor(() => expect(d.workspace.nextTab).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(d.workspace.nextTab).toHaveBeenCalledOnce();
  });

  it('switches no tab while an in-page prompt is open (Ruling 133)', () => {
    setMenuBlocked(() => true);
    onTestFinished(() => setMenuBlocked(() => false));
    const h = { nextTab: vi.fn(), previousTab: vi.fn() };
    const stop = listenTabSwitchKeys(h, 'macos');
    onTestFinished(stop);

    document.body.dispatchEvent(key('Tab', { ctrlKey: true }));
    document.body.dispatchEvent(key('Tab', { ctrlKey: true, shiftKey: true }));

    expect(h.nextTab).not.toHaveBeenCalled();
    expect(h.previousTab).not.toHaveBeenCalled();
  });

  it('runs the handler before the editor sees the key, until stopped', () => {
    const h = { nextTab: vi.fn(), previousTab: vi.fn() };
    const editor = document.createElement('div');
    const editorSaw = vi.fn();
    editor.addEventListener('keydown', editorSaw);
    document.body.append(editor);
    const stop = listenTabSwitchKeys(h, 'macos');

    const next = key('Tab', { ctrlKey: true });
    editor.dispatchEvent(next);
    editor.dispatchEvent(key('Tab', { ctrlKey: true, shiftKey: true }));
    editor.dispatchEvent(key('a'));

    expect(h.nextTab).toHaveBeenCalledOnce();
    expect(h.previousTab).toHaveBeenCalledOnce();
    expect(next.defaultPrevented).toBe(true);
    expect(editorSaw).toHaveBeenCalledOnce();

    stop();
    editor.dispatchEvent(key('Tab', { ctrlKey: true }));
    expect(h.nextTab).toHaveBeenCalledOnce();
    editor.remove();
  });
});
