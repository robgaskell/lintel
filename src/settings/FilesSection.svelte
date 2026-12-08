<script lang="ts">
  import { t } from '../lib/i18n/index.svelte';
  import { uiErrorText } from '../lib/i18n/uiError';
  import { installCli, makeDefaultHandler, NoAnswerError } from '../lib/ipc';
  import { currentPlatform } from '../lib/os/platform';
  import { settings } from '../lib/settings/settings.svelte';
  import { save } from './save.svelte';

  const MAX_RECENT = 20;

  let draft = $state(String(settings.recentLimit));
  $effect(() => {
    draft = String(settings.recentLimit);
  });

  // Saved on blur or Enter, so typing 15 does not first rebuild the menu for 1 (Ruling 143).
  function commit() {
    const typed = draft.trim() === '' ? NaN : Number(draft);
    if (!Number.isFinite(typed)) {
      draft = String(settings.recentLimit);
      return;
    }
    const limit = Math.min(MAX_RECENT, Math.max(0, Math.round(typed)));
    draft = String(limit);
    if (limit !== settings.recentLimit) save({ recentLimit: limit });
  }

  // What Rust said, or which of Lintel's own messages to show, worded when shown so a message
  // on screen follows a change of language (Ruling 63).
  type Outcome =
    | { ok: boolean; from: 'rust'; said: unknown }
    | { ok: true; from: 'lintel'; key: 'settings.defaultApp.done' | 'settings.defaultApp.windows' }
    | { ok: false; from: 'lintel'; key: 'settings.files.noAnswer' };

  function outcomeText(outcome: Outcome | null): string {
    if (!outcome) return '';
    return outcome.from === 'rust' ? uiErrorText(outcome.said) : t(outcome.key);
  }

  // A menu name without its access-key mark: & marks the key and && is a literal &.
  function menuName(key: 'menu.file' | 'menu.openRecent'): string {
    return t(key).replace(/&(&?)/g, '$1');
  }

  let installing = $state(false);
  let installed = $state<Outcome | null>(null);
  let defaulting = $state(false);
  let defaulted = $state<Outcome | null>(null);

  async function outcome(action: () => Promise<Outcome>): Promise<Outcome> {
    try {
      return await action();
    } catch (err) {
      if (err instanceof NoAnswerError) return { ok: false, from: 'lintel', key: 'settings.files.noAnswer' };
      return { ok: false, from: 'rust', said: err };
    }
  }

  // aria-disabled, not disabled, keeps focus on a busy button, so clicks are ignored here.
  async function install() {
    if (installing) return;
    installing = true;
    installed = null;
    installed = await outcome(async () => ({ ok: true, from: 'rust', said: await installCli() }));
    installing = false;
  }

  async function makeDefault() {
    if (defaulting) return;
    defaulting = true;
    defaulted = null;
    defaulted = await outcome(async () => {
      await makeDefaultHandler();
      // Windows apps may not set the default, so Rust opened Default apps instead.
      return {
        ok: true,
        from: 'lintel',
        key: currentPlatform() === 'windows' ? 'settings.defaultApp.windows' : 'settings.defaultApp.done',
      };
    });
    defaulting = false;
  }
</script>

<div class="field">
  <label class="field-label" for="recent-limit">{t('settings.recentLimit')}</label>
  <input
    id="recent-limit"
    class="count"
    type="number"
    min="0"
    max={MAX_RECENT}
    step="1"
    value={draft}
    aria-describedby="recent-limit-hint"
    oninput={(e) => (draft = e.currentTarget.value)}
    onblur={commit}
    onkeydown={(e) => e.key === 'Enter' && commit()}
  />
  <span class="hint" id="recent-limit-hint"
    >{t('settings.recentLimitHint', { file: menuName('menu.file'), menu: menuName('menu.openRecent') })}</span
  >
</div>

<div class="field">
  <div class="action-row">
    <span>{t('settings.cli.lead')}</span>
    <button type="button" class="choice" aria-disabled={installing} aria-describedby="install-outcome" onclick={install}>
      {t('settings.cli.install')}
    </button>
  </div>
  <p id="install-outcome" class="hint outcome" class:failed={installed?.ok === false} role="status">{outcomeText(installed)}</p>
  <div class="action-row">
    <span>{t('settings.defaultApp.lead')}</span>
    <button type="button" class="choice" aria-disabled={defaulting} aria-describedby="default-outcome" onclick={makeDefault}>
      {t('settings.defaultApp.make')}
    </button>
  </div>
  <p id="default-outcome" class="hint outcome" class:failed={defaulted?.ok === false} role="status">{outcomeText(defaulted)}</p>
</div>

<style>
  .count {
    width: 80px;
  }

  .outcome {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .outcome:empty {
    display: none;
  }

  /* Names .hint too: SettingsApp's grey .hint rule is as specific and comes later. */
  .hint.outcome.failed {
    color: var(--lint-warning);
  }

  .action-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }
</style>
