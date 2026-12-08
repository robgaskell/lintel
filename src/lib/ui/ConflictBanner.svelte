<script lang="ts">
  import { announceWhile } from './announceWhile.svelte';
  import { t, tParts } from '../i18n/index.svelte';

  let { fileName, onKeep, onLoad }: { fileName: string; onKeep: () => void; onLoad: () => void } =
    $props();

  announceWhile(() => t('a11y.changedOnDisk', { fileName }), 'assertive');
</script>

<div class="banner">
  <span class="banner-message"
    >{#each tParts('banner.conflict', { fileName }) as part, i (i)}{#if part.slot === 'strong'}<strong>{part.text}</strong
        >{:else}{part.text}{/if}{/each}</span
  >
  <!-- One row, so a later "Compare" button can join it (spec: room for a diff view). -->
  <span class="banner-actions">
    <button type="button" class="banner-button" onclick={onKeep}>{t('banner.keepMine')}</button>
    <button type="button" class="banner-button banner-primary" onclick={onLoad}>{t('banner.loadDisk')}</button>
  </span>
</div>
