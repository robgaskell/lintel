<script lang="ts">
  import { announceWhile } from './announceWhile.svelte';
  import { t } from '../i18n/index.svelte';

  let {
    onLoad,
    onAlwaysLoad,
    onDismiss,
  }: { onLoad: () => void; onAlwaysLoad: () => void; onDismiss: () => void } = $props();

  announceWhile(() => t('a11y.remoteImagesBlocked'));
</script>

<div class="notice remote-images">
  <span class="text">{t('a11y.remoteImagesBlocked')}</span>
  <button type="button" class="action" onclick={onLoad}>{t('banner.loadImages')}</button>
  <button type="button" class="action" onclick={onAlwaysLoad}>{t('banner.alwaysLoad')}</button>
  <button type="button" class="close" aria-label={t('banner.keepBlocked')} title={t('banner.keepBlocked')} onclick={onDismiss}>
    ×
  </button>
</div>

<style>
  /* In a narrow pane, such as Split's preview, the buttons drop below the text. */
  .remote-images {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }

  .text {
    flex: 1 1 14em;
    min-width: 0;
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
    min-width: 24px;
    min-height: 24px;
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
