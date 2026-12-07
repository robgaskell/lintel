<script lang="ts">
  import { a11yStrings } from '../a11y/strings';
  import { announceWhile } from './announceWhile.svelte';

  let {
    onLoad,
    onAlwaysLoad,
    onDismiss,
  }: { onLoad: () => void; onAlwaysLoad: () => void; onDismiss: () => void } = $props();

  announceWhile(() => a11yStrings.remoteImagesBlocked);
</script>

<div class="notice remote-images">
  <span class="text">{a11yStrings.remoteImagesBlocked}</span>
  <button type="button" class="action" onclick={onLoad}>Load images</button>
  <button type="button" class="action" onclick={onAlwaysLoad}>Always load</button>
  <button type="button" class="close" aria-label="Keep images blocked" title="Keep images blocked" onclick={onDismiss}>
    ×
  </button>
</div>

<style>
  .remote-images {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  button {
    flex: none;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    cursor: pointer;
  }

  .action {
    min-height: 24px;
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: 4px;
    color: var(--accent);
  }

  .close {
    color: var(--muted-strong);
    font-size: 14px;
    line-height: 1;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }
</style>
