import { getVersion } from '@tauri-apps/api/app';
import {
  type AboutMetadata,
  CheckMenuItem,
  Menu,
  MenuItem,
  type CheckMenuItemOptions,
  type MenuItemOptions,
  type PredefinedMenuItemOptions,
  type SubmenuOptions,
} from '@tauri-apps/api/menu';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { redo, undo } from '@codemirror/commands';
import { openSearchPanel } from '@codemirror/search';
import type { EditorView } from '@codemirror/view';
import type { ViewMode } from '../docs/store.svelte';
import { openFindReplace } from '../editor/commands';
import { openCardAtCursor } from '../editor/issueCard';
import { runHistoryCommand } from '../editor/setup';
import { docs } from '../docs/store.svelte';
import { activeDocId, activeFind, activeView } from '../editor/views';
import { sidebar } from '../layout/sidebar.svelte';
import {
  newWindowLabel,
  pinLabel,
  revealLabel,
  tabItemEnabled,
  type TabActionId,
  type TabMenuState,
} from '../layout/tabMenu';
import { onSettingsChanged, settings } from '../settings/settings.svelte';
import { focusedSettingsWindow, type SettingsSection } from '../../settings/settingsWindow';
import { nextMisspelling } from '../spell/nextMisspelling';
import { nextLintProblem } from '../lint/nextLintProblem';
import { menuBlocked } from './menuGate';
import { runOncePerPress } from './menuKeys';
import { currentPlatform, type Platform } from './platform';
import { getRecent, knownRecent, knownRecentFolders, onRecentChanged } from './recent';
import { t, uiLanguage } from '../i18n/index.svelte';

/** Open Recent's lists. A bare list is the files alone; null leaves Open Recent out. */
export type RecentMenu = RecentLists | string[] | null;

export interface RecentLists {
  files: string[];
  folders: string[];
}

// As the Files list shows (sidebar spec item 5).
const RECENT_FOLDERS_SHOWN = 5;

export interface MenuHandlers {
  quit(): void;
  newDoc(): void;
  open(): void;
  openRecent(path: string): void;
  openRecentFolder(path: string): Promise<void>;
  clearRecent(): void;
  save(): void;
  saveAs(): void;
  closeTab(): void;
  setMode(mode: ViewMode): void;
  toggleSidebar(): void;
  showFiles(): void;
  showOutline(): void;
  toggleToolbar(): void;
  print(): void;
  exportPdf(): void;
  exportHtml(): void;
  exportDocx(): void;
  openSettings(section?: SettingsSection): void;
  nextTab(): void;
  previousTab(): void;
  split(direction: 'right' | 'below'): void;
  /** Runs a tab item on the active tab; nothing while the Settings window has focus. */
  tabAction(id: TabActionId): void;
  openNotices(): void;
  openGithub(): void;
  /** F6 and Shift+F6: move focus round the window's areas; nothing from Settings. */
  focusNextArea(): void;
  focusPreviousArea(): void;
  openFolder(): Promise<void>;
  closeFolder(): void;
}

export const REPO_URL = 'https://github.com/robgaskell/lintel';

type MenuEntry =
  | MenuItemOptions
  | CheckMenuItemOptions
  | PredefinedMenuItemOptions
  | SubmenuOptions
  | CheckMenuItem
  | MenuItem;

let installing: Promise<void> = Promise.resolve();
let generation = 0;
// View > Show Sidebar in the current menu bar, kept so its tick can change without a rebuild.
let sidebarItem: CheckMenuItem | null = null;

/** Ticks or clears View > Show Sidebar (Ruling 110). */
export async function setSidebarChecked(checked: boolean): Promise<void> {
  await sidebarItem?.setChecked(checked);
}

// Like the sidebar item, but it follows `settings.showToolbar`, which every window shares.
let toolbarItem: CheckMenuItem | null = null;

export async function setToolbarChecked(checked: boolean): Promise<void> {
  await toolbarItem?.setChecked(checked);
}

// Asks the item, not a remembered value, which a change heard elsewhere could make stale.
async function followToolbarSetting(shown: boolean): Promise<void> {
  const item = toolbarItem;
  if (item && (await item.isChecked()) !== shown) await item.setChecked(shown);
}

