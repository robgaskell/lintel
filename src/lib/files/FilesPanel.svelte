<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { message } from '@tauri-apps/plugin-dialog';
  import { docs } from '../docs/store.svelte';
  import { docIdOfPanel } from '../editor/views';
  import { t, uiLanguage } from '../i18n/index.svelte';
  import { uiErrorText } from '../i18n/uiError';
  import { sidebar } from '../layout/sidebar.svelte';
  import { homeFolder } from '../os/home';
  import { currentPlatform } from '../os/platform';
  import { getRecentFolders, onRecentChanged } from '../os/recent';
  import { settings } from '../settings/settings.svelte';
  import FileTree from './FileTree.svelte';
  import { focusFilesStop, startNew } from './fileActions';
  import { openTreeMenu } from './treeMenu';
  import { chooseFolder, closeFolder, fileFolder, openFolder, openRecentFolder } from './folder';
  import { shortHome } from './paths';
  import { collapseAll, folderName, folderTree, listChildren, newField, setTreeRoot, sortTree, treeWritable } from './tree.svelte';

  // The active panel, whose file's folder Files offers to open.
  let { panelId }: { panelId: string | null } = $props();

  // The tree outlives the panel, so switching modes does not list the folder again.
  $effect(() => {
    const folder = sidebar.folder;
    if (untrack(() => folderTree.current?.root ?? null) !== folder) setTreeRoot(folder);
  });

  $effect(() => {
    const tag = uiLanguage.tag;
    untrack(() => sortTree(tag));
  });

  function showError(err: unknown) {
    return message(uiErrorText(err), { title: 'Lintel', kind: 'error' });
  }

  function pickFolder() {
    chooseFolder().catch(showError);
  }

  const activePath = $derived(panelId === null ? null : (docs.get(docIdOfPanel(panelId))?.path ?? null));
  const activeFolder = $derived(activePath === null ? null : fileFolder(activePath));

  function openActiveFolder() {
    if (activeFolder !== null) openFolder(activeFolder).catch(showError);
  }

  // As many as File > Open Recent shows (spec item 13).
  const RECENT_SHOWN = 5;
  const uid = $props.id();
  const platform = currentPlatform();
  let recent = $state<string[]>([]);
  let home = $state('');
  let recentRequest = 0;
  const shownRecent = $derived(recent.slice(0, Math.min(settings.recentLimit, RECENT_SHOWN)));

  // Checks the folders and drops gone ones; App does too, in the background (Rulings 67, 74).
  function loadRecent() {
    if (sidebar.folder !== null) return;
    const request = ++recentRequest;
    getRecentFolders(Math.min(settings.recentLimit, RECENT_SHOWN))
      .then((paths) => {
        if (request === recentRequest) recent = paths;
      })
      .catch((err) => console.error('Could not read the recent folders:', err));
  }

  // Read on mount, on Close Folder and on a new limit; App asks again on window focus (Rulings 72, 74).
  $effect(() => {
    const noFolder = sidebar.folder === null;
    const limit = settings.recentLimit;
    if (noFolder && limit > 0) untrack(loadRecent);
  });
  $effect(() => onRecentChanged(loadRecent));

  onMount(() => void homeFolder().then((path) => (home = path)));

  function openRecent(path: string) {
    openRecentFolder(path).catch(showError);
  }

  const tree = $derived(folderTree.current?.root === sidebar.folder ? folderTree.current : null);
  // Nothing can be made in a folder that is gone or cannot be read (Ruling 93).
  const cannotMake = $derived(!treeWritable(tree));
  // New File works in a folder with no Markdown: the tree is drawn to hold the field (Ruling 93).
  const fieldAtRoot = $derived(newField.current !== null && newField.current.parent === null);
  let panel = $state<HTMLElement>();

  // Closing the folder removes what had focus, so focus moves on to Open Folder… (Ruling 64).
  // Pre: the old tree is still drawn, so focus inside it can be seen.
  $effect.pre(() => {
    if (sidebar.folder !== null) return;
    const hadFocus = untrack(() => panel?.contains(document.activeElement) ?? false);
    if (hadFocus) void tick().then(() => panel?.querySelector<HTMLElement>('[data-sidebar-stop]')?.focus());
  });

  // A folder from outside replaces what had focus; focus stays in the panel, on the new
  // content once it is listed (Ruling 82). Focus elsewhere is left alone (Ruling 79).
  let refocus = false;
  $effect.pre(() => {
    refocus = sidebar.folder !== null && untrack(() => panel?.contains(document.activeElement) ?? false);
  });
  $effect(() => {
    if (!tree || (tree.top === null && !tree.rootError && !tree.rootGone) || !refocus) return;
    refocus = false;
    void tick().then(() => {
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (!lost && !panel?.contains(document.activeElement)) return;
      // Only a gone folder shows these buttons, and then there is no tree.
      const openFolder = panel?.querySelector<HTMLElement>('.actions .primary');
      if (openFolder) openFolder.focus();
      else focusFilesStop();
    });
  });

  // The header and the space below the rows; the tree has already taken a right-click on a row.
  function onContextMenu(event: MouseEvent) {
    if (event.defaultPrevented || sidebar.folder === null || (event.target as Element).closest('input')) return;
    openTreeMenu(event, { kind: 'header' });
  }

  // Focus leaves the vanished button for the tree, else the header (Ruling 42).
  async function retryRoot(event: MouseEvent) {
    const hadFocus = event.currentTarget === document.activeElement;
    await listChildren(null);
    await tick();
    if (hadFocus) focusFilesStop();
  }
