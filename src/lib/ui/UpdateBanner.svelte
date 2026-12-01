<script lang="ts">
  let {
    version,
    onRestart,
    onLater,
    restarting = false,
  }: { version: string; onRestart: () => void; onLater: () => void; restarting?: boolean } = $props();
</script>

<!-- Shared .banner rules, in the .notice colours: an update is no warning. -->
<div class="banner update-banner" role="status">
  <span class="banner-message">Lintel {version} is ready to install.</span>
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
