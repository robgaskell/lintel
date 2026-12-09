<script lang="ts">
  import { tick } from 'svelte';
  import { docs, isDirty } from '../docs/store.svelte';
  import { t } from '../i18n/index.svelte';
  import { uiErrorText } from '../i18n/uiError';
  import { isAltGr } from '../os/menuKeys';
  import { openPaths } from '../os/open';
  import { RowFlags } from './rowFlags.svelte';
  import {
    folderName,
    listChildren,
    reveals,
    selectedPath,
    toggleFolder,
    visibleRows,
    type FolderTree,
    type TreeNode,
    type TreeRow,
  } from './tree.svelte';

  let { tree }: { tree: FolderTree } = $props();

  const TYPE_AHEAD_MS = 500;

  const uid = $props.id();
  // Frame 1: 6 px from the edge, then 18 px a level.
  const indent = (level: number) => `${6 + (level - 1) * 18}px`;

  interface Shown {
    row: TreeRow;
    id: string;
  }

  const rows = $derived(visibleRows(tree));

  // One source for every row's place: the DOM nests visibleRows by parent.
  const shown = $derived.by(() => {
    const byParent = new Map<TreeNode | null, Shown[]>();
    rows.forEach((row, i) => {
      const list = byParent.get(row.parent) ?? [];
      list.push({ row, id: `${uid}-${i}` });
      byParent.set(row.parent, list);
    });
    return byParent;
  });

  const key = (row: TreeRow) => (row.kind === 'entry' ? row.node.entry.path : `${row.kind}:${row.parent?.entry.path ?? ''}`);
  const idAt = (index: number) => `${uid}-${index}`;
  const indexOf = (item: Element) => (item.id.startsWith(`${uid}-`) ? Number(item.id.slice(uid.length + 1)) : -1);
  const rowAt = (path: string | null) => rows.findIndex((row) => row.kind === 'entry' && row.node.entry.path === path);

  // Rows read these marks one key each; an effect writes only the marks that change.
  const unsaved = new RowFlags();
  const selected = new RowFlags();
  const stops = new RowFlags();

  // Runs on every edit, over the docs only. Only this window's docs are known (spec item 8).
  $effect.pre(() => {
    const paths: string[] = [];
    for (const doc of docs.values()) if (doc.path !== null && isDirty(doc)) paths.push(doc.path);
    unsaved.set(paths);
  });

  $effect.pre(() => {
    const path = selectedPath.current;
    selected.set(path === null ? [] : [path]);
  });

  // The focused row's key while focus is in the tree; the tab stop follows it (Ruling 51).
  let focusKey = $state<string | null>(null);
  const stopKey = $derived.by(() => {
    if (focusKey !== null && rows.some((row) => key(row) === focusKey)) return focusKey;
    if (rowAt(selectedPath.current) >= 0) return selectedPath.current;
    return rows[0] ? key(rows[0]) : null;
  });

  $effect.pre(() => {
    const stop = stopKey;
    stops.set(stop === null ? [] : [stop]);
  });

  let treeEl = $state<HTMLElement>();

  function onFocusIn(event: FocusEvent) {
    const item = (event.target as Element).closest('[role="treeitem"]');
    const row = item ? rows[indexOf(item)] : undefined;
    focusKey = row ? key(row) : null;
  }

  function onFocusOut(event: FocusEvent) {
    if (!treeEl?.contains(event.relatedTarget as Node | null)) focusKey = null;
  }

  // Ruling 47: on each reveal, and on mount for a row selected before the tree was drawn.
  $effect(() => {
    void reveals.count;
    const path = selectedPath.current;
    if (path === null) return;
    void tick().then(() => {
      const row = document.getElementById(idAt(rowAt(path)))?.querySelector(':scope > .row');
      // jsdom has no scrollIntoView.
      row?.scrollIntoView?.({ block: 'nearest' });
    });
  });

  function focusAt(index: number) {
    document.getElementById(idAt(Math.max(0, Math.min(index, rows.length - 1))))?.focus();
  }

  function parentIndex(row: TreeRow) {
    return row.parent === null ? -1 : rows.findIndex((r) => r.kind === 'entry' && r.node === row.parent);
  }

  // WAI-ARIA tree view keys (spec item 8). Error rows retry on Enter themselves; the cap row does nothing.
  function onKeydown(event: KeyboardEvent) {
    if (event.metaKey || event.isComposing || ((event.altKey || event.ctrlKey) && !isAltGr(event))) return;
    // Shift only types capitals.
    if (event.shiftKey && [...event.key].length !== 1) return;
    const item = event.target as HTMLElement;
    if (item.getAttribute('role') !== 'treeitem') return;
    const index = indexOf(item);
    const row = rows[index];
    if (!row) return;
    const node = row.kind === 'entry' ? row.node : null;
    const folder = node?.entry.kind === 'folder' ? node : null;
    let handled = true;
    switch (event.key) {
      case 'ArrowDown':
        focusAt(index + 1);
        break;
      case 'ArrowUp':
        focusAt(index - 1);
        break;
      case 'Home':
        focusAt(0);
        break;
      case 'End':
        focusAt(rows.length - 1);
        break;
      case 'ArrowRight':
        if (folder && !folder.expanded) void toggleFolder(folder);
        else if (folder && rows[index + 1]?.parent === folder) focusAt(index + 1);
        break;
      case 'ArrowLeft':
        if (folder?.expanded) void toggleFolder(folder);
        else if (parentIndex(row) >= 0) focusAt(parentIndex(row));
        break;
      case 'Enter':
        if (folder) void toggleFolder(folder);
        else if (node) void openPaths([node.entry.path]);
        else handled = false;
        break;
      default:
        handled = typeAhead(event.key, index);
    }
    if (handled) event.preventDefault();
  }

  let typed = '';
  let typedAt = 0;

  // Keys typed within 500 ms build one prefix. A new prefix looks from the row after the
  // focused one; a longer one from the focused row, which may still match.
  function typeAhead(key: string, from: number): boolean {
    if ([...key].length !== 1) return false;
    const now = Date.now();
    const fresh = now - typedAt > TYPE_AHEAD_MS;
    typed = fresh ? key : typed + key;
    typedAt = now;
    const prefix = typed.toLowerCase();
    const start = fresh ? from + 1 : from;
    for (let n = 0; n < rows.length; n++) {
      const i = (start + n) % rows.length;
      const row = rows[i]!;
      if (row.kind === 'entry' && row.node.entry.name.toLowerCase().startsWith(prefix)) {
        focusAt(i);
        break;
      }
    }
    return true;
  }

  // keepFocus stops the click focusing the row, so it is focused here (Ruling 49).
  function onRowClick(event: MouseEvent, node: TreeNode) {
    (event.currentTarget as HTMLElement).parentElement?.focus();
    if (node.entry.kind === 'folder') void toggleFolder(node);
    else void openPaths([node.entry.path]);
  }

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
  {#each list as { row, id } (key(row))}
    {#if row.kind === 'entry'}
      {@const folder = row.node.entry.kind === 'folder'}
      {@const name = row.node.entry.name}
      {@const dirty = !folder && unsaved.has(row.node.entry.path)}
      <li
        role="treeitem"
        {id}
        tabindex={stops.has(key(row)) ? 0 : -1}
        aria-labelledby={dirty ? `${id}-unsaved` : `${id}-name`}
        aria-level={row.level}
        aria-setsize={row.setSize}
        aria-posinset={row.posInSet}
        aria-expanded={folder ? row.node.expanded : undefined}
        aria-selected={selected.has(row.node.entry.path)}
      >
        <!-- Keys are handled once, on the tree. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div class="row" style:padding-inline-start={indent(row.level)} onclick={(event) => onRowClick(event, row.node)}>
          <span class="twisty" aria-hidden="true">
            {#if folder}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"></path></svg>
            {/if}
          </span>
          {#if folder}
            <svg class="icon" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
          {/if}
          <span class="name" id="{id}-name">{name}</span>
          {#if dirty}
            <span class="unsaved" aria-hidden="true">●</span>
            <span class="hidden" id="{id}-unsaved">{t('a11y.treeUnsaved', { name })}</span>
          {/if}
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
        tabindex={stops.has(key(row)) ? 0 : -1}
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
        tabindex={stops.has(key(row)) ? 0 : -1}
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

<ul
  class="tree"
  role="tree"
  aria-label={t('files.tree', { name: folderName(tree.root) })}
  bind:this={treeEl}
  onkeydown={onKeydown}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
>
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

  /* Global: Svelte sees no static aria-selected="true" to match. */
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

  .unsaved {
    flex: none;
    color: var(--sidebar-label);
    font-size: 10px;
  }

  /* Read out as a row's name or description, never shown. */
  .hint,
  .hidden {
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
