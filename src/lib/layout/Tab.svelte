<script lang="ts" module>
  type Listen = (listener: () => void) => { dispose(): void };

  /** The dockview events after which its tab may hold the bare title again. */
  export interface TabApi {
    onDidTitleChange: Listen;
    // Any move of this panel, within its group or to another (Ruling 198).
    onDidMove: Listen;
  }
</script>

<script lang="ts">
  import { tabName } from '../a11y/names';
  import { isDirty, type DocState } from '../docs/store.svelte';
  import { t } from '../i18n/index.svelte';

  let {
    doc,
    panelId,
    onClose,
    api,
  }: { doc: DocState; panelId: string; onClose: () => void; api: TabApi | null } = $props();

  const dirty = $derived(isDirty(doc));

  let root: HTMLDivElement | undefined = $state();

  // Only dockview's role="tab" wrapper is named; an overflow-list row has no api (Ruling 150).
  function nameTab() {
    if (api) root?.closest('.dv-tab[role="tab"]')?.setAttribute('aria-label', tabName(doc));
  }

  $effect(nameTab);

  // dockview writes the bare title on a title change, and into the new tab it builds for a
  // move, after these events fire; so name the tab again once it is done.
  $effect(() => {
    if (!api) return;
    const later = () => queueMicrotask(nameTab);
    const listeners = [api.onDidTitleChange(later), api.onDidMove(later)];
    return () => listeners.forEach((listener) => listener.dispose());
  });

  // Set while the pointer is down on the close mark, so only a real press closes.
  let armed = false;
  let closedByPointer = false;
</script>

<div bind:this={root} class="lintel-tab" class:is-dirty={dirty} data-panel-id={panelId} data-doc-id={doc.id} title={doc.path ?? doc.title}>
  {#if doc.pinned}
    <svg class="pin" aria-label={t('tab.pinned')} role="img" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 17v5" /><path d="M9 10.76V6h6v4.76l2 3.24H7z" /><path d="M8 3h8" />
    </svg>
  {/if}
  <span class="name">{doc.title}</span>
  {#if doc.external === 'updated'}
    <span class="badge updated">{t('tab.updated')}</span>
  {:else if doc.external === 'deleted'}
    <span class="badge deleted">{t('tab.deletedOnDisk')}</span>
  {:else if doc.external === 'conflict'}
    <span class="badge conflict">{t('tab.changedOnDisk')}</span>
  {/if}
  {#if dirty}
    <span class="dirty" role="img" aria-label={t('tab.unsaved')}></span>
  {/if}
  {#if !doc.pinned}
    <!-- Not a button: WebKit sends an accessibility press on the tab to a native control
         inside it, which closed the tab. Hidden from assistive tech and closed by pointer only;
         Cmd+W, Delete and the tab menu close it from the keyboard (Rulings 135, 171).
         Stopping pointerdown keeps dockview from dragging or activating the tab. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <span
      class="close"
      aria-hidden="true"
      onpointerdown={(e) => {
        e.stopPropagation();
        armed = e.button === 0;
      }}
      onpointerleave={() => (armed = false)}
      onpointerup={() => {
        if (!armed) return;
        armed = false;
        closedByPointer = true;
        onClose();
      }}
      onclick={(e) => {
        // A click with no press (an accessibility press) goes on to select the tab.
        if (!closedByPointer) return;
        closedByPointer = false;
        e.stopPropagation();
      }}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </span>
  {/if}
</div>

<style>
  .lintel-tab {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 100%;
    white-space: nowrap;
  }

  .pin {
    flex-shrink: 0;
  }

  .badge {
    flex-shrink: 0;
    font-size: 11px;
    font-weight: 600;
  }

  .updated {
    color: var(--tab-updated);
  }

  .deleted,
  .conflict {
    color: var(--tab-deleted);
  }

  .dirty,
  .close {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
  }

  .dirty {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .dirty::before {
    content: '';
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--muted-strong);
  }

  .close {
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    color: var(--tab-close);
    cursor: pointer;
  }

  .close:hover {
    background: var(--tab-close-hover-bg);
    color: var(--text);
  }

  /* A dirty tab shows the dot in the close button's place until hovered. */
  .is-dirty .close {
    display: none;
  }

  .is-dirty:hover .dirty {
    display: none;
  }

  .is-dirty:hover .close {
    display: flex;
  }
</style>
