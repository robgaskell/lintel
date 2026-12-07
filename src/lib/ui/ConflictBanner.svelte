<script lang="ts">
  import { announceWhile } from './announceWhile.svelte';
  import { t } from '../i18n/index.svelte';

  let { fileName, onKeep, onLoad }: { fileName: string; onKeep: () => void; onLoad: () => void } =
    $props();

  announceWhile(() => t('a11y.changedOnDisk', { fileName }), 'assertive');
</script>

<div class="banner">
  <span class="banner-message"><strong>{fileName} changed on disk</strong> while you have unsaved edits.</span>
  <!-- One row, so a later "Compare" button can join it (spec: room for a diff view). -->
  <span class="banner-actions">
    <button type="button" class="banner-button" onclick={onKeep}>Keep my edits</button>
    <button type="button" class="banner-button banner-primary" onclick={onLoad}>Load disk version</button>
  </span>
</div>
