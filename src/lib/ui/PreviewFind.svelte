<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { createFindPaint } from '../render/findPaint';
  import { findMatches, rangeOf, type Match } from '../render/findText';
  import { t } from '../i18n/index.svelte';

  let {
    root,
    scroller,
    query = $bindable(''),
    onReveal,
    onClose,
  }: {
    root: HTMLElement; // the rendered document searched
    scroller: HTMLElement;
    query?: string; // kept by the preview, so the bar opens again with it
    onReveal: (range: Range) => void;
    onClose: () => void;
  } = $props();

  let input: HTMLInputElement;
  let count = $state(0);
  let current = $state(-1);
  // The preview passes the same root for the bar's whole life.
  const paint = untrack(() => createFindPaint(root));

  const status = $derived(
    !/\S/u.test(query) ? '' : count === 0 ? t('find.noResults') : t('find.matchOf', { current: String(current + 1), count }),
  );

  onMount(() => {
    search(firstInView, false);
    focusField();
  });
  onDestroy(() => paint.clear());

  export function focusField(): void {
    input.focus();
    input.select();
  }

  /** Searches again after the preview renders, keeping the current match if it is still there. */
  export function refresh(): void {
    const kept = current;
    search((matches) => (kept >= 0 && kept < matches.length ? kept : matches.length > 0 ? 0 : -1), false);
  }

  // Cleared first: the marks of the last search split the text nodes a new search walks.
  // `start` runs before painting, as marks replace the text nodes the matches point at.
  function search(start: (matches: Match[]) => number, reveal: boolean) {
    paint.clear();
    const matches = findMatches(root, query);
    const index = start(matches);
    paint.show(matches);
    count = matches.length;
    go(index, reveal);
  }

  // The first match that starts at or below the top of the view, as a browser's find starts.
  // A match cut off at the top edge would be centred, scrolling up, and each next keystroke
  // would pick from the new top. Not a binary search: a hidden match's empty box sits at 0.
  function firstInView(matches: Match[]): number {
    if (matches.length === 0) return -1;
    const top = scroller.getBoundingClientRect().top;
    const index = matches.findIndex((match) => {
      const box = rangeOf(match).getBoundingClientRect();
      return box.bottom > box.top && box.top >= top;
    });
    return index === -1 ? 0 : index;
  }

  function go(index: number, reveal: boolean) {
    current = index;
    paint.select(index);
    const range = paint.currentRange();
    if (reveal && range) onReveal(range);
  }

  function step(by: 1 | -1) {
    if (count > 0) go((current + by + count) % count, true);
  }

  function onInput() {
    query = input.value;
    search(firstInView, true);
  }

  // Handled keys stop here: Escape must not also leave full screen or close the lint list.
  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') onClose();
    else if (event.key === 'Enter' && event.target === input) step(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="find-bar" role="search" aria-label={t('find.label')} onkeydown={onKeydown}>
  <input
    bind:this={input}
    class="field"
    type="text"
    placeholder={t('find.field')}
    aria-label={t('find.field')}
    spellcheck="false"
    autocomplete="off"
    value={query}
    oninput={onInput}
  />
  <span class="count" aria-live="polite">{status}</span>
  <button class="button" type="button" aria-label={t('find.previous')} title={t('find.previous')} disabled={count === 0} onclick={() => step(-1)}>↑</button>
  <button class="button" type="button" aria-label={t('find.next')} title={t('find.next')} disabled={count === 0} onclick={() => step(1)}>↓</button>
  <button class="close" type="button" aria-label={t('find.closeLabel')} title={t('find.close')} onclick={onClose}>×</button>
</div>

<style>
  /* CodeMirror's search panel as Lintel styles it: editorTheme.ts and CodeMirror's base theme. */
  .find-bar {
    position: relative;
    padding: 2px 6px 4px;
    padding-right: 24px;
    background: var(--chrome);
    color: var(--text);
    border-top: 1px solid var(--border);
  }

  .field,
  .button,
  .count {
    margin: 0.2em 0.6em 0.2em 0;
    vertical-align: middle;
  }

  /* Size C, as the editor's search panel (editorTheme.ts). */
  .field,
  .button {
    box-sizing: border-box;
    height: 28px;
  }

  .field {
    font: inherit;
    font-size: 13px;
    padding: 0.2em 0.5em;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--control-border);
    border-radius: 4px;
  }

  .field:focus {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  /* Wide enough for "No results" and "99 of 999", so the buttons stay put. */
  .count {
    display: inline-block;
    min-width: 6.5em;
    font-size: 13px;
    white-space: pre;
  }

  .button {
    font: inherit;
    font-size: 13px;
    padding: 0.2em 1em;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--control-border);
    border-radius: 4px;
  }

  .button:active:not(:disabled) {
    background: var(--toolbar-hover);
  }

  .button:disabled {
    color: var(--muted);
  }

  /* A 24 px target (Ruling 88), in the bar's right padding. */
  .close {
    position: absolute;
    top: 0;
    right: 0;
    min-width: 24px;
    min-height: 24px;
    padding: 0;
    margin: 0;
    font: inherit;
    color: var(--muted);
    background: inherit;
    border: none;
  }

  /* Separate rules: a webview without ::highlight drops a whole rule that names it. The
     fallbacks are Lintel's light colours, in case ::highlight gets no variables. */
  :global(::highlight(lintel-find)) {
    background-color: var(--search-match, #fddc87);
    color: inherit;
  }

  /* ::highlight cannot draw an outline, so the second cue is an underline. */
  :global(::highlight(lintel-find-current)) {
    background-color: var(--search-match-current, #fbc53a);
    text-decoration-line: underline;
    text-decoration-thickness: 2px;
    text-decoration-color: var(--text, #1f1f1e);
  }

  :global(mark.lintel-find) {
    background-color: var(--search-match);
    color: inherit;
  }

  :global(mark.lintel-find.current) {
    background-color: var(--search-match-current);
    outline: 2px solid var(--text);
  }
</style>
