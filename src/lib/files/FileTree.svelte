<script lang="ts">
  import { tick } from 'svelte';
  import { t } from '../i18n/index.svelte';
  import { uiErrorText } from '../i18n/uiError';
  import { folderName, listChildren, visibleRows, type FolderTree, type TreeNode, type TreeRow } from './tree.svelte';

  let { tree }: { tree: FolderTree } = $props();

  const uid = $props.id();
  // Frame 1: 6 px from the edge, then 18 px a level.
  const indent = (level: number) => `${6 + (level - 1) * 18}px`;

  interface Shown {
    row: TreeRow;
    id: string;
  }

  // One source for every row's place: the DOM nests visibleRows by parent.
  const shown = $derived.by(() => {
    const byParent = new Map<TreeNode | null, Shown[]>();
    visibleRows(tree).forEach((row, i) => {
      const list = byParent.get(row.parent) ?? [];
      list.push({ row, id: `${uid}-${i}` });
      byParent.set(row.parent, list);
    });
    return byParent;
  });

  const key = (row: TreeRow) => (row.kind === 'entry' ? row.node.entry.path : `${row.kind}:${row.parent?.entry.path ?? ''}`);

  // Focus moves to the folder's row only when it was on the error, so a click elsewhere keeps it (Ruling 42).
  async function retry(folder: TreeNode, errorRow: HTMLElement) {
    const hadFocus = errorRow.contains(document.activeElement);
    await listChildren(folder);
    await tick();
    if (!hadFocus) return;
    for (const list of shown.values()) {
      const found = list.find(({ row }) => row.kind === 'entry' && row.node === folder);
      if (found) document.getElementById(found.id)?.focus();
    }
  }

  function onErrorKey(event: KeyboardEvent, folder: TreeNode) {
    if (event.key !== 'Enter' || event.target !== event.currentTarget) return;
    event.preventDefault();
    void retry(folder, event.currentTarget as HTMLElement);
  }
</script>

{#snippet branch(list: Shown[])}
  {#each list as { row, id }, i (key(row))}
    {#if row.kind === 'entry'}
      {@const folder = row.node.entry.kind === 'folder'}
      <!-- The tree is one tab stop: its first row, until M2.3 adds the keys that move it. -->
      <li
        role="treeitem"
        {id}
        tabindex={row.level === 1 && i === 0 ? 0 : -1}
        aria-labelledby="{id}-name"
        aria-level={row.level}
        aria-setsize={row.setSize}
        aria-posinset={row.posInSet}
        aria-expanded={folder ? row.node.expanded : undefined}
        aria-selected={false}
      >
        <div class="row" style:padding-inline-start={indent(row.level)}>
          <span class="twisty" aria-hidden="true">
            {#if folder}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"></path></svg>
            {/if}
          </span>
          {#if folder}
            <svg class="icon" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
          {/if}
          <span class="name" id="{id}-name">{row.node.entry.name}</span>
        </div>
        {#if shown.has(row.node)}
          <ul role="group">
            {@render branch(shown.get(row.node)!)}
          </ul>
        {/if}
      </li>
    {:else if row.kind === 'error'}
      {@const folder = row.parent}
      <!-- Try Again is for the mouse; Enter on the row does the same, so the tree stays one tab stop. -->
      <li
        role="treeitem"
        {id}
        class="error"
        tabindex="-1"
        aria-labelledby="{id}-name"
        aria-describedby="{id}-hint"
        aria-level={row.level}
        aria-setsize={row.setSize}
        aria-posinset={row.posInSet}
        aria-selected={false}
        onkeydown={(event) => onErrorKey(event, folder)}
      >
        <div class="row" style:padding-inline-start={indent(row.level)}>
          <p id="{id}-name">{uiErrorText(row.error)}</p>
          <span class="hint" id="{id}-hint">{t('files.tryAgainHint')}</span>
          <button type="button" tabindex="-1" onclick={(event) => retry(folder, event.currentTarget.closest('li')!)}>{t('files.tryAgain')}</button>
        </div>
      </li>
    {:else}
      <li
        role="treeitem"
        {id}
        class="more"
        tabindex="-1"
        aria-disabled="true"
        aria-level={row.level}
        aria-setsize={row.setSize}
        aria-posinset={row.posInSet}
        aria-selected={false}
      >
        <div class="row" style:padding-inline-start={indent(row.level)}>{t('files.moreNotShown')}</div>
      </li>
    {/if}
  {/each}
{/snippet}

<ul class="tree" role="tree" aria-label={t('files.tree', { name: folderName(tree.root) })}>
  {@render branch(shown.get(null) ?? [])}
</ul>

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

  [role='treeitem'] {
    outline: none;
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

  [role='treeitem']:focus-visible > .row {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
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
    color: var(--sidebar-label);
    font-size: 12.5px;
  }

  .more > .row {
    color: inherit;
  }

  .more > .row:hover,
  .error > .row:hover {
    background: none;
  }

  .error {
    color: var(--sidebar-error);
    font-size: 12.5px;
  }

  .error > .row {
    flex-wrap: wrap;
    gap: 6px;
    padding-block: 4px 8px;
    color: inherit;
    white-space: normal;
  }

  .error p {
    flex: 1 0 100%;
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

  /* Read out as the error row's description, never shown. */
  .hint {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  @media (prefers-reduced-motion: reduce) {
    .twisty svg {
      transition: none;
    }
  }
</style>
