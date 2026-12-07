<script lang="ts">
  import { runHistory, type MenuHandlers } from '../os/menu';
  import { isMac } from '../os/platform';
  import { tip } from './tip';
  import { t } from '../i18n/index.svelte';

  let {
    handlers,
    canSplit,
    outlineVisible,
  }: { handlers: MenuHandlers; canSplit: boolean; outlineVisible: boolean } = $props();

  // A shortcut only where the menu item has one (Ruling 1), in the mode switch's form (Ruling 11).
  // Elsewhere the modifiers follow the order the Windows menu shows them in.
  const mac = isMac();
  const cmd = mac ? '⌘' : 'Ctrl+';
  const redoKeys = mac ? '⇧⌘Z' : 'Ctrl+Shift+Z';

  // Any press in the row, greyed buttons, dividers and gaps included, leaves focus in the
  // editor or find field, so typing carries on and Undo acts there.
  function keepFocus(event: MouseEvent) {
    event.preventDefault();
  }
</script>

<!-- The row only cancels presses; its buttons take focus from the keyboard. -->
<!-- svelte-ignore a11y_interactive_supports_focus -->
<div class="window-toolbar" role="toolbar" aria-label={t('toolbar.window')} onmousedown={keepFocus}>
  <button type="button" aria-label={t('toolbar.new')} title={tip(t('toolbar.new'), `${cmd}N`)} onclick={() => handlers.newDoc()}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"></path><path d="M14 3v5h5M12 11v6M9 14h6"></path></svg>
  </button>
  <button type="button" aria-label={t('toolbar.open')} title={tip(t('toolbar.open'), `${cmd}O`)} onclick={() => handlers.open()}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"></path></svg>
  </button>
  <button type="button" aria-label={t('toolbar.save')} title={tip(t('toolbar.save'), `${cmd}S`)} onclick={() => handlers.save()}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"></path><path d="M7 3v5h8M7 21v-7h10v7"></path></svg>
  </button>
  <span class="divider" aria-hidden="true"></span>
  <button type="button" aria-label={t('toolbar.undo')} title={tip(t('toolbar.undo'), `${cmd}Z`)} onclick={() => void runHistory('undo')}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"></path><path d="M4 9h11a5 5 0 0 1 0 10h-3"></path></svg>
  </button>
  <button type="button" aria-label={t('toolbar.redo')} title={tip(t('toolbar.redo'), redoKeys)} onclick={() => void runHistory('redo')}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14l5-5-5-5"></path><path d="M20 9H9a5 5 0 0 0 0 10h3"></path></svg>
  </button>
  <span class="divider" aria-hidden="true"></span>
  <button type="button" aria-label={t('toolbar.splitRight')} title={tip(t('toolbar.splitRight'), `${cmd}\\`)} aria-disabled={!canSplit} onclick={() => canSplit && handlers.split('right')}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="1.5"></rect><path d="M12 4v16"></path></svg>
  </button>
  <button type="button" aria-label={t('toolbar.splitDown')} title={tip(t('toolbar.splitDown'))} aria-disabled={!canSplit} onclick={() => canSplit && handlers.split('below')}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="1.5"></rect><path d="M3 12h18"></path></svg>
  </button>
  <span class="divider" aria-hidden="true"></span>
  <button type="button" aria-label={t('toolbar.outline')} title={tip(t('toolbar.outline'))} aria-pressed={outlineVisible} onclick={() => handlers.toggleOutline()}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M8 12h12M12 18h8"></path></svg>
  </button>
</div>

<style>
  /* Sizes, spacing, hover and focus copy the formatting bar in Toolbar.svelte (spec F2 exception). */
  .window-toolbar {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    flex-wrap: wrap;
    padding: 6px 12px;
    background: var(--chrome);
    border-bottom: 1px solid var(--toolbar-border);
  }

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 30px;
    padding: 0;
    /* Clear until pressed, so pressing does not change the size. */
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--toolbar-icon);
    font: inherit;
  }

  button:hover:not([aria-disabled='true']) {
    background: var(--toolbar-hover);
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  /* Ruling 6: the formatting bar has no disabled or pressed state to copy. aria-disabled, not
     disabled: Chrome sends a disabled button no mousedown, so it would take focus away. */
  button[aria-disabled='true'] {
    opacity: 0.4;
  }

  button[aria-pressed='true'] {
    border-color: var(--control-border);
    background: var(--hover);
    color: var(--accent);
  }

  .divider {
    width: 1px;
    height: 18px;
    margin: 0 6px;
    background: var(--toolbar-divider);
  }
</style>
