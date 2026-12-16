import { getAllWebviewWindows } from '@tauri-apps/api/webviewWindow';
import { message, open } from '@tauri-apps/plugin-dialog';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import { SETTINGS_LABEL, focusedSettingsWindow, openSettingsWindow } from '../../settings/settingsWindow';
import { docs, saveDoc, saveDocAs, type ViewMode } from '../docs/store.svelte';
import { docIdOfPanel } from '../editor/views';
import { exportDocx } from '../export/docx';
import { exportHtml } from '../export/html';
import { printDoc } from '../export/print';
import { chooseFolder, closeFolder, openRecentFolder } from '../files/folder';
import { copyNotices } from '../ipc';
import type { SidebarMode } from '../layout/sidebar.svelte';
import { runTabAction, type TabActionId } from '../layout/tabMenu';
import type { Workspace } from '../layout/workspace';
import { settings, updateSettings } from '../settings/settings.svelte';
import { focusArea } from './areas';
import { REPO_URL, type MenuHandlers } from './menu';
import { newUntitled, openPaths } from './open';
import { isMac, type Platform } from './platform';
import { t } from '../i18n/index.svelte';
import { uiErrorText } from '../i18n/uiError';
import { menuBlocked } from './menuGate';
import { quitApp } from './quit';
import { clearRecent, recentMayHaveChanged } from './recent';
import { closeTabOrWindow } from './window';

export interface MenuHandlerDeps {
  workspace: Pick<
    Workspace,
    | 'activeDocId'
    | 'activePanelId'
    | 'panelIdsInOrder'
    | 'closeView'
    | 'refreshTab'
    | 'docIdsInOrder'
    | 'activateDoc'
    | 'nextTab'
    | 'previousTab'
    | 'split'
    | 'closeOthers'
    | 'closeToSide'
    | 'panelIdsToSide'
    | 'closeAll'
    | 'setPinned'
  >;
  currentWindow(): {
    label: string;
    destroy(): Promise<void>;
    unminimize(): Promise<void>;
    show(): Promise<void>;
    setFocus(): Promise<void>;
    isFocused(): Promise<boolean>;
  };
  sidebar: { visible: boolean };
  revealSidebar(mode: SidebarMode): void;
  setSidebarChecked(checked: boolean): Promise<void>;
  setToolbarChecked(checked: boolean): Promise<void>;
  /** Focuses the active tab's shown view, or Open a file in an empty window. */
  focusActiveView(): void;
}

// A native menu item leaves focus where it was, which may be a control these close or hide (Ruling 84).
const REFOCUS_AFTER = new Set<TabActionId>(['tab-close-others', 'tab-close-right', 'tab-close-all']);

