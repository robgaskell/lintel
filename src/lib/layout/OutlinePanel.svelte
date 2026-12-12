<script lang="ts">
  import { docs } from '../docs/store.svelte';
  import { docIdOfPanel } from '../editor/views';
  import { t } from '../i18n/index.svelte';
  import Outline from '../ui/Outline.svelte';
  import { outlineSources } from './outline.svelte';

  // One outline per window, for the active view in whichever group it is (Ruling 181).
  let { panelId }: { panelId: string | null } = $props();

  const source = $derived(panelId === null ? undefined : outlineSources.get(panelId));
  const title = $derived(panelId === null ? '' : (docs.get(docIdOfPanel(panelId))?.title ?? ''));
</script>

{#if panelId === null}
  <p class="note">{t('outline.noDocument')}</p>
{:else if source}
  {#key panelId}
    <Outline {title} headings={source.headings} activeLine={source.activeLine} onPick={(h) => source.pick(h)} />
  {/key}
{/if}

<style>
  .note {
    margin: 0;
    padding: 10px 14px;
    color: var(--sidebar-label);
    font-size: 12.5px;
  }
</style>