</script>

<!-- The keyboard reaches this menu through Shift+F10 or the Menu key on a header button or a row. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="files" bind:this={panel} oncontextmenu={onContextMenu}>
  {#if sidebar.folder === null}
    <div class="empty">
      <p class="note">{t('files.noFolder')}</p>
      <!-- data-sidebar-stop: sidebarStop's F6 stop in Files with no folder (spec item 17). -->
      <div class="actions">
        <button type="button" class="primary" data-sidebar-stop onclick={pickFolder}>{t('files.openFolder')}</button>
        {#if activeFolder !== null}
          <button type="button" title={activeFolder} onclick={openActiveFolder}>{t('files.openFileFolder')}</button>
        {/if}
      </div>
      {#if shownRecent.length > 0}
        <h2 class="recent-head" id="{uid}-recent">{t('files.recentFolders')}</h2>
        <ul class="recent" aria-labelledby="{uid}-recent">
          {#each shownRecent as path (path)}
            <li>
              <button type="button" title={path} onclick={() => openRecent(path)}>
                <span class="recent-name">{folderName(path)}</span>
                <span class="recent-path">{shortHome(path, home, platform)}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {:else}
    <div class="head">
      <span class="name" title={sidebar.folder}>{folderName(sidebar.folder)}</span>
      <button type="button" aria-label={t('files.newFile')} title={t('files.newFile')} disabled={cannotMake} onclick={(event) => startNew('file', null, event.currentTarget)}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path><path d="M14 3v6h6"></path><path d="M12 12v6M9 15h6"></path></svg>
      </button>
      <button type="button" aria-label={t('files.newFolder')} title={t('files.newFolder')} disabled={cannotMake} onclick={(event) => startNew('folder', null, event.currentTarget)}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><path d="M12 11v6M9 14h6"></path></svg>
      </button>
      <button type="button" class="collapse" aria-label={t('files.collapseAll')} title={t('files.collapseAll')} onclick={collapseAll}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"></rect><path d="M8 12h8"></path></svg>
      </button>
    </div>
    {#if tree?.rootGone}
      <p class="note">{t('files.rootGone')}</p>
      <div class="actions">
        <button type="button" class="primary" onclick={pickFolder}>{t('files.openFolder')}</button>
        <button type="button" onclick={closeFolder}>{t('files.closeFolder')}</button>
      </div>
    {:else if tree?.rootError}
      <!-- In place of the tree; with no tree, Try Again is a plain button (Ruling 39). -->
      <div class="error">
        <p>{uiErrorText(tree.rootError)}</p>
        <button type="button" onclick={retryRoot}>{t('files.tryAgain')}</button>
      </div>
    {:else if tree}
      {#if tree.top?.length || fieldAtRoot}
        <FileTree {tree} />
      {/if}
      {#if tree.top?.length === 0}
        <p class="note">{t('files.noMarkdown')}</p>
      {/if}
    {/if}
  {/if}
</div>

<style>
  /* With a folder the tree scrolls itself; with none, a short window scrolls the panel. */
  .files {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
  }

  .note {
    margin: 0;
    padding: 10px 14px;
    color: var(--sidebar-label);
    font-size: 12.5px;
  }

  /* Frame 3's button; the gone folder's two reuse it (F2 exception). */
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 14px 10px;
  }

  .actions button {
    min-width: 24px;
    min-height: 24px;
    padding: 4px 12px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--inset);
    color: var(--text);
    font: inherit;
    font-size: 13px;
  }

  .actions button:not(.primary):hover {
    background: var(--sidebar-row-hover);
  }

  .actions .primary {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--bg);
    font-weight: 600;
  }

  .actions button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* With no folder, the line and its buttons sit in the middle of the panel. */
  .empty {
    margin: auto 0;
  }

  .empty .note {
    text-align: center;
  }

  .empty .actions {
    flex-direction: column;
    align-items: center;
  }

  /* Frame 3's list: each folder's name over its path. */
  .recent-head {
    margin: 0;
    padding: 8px 8px 4px 14px;
    color: var(--sidebar-label);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .recent {
    margin: 0;
    padding: 0 8px 8px;
    list-style: none;
  }

  .recent button {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 100%;
    min-width: 24px;
    min-height: 24px;
    padding: 4px 6px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    text-align: start;
  }

  .recent button:hover {
    background: var(--sidebar-row-hover);
  }

  .recent button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .recent-name,
  .recent-path {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .recent-path {
    color: var(--sidebar-label);
    font: 11.5px ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  }

  .head {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    padding: 6px 8px 2px 14px;
  }

  /* A folder name, so it keeps its case (Ruling 16). */
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--sidebar-label);
    font-size: 12px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .head button {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--toolbar-icon);
  }

  .head button:hover {
    background: var(--sidebar-row-hover);
  }

  .head button:disabled {
    background: none;
    opacity: 0.4;
  }

  .head button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .error {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 4px 14px 8px;
    color: var(--sidebar-error);
    font-size: 12.5px;
  }

  .error p {
    margin: 0;
  }

  .error button {
    min-width: 24px;
    min-height: 24px;
    padding: 0 10px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--inset);
    color: var(--text);
    font: inherit;
  }

  .error button:hover {
    background: var(--sidebar-row-hover);
  }

  .error button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
</style>
