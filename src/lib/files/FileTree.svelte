<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { docs, isDirty } from '../docs/store.svelte';
  import { t } from '../i18n/index.svelte';
  import { uiErrorText } from '../i18n/uiError';
  import { openedByKeyboard } from '../os/buttonRelease';
  import { isAltGr } from '../os/menuKeys';
  import { openPaths } from '../os/open';
  import { currentPlatform } from '../os/platform';
  import {
    cancelNew,
    cancelRename,
    commitNew,
    commitRename,
    fieldShown,
    newNameProblem,
    renameNameProblem,
    renameUnchanged,
    startRename,
    trashItem,
  } from './fileActions';
  import { selectionEnd } from './names';
  import { openTreeMenu, showTreeMenu, type TreeMenuTarget } from './treeMenu';
  import { RowFlags } from './rowFlags.svelte';
  import {
    folderName,
    listChildren,
    newField,
    renameField,
    reveals,
    rowFocus,
    selectedPath,
    toggleFolder,
    visibleRows,
    type FolderTree,
    type NewField,
    type RenameField,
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
    // Cmd+Backspace is macOS's Move to Trash; every other Cmd chord belongs to the menus (Ruling 136).
    const trashChord =
      event.metaKey && event.key === 'Backspace' && !event.altKey && !event.ctrlKey && !event.shiftKey && currentPlatform() === 'macos';
    if ((event.metaKey && !trashChord) || event.isComposing || ((event.altKey || event.ctrlKey) && !isAltGr(event))) return;
    // WebKit on macOS sends no contextmenu for Shift+F10; elsewhere the browser's own one opens the menu (Ruling 159).
    if (event.key === 'F10' && event.shiftKey && !event.altKey && currentPlatform() === 'macos') {
      const item = event.target as HTMLElement;
      const row = item.getAttribute('role') === 'treeitem' ? rows[indexOf(item)] : undefined;
      if (!row) return;
      event.preventDefault();
      // No mouse button is involved, so there is no release to wait for.
      showTreeMenu(menuTarget(row)).catch((err) => console.error('Files menu failed', err));
      return;
    }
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
      case 'F2':
        if (node) startRename(node);
        else handled = false;
        break;
      case 'Delete':
      case 'Backspace':
        if (node && (event.key === 'Delete' || trashChord)) void trashItem(node);
        else handled = false;
        break;
      default:
        handled = typeAhead(event.key, index);
    }
    if (handled) event.preventDefault();
  }

  // A row that is not a file or folder gets the header's menu (Ruling 145).
  const menuTarget = (row: TreeRow | undefined): TreeMenuTarget =>
    row?.kind === 'entry' ? { kind: 'row', node: row.node } : { kind: 'header' };

  // Shift+F10 and the Menu key aim at the focused row; a right-click at the row under the mouse.
  function onContextMenu(event: MouseEvent) {
    const at = openedByKeyboard(event) ? document.activeElement : event.target;
    // Text fields keep the browser's Cut, Copy and Paste.
    if (!(at instanceof Element) || at.closest('input')) return;
    if (at.closest('.new')) {
      event.preventDefault();
      return;
    }
    const item = at.closest('[role="treeitem"]');
    const row = item ? rows[indexOf(item)] : undefined;
    openTreeMenu(event, menuTarget(row));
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

  // The press focuses the row. Focusing it again by script would show the ring in WebKit.
  function onRowClick(event: MouseEvent, node: TreeNode) {
    if ((event.target as Element).closest('input')) return;
    const item = (event.currentTarget as HTMLElement).parentElement;
    if (item && document.activeElement !== item) item.focus();
    if (node.entry.kind === 'folder') void toggleFolder(node);
    else void openPaths([node.entry.path]);
  }

  // Focus moves to the folder's row only when it was on the error, so a click elsewhere keeps it (Ruling 42).
  async function retry(folder: TreeNode, errorRow: HTMLElement) {
    const hadFocus = errorRow.contains(document.activeElement);
    await listChildren(folder);
    await tick();
    const index = rows.findIndex((row) => row.kind === 'entry' && row.node === folder);
    if (hadFocus && index >= 0) document.getElementById(idAt(index))?.focus();
  }

  // The New File and New Folder field (spec item 11). The tree's keys act only on rows, never on it.
  const fieldIn = (parent: TreeNode | null) =>
    newField.current !== null && (newField.current.parent?.entry.path ?? null) === (parent?.entry.path ?? null);

  interface FieldActions<F extends NewField | RenameField> {
    current: () => F | null;
    problem: (name: string) => string | null;
    commit: (name: string, how?: 'enter' | 'blur') => Promise<void>;
    cancel: (giveBackFocus: boolean) => void;
    // A blur commits only a name that passes this; otherwise it cancels.
    commitsOnBlur: (name: string) => boolean;
    // A blur does nothing at all while this holds.
    ignoresBlur?: (field: F) => boolean;
  }

  // The New and Rename fields' inputs. Each input belongs to the field open when it was drawn,
  // so a blur from a field just replaced or closed never acts on the next one.
  function fieldInput<F extends NewField | RenameField>(actions: FieldActions<F>) {
    const owners = new WeakMap<HTMLInputElement, F>();
    const own = (event: Event) => {
      const field = owners.get(event.currentTarget as HTMLInputElement);
      return field !== undefined && actions.current() === field ? field : null;
    };
    return {
      claim: (input: HTMLInputElement, field: F) => owners.set(input, field),
      oninput(event: Event) {
        const field = own(event);
        const name = (event.currentTarget as HTMLInputElement).value;
        if (field) field.problem = name === '' ? null : actions.problem(name);
      },
      onkeydown(event: KeyboardEvent) {
        if (event.isComposing || !own(event)) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          void actions.commit((event.currentTarget as HTMLInputElement).value);
        } else if (event.key === 'Escape') {
          // Unhandled, Escape takes a macOS window out of full screen.
          event.preventDefault();
          actions.cancel(true);
        }
      },
      // A valid name is kept, as with Enter; an empty or refused one cancels (Ruling 95).
      onblur(event: FocusEvent) {
        const input = event.currentTarget as HTMLInputElement;
        const field = own(event);
        // The window losing focus blurs the field but leaves it focused for when it comes back.
        if (!field || field.busy || document.activeElement === input) return;
        // A blur from the field's removal, as Files hides, never acts (Ruling 99).
        if (!fieldShown(field) || actions.ignoresBlur?.(field)) return;
        if (actions.commitsOnBlur(input.value)) void actions.commit(input.value, 'blur');
        else actions.cancel(event.relatedTarget === null);
      },
    };
  }

  const newHandlers = fieldInput<NewField>({
    current: () => newField.current,
    problem: newNameProblem,
    commit: commitNew,
    cancel: cancelNew,
    commitsOnBlur: (name) => newNameProblem(name) === null,
  });

  function mountField(input: HTMLInputElement) {
    if (newField.current) newHandlers.claim(input, newField.current);
    input.focus();
  }

  // The Rename field (spec item 10), with the same rules as the New field.
  const renameHandlers = fieldInput<RenameField>({
    current: () => renameField.current,
    problem: renameNameProblem,
    commit: commitRename,
    cancel: cancelRename,
    commitsOnBlur: (name) => renameNameProblem(name) === null && !renameUnchanged(name),
    // A row whose path moved is not the row the name was typed for (Ruling 122 F1).
    ignoresBlur: (field) => field.node.entry.path !== field.path,
  });

  // Set once: a re-list while typing must not put the old name back.
  function mountRename(input: HTMLInputElement) {
    const field = untrack(() => renameField.current);
    if (!field) return;
    renameHandlers.claim(input, field);
    const { name, kind } = field.node.entry;
    input.value = name;
    // Drawn again in its moved row while the rename runs: it takes focus only from the field it replaces.
    if (!field.busy || document.activeElement === document.body) input.focus();
    input.setSelectionRange(0, kind === 'file' ? selectionEnd(name) : name.length);
  }

  // Files no longer shows the field, so it is cancelled; it is not there when Files is back.
  onDestroy(() => {
    if (newField.current) cancelNew(false);
    if (renameField.current) cancelRename(false);
  });

  // The field adds one row before its folder's children (Ruling 99).
  const fieldShift = (parent: TreeNode | null) => (fieldIn(parent) && (parent === null || parent.expanded) ? 1 : 0);
  const fieldSetSize = (parent: TreeNode | null) => (shown.get(parent)?.[0]?.row.setSize ?? 0) + 1;

  // Only requests made after mount: a tree shown again never takes focus.
  let focusSeen = untrack(() => rowFocus.count);
  $effect(() => {
    if (rowFocus.count === focusSeen) return;
    focusSeen = rowFocus.count;
    const path = rowFocus.path;
    void tick().then(() => document.getElementById(idAt(untrack(() => rowAt(path))))?.focus());
  });

  function onErrorKey(event: KeyboardEvent, folder: TreeNode) {
    if (event.key !== 'Enter' || event.target !== event.currentTarget) return;
    event.preventDefault();
    void retry(folder, event.currentTarget as HTMLElement);
  }