/** What each menu item does. Every handler shows its own errors in a dialog. */
export function makeMenuHandlers({
  workspace,
  currentWindow,
  sidebar,
  revealSidebar,
  setSidebarChecked,
  setToolbarChecked,
  focusActiveView,
}: MenuHandlerDeps): MenuHandlers {
  async function saveActive(as: boolean) {
    const id = workspace.activeDocId();
    if (!id) return;
    const saved = as ? await saveDocAs(id) : await saveDoc(id);
    if (!saved) return;
    for (const panelId of workspace.panelIdsInOrder()) {
      if (docIdOfPanel(panelId) === id) workspace.refreshTab(panelId);
    }
  }

  function activeDoc() {
    const id = workspace.activeDocId();
    return id ? docs.get(id) : undefined;
  }

  function setMode(mode: ViewMode) {
    const doc = activeDoc();
    if (doc) doc.mode = mode;
  }

  async function printActive(pdfHint: boolean) {
    const doc = activeDoc();
    if (doc) await printDoc(doc, { pdfHint });
  }

  async function exportActiveAsHtml() {
    const doc = activeDoc();
    if (doc) await exportHtml(doc);
  }

  async function runOnActiveTab(id: TabActionId) {
    const panelId = workspace.activePanelId();
    const doc = panelId === null ? undefined : docs.get(docIdOfPanel(panelId));
    if (panelId === null || !doc) return;
    // The shared macOS menu bar can take a click before this window's rebuild (Ruling 96). Not
    // elsewhere: on Windows isFocused can be false while WebView2 has the keys (Rulings 17, 98).
    if (isMac() && !(await currentWindow().isFocused())) return;
    await runTabAction(id, workspace, doc, panelId);
    if (REFOCUS_AFTER.has(id)) focusActiveView();
  }

  function moveFocus(direction: 1 | -1) {
    const app = document.querySelector<HTMLElement>('.app');
    if (app) focusArea(direction, app, workspace.activePanelId());
  }

  async function exportActiveAsDocx() {
    const doc = activeDoc();
    if (doc) await exportDocx(doc);
  }

  // The menu bar is shared with the Settings window (Ruling 142). Document commands do
  // nothing there, since they would act on a hidden tab.
  function forDoc(action: () => void | Promise<void>): () => void {
    return guarded(async () => {
      if (!(await focusedSettingsWindow())) await action();
    });
  }

  // Opening files from Settings acts in the main window, brought forward first. macOS
  // ignores focus for a minimised window, so it is unminimised and shown too (Ruling 156).
  function inMain(action: () => void | Promise<void>): () => Promise<void> {
    return guarded(async () => {
      if (await focusedSettingsWindow()) await bringForward();
      await action();
    });
  }

  // As inMain, for this window's own folder. The shared macOS menu bar can take a click
  // before this window's rebuild (Ruling 96), so this window yields only when another
  // document window has focus. With none focused, Rust sends the event here (Ruling 109).
  // Elsewhere isFocused can be wrong (Ruling 17).
  function inThisWindow(action: () => void | Promise<void>): () => Promise<void> {
    return guarded(async () => {
      if (await focusedSettingsWindow()) await bringForward();
      else if (isMac() && !(await currentWindow().isFocused())) {
        if (await otherDocWindowFocused()) return;
        await bringForward();
      }
      await action();
    });
  }

  async function otherDocWindowFocused(): Promise<boolean> {
    const own = currentWindow().label;
    const others = (await getAllWebviewWindows()).filter((w) => w.label !== own && w.label !== SETTINGS_LABEL);
    return (await Promise.all(others.map((w) => w.isFocused()))).some(Boolean);
  }

  async function bringForward() {
    const main = currentWindow();
    await main.unminimize();
    await main.show();
    await main.setFocus();
  }

  // The native item flips its own tick on click; setting it keeps the two in step.
  async function toggleSidebar() {
    // From Settings the sidebar stays as it is, so the flipped tick is put back (Ruling 157).
    if (!(await focusedSettingsWindow())) {
      // Hidden first, so a name field that loses focus sees itself gone and does nothing (Ruling 99).
      const hadFocus = sidebar.visible && document.querySelector('.sidebar')?.contains(document.activeElement);
      sidebar.visible = !sidebar.visible;
      // The item leaves focus in the sidebar it hides (Ruling 84).
      if (hadFocus) focusActiveView();
    }
    await setSidebarChecked(sidebar.visible);
  }

  // Showing a hidden sidebar changes no native tick by itself.
  async function showSidebarIn(mode: SidebarMode) {
    revealSidebar(mode);
    await setSidebarChecked(sidebar.visible);
  }

  // App-wide, so it works from Settings too. The tick is set to what was saved, or put back.
  async function toggleToolbar() {
    try {
      await updateSettings({ showToolbar: !settings.showToolbar });
    } finally {
      await setToolbarChecked(settings.showToolbar);
    }
  }

  async function closeTab() {
    const settingsWindow = await focusedSettingsWindow();
    if (settingsWindow) return settingsWindow.destroy();
    // macOS's About panel is not modal: it can be key over this window while Cmd+W still
    // reaches this item, and no API closes it, so nothing closes (Ruling 13). Elsewhere About
    // is modal, and on Windows isFocused can be false while WebView2 has the keys (Ruling 17).
    const win = currentWindow();
    if (isMac() && !(await win.isFocused())) return;
    return closeTabOrWindow(workspace, win);
  }

  return {
    quit: guarded(() => quitApp(workspace)),
    newDoc: inMain(newUntitled),
    open: inThisWindow(chooseFiles),
    openFolder: inThisWindow(chooseFolder),
    closeFolder: inThisWindow(closeFolder),
    openRecent: (path) => inMain(() => openRecent(path))(),
    openRecentFolder: (path) => inThisWindow(() => openRecentFolderThenRefresh(path))(),
    clearRecent: guarded(clearRecent),
    save: forDoc(() => saveActive(false)),
    saveAs: forDoc(() => saveActive(true)),
    closeTab: guarded(closeTab),
    setMode: (mode) => forDoc(() => setMode(mode))(),
    toggleSidebar: guarded(toggleSidebar),
    showFiles: forDoc(() => showSidebarIn('files')),
    showOutline: forDoc(() => showSidebarIn('outline')),
    toggleToolbar: guarded(toggleToolbar),
    print: forDoc(() => printActive(false)),
    exportPdf: forDoc(() => printActive(true)),
    exportHtml: forDoc(exportActiveAsHtml),
    exportDocx: forDoc(exportActiveAsDocx),
    openSettings: (section) => guarded(() => openSettingsWindow(section))(),
    nextTab: forDoc(() => workspace.nextTab()),
    previousTab: forDoc(() => workspace.previousTab()),
    openNotices: guarded(openNotices),
    openGithub: guarded(() => openUrl(REPO_URL)),
    split: (direction) =>
      forDoc(() => {
        const id = workspace.activePanelId();
        if (id) workspace.split(id, direction);
      })(),
    tabAction: (id) => forDoc(() => runOnActiveTab(id))(),
    focusNextArea: forDoc(() => moveFocus(1)),
    focusPreviousArea: forDoc(() => moveFocus(-1)),
  };
}

