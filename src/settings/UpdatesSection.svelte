<script lang="ts">
  import { onMount, tick } from 'svelte';
  import {
    checkForUpdates,
    followQuitRounds,
    followRestartRefusals,
    followUpdatesInSettings,
    restartFromSettings,
    type UpdateState,
  } from '../lib/os/updater';
  import { settings } from '../lib/settings/settings.svelte';
  import { save } from './save.svelte';
  import { SECTION_HEADING_ID } from './settingsWindow';

  const CHECK_GIVE_UP_MS = 10_000;

  let update = $state<UpdateState | null>(null);
  let askError = $state('');
  // Shown instead of the last result until the state next changes.
  let note = $state('');
  const busy = $derived(
    update?.status === 'checking' || update?.status === 'downloading' || update?.status === 'installing',
  );

  // While a window runs its quit prompts, a second Restart now could install twice.
  let roundRunning = $state(false);
  // Set by Check now until Rust's next update state, a failed request, or the give-up timer.
  let checkSending = $state(false);
  let checkGiveUp: ReturnType<typeof setTimeout> | undefined;

  let restartButton = $state<HTMLButtonElement>();
  // Set when an install took Restart now away while it had focus.
  let restartLostFocus = false;

  onMount(() => {
    const stopUpdates = followUpdatesInSettings((state) => {
      const restartHadFocus = restartButton !== undefined && document.activeElement === restartButton;
      update = state;
      note = '';
      stopCheckSending();
      void keepRestartFocus(restartHadFocus);
    });
    const stopRounds = followQuitRounds((running) => (roundRunning = running));
    const stopRefusals = followRestartRefusals(() => (askError = 'Open a document window, then try again.'));
    return () => {
      clearTimeout(checkGiveUp);
      stopUpdates();
      stopRounds();
      stopRefusals();
    };
  });

  // aria-disabled, not disabled, keeps focus on a busy button, so clicks are ignored here.
  async function checkNow() {
    if (busy || checkSending) return;
    askError = '';
    // A downloaded update is not checked again (Ruling 349).
    if (update?.status === 'ready') {
      note = readyText(update.version);
      return;
    }
    checkSending = true;
    checkGiveUp = setTimeout(stopCheckSending, CHECK_GIVE_UP_MS);
    try {
      await checkForUpdates();
    } catch (err) {
      askError = `Could not check for updates: ${err}`;
      stopCheckSending();
    }
  }

  function stopCheckSending() {
    checkSending = false;
    clearTimeout(checkGiveUp);
  }

  // Restart now leaves the page while an update installs, and a failed install brings it back.
  async function keepRestartFocus(restartHadFocus: boolean) {
    await tick();
    if (restartHadFocus && !restartButton) {
      restartLostFocus = true;
      document.getElementById(SECTION_HEADING_ID)?.focus();
    } else if (update?.status !== 'installing' && update?.status !== 'ready') {
      restartLostFocus = false;
    } else if (restartLostFocus && restartButton) {
      restartLostFocus = false;
      const focused = document.activeElement;
      if (focused === document.body || focused?.id === SECTION_HEADING_ID) restartButton.focus();
    }
  }

  // A document window runs the quit prompts, then Rust installs (spec item 4b).
  async function restartNow() {
    if (roundRunning) return;
    askError = '';
    try {
      await restartFromSettings();
    } catch (err) {
      askError = `Could not restart Lintel: ${err}`;
    }
  }

  function readyText(version: string | null): string {
    return `Lintel ${version} is ready to install.`;
  }

  function lastResult(state: UpdateState): string {
    switch (state.status) {
      case 'checking':
        return 'Checking for updates…';
      case 'downloading':
        return `Downloading Lintel ${state.version}…`;
      case 'ready':
        return readyText(state.version);
      case 'installing':
        return `Installing Lintel ${state.version}…`;
      case 'error':
        return state.error ?? 'The last check failed.';
      case 'none':
        return state.lastChecked === null
          ? 'Not checked yet.'
          : `Lintel is up to date. Last checked ${new Date(state.lastChecked).toLocaleString()}.`;
    }
  }
</script>

<div class="field">
  <span class="field-label">Version</span>
  <span>{update ? `Lintel ${update.appVersion}` : ''}</span>
</div>

<div class="field">
  <label class="switch-row">
    <input
      type="checkbox"
      role="switch"
      aria-describedby="auto-check-hint"
      checked={settings.updates.autoCheck}
      onchange={(e) => save({ updates: { autoCheck: e.currentTarget.checked } })}
    />
    Check for updates automatically
  </label>
  <span class="hint" id="auto-check-hint">Lintel checks GitHub once a day and downloads an update in the background.</span>
</div>

<div class="field">
  <div>
    <button type="button" class="choice banner-button" aria-disabled={busy || checkSending} aria-describedby="update-result" onclick={checkNow}>
      Check now
    </button>
    {#if update?.status === 'ready'}
      <button
        type="button"
        class="banner-primary restart"
        aria-disabled={roundRunning}
        bind:this={restartButton}
        aria-describedby="update-result"
        onclick={restartNow}>Restart now</button
      >
    {/if}
  </div>
  <p id="update-result" class="hint result" class:failed={update?.status === 'error' || askError !== ''} role="status">{askError || note || (update ? lastResult(update) : '')}</p>
</div>

<style>
  .switch-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .switch-row input {
    margin: 0;
    accent-color: var(--accent);
  }

  /* The look is .banner-primary; the size matches "Check now" beside it. */
  .restart {
    height: 32px;
    margin-left: 8px;
    padding: 0 14px;
  }

  .result {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .result:empty {
    display: none;
  }

  /* Names .hint too: SettingsApp's grey .hint rule is as specific and comes later. */
  .hint.result.failed {
    color: var(--lint-warning);
  }
</style>
