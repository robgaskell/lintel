<script lang="ts">
  import { announceWhile } from './announceWhile.svelte';
  import { t } from '../i18n/index.svelte';

  let {
    version,
    onRestart,
    onLater,
    restarting = false,
  }: { version: string; onRestart: () => void; onLater: () => void; restarting?: boolean } = $props();

  announceWhile(() => t('a11y.updateReady', { version }));
</script>

<!-- Shared .banner rules, in the .notice colours: an update is no warning. -->
<div class="banner update-banner">
  <span class="banner-message">{t('a11y.updateReady', { version })}</span>
  <span class="banner-actions">
    <button type="button" class="banner-button" onclick={onLater}>{t('banner.later')}</button>
    <button type="button" class="banner-button banner-primary" disabled={restarting} onclick={onRestart}>{t('banner.restartNow')}</button>
  </span>
</div>

<style>
  .update-banner {
    --banner-bg: var(--chrome);
    --banner-line: var(--toolbar-border);
  }
</style>
