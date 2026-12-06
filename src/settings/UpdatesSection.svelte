<script lang="ts">
  import { onMount } from 'svelte';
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

  let update = $state<UpdateState | null>(null);
  let askError = $state('');
  // Shown instead of the last result until the state next changes.
  let note = $state('');
  const busy = $derived(
    update?.status === 'checking' || update?.status === 'downloading' || update?.status === 'installing',
  );

  // While a window runs its quit prompts, a second Restart now could install twice.
  let roundRunning = $state(false);
  // Rust reports `checking` a moment after the request, so a fast second click would ask twice.
  let checkSending = $state(false);

  onMount(() => {
    const stopUpdates = followUpdatesInSettings((state) => {
      update = state;
      note = '';
    });
    const stopRounds = followQuitRounds((running) => (roundRunning = running));
    const stopRefusals = followRestartRefusals(() => (askError = 'Open a document window, then try again.'));
    return () => {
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
    try {
      await checkForUpdates();
    } catch (err) {
      askError = `Could not check for updates: ${err}`;
    } finally {
      checkSending = false;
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
      checked={settings.updates.autoCheck}
      onchange={(e) => save({ updates: { autoCheck: e.currentTarget.checked } })}
    />
    Check for updates automatically
  </label>
  <span class="hint">Lintel checks GitHub once a day and downloads an update in the background.</span>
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
