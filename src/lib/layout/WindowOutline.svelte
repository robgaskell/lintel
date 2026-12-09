<script lang="ts">
  import { tick } from 'svelte';
  import Outline from '../ui/Outline.svelte';
  import { outlineSources } from './outline.svelte';
  import {
    maxSidebarWidth,
    MIN_WIDTH,
    resetSidebarWidth,
    setSidebarWidth,
    shownSidebarWidth,
    sidebar,
  } from './sidebar.svelte';
  import { t } from '../i18n/index.svelte';

  // One outline per window, for the active view in whichever group it is (Ruling 181).
  let { panelId }: { panelId: string | null } = $props();

  const source = $derived(panelId === null ? undefined : outlineSources.get(panelId));
  let windowWidth = $state(window.innerWidth);
  const width = $derived(shownSidebarWidth(sidebar.width, windowWidth));
  let column = $state<HTMLElement>();
  let dragging = $state(false);
  // A press that moves less than this is a click, so a double-click can reset the width.
  const DRAG_THRESHOLD_PX = 3;

  // A click keeps focus where it was, as in the window toolbar. When focus was in the
  // column (a keyboard press), it moves to the button that replaces the one pressed.
  async function setCollapsed(collapsed: boolean) {
    const focusInColumn = column?.contains(document.activeElement) ?? false;
    sidebar.folded = collapsed;
    if (!focusInColumn) return;
    await tick();
    // By class: the names change with the language (Ruling 43).
    column?.querySelector<HTMLElement>(collapsed ? 'button.expand' : 'button.collapse')?.focus();
  }

  function keepFocus(event: MouseEvent) {
    event.preventDefault();
  }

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
        page.body.classList.add('outline-resizing');
        dragging = true;
        setSidebarWidth(shownSidebarWidth(startWidth + dx, windowWidth));
      };
      const end = () => {
        page.removeEventListener('pointermove', move);
        page.removeEventListener('pointerup', end);
        page.removeEventListener('pointercancel', end);
        page.removeEventListener('contextmenu', end);
        win.removeEventListener('blur', end);
        page.body.classList.remove('outline-resizing');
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

{#if sidebar.visible && source}
  <!-- A click anywhere in the column keeps focus where it was, as in the window toolbar;
       a picked heading moves focus to its view itself. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="outline-column"
    class:collapsed={sidebar.folded}
    style:width={sidebar.folded ? null : `${width}px`}
    bind:this={column}
    onmousedown={keepFocus}
  >
    {#if sidebar.folded}
      <button
        type="button"
        class="expand"
        aria-label={t('outline.expand')}
        title={t('outline.expand')}
        onclick={() => setCollapsed(false)}
      >
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 17l5-5-5-5M6 17l5-5-5-5"></path></svg>
      </button>
    {:else}
      {#key panelId}
        <Outline
          headings={source.headings}
          activeLine={source.activeLine}
          onPick={(h) => source.pick(h)}
          onCollapse={() => setCollapsed(true)}
        />
      {/key}
      <!-- A focusable separator is a resize control (WAI-ARIA window splitter). -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="edge"
        class:dragging
        role="separator"
        aria-orientation="vertical"
        aria-label={t('outline.resize')}
        tabindex="0"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={maxSidebarWidth(windowWidth)}
        aria-valuetext={t('a11y.outlineWidth', { px: width })}
        onkeydown={resizeByKey}
        {@attach resizable}
      ></div>
    {/if}
  </div>
{/if}

<style>
  .outline-column {
    position: relative;
    display: flex;
    flex: none;
    min-height: 0;
  }

  /* The rail: the column at 28 px with one button (spec F2 exception). */
  .collapsed {
    flex-direction: column;
    align-items: center;
    box-sizing: border-box;
    width: 28px;
    padding-top: 9px;
    background: var(--outline-bg);
    border-right: 1px solid var(--toolbar-border);
  }

  .expand {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--toolbar-icon);
  }

  .expand:hover {
    background: var(--toolbar-hover);
  }

  .expand:focus-visible {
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
  :global(body.outline-resizing) {
    cursor: ew-resize;
    user-select: none;
    -webkit-user-select: none;
  }

  /* Nothing under the pointer takes hover or sets its own cursor, as dockview turns off
     pointer events on its views during a sash drag. */
  :global(body.outline-resizing *) {
    pointer-events: none;
  }
</style>
