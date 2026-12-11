<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { message } from '@tauri-apps/plugin-dialog';
  import { windowTitle } from './lib/a11y/names';
  import { noticeWithDetails } from './lib/a11y/notice';
  import { cursorOf } from './lib/docs/cursor.svelte';
  import {
    followWorkspace,
    listenForFileEvents,
    reportLiveReloadOff,
    setReloadNoticeShower,
  } from './lib/docs/reload';
  import { countWords, saveStateOf } from './lib/docs/stats';
  import { docs, onDocMoved, setWatchFailureReporter, textSource } from './lib/docs/store.svelte';
  import { setEditorEscape } from './lib/editor/setup';
  import {
    clearPendingGoTos,
    docIdOfPanel,
    followEditorFont,
    goTo,
    relabelEditors,
    setActiveDocSource,
    setEditorsLocked,
    setPendingGoTo,
    viewForPanel,
  } from './lib/editor/views';
  import { dropStalePrintRoot, listenBrowserPrint } from './lib/export/print';
  import { setFileActionNoticeShower } from './lib/files/fileActions';
  import { listenForFolderChanges } from './lib/files/folderEvents';
  import { listenForPathsMoved } from './lib/files/pathsMoved';
  import { pendingTrashPrompt } from './lib/files/trashPrompt.svelte';
  import { clearSelection, folderTree, relistAll, revealPath } from './lib/files/tree.svelte';
  import { readFocusTarget, shownPreview } from './lib/layout/DocPane.svelte';
  import { revealSidebar, sidebar } from './lib/layout/sidebar.svelte';
  import { activeTabState } from './lib/layout/tabMenu';
  import WindowSidebar from './lib/layout/WindowSidebar.svelte';
  import { configStatus, currentConfig, followDocConfigs, refreshConfigsOnFocus } from './lib/lint/config';
  import type { LintIssue } from './lib/lint/lint';
  import { relint } from './lib/lint/lintExtension';
  import { followLintSettings, lintIssues } from './lib/lint/lintState.svelte';
  import { Workspace } from './lib/layout/workspace';
  import {
    menuShortcuts,
    relabelAppMenu,
    setCloseFolderEnabled,
    setSidebarChecked,
    setSplitEnabled,
    setTabMenuState,
    setToolbarChecked,
    syncAppMenu,
    takeAppMenu,
    type MenuHandlers,
  } from './lib/os/menu';
  import { listenTabSwitchKeys, makeMenuHandlers } from './lib/os/menuHandlers';
  import { setMenuBlocked } from './lib/os/menuGate';
  import { listenMenuKeys } from './lib/os/menuKeys';
  import { isUnhandledEscape, keepUnhandledEscape } from './lib/os/escapeKey';
  import { listenForDrops, listenForOpenFiles, setOpenNoticeShower, setWorkspace } from './lib/os/open';
  import { currentPlatform } from './lib/os/platform';
  import { listenForQuitRequests } from './lib/os/quit';
  import { getRecent, knownRecent, onRecentChanged, refreshRecentFolders } from './lib/os/recent';
  import {
    listenForForgets,
    missingFolderNotice,
    missingNotice,
    restoreAllWindows,
    restoreWindow,
    scheduleWindowSave,
  } from './lib/os/session';
  import {
    dismissUpdate,
    followUpdates,
    listenForRestartRequests,
    restartToUpdate,
    type UpdateState,
  } from './lib/os/updater';
  import { handleCloseRequested } from './lib/os/window';
  import { syncWindowTitle } from './lib/os/windowTitle';
  import { listenForAdoption, listenForDragOut, listenForReveal, tooLargeByLength, tooLargeToMove } from './lib/os/windows';
  import { renderDelayMs } from './lib/render/scrollSync';
  import { loadSettings, settings } from './lib/settings/settings.svelte';
  import { applyUiLanguage, followUiLanguage } from './lib/settings/uiLanguage';
  import type { SpellLang } from './lib/ipc';
  import { setDocumentLang } from './lib/spell/frontMatterLang';
  import { docLangOf, resolveSpellLang } from './lib/spell/language';
  import { setSpellNoticeShower } from './lib/spell/nextMisspelling';
  import { setLintNoticeShower } from './lib/lint/nextLintProblem';
  import { followTheme, resolvedTheme } from './lib/theme/theme';
  import Announcer from './lib/ui/Announcer.svelte';
  import ConfirmDialog from './lib/ui/ConfirmDialog.svelte';
  import { announce, withdraw } from './lib/ui/announce';
  import EmptyState, { openFileButton } from './lib/ui/EmptyState.svelte';
  import LintList from './lib/ui/LintList.svelte';
  import NoticeDetails, { NOTICE_DETAILS_ID, detailsContain } from './lib/ui/NoticeDetails.svelte';
  import StatusBar from './lib/ui/StatusBar.svelte';
  import UpdateBanner from './lib/ui/UpdateBanner.svelte';
  import WindowToolbar from './lib/ui/WindowToolbar.svelte';
  import { t, uiLanguage } from './lib/i18n/index.svelte';
  import { rejectionText } from './lib/i18n/uiError';

  const RECENT_SHOWN = 5;
  const NOTICE_MS = 10_000;
  const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
  // main.ts shows the window by then even if its restore has not settled (Ruling 242).
  const OPEN_FILES_DEADLINE_MS = 2000;
  const MOVE_CHECK_MS = 250;
  const label = getCurrentWindow().label;

  let host: HTMLElement;
  let handlers = $state<MenuHandlers | null>(null);
  // The active tab's panel id; its view's cursor, outline and editor are the ones shown and used.
  let activePanelId = $state<string | null>(null);
  const activeDocId = $derived(activePanelId === null ? null : docIdOfPanel(activePanelId));
  // Set with View > Split's enabled state, so the toolbar and the menu always agree.
  let canSplit = $state(false);
  const active = $derived(activeDocId === null ? undefined : docs.get(activeDocId));
  const shownTitle = $derived(windowTitle(active?.title ?? null));
  $effect(() => syncWindowTitle(shownTitle));
  const cursor = $derived(activePanelId === null ? undefined : cursorOf(activePanelId));
  // null or missing: not linted, so the status bar shows no count.
  const issues = $derived(activeDocId === null ? null : (lintIssues.get(activeDocId) ?? null));
  const activeEditor = () => (activePanelId === null ? null : viewForPanel(activePanelId));
  const lintConfigStatus = $derived(configStatus(active));

  function fixAllActive() {
    const view = activeEditor();
    const list = issues;
    if (!view || !list) return;
    // Loaded already: there are issues only once markdownlint has run. The config lets a
    // result from before the latest typing be redone now (Ruling 281).
    const config = currentConfig(active);
    void import('./lib/lint/lint').then(({ fixAll }) => {
      fixAll(view, list, config);
      relint(view);
    });
  }

  // Spec item 9a. Shown only while the active doc has lint results (Ruling 23).
  let lintListOpen = $state(false);
  $effect(() => {
    if (issues === null) untrack(closeLintList);
  });

  // Print is light, so the preview is copied only while the app theme is light.
  function printablePreview(): HTMLElement | null {
    if (activePanelId === null || get(resolvedTheme) !== 'light') return null;
    return shownPreview(activePanelId);
  }

  function toggleLintList() {
    if (lintListOpen) closeLintList();
    else lintListOpen = true;
  }

  // Escape in the list and its Close button go back to the status text that opened it
  // (Rulings 29, 40). Looked up, not remembered: WebKit does not focus a clicked button.
  function closeLintList(returnTo: 'opener' | 'view' = 'view') {
    if (!lintListOpen) return;
    const opener = returnTo === 'opener' ? document.querySelector<HTMLElement>('[aria-controls="lint-list"]') : null;
    lintListOpen = false;
    if (opener) opener.focus();
    else focusActiveView();
  }

  function focusActiveView() {
    // An empty window has no view, so Open a file takes focus, as when the window empties (Ruling 54).
    if (!active) {
      openFileButton(document)?.focus();
      return;
    }
    // In Read the editor is inert, so the preview takes the keyboard.
    if (active.mode === 'read') readFocusTarget(host.querySelector(`[data-doc-pane="${activePanelId}"]`))?.focus();
    else activeEditor()?.focus();
  }

  function fixIssue(issue: LintIssue) {
    const view = activeEditor();
    if (!view) return;
    // Loaded already, as for Fix all; a static import would put markdownlint in the startup bundle.
    // The list waits for the next result after a fix, so lint now (Ruling 26).
    void import('./lib/lint/lint').then(({ fixOne }) => {
      fixOne(view, issue);
      relint(view);
    });
  }

  function goToIssue(issue: LintIssue) {
    const doc = active;
    const panelId = activePanelId;
    const view = activeEditor();
    if (!doc || panelId === null || !view) return;
    // Results trail the text by the lint delay. Past the end there is nothing to go to, so lint now.
    if (issue.from > view.state.doc.length) {
      relint(view);
      return;
    }
    if (doc.mode !== 'read') {
      goTo(view, issue.from);
      return;
    }
    // The pane goes there after its own scroll for the switch (Ruling 23).
    setPendingGoTo(panelId, issue.from);
    handlers?.setMode('split');
  }

  // Counted at once on a tab switch, then debounced like the preview (Ruling 109).
  let words = $state(0);
  let countedId: string | null = null;
  $effect(() => {
    const doc = active;
    if (!doc) return;
    // The text is read when counted, not on each key.
    const length = textSource(doc).length;
    if (doc.id !== countedId) {
      countedId = doc.id;
      words = countWords(doc.text);
      return;
    }
    const timer = setTimeout(() => (words = countWords(doc.text)), renderDelayMs(length));
    return () => clearTimeout(timer);
  });

  // Pin, mode and sidebar changes fire no layout event, so they are watched here (Ruling 209).
  $effect(() => {
    for (const doc of docs.values()) void [doc.pinned, doc.mode];
    void [sidebar.visible, sidebar.folded, sidebar.width, sidebar.mode, sidebar.folder];
    untrack(() => scheduleWindowSave(label));
  });

  // Every reveal ticks View > Show Sidebar, wherever it came from (Ruling 60). The menu bar
  // follows the focused window, and the first build reads the sidebar itself (Ruling 235).
  let sidebarTicked = sidebar.visible;
  $effect(() => {
    const visible = sidebar.visible;
    if (visible === sidebarTicked) return;
    sidebarTicked = visible;
    void getCurrentWindow()
      .isFocused()
      .then((focused) => (focused ? setSidebarChecked(visible) : undefined))
      .catch((err) => console.error('Could not tick View > Show Sidebar:', err));
  });

  // File > Close Folder follows this window's folder (Ruling 59).
  $effect(() => {
    const hasFolder = sidebar.folder !== null;
    setCloseFolderEnabled(hasFolder).catch((err) => console.error('Could not update File > Close Folder:', err));
  });

  const filesShown = $derived(sidebar.visible && !sidebar.folded && sidebar.mode === 'files' && sidebar.folder !== null);
  // Turns true when the root is first listed, or listed by Try Again after it failed.
  const filesListed = $derived(folderTree.current?.root === sidebar.folder && folderTree.current?.top != null);

  // Files selects the active tab's file on a tab change, and each time it is shown, listed or
  // gets a new folder (spec item 8). A new call stops the reveal before it.
  $effect(() => {
    const path = active?.path ?? null;
    const shown = filesShown;
    void filesListed;
    untrack(() => {
      if (shown && path !== null) void revealPath(path);
      else clearSelection();
    });
  });

  // Set in onMount, where the workspace is.
  let syncTabMenu = () => {};
  // Encoding a doc near the move limit takes milliseconds, so it waits for a pause in typing (Ruling 95).
  let activeTooLarge = $state(false);
  $effect(() => {
    const doc = active;
    const known = doc ? tooLargeByLength(textSource(doc).length) : false;
    if (known !== null) {
      activeTooLarge = known;
      return;
    }
    const timer = setTimeout(() => (activeTooLarge = tooLargeToMove(doc!)), MOVE_CHECK_MS);
    return () => clearTimeout(timer);
  });
  // Pin, Save As and passing the move limit fire no layout event, so they are watched here (Ruling 81).
  const activeTabFacts = $derived(JSON.stringify(activeTabState(active, false, activeTooLarge)));
  $effect(() => {
    void activeTabFacts;
    untrack(() => syncTabMenu());
  });

  // The last print stays in the page while its doc is active and unchanged (Ruling 302).
  $effect(() => {
    // Runs on every edit, but reads the text only while a print is shown.
    if (active) textSource(active);
    dropStalePrintRoot(active);
  });

  // Until the next notice, an edit, an Escape nothing else takes, or 10 s after the last key
  // (spec item 5, Ruling 55).
  // `details` opens from the notice's button (Ruling 238).
  let notice = $state<string | null>(null);
  let noticeDetails = $state<string | null>(null);
  let clearNotice = () => {};
  // The active doc's text when the notice came, so neither the reload that raised it nor a tab
  // switch clears it. Any later change to the text, a reload included, does.
  let noticeBase: { id: string; text: ReturnType<typeof textSource> } | null = null;
  // A bar that F6 focused itself holds the notice too (Ruling 119).
  const holdsNotice = (node: Node | null) =>
    detailsContain(NOTICE_DETAILS_ID, node) || (node instanceof Element && node.matches('.status-bar, .notice-bar'));
  const noticeHasFocus = () => holdsNotice(document.activeElement);
  function showNotice(text: string, details: string | null = null) {
    clearNotice();
    notice = text;
    noticeDetails = details;
    noticeBase = active ? { id: active.id, text: textSource(active) } : null;
    const spoken = details === null ? text : noticeWithDetails(text, details);
    announce(spoken);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const count = () => {
      clearTimeout(timer);
      timer = setTimeout(expire, NOTICE_MS);
    };
    // Ruling 44: the count waits while focus is on the notice's button or panel, or its bar.
    const expire = () => {
      if (noticeHasFocus()) window.addEventListener('focusout', onFocusOut, true);
      else clear();
    };
    const onFocusOut = (e: FocusEvent) => {
      if (holdsNotice(e.relatedTarget as Node | null)) return;
      window.removeEventListener('focusout', onFocusOut, true);
      count();
    };
    const onKeydown = (e: KeyboardEvent) => {
      if (!MODIFIER_KEYS.has(e.key)) count();
    };
    const clear = () => {
      const refocus = noticeHasFocus();
      notice = null;
      noticeDetails = null;
      withdraw(spoken);
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeydown, true);
      window.removeEventListener('focusout', onFocusOut, true);
      clearNotice = () => {};
      // Focus leaves the notice before it goes or changes (Ruling 44).
      if (refocus) focusActiveView();
    };
    clearNotice = clear;
    count();
    window.addEventListener('keydown', onKeydown, true);
  }
  $effect(() => {
    if (!active) return;
    const { id } = active;
    // A new value after every edit, so this compares without copying the text.
    const text = textSource(active);
    untrack(() => {
      if (notice !== null && noticeBase?.id === id && noticeBase.text !== text) clearNotice();
      else noticeBase = { id, text };
    });
  });

  // Shown in the status bar, or in the notice bar when no doc is open (Ruling 343).
  let update = $state<UpdateState | null>(null);
  const updateReady = $derived(update?.status === 'ready');
  // Later hides only the bar; the link stays (spec item 4a).
  const updateBar = $derived(updateReady && !update?.dismissed);
  // Until the relaunch, or a failed install unlocks it (Ruling 349).
  const installing = $derived(update?.status === 'installing');
  $effect(() => {
    if (installing) announce(t('a11y.installingUpdate'));
  });
  $effect(() => setEditorsLocked(installing));
  // An inert .app loses its focus, so it goes back when the install ends with no relaunch (Ruling 39).
  // Taken before the DOM update that makes .app inert.
  let focusBeforeInstall: Element | null = null;
  $effect.pre(() => {
    if (installing) focusBeforeInstall = document.activeElement;
  });
  $effect(() => {
    if (installing || !focusBeforeInstall) return;
    const before = focusBeforeInstall;
    focusBeforeInstall = null;
    if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus();
    else untrack(focusActiveView);
  });

  // Spec item 7. Read keeps its editor behind the preview, so the picker works there too.
  const spellLang = $derived(
    active && settings.spelling.enabled
      ? resolveSpellLang(settings.spelling.language, docLangOf(textSource(active)), navigator.language)
      : null,
  );

  function setSpellLang(lang: SpellLang | null) {
    const view = activeEditor();
    if (!view || installing) return;
    if (!setDocumentLang(view, lang)) showNotice(t('spell.langNotChanged'));
  }
  let mountedWorkspace: Workspace | undefined;
  let restarting = $state(false);
  function restartForUpdate() {
    restarting = true;
    void restartToUpdate(mountedWorkspace).finally(() => (restarting = false));
  }
  function dismissUpdateBar() {
    dismissUpdate().catch((err) => console.error('Could not hide the update bar:', err));
  }

  // Open Recent's first entries for the empty window; the stored list first, then the checked one.
  let recent = $state<string[]>([]);
  let recentRequest = 0;
  function loadRecent() {
    const request = ++recentRequest;
    const limit = Math.min(settings.recentLimit, RECENT_SHOWN);
    const show = (paths: string[]) => {
      if (request === recentRequest) recent = paths;
    };
    void knownRecent(limit)
      .then(show)
      .then(() => getRecent(limit))
      .then(show)
      .catch((err) => console.error('Could not read the Open Recent list:', err));
  }
  $effect(() => {
    if (docs.size === 0) loadRecent();
  });
  // The menu bar is native, so it is rebuilt to follow the language; menu.ts skips a build
  // before settings load and for the language it already shows (Ruling 30). CodeMirror's
  // phrases are editor state, so open editors are given the new ones too.
  $effect(() => {
    void uiLanguage.tag;
    untrack(relabelAppMenu);
    untrack(relabelEditors);
    untrack(() => mountedWorkspace?.refreshTabs());
  });

  onMount(() => {
    const workspace = new Workspace(host);
    setWorkspace(workspace);
    setActiveDocSource(workspace);
    const stopReveal = listenForReveal(workspace);
    const stopDragOut = listenForDragOut(workspace);
    // Before any doc arrives: watching a file that changed since it was read reports it at once.
    setReloadNoticeShower((text) => showNotice(text));
    setWatchFailureReporter(reportLiveReloadOff);
    // Before any doc arrives, so each one's lint config is looked up (Ruling 284).
    const stopConfigs = followDocConfigs();
    const fileEvents = listenForFileEvents(label);
    const stopFolderEvents = listenForFolderChanges(label, (text) => showNotice(text));
    // A path change fires no layout event, so the session is saved here (spec item 12).
    const stopDocMoves = onDocMoved((doc) => {
      for (const panelId of workspace.panelIdsInOrder()) {
        if (docIdOfPanel(panelId) === doc.id) workspace.refreshTab(panelId);
      }
      scheduleWindowSave(label);
    });
    const stopPathsMoved = listenForPathsMoved(label);
    // Last: it tells the window that opened this one that it can hand a doc over.
    const stopAdoption = listenForAdoption(fileEvents.ready);
    const stopDrops = listenForDrops();
    setOpenNoticeShower(({ text, details }) => showNotice(text, details));
    setSpellNoticeShower((text) => showNotice(text));
    setLintNoticeShower((text) => showNotice(text));
    setFileActionNoticeShower((text) => showNotice(text));
    // onActiveChange makes no first call, so read the current value too (Ruling 111).
    activePanelId = workspace.activePanelId();
    const stopActive = workspace.onActiveChange((id) => {
      activePanelId = id;
      syncTabMenu();
      // A go-to from Read belongs to the tab it was chosen in (Ruling 26).
      clearPendingGoTos();
    });
    const stopUpdates = followWorkspace(workspace);
    // View > Split Right and Split Down grey out only with no tab; a lone tab splits too (spec item 11).
    const syncSplit = () => {
      canSplit = workspace.activePanelId() !== null;
      setSplitEnabled(canSplit).catch((err) => console.error('Could not update View > Split:', err));
    };
    syncTabMenu = () => {
      const panelId = workspace.activePanelId();
      const doc = panelId === null ? undefined : docs.get(docIdOfPanel(panelId));
      const hasRight = panelId !== null && workspace.panelIdsToSide(panelId, 'right').length > 0;
      setTabMenuState(activeTabState(doc, hasRight, activeTooLarge)).catch((err) =>
        console.error('Could not update the Window menu tab items:', err),
      );
    };
    syncSplit();
    syncTabMenu();
    const stopLayout = workspace.onLayoutChange(() => {
      syncSplit();
      syncTabMenu();
      scheduleWindowSave(label);
    });
    const stopQuit = listenForQuitRequests();
    const stopUpdateState = followUpdates((state) => (update = state));
    mountedWorkspace = workspace;
    const stopRestartRequests = listenForRestartRequests(label, restartForUpdate);
    const stopForgets = listenForForgets(label);
    const stopRecent = onRecentChanged(() => {
      if (docs.size === 0) loadRecent();
    });
    // In the background, here and on focus, so a gone folder leaves the menu even with a folder open (Ruling 74).
    void refreshRecentFolders();
    setMenuBlocked(() => pendingTrashPrompt.current !== null);
    handlers = makeMenuHandlers({
      workspace,
      currentWindow: getCurrentWindow,
      sidebar,
      revealSidebar,
      setSidebarChecked,
      setToolbarChecked,
      focusActiveView,
    });
    const menuHandlers = handlers;
    const stopTabKeys = listenTabSwitchKeys(menuHandlers, currentPlatform());
    const stopMenuKeys = listenMenuKeys(menuShortcuts(menuHandlers, currentPlatform()), currentPlatform());
    // Off macOS only: there WebKit's print is Lintel's own path, and a fill would swap out its diagrams.
    const stopBrowserPrint = currentPlatform() === 'macos' ? () => {} : listenBrowserPrint(() => active, printablePreview);
    // Before keepUnhandledEscape, which marks every Escape handled and would hide it from this.
    // An Escape that closes the lint list, or that another control took, keeps the notice (Ruling 55).
    const onEscape = (e: KeyboardEvent) => {
      if (!isUnhandledEscape(e)) return;
      if (lintListOpen) closeLintList();
      else clearNotice();
    };
    window.addEventListener('keydown', onEscape);
    const stopEscape = keepUnhandledEscape(currentPlatform());
    // In the editor the list goes first, so the selection stays (spec item 12); so does focus.
    const stopEditorEscape = setEditorEscape(() => {
      if (!lintListOpen) return false;
      closeLintList();
      return true;
    });
    const showError = (err: unknown) => message(rejectionText(err), { title: 'Lintel', kind: 'error' });
    let disposed = false;
    let stopMenu = () => {};
    let stopTheme = () => {};
    let stopEditorFont = () => {};
    let stopLint = () => {};
    const stopLanguage = followUiLanguage();
    // Settings decide whether Open Recent shows; a failed load keeps the defaults. Until they
    // load, the theme is the one main.ts restored, so a forced theme never flashes (Ruling 150).
    loadSettings()
      .catch(showError)
      .then(() => {
        if (disposed) return;
        applyUiLanguage(settings);
        stopTheme = followTheme(() => settings);
        stopEditorFont = followEditorFont();
        stopLint = followLintSettings();
        stopMenu = syncAppMenu(menuHandlers, showError);
        // After the settings, which the restored docs' previews read.
        void restoreSession();
      });
    // After this window's restore, so a file it restores is not opened twice; before main
    // reopens the other windows, so main takes the files given at launch.
    let takingFiles = false;
    function takeOpenedFiles() {
      if (disposed || takingFiles) return;
      takingFiles = true;
      listenForOpenFiles();
    }
    const openFilesDeadline = setTimeout(takeOpenedFiles, OPEN_FILES_DEADLINE_MS);
    async function restoreSession() {
      try {
        await fileEvents.ready;
        const { missing, missingFolder } = await restoreWindow(label);
        if (disposed) return;
        takeOpenedFiles();
        // One notice, files first, so neither replaces the other (Ruling 63).
        const gone = [
          ...(missing.length > 0 ? [missingNotice(missing.length)] : []),
          ...(missingFolder === undefined ? [] : [missingFolderNotice(missingFolder)]),
        ];
        if (gone.length > 0) showNotice(gone.join('. '));
        // The tick follows the focused window; this one may have taken focus before its
        // restore set the sidebar (Ruling 235).
        if (await getCurrentWindow().isFocused()) await setSidebarChecked(sidebar.visible);
        if (label === 'main') await restoreAllWindows();
      } catch (err) {
        console.error('Could not restore the last session:', err);
      } finally {
        takeOpenedFiles();
      }
    }
    const unlistenClose = getCurrentWindow().onCloseRequested((event) => {
      // No window closes until the relaunch; a failed install unlocks (Ruling 353).
      if (installing) {
        event.preventDefault();
        return;
      }
      return handleCloseRequested(event, workspace);
    });
    // The menu bar is shared: the focused window builds it, and its tick shows that
    // window's sidebar (Rulings 110, 188).
    const unlistenFocus = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return;
      takeAppMenu();
      void refreshRecentFolders();
      // An unwatched folder (a network one, or a failed watch) catches up here (spec item 9).
      if (folderTree.current?.watchFallback) void relistAll();
      // A config file made nearer to a doc while this window was in the background.
      refreshConfigsOnFocus();
      setSidebarChecked(sidebar.visible).catch((err) =>
        console.error('Could not tick View > Show Sidebar:', err),
      );
      syncSplit();
      syncTabMenu();
      setCloseFolderEnabled(sidebar.folder !== null).catch((err) =>
        console.error('Could not update File > Close Folder:', err),
      );
    });
    return () => {
      disposed = true;
      stopTabKeys();
      stopMenuKeys();
      stopEscape();
      stopEditorEscape();
      stopBrowserPrint();
      window.removeEventListener('keydown', onEscape);
      stopMenu();
      stopTheme();
      stopEditorFont();
      stopLint();
      stopLanguage();
      stopConfigs();
      stopActive();
      stopUpdates();
      fileEvents.stop();
      stopFolderEvents();
      stopDocMoves();
      stopPathsMoved();
      stopLayout();
      stopQuit();
      stopUpdateState();
      stopRestartRequests();
      stopForgets();
      stopRecent();
      stopReveal();
      stopDragOut();
      stopAdoption();
      stopDrops();
      clearTimeout(openFilesDeadline);
      clearNotice();
      unlistenClose.then((stop) => stop());
      unlistenFocus.then((stop) => stop());
      setActiveDocSource(null);
      workspace.dispose();
    };
  });