</script>

{#snippet nameField(level: number, parent: TreeNode | null)}
  {@const field = newField.current!}
  {@const label = t(field.kind === 'file' ? 'files.newFileField' : 'files.newFolderField')}
  <li role="treeitem" class="new" aria-label={label} aria-level={level} aria-setsize={fieldSetSize(parent)} aria-posinset={1} aria-selected={false}>
    <div class="row" style:padding-inline-start={indent(level)}>
      <span class="twisty" aria-hidden="true"></span>
      {#if field.kind === 'folder'}
        <svg class="icon" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
      {/if}
      <input
        type="text"
        aria-label={label}
        aria-invalid={field.problem ? 'true' : undefined}
        aria-describedby={field.problem ? `${uid}-new-problem` : undefined}
        readonly={field.busy}
        spellcheck="false"
        autocomplete="off"
        use:mountField
        oninput={newHandlers.oninput}
        onkeydown={newHandlers.onkeydown}
        onblur={newHandlers.onblur}
      />
    </div>
    <p class="problem" id="{uid}-new-problem" style:padding-inline-start={indent(level + 1)}>{field.problem ?? ''}</p>
  </li>
{/snippet}

{#snippet renameInput(node: TreeNode, id: string)}
  {@const field = renameField.current!}
  <input
    type="text"
    class="rename"
    aria-label={t('files.renameField', { name: node.entry.name })}
    aria-invalid={field.problem ? 'true' : undefined}
    aria-describedby={field.problem ? `${id}-rename-problem` : undefined}
    readonly={field.busy}
    spellcheck="false"
    autocomplete="off"
    use:mountRename
    oninput={renameHandlers.oninput}
    onkeydown={renameHandlers.onkeydown}
    onblur={renameHandlers.onblur}
  />
{/snippet}

{#snippet branch(list: Shown[])}
  {#each list as { row, id } (key(row))}
    {#if row.kind === 'entry'}
      {@const folder = row.node.entry.kind === 'folder'}
      {@const name = row.node.entry.name}
      {@const dirty = !folder && unsaved.has(row.node.entry.path)}
      {@const renaming = renameField.current?.node === row.node}
      <li
        role="treeitem"
        {id}
        tabindex={stops.has(key(row)) ? 0 : -1}
        aria-labelledby={dirty ? `${id}-unsaved` : `${id}-name`}
        aria-level={row.level}
        aria-setsize={row.setSize + fieldShift(row.parent)}
        aria-posinset={row.posInSet + fieldShift(row.parent)}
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
          {#if renaming}
            {#key renameField.current}
              {@render renameInput(row.node, id)}
            {/key}
          {/if}
          <!-- Kept while renaming: it still names the row. -->
          <span class="name" class:hidden={renaming} id="{id}-name">{name}</span>
          {#if dirty}
            <span class="unsaved" aria-hidden="true">●</span>
            <span class="hidden" id="{id}-unsaved">{t('a11y.treeUnsaved', { name })}</span>
          {/if}
        </div>
        {#if renaming}
          <p class="problem" id="{id}-rename-problem" style:padding-inline-start={indent(row.level + 1)}>{renameField.current?.problem ?? ''}</p>
        {/if}
        {#if shown.has(row.node) || (row.node.expanded && fieldIn(row.node))}
          <ul role="group">
            {#if row.node.expanded && fieldIn(row.node)}
              {#key newField.current}
                {@render nameField(row.level + 1, row.node)}
              {/key}
            {/if}
            {@render branch(shown.get(row.node) ?? [])}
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
        aria-setsize={row.setSize + fieldShift(row.parent)}
        aria-posinset={row.posInSet + fieldShift(row.parent)}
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
        aria-setsize={row.setSize + fieldShift(row.parent)}
        aria-posinset={row.posInSet + fieldShift(row.parent)}
        aria-selected={false}
      >
        <div class="row" style:padding-inline-start={indent(row.level)}>{t('files.moreNotShown')}</div>
      </li>
    {/if}
  {/each}
{/snippet}

<ul
  class="tree"
  class:fit={!tree.top?.length}
  role="tree"
  aria-label={t('files.tree', { name: folderName(tree.root) })}
  bind:this={treeEl}
  onkeydown={onKeydown}
  oncontextmenu={onContextMenu}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
>
  {#if fieldIn(null)}
    {#key newField.current}
      {@render nameField(1, null)}
    {/key}
  {/if}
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

  /* Only the field at the root of a folder with no Markdown: the note follows it (Ruling 93). */
  .tree.fit {
    flex: none;
  }

  [role='group'] {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  [role='treeitem'] {
    outline: none;
  }

  /* A right-click on macOS, or a double-click anywhere, would select part of a name. The
     -webkit- form is for WebKit on macOS and Linux. */
  .row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 26px;
    padding-inline-end: 6px;
    border-radius: 5px;
    color: var(--text);
    white-space: nowrap;
    -webkit-user-select: none;
    user-select: none;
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

  .new > .row:hover {
    background: none;
  }

  /* Frame 5's field: the row's height, so rows below do not move. */
  .new input,
  input.rename {
    flex: 1 1 auto;
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    border: 1px solid var(--accent);
    border-radius: 4px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    -webkit-user-select: text;
    user-select: text;
  }

  .new input:focus-visible,
  input.rename:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 0;
  }

  .new input[aria-invalid='true'],
  input.rename[aria-invalid='true'] {
    border-color: var(--sidebar-error);
  }

  .problem {
    margin: 0;
    color: var(--sidebar-error);
    font-size: 12px;
    white-space: normal;
  }

  .problem:not(:empty) {
    padding-block: 2px 4px;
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
