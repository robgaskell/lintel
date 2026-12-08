<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { LintIssue } from '../lint/lint';
  import { issueMessage } from '../lint/ruleText';
  import { plural, t } from '../i18n/index.svelte';

  const MAX_ROWS = 500;

  let {
    issues,
    onFix,
    onFixAll,
    onGoTo,
    onClose,
    locked = false,
  }: {
    issues: LintIssue[];
    onFix: (issue: LintIssue) => void;
    onFixAll: () => void;
    onGoTo: (issue: LintIssue) => void;
    onClose: (from?: 'outside') => void;
    locked?: boolean; // editors are read-only while an update installs
  } = $props();

  // A copy: Fix all hands markdownlint the stored order, which decides which overlapping fixes survive.
  const sorted = $derived([...issues].sort((a, b) => a.line - b.line || a.from - b.from));
  const rows = $derived(sorted.slice(0, MAX_ROWS));
  const fixable = $derived(issues.filter((issue) => issue.fixable).length);

  // After a Fix, every row points at the old text until the next result, so no fix would apply (Ruling 26).
  let fixedIn = $state.raw<LintIssue[] | null>(null);
  const waiting = $derived(locked || fixedIn === issues);

  function fix(issue: LintIssue) {
    if (waiting) return;
    fixedIn = issues;
    onFix(issue);
  }

  function fixAll() {
    if (waiting) return;
    fixedIn = issues;
    onFixAll();
  }

  // The row last jumped to. Kept by issue, so new results (new objects) clear it.
  let jumped = $state.raw<LintIssue | null>(null);

  function goTo(issue: LintIssue) {
    jumped = issue;
    onGoTo(issue);
  }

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

  // WebKit does not focus a clicked button, so a press is what says which row is in use.
  function onPointerDown(event: PointerEvent) {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-index]');
    if (row) current = Number(row.dataset.index);
  }

  // New results reuse the rows by position; focus goes back to the row in use if it left it.
  $effect(() => {
    void rows;
    untrack(() => {
      if (!focusInside) return;
      const active = document.activeElement;
      const onRow = list?.querySelector(`[data-index="${stop}"]`)?.contains(active) ?? false;
      const onHeader = active !== panel && panel.contains(active) && !list?.contains(active);
      if (!onRow && !onHeader) focusRow(Math.max(stop, 0));
    });
  });

  // Escape here closes at once, marked handled so App's Escape keeps the notice (Ruling 55).
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-index]');
    if (!row) return;
    const index = Number(row.dataset.index);
    if (event.key === 'Enter' && target.classList.contains('go')) {
      event.preventDefault();
      goTo(rows[index]!);
      return;
    }
    const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : null;
    if (next === null) return;
    event.preventDefault();
    focusRow(Math.min(Math.max(next, 0), rows.length - 1));
  }

  onMount(() => {
    focusRow(0);
    // The status text's own click closes the list, so its press is not outside.
    const onPress = (event: PointerEvent) => {
      const target = event.target as Element;
      if (panel.contains(target) || target.closest?.('[aria-controls="lint-list"]')) return;
      onClose('outside');
    };
    window.addEventListener('pointerdown', onPress, true);
    const root = document.documentElement;
    const setSpace = () => root.style.setProperty('--lint-list-space', `${panel.offsetHeight}px`);
    setSpace();
    const observer = new ResizeObserver(setSpace);
    observer.observe(panel);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      observer.disconnect();
      root.style.removeProperty('--lint-list-space');
    };
  });
</script>

<div
  id="lint-list"
  class="lint-list"
  role="dialog"
  aria-label={t('lintList.label')}
  tabindex="-1"
  bind:this={panel}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
  onkeydown={onKeydown}
>
  <div class="header">
    {#if issues.length === 0}
      <span>{t('lintList.none')}</span>
    {:else}
      <span>{plural('lintList.summary', issues.length, { fixable })}</span>
      {#if fixable > 0}
        <button type="button" class="fix" aria-disabled={waiting} onclick={fixAll}>{t('lintList.fixAll')}</button>
      {/if}
    {/if}
    <button type="button" class="close" aria-label={t('lintList.close')} title={t('lintList.close')} onclick={() => onClose()}>×</button>
  </div>
  {#if rows.length > 0}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <ul class="rows" bind:this={list} onpointerdown={onPointerDown}>
      {#each rows as issue, i}
        <li class="row" data-index={i}>
          <button type="button" class="go" tabindex={i === stop ? 0 : -1}
            aria-current={issue === jumped ? 'true' : undefined}
            onclick={() => goTo(issue)}>
            <span class="line">{t('lintList.line', { line: String(issue.line) })}</span>
            <span class="rule">{issue.rule} {issue.alias}</span>
            <span class="message">{issueMessage(issue)}</span>
          </button>
          {#if issue.fixable}
            <button
              type="button"
              class="fix"
              tabindex={i === stop ? 0 : -1}
              aria-label={t('lintList.fixLabel', { rule: issue.rule, line: String(issue.line) })}
              aria-disabled={waiting}
              onclick={() => fix(issue)}>{t('lintList.fix')}</button
            >
          {/if}
        </li>
      {/each}
    </ul>
    {#if issues.length > MAX_ROWS}
      <p class="more">{plural('lintList.more', issues.length - MAX_ROWS)}</p>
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

  /* The Read find bar's × (PreviewFind.svelte) at the header's right end, in a box big enough to hit. */
  .close {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 24px;
    height: 24px;
    margin: 0 0 0 auto;
    padding: 0;
    font: inherit;
    font-size: 16px;
    font-weight: 400;
    line-height: 1;
    color: var(--muted);
    background: inherit;
    border: none;
    border-radius: 4px;
    cursor: pointer;
  }

  .close:hover {
    background-color: var(--toolbar-hover);
  }

  .close:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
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

  .go:hover,
  .go[aria-current='true'] {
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

  /* Wraps, so the whole message shows; anywhere breaks a long URL in it. */
  .message {
    min-width: 0;
    overflow-wrap: anywhere;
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

  .fix[aria-disabled='true'] {
    opacity: 0.5;
    cursor: default;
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