const SPLIT_IDS = ['split-right', 'split-down'];
// Like the outline item: View > Split Right and Split Down, greyed out without a rebuild.
let splitItems: MenuItem[] = [];
let splitEnabled = true;

/** Enables View > Split Right and Split Down, or greys them out with no tab open. */
export async function setSplitEnabled(enabled: boolean): Promise<void> {
  splitEnabled = enabled;
  await Promise.all(splitItems.map((item) => item.setEnabled(enabled)));
}

// Like the splits: File > Close Folder, greyed out while the window has no folder.
let closeFolderItem: MenuItem | null = null;
let closeFolderEnabled = false;

export async function setCloseFolderEnabled(enabled: boolean): Promise<void> {
  closeFolderEnabled = enabled;
  await closeFolderItem?.setEnabled(enabled);
}

const TAB_IDS: TabActionId[] = [
  'tab-pin',
  'tab-close-others',
  'tab-close-right',
  'tab-close-all',
  'tab-new-window',
  'tab-copy-path',
  'tab-reveal',
];
let tabItems = new Map<TabActionId, MenuItem>();
// Off until App says which tab is active, so a first build never shows them on.
let tabState: TabMenuState = { hasTab: false, hasPath: false, pinned: false, hasRight: false, tooLarge: false };

/** Greys out or relabels the Window menu's tab items to fit the active tab, without a rebuild. */
export async function setTabMenuState(state: TabMenuState): Promise<void> {
  if (sameTabState(state, tabState)) return;
  tabState = state;
  await applyTabState(tabItems, state);
}

function sameTabState(a: TabMenuState, b: TabMenuState): boolean {
  return (Object.keys(a) as (keyof TabMenuState)[]).every((key) => a[key] === b[key]);
}

async function applyTabState(items: Map<TabActionId, MenuItem>, state: TabMenuState): Promise<void> {
  await Promise.all(
    [...items].map(async ([id, item]) => {
      await item.setEnabled(tabItemOn(id, state));
      if (id === 'tab-pin') await item.setText(pinLabel(state.pinned, 'windowMenu'));
      if (id === 'tab-new-window') await item.setText(newWindowLabel(state.tooLarge, 'windowMenu'));
    }),
  );
}

// No Window item closes to the left, so hasLeft is never read.
function tabItemOn(id: TabActionId, state: TabMenuState): boolean {
  return state.hasTab && tabItemEnabled(id, { ...state, hasLeft: false });
}

// One rebuild per burst, such as opening several files at once.
const COALESCE_MS = 100;

/**
 * Sent with its label by the window that has just installed the app menu. The menu bar is
 * shared, so the last document window focused owns it, and only that one rebuilds it (Ruling 188).
 */
const MENU_OWNER = 'lintel://menu-owner';
/** Sent by Rust to the document window that takes the menu once its owner closes (Ruling 198). */
const MENU_CLAIM = 'lintel://menu-claim';
let holdsMenu = true;
let rebuildOwned: (() => void) | null = null;
let relabelOwned: (() => void) | null = null;

/** Makes this window's menu the app menu, if another window's is shown. Call on focus. */
export function takeAppMenu(): void {
  if (holdsMenu) return;
  holdsMenu = true;
  rebuildOwned?.();
}

/**
 * Rebuilds the menu bar in the UI language, if it was built in another one. Only the window
 * that shows the menu builds, focused or not; another window builds on taking it (Ruling 30).
 */
export function relabelAppMenu(): void {
  relabelOwned?.();
}

/**
 * Builds the menu bar now, and again whenever the recent list or `recentLimit` changes.
 * Each build shows the stored list at once, then the checked list if it differs, so a slow
 * disk never holds up the menu (Ruling 71). Returns a function that stops the rebuilds.
 */
