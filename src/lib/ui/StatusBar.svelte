<script lang="ts">
  import { readingMinutes } from '../docs/stats';

  let {
    line,
    col,
    words,
    saveState,
    lintCount,
    lintFixable,
    onFixAll,
    onLintList,
    lintListOpen = false,
    lintConfigStatus = null,
    notice,
    noticeDetails = null,
    update,
    onUpdate,
    reading = false,
  }: {
    line: number;
    col: number;
    words: number;
    saveState: 'saved' | 'unsaved' | 'untitled';
    lintCount: number | null;
    lintFixable: boolean;
    onFixAll?: () => void;
    onLintList?: () => void; // opens or closes the lint list
    lintListOpen?: boolean;
    lintConfigStatus?: { text: string; details: string | null } | null; // details shown on hover
    notice: string | null;
    noticeDetails?: string | null; // shown on hover
    update: 'none' | 'ready';
    onUpdate?: () => void;
    reading?: boolean; // Read mode shows reading time instead of cursor and save state
  } = $props();

  const SAVE_LABEL = { saved: 'Saved', unsaved: 'Unsaved', untitled: 'Not saved yet' } as const;

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
</script>

<footer class="status-bar">
  <!-- The count comes first: the facts change width with the mode, and would move it. -->
  <span class="group left">
    {#if lintCount !== null}
      {#if onLintList}
        <!-- LintList's outside-press check skips whatever controls it, so this click can close it. -->
        <button
          type="button"
          class="link lint"
          aria-expanded={lintListOpen}
          aria-controls={lintListOpen ? 'lint-list' : undefined}
          onclick={onLintList}>{plural(lintCount, 'lint warning', 'lint warnings')}</button
        >
      {:else}
        <span class="lint">{plural(lintCount, 'lint warning', 'lint warnings')}</span>
      {/if}
      {#if lintFixable && onFixAll}
        <button type="button" class="link" onclick={onFixAll}>Fix all</button>
      {/if}
    {/if}
    {#if lintConfigStatus}
      <span class="lint-config" title={lintConfigStatus.details}>{lintConfigStatus.text}</span>
    {/if}
    <span class="facts">
      {#if reading}
        <span>{plural(words, 'word', 'words')}</span>
        <span aria-hidden="true">·</span>
        <span>{readingMinutes(words)} min read</span>
      {:else}
        <span>Ln {line}, Col {col}</span>
        <span aria-hidden="true">·</span>
        <span>{plural(words, 'word', 'words')}</span>
        <span aria-hidden="true">·</span>
        <span>{SAVE_LABEL[saveState]}</span>
      {/if}
    </span>
  </span>
  <span class="group right">
    {#if notice}
      <!-- App's live region reads it out (Ruling 91). -->
      <span class="notice-text" title={noticeDetails}>{notice}</span>
    {:else}
      <span class="notice-text">Markdown · UTF-8</span>
    {/if}
    {#if update === 'ready'}
      <button type="button" class="link update" onclick={onUpdate}>Update ready: restart</button>
    {/if}
  </span>
</footer>

<style>
  .status-bar {
    display: flex;
    flex: 0 0 28px;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    box-sizing: border-box;
    height: 28px;
    padding: 0 12px;
    overflow: hidden;
    background: var(--chrome);
    border-top: 1px solid var(--border);
    /* --muted fails 4.5:1 on --chrome (Ruling 111). */
    color: var(--muted-strong);
    font-size: 12px;
    white-space: nowrap;
  }

  .group {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  /* The left group shrinks to the space the right group leaves. Inside it the lint config
     line goes first, then the facts are cut short; its buttons never shrink, so nothing in
     it reaches under the right group. */
  .left {
    flex: 0 1 auto;
  }

  /* The link never shrinks or clips: the notice gives way to its 4em floor, then the left
     group shrinks. Its width: 0 keeps the notice's text out of this group's minimum, which
     is then the link and that floor; the two flex-grow rules give the notice the rest. */
  .right {
    flex: 1 1 auto;
    justify-content: flex-end;
    min-width: auto;
    gap: 12px;
  }

  .notice-text {
    flex: 1 1 auto;
    width: 0;
    min-width: 4em;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: right;
  }

  /* A block, so the facts end in an ellipsis; the spaces between its spans are the gaps. */
  .facts {
    display: block;
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .left > button,
  .left > .lint {
    flex: none;
  }

  /* .link.lint outranks .link's accent colour. */
  .lint,
  .link.lint {
    color: var(--lint-warning);
    font-weight: 600;
  }

  .lint-config {
    flex: 0 1000 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }

  .update {
    flex: none;
    font-weight: 600;
  }

  .link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 2px;
  }
</style>