/**
 * The second chord for switching tabs: Ctrl+Tab and Ctrl+Shift+Tab on macOS, Ctrl+PageDown
 * and Ctrl+PageUp elsewhere. The first is the Window menu's accelerator (Ruling 167).
 */
export function tabSwitchKey(e: KeyboardEvent, platform: Platform): 'next' | 'previous' | null {
  if (!e.ctrlKey || e.metaKey || e.altKey) return null;
  if (platform === 'macos') {
    if (e.key !== 'Tab') return null;
    return e.shiftKey ? 'previous' : 'next';
  }
  if (e.shiftKey) return null;
  if (e.key === 'PageDown') return 'next';
  if (e.key === 'PageUp') return 'previous';
  return null;
}

/** Listens on the whole window, in the capture phase, so the editor never sees the chord. */
export function listenTabSwitchKeys(
  h: Pick<MenuHandlers, 'nextTab' | 'previousTab'>,
  platform: Platform,
): () => void {
  const onKeydown = (e: KeyboardEvent) => {
    const direction = tabSwitchKey(e, platform);
    if (!direction || menuBlocked()) return;
    e.preventDefault();
    e.stopPropagation();
    if (direction === 'next') h.nextTab();
    else h.previousTab();
  };
  window.addEventListener('keydown', onKeydown, true);
  return () => window.removeEventListener('keydown', onKeydown, true);
}

// openPaths reports its own errors; reading the list again drops the entry if the file is gone.
async function openRecent(path: string) {
  try {
    await openPaths([path]);
  } finally {
    recentMayHaveChanged();
  }
}

// openRecentFolder drops a folder found gone at once; the lists are read again either way (Rulings 69, 74).
async function openRecentFolderThenRefresh(path: string): Promise<void> {
  try {
    await openRecentFolder(path);
  } finally {
    recentMayHaveChanged();
  }
}

async function chooseFiles() {
  const markdown = { name: t('dialog.filterMarkdown'), extensions: ['md', 'markdown'] };
  // macOS merges all filters into one list with no picker, so "All files" would undo the first (Ruling 38).
  const filters = isMac() ? [markdown] : [markdown, { name: t('dialog.filterAllFiles'), extensions: ['*'] }];
  const paths = await open({ multiple: true, directory: false, filters });
  if (paths) await openPaths(paths);
}

// Opens a read-only copy in the cache folder, never the bundled file: a viewer (Lintel
// included, when it is the .md default) cannot save over the copy, and the app bundle is
// never written (Ruling 332).
async function openNotices() {
  await openPath(await copyNotices());
}

// Menu actions are fire-and-forget, so errors are shown here: the sentence only, with no English "Error: ".
function guarded(action: () => void | Promise<void>): () => Promise<void> {
  return () =>
    Promise.resolve()
      .then(action)
      .catch(async (err) => {
        await message(uiErrorText(err), { title: 'Lintel', kind: 'error' });
      });
}
