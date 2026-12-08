<script lang="ts">
  import type { ViewMode } from '../lib/docs/store.svelte';
  import { settings } from '../lib/settings/settings.svelte';
  import { t } from '../lib/i18n/index.svelte';
  import type { Messages } from '../lib/i18n/types';
  import { save } from './save.svelte';

  const modes: { id: ViewMode; label: keyof Messages }[] = [
    { id: 'edit', label: 'settings.defaultMode.edit' },
    { id: 'split', label: 'settings.defaultMode.split' },
    { id: 'read', label: 'settings.defaultMode.read' },
  ];
</script>

<div class="field">
  <h3 class="field-label" id="default-mode-label">{t('settings.defaultMode.heading')}</h3>
  <div class="choices" role="group" aria-labelledby="default-mode-label">
    {#each modes as mode (mode.id)}
      <button
        type="button"
        class="choice"
        aria-pressed={settings.defaultMode === mode.id}
        onclick={() => save({ defaultMode: mode.id })}>{t(mode.label)}</button
      >
    {/each}
  </div>
</div>
