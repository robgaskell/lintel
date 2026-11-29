<script lang="ts">
  let {
    version,
    onRestart,
    onLater,
    restarting = false,
  }: { version: string; onRestart: () => void; onLater: () => void; restarting?: boolean } = $props();
</script>

<!-- Laid out as ConflictBanner, in the colours of the .notice banners: an update is no warning. -->
<div class="update-banner" role="status">
  <span class="message">Lintel {version} is ready to install.</span>
  <span class="actions">
    <button type="button" class="later" onclick={onLater}>Later</button>
    <button type="button" class="restart" disabled={restarting} onclick={onRestart}>Restart now</button>
  </span>
</div>

<style>
  .update-banner {
    display: flex;
    flex: none;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 16px;
    background: var(--chrome);
    border-bottom: 1px solid var(--toolbar-border);
    color: var(--text);
    font-size: 13px;
  }

  /* The buttons stay on one line; a narrow window wraps the message instead. */
  .message {
    flex: 1 1 auto;
    min-width: 0;
  }

  .actions {
    display: flex;
    flex: none;
    flex-wrap: nowrap;
    gap: 8px;
  }

  button {
    white-space: nowrap;
    height: 30px;
    padding: 0 12px;
    border-radius: 6px;
    font: inherit;
    cursor: pointer;
  }

  .later {
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
  }

  .restart {
    border: 0;
    background: var(--accent);
    color: var(--bg);
    font-weight: 600;
  }

  .restart:disabled {
    opacity: 0.6;
    cursor: default;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