export function syncAppMenu(h: MenuHandlers, onError: (err: unknown) => void): () => void {
  let latest = 0;
  let limit = settings.recentLimit;
  let timer: ReturnType<typeof setTimeout> | null = null;

  // `force` installs the menu even while this window is not focused.
  const rebuildNow = (force = false) => {
    if (!holdsMenu) return;
    const request = ++latest;
    void rebuild(h, () => request === latest && holdsMenu, force).catch(onError);
  };
  const rebuildSoon = () => {
    timer ??= setTimeout(() => {
      timer = null;
      rebuildNow();
    }, COALESCE_MS);
  };

  const stopRecent = onRecentChanged(rebuildSoon);
  const stopSettings = onSettingsChanged((next) => {
    followToolbarSetting(next.showToolbar).catch(onError);
    if (next.recentLimit === limit) return;
    limit = next.recentLimit;
    rebuildSoon();
  }, onError);
  const label = getCurrentWindow().label;
  const unlisteners: (() => void)[] = [];
  let stopped = false;
  const keep = (unlisten: () => void) => (stopped ? unlisten() : unlisteners.push(unlisten));
  listen<string>(MENU_OWNER, ({ payload }) => {
    if (payload !== label) holdsMenu = false;
  })
    .then(keep)
    .catch(onError);
  // Settings, or no window, may have focus now, so this one builds without waiting for it.
  const claimed = () => {
    holdsMenu = true;
    rebuildNow(true);
  };
  listen(MENU_CLAIM, claimed, { target: { kind: 'WebviewWindow', label } })
    .then(keep)
    .catch(onError);
  rebuildOwned = () => rebuildNow();
  let language = uiLanguage.tag;
  relabelOwned = () => {
    if (uiLanguage.tag === language) return;
    language = uiLanguage.tag;
    // Settings may have focus, as the language is chosen there.
    rebuildNow(true);
  };
  // The main window is still hidden, so unfocused, when it builds its first menu at launch.
  rebuildNow(label === 'main');
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    stopRecent();
    stopSettings();
    for (const unlisten of unlisteners) unlisten();
    rebuildOwned = null;
    relabelOwned = null;
  };
}

/** `isLatest` turns false once a newer rebuild starts; this one then stops. */
async function rebuild(h: MenuHandlers, isLatest: () => boolean, force: boolean): Promise<void> {
  const limit = settings.recentLimit;
  // Null hides Open Recent.
  if (limit <= 0) return buildAppMenu(h, null, { force });
  const unread = (err: unknown) => {
    console.error('Could not read the Open Recent list:', err);
    return [];
  };
  const [known, folders] = await Promise.all([
    knownRecent(limit).catch(unread),
    knownRecentFolders(Math.min(limit, RECENT_FOLDERS_SHOWN)).catch(unread),
  ]);
  if (!isLatest()) return;
  await buildAppMenu(h, { files: known, folders }, { force });

  let checked: string[];
  try {
    checked = await getRecent(limit);
  } catch (err) {
    console.error('Could not check the Open Recent list:', err);
    return;
  }
  if (!isLatest() || sameList(known, checked)) return;
  await buildAppMenu(h, { files: checked, folders }, { force });
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((path, i) => path === b[i]);
}

/**
 * Builds the native menu bar and replaces the current one; call again to rebuild.
 * `recent` null leaves Open Recent out; empty lists show it disabled. Unless `force`,
 * a window that is no longer focused gives up and leaves the shown menu (Ruling 198).
 */
export function buildAppMenu(
  h: MenuHandlers,
  recent: RecentMenu,
  { force = false } = {},
): Promise<void> {
  // One at a time, so a slow build cannot overwrite a newer one.
  const run = installing.then(() => install(h, recent, force));
  installing = run.catch(() => {});
  return run;
}