</script>

<!-- Inert while an update installs or a prompt is open, so Tab cannot reach anything under it. -->
<div class="app" inert={installing || pendingTrashPrompt.current !== null}>
  {#if settings.showToolbar && handlers}
    <WindowToolbar {handlers} {canSplit} sidebarVisible={sidebar.visible} />
  {/if}
  {#if updateBar && update?.version}
    <UpdateBanner
      version={update.version}
      {restarting}
      onRestart={restartForUpdate}
      onLater={dismissUpdateBar}
    />
  {/if}
  <div class="work">
    <!-- One sidebar left of every group, full height, also with no tabs (sidebar spec item 1). -->
    <WindowSidebar panelId={activePanelId} />
    <!-- The empty state covers only this box, never the sidebar. -->
    <div class="main-area">
      <main class="dock" bind:this={host}></main>
      {#if docs.size === 0 && handlers}
        <EmptyState
          {recent}
          onOpen={handlers.open}
          onNew={handlers.newDoc}
          onOpenRecent={handlers.openRecent}
        />
      {/if}
    </div>
    {#if lintListOpen && issues}
      <LintList
        {issues}
        locked={installing}
        onFix={fixIssue}
        onFixAll={fixAllActive}
        onGoTo={goToIssue}
        onClose={(from) => closeLintList(from === 'outside' ? 'view' : 'opener')}
      />
    {/if}
  </div>
  {#if active}
    <StatusBar
      line={cursor?.line ?? 1}
      col={cursor?.col ?? 1}
      {words}
      saveState={saveStateOf(active)}
      lintCount={issues?.length ?? null}
      lintFixable={issues?.some((i) => i.fixable) ?? false}
      onFixAll={fixAllActive}
      onLintList={toggleLintList}
      {lintListOpen}
      {lintConfigStatus}
      {notice}
      {noticeDetails}
      update={updateReady ? 'ready' : 'none'}
      onUpdate={restartForUpdate}
      reading={active.mode === 'read'}
      {spellLang}
      onSpellLang={setSpellLang}
      locked={installing}
    />
  {:else if notice || updateReady}
    <!-- With nothing restored there is no status bar, but the notice still shows (Ruling 235). -->
    <footer class="notice-bar" tabindex="-1" aria-label={t('a11y.statusBar')}>
      {#if notice}
        <NoticeDetails text={notice} details={noticeDetails} id={NOTICE_DETAILS_ID} class="notice-text" />
      {/if}
      {#if updateReady}
        <button type="button" class="update" onclick={restartForUpdate}>{t('status.updateReady')}</button>
      {/if}
    </footer>
  {/if}
</div>
{#if installing}
  <div class="installing">{t('a11y.installingUpdate')}</div>
{/if}
{#if pendingTrashPrompt.current}
  {@const prompt = pendingTrashPrompt.current}
  <!-- Outside .app, which is inert while it shows (Ruling 133). A new prompt starts on Cancel again. -->
  {#key prompt.resolve}
    <ConfirmDialog title={prompt.title} message={prompt.message} confirm={prompt.confirm} cancel={t('dialog.cancel')} onAnswer={prompt.resolve} />
  {/key}
{/if}
<!-- Outside .app, so an install's inert never silences it. -->
<Announcer />

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
  }

  .work {
    position: relative;
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .main-area {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
  }

  /* dockview follows its own size, so the sidebar's width needs no relayout call. */
  .dock {
    flex: 1;
    min-width: 0;
    height: 100%;
  }

  .notice-bar {
    display: flex;
    flex: 0 0 28px;
    align-items: center;
    justify-content: flex-end;
    box-sizing: border-box;
    padding: 0 12px;
    background: var(--chrome);
    border-top: 1px solid var(--border);
    color: var(--muted-strong);
    font-size: 12px;
    gap: 12px;
  }

  /* As the status bar's, for F6 (Ruling 102). */
  .notice-bar:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  /* Blocks the mouse; close requests are refused. The editor lock (setup.ts) swallows keys
     (except moving and copying), typed input, paste, cut and drop, and its change filter
     drops other changes. History changes skip that filter, so history is blocked at its keys. */
  .installing {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--chrome) 85%, transparent);
    color: var(--text);
    font-size: 15px;
    font-weight: 600;
  }

  /* As in the status bar: the notice gives way, the link never shrinks or clips. Global, as
     NoticeDetails renders it. */
  .notice-bar :global {
    .notice-text {
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    button.notice-text {
      min-width: 24px;
    }
  }

  /* 24 px tall, as the status bar's update button (spec item 10). */
  .update {
    flex: none;
    min-height: 24px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .update:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 2px;
  }

  /* Dockview's theme classes force a color-scheme; take the resolved theme instead. */
  :global(:is(.dockview-theme-light, .dockview-theme-dark).lintel-dock) {
    color-scheme: inherit;
    --dv-group-view-background-color: var(--editor-bg);
    --dv-tabs-and-actions-container-background-color: var(--tab-strip);
    --dv-tabs-and-actions-container-height: 40px;
    --dv-tabs-and-actions-container-font-size: 13px;
    --dv-activegroup-visiblepanel-tab-background-color: var(--editor-bg);
    --dv-inactivegroup-visiblepanel-tab-background-color: var(--editor-bg);
    --dv-activegroup-hiddenpanel-tab-background-color: var(--tab-strip);
    --dv-inactivegroup-hiddenpanel-tab-background-color: var(--tab-strip);
    --dv-activegroup-visiblepanel-tab-color: var(--text);
    --dv-inactivegroup-visiblepanel-tab-color: var(--text);
    --dv-activegroup-hiddenpanel-tab-color: var(--muted-strong);
    --dv-inactivegroup-hiddenpanel-tab-color: var(--muted-strong);
    --dv-tab-divider-color: transparent;
    --dv-separator-border: var(--border);
    /* The divider shows the accent while hovered or dragged; drop targets are tinted with it. */
    --dv-active-sash-color: var(--accent);
    --dv-drag-over-background-color: color-mix(in srgb, var(--accent) 16%, transparent);
    --dv-drag-over-border: 1px solid var(--accent);
    --dv-drag-over-border-color: var(--accent);
  }

  :global(.lintel-dock .dv-tabs-and-actions-container) {
    border-bottom: 1px solid var(--border);
  }

  :global(.lintel-dock .dv-tabs-container) {
    color-scheme: var(--scheme);
    align-items: flex-end;
    gap: 2px;
    padding-left: 8px;
  }

  :global(.lintel-dock .dv-tab) {
    height: 32px;
    padding: 0 10px 0 12px;
    border-radius: 6px 6px 0 0;
  }

  :global(.lintel-dock .dv-tab.dv-active-tab) {
    font-weight: 600;
  }

  :global(.lintel-dock .dv-groupview.dv-active-group .dv-tab.dv-active-tab) {
    box-shadow: inset 0 1.5px 0 var(--accent);
  }

  :global(.lintel-dock .dv-tab:focus-visible::after) {
    border-radius: 6px 6px 0 0;
    outline: 2px solid var(--accent) !important;
    outline-offset: -2px;
  }
</style>
