<script lang="ts">
  import { a11yStrings } from '../a11y/strings';
  import { announceWhile } from './announceWhile.svelte';

  let {
    version,
    onRestart,
    onLater,
    restarting = false,
  }: { version: string; onRestart: () => void; onLater: () => void; restarting?: boolean } = $props();

  announceWhile(() => a11yStrings.updateReady(version));
</script>

<!-- Shared .banner rules, in the .notice colours: an update is no warning. -->
<div class="banner update-banner">
  <span class="banner-message">{a11yStrings.updateReady(version)}</span>
  <span class="banner-actions">
    <button type="button" class="banner-button" onclick={onLater}>Later</button>
    <button type="button" class="banner-button banner-primary" disabled={restarting} onclick={onRestart}>Restart now</button>
  </span>
</div>

<style>
  .update-banner {
    --banner-bg: var(--chrome);
    --banner-line: var(--toolbar-border);
    --banner-button-line: var(--border);
  }
</style>