async function install(h: MenuHandlers, recent: RecentMenu, force: boolean): Promise<void> {
  const version = await appVersion();
  // Taken after the wait, as the entries are built from the same values.
  const checked = sidebar.visible;
  const toolbarShown = settings.showToolbar;
  const splittable = splitEnabled;
  const folderClosable = closeFolderEnabled;
  const tabsBuilt = tabState;
  const label = getCurrentWindow().label;
  const entries = menuEntries(h, recent, currentPlatform(), version);
  stampBuildIds(entries, `${label}#${++generation}`);
  const check = await liveCheckItem(entries, 'toggle-sidebar');
  const toolbarCheck = await liveCheckItem(entries, 'show-toolbar');
  const splits: MenuItem[] = [];
  for (const base of SPLIT_IDS) {
    const item = await liveMenuItem(entries, base);
    if (item) splits.push(item);
  }
  const tabs = new Map<TabActionId, MenuItem>();
  for (const id of TAB_IDS) {
    const item = await liveMenuItem(entries, id);
    if (item) tabs.set(id, item);
  }
  const closeFolder = await liveMenuItem(entries, 'close-folder');
  const menu = await Menu.new({ items: entries });
  // Focus can move while the menu is built; the window that has it then builds its own. A
  // forced build gives way too, to a window that took the menu meanwhile (Ruling 45).
  const unfocused = !force && !(await getCurrentWindow().isFocused());
  if (unfocused || !holdsMenu) {
    holdsMenu = false;
    await Promise.all([menu, check, toolbarCheck, closeFolder, ...splits, ...tabs.values()].map((unused) => unused?.close()));
    return;
  }
  const previous = await menu.setAsAppMenu();
  holdsMenu = true;
  emit(MENU_OWNER, label).catch((err) => console.error('Could not announce the menu owner:', err));
  const previousCheck = sidebarItem;
  const previousToolbarCheck = toolbarItem;
  const previousSplits = splitItems;
  const previousTabs = tabItems;
  const previousCloseFolder = closeFolderItem;
  sidebarItem = check;
  toolbarItem = toolbarCheck;
  splitItems = splits;
  tabItems = tabs;
  closeFolderItem = closeFolder;
  // Each menu holds native resources and action channels until closed (Ruling 37).
  await previous?.close();
  await previousCheck?.close();
  await previousToolbarCheck?.close();
  await Promise.all(previousSplits.map((item) => item.close()));
  await Promise.all([...previousTabs.values()].map((item) => item.close()));
  await previousCloseFolder?.close();
  // The sidebar, the toolbar setting or the active tab may have changed during the build.
  if (sidebar.visible !== checked) await check?.setChecked(sidebar.visible);
  if (settings.showToolbar !== toolbarShown) await toolbarCheck?.setChecked(settings.showToolbar);
  if (splitEnabled !== splittable) await setSplitEnabled(splitEnabled);
  if (closeFolderEnabled !== folderClosable) await setCloseFolderEnabled(closeFolderEnabled);
  if (!sameTabState(tabState, tabsBuilt)) await applyTabState(tabs, tabState);
}

/**
 * Replaces a submenu's check item options with a live item and returns it. Keeping the
 * item is the only way to tick it later: Menu.get finds top-level items only.
 */
async function liveCheckItem(entries: MenuEntry[], base: string): Promise<CheckMenuItem | null> {
  for (const entry of entries) {
    if (!('items' in entry) || !entry.items) continue;
    const items = entry.items as MenuEntry[];
    const i = items.findIndex((item) => 'checked' in item && baseId(item.id ?? '') === base);
    if (i === -1) continue;
    const item = await CheckMenuItem.new(items[i] as CheckMenuItemOptions);
    items[i] = item;
    return item;
  }
  return null;
}

/** As liveCheckItem, for a plain item that only greys out. */
async function liveMenuItem(entries: MenuEntry[], base: string): Promise<MenuItem | null> {
  for (const entry of entries) {
    if (!('items' in entry) || !entry.items) continue;
    const items = entry.items as MenuEntry[];
    const i = items.findIndex(
      (item) => 'id' in item && !('items' in item) && baseId(item.id ?? '') === base,
    );
    if (i === -1) continue;
    const item = await MenuItem.new(items[i] as MenuItemOptions);
    items[i] = item;
    return item;
  }
  return null;
}

let version: Promise<string | undefined> | null = null;

// Without a version the menu still builds; About then shows none (or the plist's, on macOS).
function appVersion(): Promise<string | undefined> {
  version ??= getVersion().catch((err) => {
    console.error('Could not read the app version for About:', err);
    return undefined;
  });
  return version;
}

/**
 * The About panel's contents (Ruling 4). On macOS `shortVersion` is the bracketed build
 * part, so '' hides it; Windows and Linux append any `shortVersion` in brackets. Only
 * macOS reads `credits`, and only Windows and Linux read `website`.
 */
