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
  import { t, uiLanguage } from '../lib/i18n/index.svelte';
  import { rejectionText, uiErrorText } from '../lib/i18n/uiError';
  import { settings } from '../lib/settings/settings.svelte';
  import { save } from './save.svelte';
  import { SECTION_HEADING_ID } from './settingsWindow';

  const CHECK_GIVE_UP_MS = 10_000;

  // Kinds and values, not text, so a message on screen follows a change of language (Ruling 63).
  // `error` is the bridge's own text when a request cannot reach Rust (Ruling 74).
  type AskError =
    | { key: 'settings.updates.noWindow' }
    | { key: 'settings.updates.checkFailed' | 'settings.updates.restartFailed'; error: string };

  let update = $state<UpdateState | null>(null);
  let askError = $state<AskError | null>(null);
  // The ready version, shown instead of the last result until the state next changes.
  let note = $state<{ version: string | null } | null>(null);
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
      note = null;
      stopCheckSending();
      void keepRestartFocus(restartHadFocus);
    });
    const stopRounds = followQuitRounds((running) => (roundRunning = running));
    const stopRefusals = followRestartRefusals(() => (askError = { key: 'settings.updates.noWindow' }));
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
    askError = null;
    // A downloaded update is not checked again (Ruling 349).
    if (update?.status === 'ready') {
      note = { version: update.version };
      return;
    }
    checkSending = true;
    checkGiveUp = setTimeout(stopCheckSending, CHECK_GIVE_UP_MS);
    try {
      await checkForUpdates();
    } catch (err) {
      askError = { key: 'settings.updates.checkFailed', error: rejectionText(err) };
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
    askError = null;
    try {
      await restartFromSettings();
    } catch (err) {
      askError = { key: 'settings.updates.restartFailed', error: rejectionText(err) };
    }
  }

  function shownResult(): string {
    if (askError) return t(askError.key, 'error' in askError ? { error: askError.error } : {});
    if (note) return readyText(note.version);
    return update ? lastResult(update) : '';
  }

  // A version is a name, so it is passed as a string and never grouped.
  function readyText(version: string | null): string {
    return t('settings.updates.ready', { version: String(version) });
  }

  function lastResult(state: UpdateState): string {
    const version = String(state.version);
    switch (state.status) {
      case 'checking':
        return t('settings.updates.checking');
      case 'downloading':
        return t('settings.updates.downloading', { version });
      case 'ready':
        return readyText(state.version);
      case 'installing':
        return t('settings.updates.installing', { version });
      case 'error':
        return state.error ? uiErrorText(state.error) : t('settings.updates.lastFailed');
      case 'none':
        return state.lastChecked === null
          ? t('settings.updates.notChecked')
          : t('settings.updates.upToDate', { date: checkedAt(state.lastChecked) });
    }
  }

  // In the UI language (Ruling 61). The system's own format when it speaks that language too,
  // so an English UI on a UK system still shows 08/12/2026.
  function checkedAt(time: number): string {
    const system = Intl.DateTimeFormat().resolvedOptions().locale;
    const same = new Intl.Locale(system).language === new Intl.Locale(uiLanguage.tag).language;
    return new Date(time).toLocaleString(same ? system : uiLanguage.tag);
  }
</script>

<div class="field">
  <span class="field-label">{t('settings.updates.versionLabel')}</span>
  <span>{update ? t('settings.updates.version', { version: update.appVersion }) : ''}</span>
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
    {t('settings.updates.autoCheck')}
  </label>
  <span class="hint" id="auto-check-hint">{t('settings.updates.autoCheckHint')}</span>
</div>

<div class="field">
  <div>
    <button type="button" class="choice banner-button" aria-disabled={busy || checkSending} aria-describedby="update-result" onclick={checkNow}>
      {t('settings.updates.checkNow')}
    </button>
    {#if update?.status === 'ready'}
      <button
        type="button"
        class="banner-primary restart"
        aria-disabled={roundRunning}
        bind:this={restartButton}
        aria-describedby="update-result"
        onclick={restartNow}>{t('settings.updates.restartNow')}</button
      >
    {/if}
  </div>
  <p id="update-result" class="hint result" class:failed={update?.status === 'error' || askError !== null} role="status">{shownResult()}</p>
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
