<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from '../i18n/index.svelte';
  import { sidebar } from '../layout/sidebar.svelte';
  import FileTree from './FileTree.svelte';
  import { collapseAll, folderName, folderTree, setTreeRoot } from './tree.svelte';

  // Every mode's panel is given the active panel; Files does not use it.
  let {}: { panelId: string | null } = $props();

  // The tree outlives the panel, so switching modes does not list the folder again.
  $effect(() => {
    const folder = sidebar.folder;
    if (untrack(() => folderTree.current?.root ?? null) !== folder) setTreeRoot(folder);
  });

  const tree = $derived(folderTree.current?.root === sidebar.folder ? folderTree.current : null);
</script>

{#if sidebar.folder === null}
  <p class="note">{t('files.noFolder')}</p>
{:else}
  <div class="head">
    <span class="name" title={sidebar.folder}>{folderName(sidebar.folder)}</span>
    {#if !tree?.rootGone}
      <button type="button" aria-label={t('files.collapseAll')} title={t('files.collapseAll')} onclick={collapseAll}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"></rect><path d="M8 12h8"></path></svg>
      </button>
    {/if}
  </div>
  {#if tree?.rootGone}
    <p class="note">{t('files.rootGone')}</p>
  {:else if tree?.top?.length === 0}
    <p class="note">{t('files.noMarkdown')}</p>
  {:else if tree}
    <FileTree {tree} />
  {/if}
{/if}

<style>
  .note {
    margin: 0;
    padding: 10px 14px;
    color: var(--sidebar-label);
    font-size: 12.5px;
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

  .head button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
</style>