function aboutMetadata(mac: boolean, version: string | undefined): AboutMetadata {
  return mac
    ? { name: 'Lintel', version, shortVersion: '', credits: REPO_URL }
    : { name: 'Lintel', version, website: REPO_URL };
}

/** The menu bar's contents. Each shortcut runs once per press, even if the page's key handler sees it too. */
export function menuEntries(
  h: MenuHandlers,
  recent: RecentMenu,
  platform: Platform,
  version?: string,
): MenuEntry[] {
  return pairWithKeyPresses(menuItems(h, recent, platform, version));
}

export interface MenuShortcut {
  id: string;
  accelerator: string;
  action: () => void;
}

/** Every menu item with an accelerator, for the key handler (listenMenuKeys). */
export function menuShortcuts(h: MenuHandlers, platform: Platform): MenuShortcut[] {
  return shortcutItems(menuItems(h, [], platform)).map(({ id, accelerator, action }) => ({
    id,
    accelerator,
    action: () => action(id),
  }));
}

type ShortcutItem = MenuItemOptions & { id: string; accelerator: string; action: (id: string) => void };

function isShortcut(entry: MenuEntry): entry is ShortcutItem {
  const item = entry as MenuItemOptions;
  return !!item.id && !!item.accelerator && !!item.action;
}

function shortcutItems(entries: MenuEntry[]): ShortcutItem[] {
  return entries.flatMap((entry) => {
    if ('items' in entry && entry.items) return shortcutItems(entry.items as MenuEntry[]);
    return isShortcut(entry) ? [entry] : [];
  });
}

function pairWithKeyPresses(entries: MenuEntry[]): MenuEntry[] {
  return entries.map((entry) => {
    if ('items' in entry && entry.items) {
      return { ...entry, items: pairWithKeyPresses(entry.items as MenuEntry[]) } as SubmenuOptions;
    }
    if (!isShortcut(entry)) return entry;
    const { id, action } = entry;
    return { ...entry, action: (itemId: string) => runOncePerPress(id, 'menu', () => action(itemId)) };
  });
}

/**
 * The items menuEntries pairs with key presses.
 * There is no predefined Close Window: its Cmd+W would bypass Close Tab (Ruling 37).
 */
