<script lang="ts">
  import { t } from '../i18n/index.svelte';

  // Every mode's panel is given the active panel; Files does not use it yet.
  let {}: { panelId: string | null } = $props();
</script>

<p class="note">{t('files.noFolder')}</p>

<style>
  .note {
    margin: 0;
    padding: 10px 14px;
    color: var(--sidebar-label);
    font-size: 12.5px;
  }
</style>
