<script lang="ts">
  import type { ViewMode } from '../docs/store.svelte';
  import { isMac } from '../os/platform';
  import { t } from '../i18n/index.svelte';
  import { tip } from './tip';

  let { mode, onChange }: { mode: ViewMode; onChange: (m: ViewMode) => void } = $props();

  // Keys, read in the markup, so a language change relabels the buttons (Ruling 43).
  const modes = [
    { value: 'edit', label: 'toolbar.modeEdit', key: '1' },
    { value: 'split', label: 'toolbar.modeSplit', key: '2' },
    { value: 'read', label: 'toolbar.modeRead', key: '3' },
  ] as const satisfies readonly { value: ViewMode; label: string; key: string }[];
  const mod = isMac() ? '⌘' : 'Ctrl+';
</script>

<div class="mode-switch" role="group" aria-label={t('toolbar.viewMode')}>
  {#each modes as m (m.value)}
    <button
      type="button"
      aria-pressed={mode === m.value}
      title={tip(t(m.label), `${mod}${m.key}`)}
      onmousedown={(e) => e.preventDefault()}
      onclick={() => onChange(m.value)}>{t(m.label)}</button
    >
  {/each}
</div>

<style>
  .mode-switch {
    display: flex;
    padding: 2px;
    background: var(--mode-bg);
    border-radius: 8px;
  }

  button {
    height: 28px;
    padding: 0 12px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    font: inherit;
    color: var(--mode-text);
  }

  button[aria-pressed='true'] {
    background: var(--mode-selected-bg);
    font-weight: 600;
    /* Accent text on the accent tint falls below 4.5:1 in light. */
    color: var(--text);
    box-shadow: var(--mode-selected-shadow);
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
</style>