function menuItems(
  h: MenuHandlers,
  recent: RecentMenu,
  platform: Platform,
  version?: string,
): MenuEntry[] {
  const mac = platform === 'macos';
  const about: PredefinedMenuItemOptions = {
    item: { About: aboutMetadata(mac, version) },
    text: t(mac ? 'menu.aboutLintel' : 'menu.about'),
  };
  const separator: PredefinedMenuItemOptions = { item: 'Separator' };
  const settingsItem: MenuItemOptions = {
    id: 'settings',
    text: t('menu.settings'),
    accelerator: 'CmdOrCtrl+,',
    action: () => h.openSettings(),
  };
  // A custom item, not the predefined Quit, so unsaved docs are asked about (Ruling 32).
  const quit: MenuItemOptions = {
    id: 'quit',
    text: t(mac ? 'menu.quitLintel' : 'menu.exit'),
    accelerator: 'CmdOrCtrl+Q',
    action: () => h.quit(),
  };

  const app: SubmenuOptions = {
    text: 'Lintel',
    items: [
      about,
      separator,
      settingsItem,
      separator,
      { item: 'Services', text: t('menu.services') },
      separator,
      { item: 'Hide', text: t('menu.hideLintel') },
      { item: 'HideOthers', text: t('menu.hideOthers') },
      { item: 'ShowAll', text: t('menu.showAll') },
      separator,
      quit,
    ],
  };

  const file: SubmenuOptions = {
    text: t('menu.file'),
    items: [
      { id: 'new', text: t('menu.new'), accelerator: 'CmdOrCtrl+N', action: () => h.newDoc() },
      { id: 'open', text: t('menu.open'), accelerator: 'CmdOrCtrl+O', action: () => h.open() },
      { id: 'open-folder', text: t('menu.openFolder'), action: () => void h.openFolder() },
      ...(recent === null ? [] : [openRecentMenu(h, recent, separator, platform)]),
      { id: 'save', text: t('menu.save'), accelerator: 'CmdOrCtrl+S', action: () => h.save() },
      {
        id: 'save-as',
        text: t('menu.saveAs'),
        accelerator: 'CmdOrCtrl+Shift+S',
        action: () => h.saveAs(),
      },
      { id: 'close-tab', text: t('menu.closeTab'), accelerator: 'CmdOrCtrl+W', action: () => h.closeTab() },
      { id: 'close-folder', text: t('menu.closeFolder'), enabled: closeFolderEnabled, action: () => h.closeFolder() },
      separator,
      {
        id: 'print',
        text: t('menu.print'),
        accelerator: 'CmdOrCtrl+P',
        action: () => h.print(),
      },
      { id: 'export-pdf', text: t('menu.exportPdf'), action: () => h.exportPdf() },
      { id: 'export-html', text: t('menu.exportHtml'), action: () => h.exportHtml() },
      { id: 'export-docx', text: t('menu.exportWord'), action: () => h.exportDocx() },
      ...(mac ? [] : [separator, settingsItem, separator, quit]),
    ],
  };

  const edit: SubmenuOptions = {
    text: t('menu.edit'),
    items: [
      // Custom, because the predefined pair drives WKWebView's undo stack, not the editor's (Ruling 39).
      { id: 'undo', text: t('menu.undo'), accelerator: 'CmdOrCtrl+Z', action: () => void runHistory('undo') },
      {
        id: 'redo',
        text: t('menu.redo'),
        accelerator: 'Shift+CmdOrCtrl+Z',
        action: () => void runHistory('redo'),
      },
      separator,
      { item: 'Cut', text: t('menu.cut') },
      { item: 'Copy', text: t('menu.copy') },
      { item: 'Paste', text: t('menu.paste') },
      { item: 'SelectAll', text: t('menu.selectAll') },
      separator,
      { id: 'find', text: t('menu.find'), accelerator: 'CmdOrCtrl+F', action: () => void find() },
      {
        id: 'find-replace',
        text: t('menu.findReplace'),
        accelerator: 'CmdOrCtrl+Alt+F',
        action: () => void onActive(openFindReplace),
      },
      separator,
      {
        text: t('lint.lintMenu'),
        items: [
          {
            id: 'next-lint-problem',
            text: t('lint.nextLintProblem'),
            accelerator: mac ? "Cmd+'" : 'F8',
            action: () => void onActive(startNextLintProblem),
          },
          {
            id: 'show-fixes',
            text: t('lint.showFixes'),
            accelerator: 'Alt+Enter',
            action: () => void onActive(openCardAtCursor),
          },
        ],
      },
      {
        text: t('spell.spellingMenu'),
        items: [
          {
            id: 'next-misspelling',
            text: t('spell.nextMisspelling'),
            accelerator: mac ? 'Cmd+;' : 'F7',
            action: () => void onActive(startNextMisspelling),
          },
        ],
      },
    ],
  };

  const mode = (id: ViewMode, text: string, key: string): MenuItemOptions => ({
    id: `mode-${id}`,
    text,
    accelerator: `CmdOrCtrl+${key}`,
    action: () => h.setMode(id),
  });
  const view: SubmenuOptions = {
    text: t('menu.view'),
    items: [
      mode('edit', t('menu.modeEdit'), '1'),
      mode('split', t('menu.modeSplit'), '2'),
      mode('read', t('menu.modeRead'), '3'),
      separator,
      {
        id: 'toggle-sidebar',
        text: t('menu.showSidebar'),
        checked: sidebar.visible,
        action: () => h.toggleSidebar(),
      },
      { id: 'show-files', text: t('menu.viewFiles'), accelerator: 'CmdOrCtrl+Shift+E', action: () => h.showFiles() },
      { id: 'show-outline', text: t('menu.viewOutline'), accelerator: 'CmdOrCtrl+Shift+O', action: () => h.showOutline() },
      {
        id: 'show-toolbar',
        text: t('menu.showToolbar'),
        checked: settings.showToolbar,
        action: () => h.toggleToolbar(),
      },
      separator,
      {
        id: 'split-right',
        text: t('menu.splitRight'),
        accelerator: 'CmdOrCtrl+\\',
        enabled: splitEnabled,
        action: () => h.split('right'),
      },
      { id: 'split-down', text: t('menu.splitDown'), enabled: splitEnabled, action: () => h.split('below') },
    ],
  };

  // The second chord for each direction is a key handler: an item takes one accelerator (Ruling 167).
  const tabSwitching: MenuItemOptions[] = [
    {
      id: 'next-tab',
      text: t('menu.nextTab'),
      accelerator: mac ? 'CmdOrCtrl+Shift+]' : 'Ctrl+Tab',
      action: () => h.nextTab(),
    },
    {
      id: 'previous-tab',
      text: t('menu.previousTab'),
      accelerator: mac ? 'CmdOrCtrl+Shift+[' : 'Ctrl+Shift+Tab',
      action: () => h.previousTab(),
    },
  ];
  // The tab's right-click items, for the active tab, so the keyboard reaches them (spec item 8).
  const tabItem = (id: TabActionId, text: string): MenuItemOptions => ({
    id,
    text,
    enabled: tabItemOn(id, tabState),
    action: () => h.tabAction(id),
  });
  const tabActions: MenuEntry[] = [
    tabItem('tab-pin', pinLabel(tabState.pinned, 'windowMenu')),
    separator,
    tabItem('tab-close-others', t('menu.closeOtherTabs')),
    tabItem('tab-close-right', t('menu.closeTabsToRight')),
    tabItem('tab-close-all', t('menu.closeAllTabs')),
    separator,
    tabItem('tab-new-window', newWindowLabel(tabState.tooLarge, 'windowMenu')),
    tabItem('tab-copy-path', t('menu.copyPath')),
    tabItem('tab-reveal', revealLabel(platform, 'windowMenu')),
  ];
  // The same keys on every OS: F6 is the usual key for this on Windows and Linux.
  const areaItems: MenuItemOptions[] = [
    { id: 'focus-next-area', text: t('a11y.focusNextArea'), accelerator: 'F6', action: () => h.focusNextArea() },
    {
      id: 'focus-previous-area',
      text: t('a11y.focusPreviousArea'),
      accelerator: 'Shift+F6',
      action: () => h.focusPreviousArea(),
    },
  ];
  const windowEntries: MenuEntry[] = [...areaItems, separator, ...tabSwitching, separator, ...tabActions];
  // Tauri registers submenus with these ids as the macOS Window and Help menus.
  const window: SubmenuOptions = {
    id: '__tauri_window_menu__',
    text: t('menu.window'),
    // GTK supports neither Minimize nor Maximize, so Linux gets the tab items only.
    items:
      platform === 'linux'
        ? windowEntries
        : [
            { item: 'Minimize', text: t('menu.minimize') },
            { item: 'Maximize', text: t(mac ? 'menu.zoom' : 'menu.maximize') },
            separator,
            ...windowEntries,
            ...(mac ? [separator, { item: 'BringAllToFront', text: t('menu.bringAllToFront') } as const] : []),
          ],
  };
  const notices: MenuItemOptions = {
    id: 'third-party-notices',
    text: t('menu.notices'),
    action: () => h.openNotices(),
  };
  const github: MenuItemOptions = {
    id: 'lintel-github',
    text: t('menu.github'),
    action: () => h.openGithub(),
  };
  const help: SubmenuOptions = {
    id: '__tauri_help_menu__',
    text: t('menu.help'),
    // macOS adds a search field to its Help menu; elsewhere About lives here.
    items: mac ? [github, notices] : [about, separator, github, notices],
  };

  return blockable([...(mac ? [app] : []), file, edit, view, window, help]);
}

