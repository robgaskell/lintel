<script lang="ts">
  import { t } from '../i18n/index.svelte';
  import { uiErrorText, type UiError } from '../i18n/uiError';
  import { folderName, listChildren, type FolderTree, type TreeNode } from './tree.svelte';

  let { tree }: { tree: FolderTree } = $props();

  const INDENT_PX = 16;
  const indent = (level: number) => `${(level - 1) * INDENT_PX}px`;
</script>

{#snippet failed(error: UiError, retry: () => void, inset: string)}
  <div class="error" style:padding-inline-start={inset}>
    <p>{uiErrorText(error)}</p>
    <button type="button" onclick={retry}>{t('files.tryAgain')}</button>
  </div>
{/snippet}

{#snippet more(level: number)}
  <!-- Not a treeitem: the keys never land on it (spec item 7). -->
  <li class="more" role="none" style:padding-inline-start={indent(level)}>{t('files.moreNotShown')}</li>
{/snippet}

{#snippet branch(nodes: TreeNode[], level: number, truncated: boolean)}
  {#each nodes as node, i (node.entry.path)}
    {@const folder = node.entry.kind === 'folder'}
    <li
      role="treeitem"
      aria-level={level}
      aria-setsize={nodes.length}
      aria-posinset={i + 1}
      aria-expanded={folder ? node.expanded : undefined}
      aria-selected={false}
    >
      <div class="row" style:padding-inline-start={indent(level)}>
        <span class="twisty" aria-hidden="true">
          {#if folder}
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"></path></svg>
          {/if}
        </span>
        {#if folder}
          <svg class="icon" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
        {/if}
        <span class="name">{node.entry.name}</span>
      </div>
      {#if folder && node.expanded}
        {#if node.error}
          {@render failed(node.error, () => void listChildren(node), indent(level + 1))}
        {:else if node.children}
          <ul role="group">
            {@render branch(node.children, level + 1, node.truncated)}
          </ul>
        {/if}
      {/if}
    </li>
  {/each}
  {#if truncated}
    {@render more(level)}
  {/if}
{/snippet}

{#if tree.rootError}
  <!-- In place of the tree, lined up with the header (Ruling 39). -->
  {@render failed(tree.rootError, () => void listChildren(null), '14px')}
{:else if tree.top}
  <ul class="tree" role="tree" aria-label={t('files.tree', { name: folderName(tree.root) })}>
    {@render branch(tree.top, 1, tree.truncated)}
  </ul>
{/if}

<style>
  .tree {
    flex: 1 1 auto;
    min-height: 0;
    margin: 0;
    padding: 2px 6px 14px;
    overflow-y: auto;
    list-style: none;
    font-size: 13px;
  }

  [role='group'] {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 26px;
    padding-inline-end: 6px;
    border-radius: 5px;
    color: var(--text);
    white-space: nowrap;
  }

  .row:hover {
    background: var(--sidebar-row-hover);
  }

  /* Global: every row has aria-selected="false" until M2.3 selects the active tab's file. */
  [role='treeitem']:global([aria-selected='true']) > .row {
    background: var(--sidebar-active);
  }

  /* The glyph is 12 px; the box around it is the 24 px target (Ruling 40). */
  .twisty {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    color: var(--sidebar-label);
  }

  .twisty svg {
    transition: transform 0.1s;
  }

  [aria-expanded='true'] > .row .twisty svg {
    transform: rotate(90deg);
  }

  .icon {
    flex: none;
    color: var(--sidebar-label);
  }

  /* File and folder names keep their case (Ruling 16). */
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .more {
    padding-block: 5px;
    color: var(--sidebar-label);
    font-size: 12.5px;
  }

  .error {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding-block: 4px 8px;
    padding-inline-end: 8px;
    color: var(--sidebar-error);
    font-size: 12.5px;
  }

  .error p {
    margin: 0;
    white-space: normal;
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

  @media (prefers-reduced-motion: reduce) {
    .twisty svg {
      transition: none;
    }
  }
</style>
