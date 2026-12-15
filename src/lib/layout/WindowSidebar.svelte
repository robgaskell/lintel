<script lang="ts" module>
  import type { Component } from 'svelte';
  import FilesPanel from '../files/FilesPanel.svelte';
  import type { Messages } from '../i18n/types';
  import OutlinePanel from './OutlinePanel.svelte';
  import type { SidebarMode } from './sidebar.svelte';

  /** One mode: its tab, its panel and its strip button all come from this entry. */
  export interface SidebarModeEntry {
    mode: SidebarMode;
    // A catalog key, read at render so the label follows the language (Ruling 43).
    label: keyof Messages;
    // An SVG path in a 24 px box, drawn as the strip button.
    icon: string;
    panel: Component<{ panelId: string | null }>;
  }

  export const SIDEBAR_MODES: readonly SidebarModeEntry[] = [
    { mode: 'files', label: 'sidebar.files', icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', panel: FilesPanel },
    { mode: 'outline', label: 'sidebar.outline', icon: 'M4 6h16M8 12h12M12 18h8', panel: OutlinePanel },
  ];
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import {
    maxSidebarWidth,
    MIN_WIDTH,
    resetSidebarWidth,
    revealSidebar,
    setSidebarFolded,
    setSidebarWidth,
    shownSidebarWidth,
    sidebar,
    sidebarFocus,
  } from './sidebar.svelte';
  import { sidebarStop } from './sidebarStop';
  import { t } from '../i18n/index.svelte';

  let { panelId, modes = SIDEBAR_MODES }: { panelId: string | null; modes?: readonly SidebarModeEntry[] } = $props();

  const PANEL_ID = 'sidebar-panel';
  let windowWidth = $state(window.innerWidth);
  const width = $derived(shownSidebarWidth(sidebar.width, windowWidth));
  let column = $state<HTMLElement>();
  let dragging = $state(false);
  // A press that moves less than this is a click, so a double-click can reset the width.
  const DRAG_THRESHOLD_PX = 3;

  // A click keeps focus where it was, as in the window toolbar. When focus was in the
  // sidebar (a keyboard press), it moves to the button that replaces the one pressed.
  async function setFolded(folded: boolean) {
    const focusInside = column?.contains(document.activeElement) ?? false;
    setSidebarFolded(folded);
    if (!focusInside) return;
    await tick();
    // By class: the names change with the language (Ruling 43).
    column?.querySelector<HTMLElement>(folded ? 'button.unfold' : 'button.fold')?.focus();
  }

  $effect(() => {
    if (!sidebarFocus.wanted || !sidebar.visible) return;
    sidebarFocus.wanted = false;
    void tick().then(() => (column && sidebarStop(column))?.focus());
  });

  // Automatic activation, wrapping at the ends (WAI-ARIA tabs pattern).
  async function onTabKey(event: KeyboardEvent, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const last = modes.length - 1;
    const next =
      event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : null;
    if (next === null) return;
    event.preventDefault();
    sidebar.mode = modes[next]!.mode;
    await tick();
    column?.querySelector<HTMLElement>("[role='tab'][aria-selected='true']")?.focus();
  }

  // A text field takes the press, so a click places the caret and a drag selects (Ruling 94).
  // So does a left press on a Files row: WebKit shows the focus ring when script focuses it
  // after a cancelled press. Not while a name field is open: it would close as the button goes
  // down, moving the rows up under the pointer (Ruling 122). The row's click handles it then.
  function keepFocus(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, [contenteditable]:not([contenteditable="false"])')) return;
    const tree = target?.closest('[role="tree"]');
    const onRow = target?.closest('[role="treeitem"] > .row') && !target?.closest('button');
    if (event.button === 0 && onRow && !tree?.querySelector('input')) return;
    event.preventDefault();
  }

  // Focus in the panel would fall to the page when the panel changes, so it goes to the tab.
  function selectTab(event: MouseEvent, mode: SidebarMode) {
    if (column?.contains(document.activeElement)) (event.currentTarget as HTMLElement).focus();
    sidebar.mode = mode;
  }

  // APG tabs: a panel with nothing to focus is a tab stop itself.
  let panelEmpty = $state(true);
  function trackStops(panel: HTMLElement) {
    const update = () => (panelEmpty = panel.querySelector(FOCUSABLE) === null);
    update();
    const observer = new MutationObserver(update);
    observer.observe(panel, { childList: true, subtree: true });
    return () => observer.disconnect();
  }
  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

  const KEY_STEP_PX = 16;

  function resizeByKey(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = event.key === 'ArrowRight' ? KEY_STEP_PX : event.key === 'ArrowLeft' ? -KEY_STEP_PX : 0;
    if (step === 0) return;
    event.preventDefault();
    // At a cap nothing is saved, so a narrow window never lowers the saved width (Ruling 117).
    const next = Math.max(MIN_WIDTH, Math.min(maxSidebarWidth(windowWidth), width + step));
    if (next !== width) setSidebarWidth(next);
  }

  // As dockview's sashes: listeners on the document, not pointer capture, which jsdom lacks.
  function resizable(edge: HTMLElement) {
    const page = edge.ownerDocument;
    const win = page.defaultView ?? window;
    let stop = () => {};

    function start(event: PointerEvent) {
      if (event.button !== 0) return;
      // No text selection starts under the drag.
      event.preventDefault();
      stop();
      const startX = event.clientX;
      const startWidth = width;
      // What the drag shows is what is saved, so a narrow window caps it too.
      const move = (e: PointerEvent) => {
        // No button held: the pointerup went to another window.
        if (e.buttons === 0) return end();
        const dx = e.clientX - startX;
        if (!dragging && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        // Only now: the class turns off pointer events, so a click or double-click with no
        // drag must still land on the edge.
        page.body.classList.add('sidebar-resizing');
        dragging = true;
        setSidebarWidth(shownSidebarWidth(startWidth + dx, windowWidth));
      };
      const end = () => {
        page.removeEventListener('pointermove', move);
        page.removeEventListener('pointerup', end);
        page.removeEventListener('pointercancel', end);
        page.removeEventListener('contextmenu', end);
        win.removeEventListener('blur', end);
        page.body.classList.remove('sidebar-resizing');
        dragging = false;
        stop = () => {};
      };
      stop = end;
      page.addEventListener('pointermove', move);
      page.addEventListener('pointerup', end);
      page.addEventListener('pointercancel', end);
      page.addEventListener('contextmenu', end);
      win.addEventListener('blur', end);
    }

    edge.addEventListener('pointerdown', start);
    edge.addEventListener('dblclick', resetSidebarWidth);
    return () => {
      edge.removeEventListener('pointerdown', start);
      edge.removeEventListener('dblclick', resetSidebarWidth);
      stop();
    };
  }
</script>

<svelte:window bind:innerWidth={windowWidth} />

{#snippet icon(path: string)}
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d={path}></path></svg>
{/snippet}

{#if sidebar.visible}
  <!-- A click anywhere in the sidebar keeps focus where it was, as in the window toolbar;
       a Files row takes focus, and a picked heading or a strip mode button moves focus itself. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="sidebar"
    class:folded={sidebar.folded}
    data-mode={sidebar.mode}
    style:width={sidebar.folded ? null : `${width}px`}
    bind:this={column}
    onmousedown={keepFocus}
  >
    {#if sidebar.folded}
      <div class="strip">
        {#each modes as entry (entry.mode)}
          <button
            type="button"
            aria-label={t(entry.label)}
            title={t(entry.label)}
            aria-current={entry.mode === sidebar.mode ? 'true' : undefined}
            onclick={() => revealSidebar(entry.mode)}
          >
            {@render icon(entry.icon)}
          </button>
        {/each}
        <button
          type="button"
          class="unfold"
          aria-label={t('sidebar.unfold')}
          title={t('sidebar.unfold')}
          onclick={() => setFolded(false)}
        >
          {@render icon('M13 17l5-5-5-5M6 17l5-5-5-5')}
        </button>
      </div>
    {:else}
      <div class="bar">
        <div class="tabs" role="tablist" aria-label={t('sidebar.modes')}>
          {#each modes as entry, i (entry.mode)}
            {@const selected = entry.mode === sidebar.mode}
            <button
              type="button"
              role="tab"
              id="sidebar-tab-{entry.mode}"
              aria-selected={selected}
              aria-controls={selected ? PANEL_ID : undefined}
              tabindex={selected ? 0 : -1}
              onclick={(event) => selectTab(event, entry.mode)}
              onkeydown={(event) => onTabKey(event, i)}>{t(entry.label)}</button
            >
          {/each}
        </div>
        <button
          type="button"
          class="fold"
          aria-label={t('sidebar.fold')}
          title={t('sidebar.fold')}
          onclick={() => setFolded(true)}
        >
          {@render icon('M11 17l-5-5 5-5M18 17l-5-5 5-5')}
        </button>
      </div>
      {#each modes as entry (entry.mode)}
        {#if entry.mode === sidebar.mode}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div
            class="panel"
            role="tabpanel"
            id={PANEL_ID}
            aria-labelledby="sidebar-tab-{entry.mode}"
            tabindex={panelEmpty ? 0 : undefined}
            {@attach trackStops}
          >
            <entry.panel {panelId} />
          </div>
        {/if}
      {/each}
      <!-- A focusable separator is a resize control (WAI-ARIA window splitter). -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="edge"
        class:dragging
        role="separator"
        aria-orientation="vertical"
        aria-label={t('sidebar.resize')}
        tabindex="0"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={maxSidebarWidth(windowWidth)}
        aria-valuetext={t('a11y.sidebarWidth', { px: width })}
        onkeydown={resizeByKey}
        {@attach resizable}
      ></div>
    {/if}
  </div>
{/if}

<style>
  /* A double-click, or a right-click on macOS, would select part of a row's name. The
     -webkit- form is for WebKit on macOS and Linux. */
  .sidebar {
    position: relative;
    display: flex;
    flex: none;
    flex-direction: column;
    box-sizing: border-box;
    min-height: 0;
    background: var(--sidebar-bg);
    border-right: 1px solid var(--toolbar-border);
    -webkit-user-select: none;
    user-select: none;
  }

  .sidebar :global(input) {
    -webkit-user-select: text;
    user-select: text;
  }

  /* The strip replaces v0.2's 28 px rail (spec item 2, frame 7). */
  .folded {
    width: 40px;
  }

  .strip {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding-top: 8px;
  }

  /* Fold wraps below the tabs when both do not fit, so no label is cut off. */
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 4px;
    padding: 8px;
    border-bottom: 1px solid var(--toolbar-border);
  }

  .tabs {
    display: flex;
    flex: 1 0 auto;
    padding: 2px;
    border-radius: 7px;
    background: var(--sidebar-switch-bg);
  }

  [role='tab'] {
    flex: 1 0 auto;
    min-width: 24px;
    min-height: 24px;
    padding: 2px 4px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--sidebar-text-2);
    font: inherit;
    font-size: 12.5px;
    white-space: nowrap;
  }

  [role='tab'][aria-selected='true'] {
    background: var(--sidebar-switch-on);
    color: var(--text);
    font-weight: 600;
  }

  .fold,
  .strip button {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    /* Clear until current, so the current button keeps its size. */
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--toolbar-icon);
  }

  .fold:hover,
  .strip button:hover {
    background: var(--sidebar-row-hover);
  }

  .strip button[aria-current='true'] {
    border-color: var(--control-border);
    background: var(--sidebar-switch-on);
    color: var(--text);
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .panel {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .panel:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  /* Sized, placed and lit like dockview's sashes between groups. */
  .edge {
    position: absolute;
    top: 0;
    right: -2px;
    bottom: 0;
    z-index: 99;
    width: 4px;
    cursor: ew-resize;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }

  .edge:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 0;
    background-color: var(--accent);
  }

  .edge:hover,
  .edge.dragging {
    background-color: var(--accent);
    transition: background-color 0.1s ease-in-out 0.5s;
  }

  .edge.dragging {
    transition-delay: 0s;
  }

  /* While dragging, the page shows the resize arrow and selects no text. */
  :global(body.sidebar-resizing) {
    cursor: ew-resize;
    user-select: none;
    -webkit-user-select: none;
  }

  /* Nothing under the pointer takes hover or sets its own cursor, as dockview turns off
     pointer events on its views during a sash drag. */
  :global(body.sidebar-resizing *) {
    pointer-events: none;
  }
</style>