// No item acts under an in-page prompt, as under a native modal one (Ruling 133).
function blockable(entries: MenuEntry[]): MenuEntry[] {
  return entries.map((entry) => {
    if ('items' in entry && entry.items) return { ...entry, items: blockable(entry.items as MenuEntry[]) } as SubmenuOptions;
    if (!('action' in entry) || !entry.action) return entry;
    const { action } = entry;
    return {
      ...entry,
      action: (id: string) => {
        if (!menuBlocked()) action(id);
      },
    };
  });
}

/** The item id without the window and build suffix that `buildAppMenu` adds. */
function baseId(id: string): string {
  return id.split('#')[0];
}

/**
 * Tauri keys click handlers by item id across the whole app, and closing a menu removes
 * its ids. Ids unique to each window and build stop one menu from unhooking another.
 */
function stampBuildIds(entries: MenuEntry[], build: string): void {
  for (const entry of entries) {
    if ('action' in entry && entry.id) entry.id = `${baseId(entry.id)}#${build}`;
    if ('items' in entry && entry.items) stampBuildIds(entry.items as MenuEntry[], build);
  }
}

function openRecentMenu(
  h: MenuHandlers,
  recent: RecentLists | string[],
  separator: PredefinedMenuItemOptions,
  platform: Platform,
): SubmenuOptions {
  const { files, folders } = Array.isArray(recent) ? { files: recent, folders: [] } : recent;
  const groups: MenuEntry[][] = [
    files.map((path) => ({ text: menuLabel(path), action: () => h.openRecent(path) })),
    folders.map((path) => ({
      text: menuLabel(withTrailingSeparator(path, platform)),
      action: () => void h.openRecentFolder(path),
    })),
    [{ id: 'clear-recent', text: t('menu.clearRecent'), action: () => h.clearRecent() }],
  ].filter((group) => group.length > 0);
  return {
    id: 'open-recent',
    text: t('menu.openRecent'),
    enabled: files.length + folders.length > 0,
    items: groups.flatMap((group, i) => (i === 0 ? group : [separator, ...group])),
  };
}

