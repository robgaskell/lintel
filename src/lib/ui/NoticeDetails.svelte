<script module lang="ts">
  /** The status notice's panel; App watches focus on it (Ruling 44). */
  export const NOTICE_DETAILS_ID = 'notice-details';

  type Shown = { id: () => string; open: () => boolean; has: (node: Node) => boolean };
  const shown = new Set<Shown>();

  /** Whether `node` is the button of the details panel `id`, or inside that panel. */
  export function detailsContain(id: string, node: Node | null): boolean {
    return node !== null && [...shown].some((s) => s.id() === id && s.has(node));
  }

  /** Whether `node` is on an open panel or its button: Escape there closes only the panel (Ruling 44). */
  export function inOpenDetails(node: Node | null): boolean {
    return node !== null && [...shown].some((s) => s.open() && s.has(node));
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';

  let {
    text,
    details,
    id,
    class: className = '',
  }: {
    text: string;
    details: string | null;
    id: string; // the panel's id, unique in the window
    class?: string;
  } = $props();

  let open = $state(false);
  let button = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();
  // Fixed above the button, as the status bar clips what overflows it.
  let side = $state<{ left: number | null; right: number | null }>({ left: null, right: null });

  $effect(() => {
    const entry: Shown = {
      id: () => id,
      open: () => open,
      has: (node) => !!button?.contains(node) || !!panel?.contains(node),
    };
    shown.add(entry);
    return () => shown.delete(entry);
  });

  // The panel goes with the button; it must not come back open with the next details.
  $effect(() => {
    if (details === null) open = false;
  });

  async function toggle() {
    if (open) {
      open = false;
      return;
    }
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const fromLeft = rect.left + rect.width / 2 < window.innerWidth / 2;
    side = fromLeft
      ? { left: Math.max(0, rect.left), right: null }
      : { left: null, right: Math.max(0, window.innerWidth - rect.right) };
    open = true;
    await tick();
    panel?.focus();
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return;
    // Handled, so App's Escape neither clears the notice nor closes the lint list.
    event.preventDefault();
    open = false;
    button?.focus();
  }

  // A removed element gives no target, so focus counts as still here.
  function onFocusOut(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && !panel?.contains(next) && !button?.contains(next)) open = false;
  }

  $effect(() => {
    if (!open) return;
    // The button's own click closes the panel, so its press is not outside.
    const onPress = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panel?.contains(target) || button?.contains(target)) return;
      open = false;
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => window.removeEventListener('pointerdown', onPress, true);
  });
</script>

<!-- A class that is only an expression would bundle Svelte's clsx, which THIRD_PARTY_NOTICES does not list. -->
{#if details === null}
  <span class="{className} details-text">{text}</span>
{:else}
  <button
    type="button"
    id="{id}-button"
    class="{className} details-button"
    aria-haspopup="dialog"
    aria-expanded={open}
    aria-controls={open ? id : undefined}
    bind:this={button}
    onclick={toggle}
    onkeydown={onKeydown}
    onfocusout={onFocusOut}>{text}</button
  >
  {#if open}
    <div
      {id}
      class="details-panel"
      role="dialog"
      aria-labelledby="{id}-button"
      tabindex="-1"
      style:left={side.left === null ? null : `${side.left}px`}
      style:right={side.right === null ? null : `${side.right}px`}
      bind:this={panel}
      onkeydown={onKeydown}
      onfocusout={onFocusOut}>{details}</div
    >
  {/if}
{/if}

<style>
  /* Where it sits and how it shrinks come from the class its parent gives it. */
  .details-button {
    box-sizing: border-box;
    min-height: 24px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    white-space: nowrap;
    text-decoration: underline dotted;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  /* No offset, so the bar's overflow: hidden does not cut the ring off. */
  .details-button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 0;
  }

  /* The language list's look (StatusBar.svelte), just above the bar. */
  .details-panel {
    position: fixed;
    bottom: 28px;
    z-index: 210;
    box-sizing: border-box;
    max-width: min(40em, calc(100vw - 24px));
    max-height: 50vh;
    padding: 8px 12px;
    overflow: auto;
    color-scheme: var(--scheme);
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: var(--lint-card-shadow);
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-read);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-line;
    overflow-wrap: anywhere;
    text-align: left;
  }

  .details-panel:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
</style>
