<script lang="ts">
  import { onMount } from 'svelte';

  let {
    title,
    message,
    confirm,
    cancel,
    onAnswer,
  }: { title: string; message: string; confirm: string; cancel: string; onAnswer: (confirmed: boolean) => void } = $props();

  const uid = $props.id();
  let cancelButton = $state<HTMLButtonElement>();
  let confirmButton = $state<HTMLButtonElement>();

  // Cancel is the default, so Enter at once cancels (spec item 14).
  onMount(() => cancelButton?.focus());

  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onAnswer(false);
    } else if (event.key === 'Tab') {
      // Two buttons: Tab and Shift+Tab each go to the other one.
      event.preventDefault();
      (document.activeElement === cancelButton ? confirmButton : cancelButton)?.focus();
    }
  }
</script>

<!-- A press on the backdrop would move focus out of the dialog. -->
<div class="backdrop" role="presentation" onmousedown={(event) => event.preventDefault()}>
  <div
    class="dialog"
    role="alertdialog"
    aria-modal="true"
    aria-labelledby="{uid}-title"
    aria-describedby={message ? `${uid}-message` : undefined}
    tabindex="-1"
    onkeydown={onKeydown}
  >
    <h2 id="{uid}-title">{title}</h2>
    {#if message}
      <p id="{uid}-message">{message}</p>
    {/if}
    <div class="buttons">
      <button type="button" bind:this={cancelButton} onclick={() => onAnswer(false)}>{cancel}</button>
      <button type="button" class="confirm" bind:this={confirmButton} onclick={() => onAnswer(true)}>{confirm}</button>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    /* Above every other layer, dockview's drop target (9999) included (Ruling 138 F3). */
    z-index: 10000;
    display: flex;
    justify-content: center;
    box-sizing: border-box;
    padding: 16px;
    overflow: auto;
    background: rgb(0 0 0 / 0.25);
  }

  /* Auto margins centre it. Unlike align-items: center, they never push its top out of
     reach when it is taller than the window, so it scrolls whole (WCAG 1.4.10). */
  .dialog {
    flex: none;
    box-sizing: border-box;
    margin: auto;
    width: min(420px, calc(100vw - 32px));
    padding: 18px 20px 16px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    box-shadow: var(--lint-card-shadow);
    color: var(--text);
    color-scheme: var(--scheme);
    font-size: 13px;
  }

  h2 {
    margin: 0 0 8px;
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0 0 4px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }

  button {
    min-width: 24px;
    min-height: 28px;
    padding: 4px 14px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--inset);
    color: var(--text);
    font: inherit;
  }

  button.confirm {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--bg);
    font-weight: 600;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