// Menus read a single & as a mnemonic marker and hide it.
function menuLabel(path: string): string {
  return path.replaceAll('&', '&&');
}

// So a folder reads as one, as /Users/rob/notes/ (spec item 13).
function withTrailingSeparator(path: string, platform: Platform): string {
  const separator = platform === 'windows' ? '\\' : '/';
  return path.endsWith('/') || path.endsWith('\\') ? path : path + separator;
}

async function onActive(command: (view: EditorView) => boolean): Promise<void> {
  // The menu bar is shared with Settings; its window has no editor to act on (Ruling 142).
  if (await focusedSettingsWindow()) return;
  onActiveNow(command);
}

function onActiveNow(command: (view: EditorView) => boolean): void {
  // Read hides the editor, so a find panel there would be unseen (Ruling 97).
  if (activeIsRead()) return;
  const view = activeView();
  if (view) command(view);
}

// onActive takes a synchronous command; the search answers through its notice (Ruling 86).
function startNextMisspelling(view: EditorView): boolean {
  void nextMisspelling(view, () => activeView() === view && !activeIsRead());
  return true;
}

function startNextLintProblem(view: EditorView): boolean {
  void nextLintProblem(view, () => activeView() === view && !activeIsRead());
  return true;
}

function activeIsRead(): boolean {
  const id = activeDocId();
  return id !== null && docs.get(id)?.mode === 'read';
}

// In Read the preview has a find bar of its own (v0.2.1 Ruling 11).
async function find(): Promise<void> {
  if (await focusedSettingsWindow()) return;
  if (activeIsRead()) activeFind()?.();
  else onActiveNow(openSearchPanel);
}

/** Edit > Undo and Redo, which the window toolbar's buttons share. */
export async function runHistory(kind: 'undo' | 'redo'): Promise<void> {
  if (await focusedSettingsWindow()) return;
  const focused = document.activeElement;
  // A text field outside the editor, such as the find field, keeps its own undo stack. A
  // checkbox (a preview task box, a search panel option) has none, so it is left to the doc.
  if ((focused instanceof HTMLInputElement && focused.type !== 'checkbox') || focused instanceof HTMLTextAreaElement) {
    document.execCommand(kind);
    return;
  }
  // The document's one history, whichever of its views is active (Ruling 31). In Read too,
  // where task boxes edit and the preview shows the result (v0.2.2 Ruling 17).
  const view = activeView();
  if (view) runHistoryCommand(view, kind === 'undo' ? undo : redo);
}
