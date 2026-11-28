<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { LintIssue } from '../lint/lint';

  const MAX_ROWS = 500;

  let {
    issues,
    onFix,
    onFixAll,
    onGoTo,
    onClose,
  }: {
    issues: LintIssue[];
    onFix: (issue: LintIssue) => void;
    onFixAll: () => void;
    onGoTo: (issue: LintIssue) => void;
    onClose: () => void;
  } = $props();

  // A copy: Fix all hands markdownlint the stored order, which decides which overlapping fixes survive.
  const sorted = $derived([...issues].sort((a, b) => a.line - b.line || a.from - b.from));
  const rows = $derived(sorted.slice(0, MAX_ROWS));
  const fixable = $derived(issues.filter((issue) => issue.fixable).length);

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  let panel: HTMLElement;
  let list = $state<HTMLElement>();
  // The row holding the list's one tab stop, as in the outline.
  let current = $state(0);
  const stop = $derived(Math.min(current, rows.length - 1));
  // Whether the keyboard is in the list, so a row that goes takes focus with it.
  let focusInside = false;

  function focusRow(index: number) {
    current = index;
    const go = list?.querySelector<HTMLElement>(`[data-index="${index}"] .go`);
    if (go) go.focus();
    else panel.focus();
  }

  function onFocusIn(event: FocusEvent) {
    focusInside = true;
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-index]');
    if (row) current = Number(row.dataset.index);
  }

  // A removed element gives no outside target, so focus counts as still here.
  function onFocusOut(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && !panel.contains(next)) focusInside = false;
  }

  $effect(() => {
    void rows;
    untrack(() => {
      if (focusInside && !panel.contains(document.activeElement)) focusRow(Math.max(stop, 0));
    });
  });

  function onKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-index]');
    if (!row) return;
    const index = Number(row.dataset.index);
    if (event.key === 'Enter' && target.classList.contains('go')) {
      event.preventDefault();
      onGoTo(rows[index]!);
      return;
    }
    const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : null;
    if (next === null) return;
    event.preventDefault();
    focusRow(Math.min(Math.max(next, 0), rows.length - 1));
  }

  onMount(() => {
    focusRow(0);
    const onWindowKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    // The status text's own click closes the list, so its press is not outside.
    const onPress = (event: PointerEvent) => {
      const target = event.target as Element;
      if (panel.contains(target) || target.closest?.('[aria-controls="lint-list"]')) return;
      onClose();
    };
    window.addEventListener('keydown', onWindowKey);
    window.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('keydown', onWindowKey);
      window.removeEventListener('pointerdown', onPress, true);
    };
  });
</script>

<div
  id="lint-list"
  class="lint-list"
  role="dialog"
  aria-label="Lint warnings"
  tabindex="-1"
  bind:this={panel}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
>
  <div class="header">
    {#if issues.length === 0}
      <span>No lint warnings</span>
    {:else}
      <span>{plural(issues.length, 'warning', 'warnings')}, {fixable} fixable</span>
      {#if fixable > 0}
        <button type="button" class="fix" onclick={onFixAll}>Fix all</button>
      {/if}
    {/if}
  </div>
  {#if rows.length > 0}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <ul class="rows" bind:this={list} onkeydown={onKeydown}>
      {#each rows as issue, i (issue)}
        <li class="row" data-index={i}>
          <button type="button" class="go" tabindex={i === stop ? 0 : -1} onclick={() => onGoTo(issue)}>
            <span class="line">Ln {issue.line}</span>
            <span class="rule">{issue.rule} {issue.alias}</span>
            <span class="message" title={issue.message}>{issue.message}</span>
          </button>
          {#if issue.fixable}
            <button type="button" class="fix" tabindex={i === stop ? 0 : -1} onclick={() => onFix(issue)}>Fix</button>
          {/if}
        </li>
      {/each}
    </ul>
    {#if issues.length > MAX_ROWS}
      <p class="more">and {issues.length - MAX_ROWS} more</p>
    {/if}
  {/if}
</div>

<style>
  /* App mounts it in the work area, so it spans the window just above the status bar. */
  .lint-list {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    z-index: 200;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    max-height: 40vh;
    color-scheme: var(--scheme);
    border-top: 1px solid var(--border);
    box-shadow: var(--lint-card-shadow);
    /* From here down, the lint card's values (editorTheme.ts), which apply only inside an editor (Ruling 23). */
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-read);
    font-size: 12px;
    line-height: 1.5;
  }

  .lint-list:focus {
    outline: none;
  }

  .header {
    display: flex;
    flex: none;
    align-items: center;
    gap: 12px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    font-weight: 600;
  }

  .rows {
    min-height: 0;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-right: 12px;
  }

  .row + .row {
    border-top: 1px solid var(--border);
  }

  .go {
    display: flex;
    flex: 1;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
    padding: 8px 12px;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .go:hover {
    background: var(--toolbar-hover);
  }

  .go:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .line {
    flex: none;
    min-width: 48px;
    color: var(--muted-strong);
    font-variant-numeric: tabular-nums;
  }

  .rule {
    flex: none;
    color: var(--lint-warning);
    font-weight: 700;
  }

  .message {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .fix {
    flex: none;
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--accent);
    border-radius: 5px;
    background-color: var(--accent);
    color: var(--bg);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .fix:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .more {
    flex: none;
    margin: 0;
    padding: 8px 12px;
    border-top: 1px solid var(--border);
    color: var(--muted-strong);
  }
</style>
