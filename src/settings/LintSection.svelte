<script lang="ts">
  import { LINT_RULES } from '../lib/lint/rules';
  import { ruleKey } from '../lib/lint/ruleNames';
  import { ruleDescription } from '../lib/lint/ruleText';
  import { ruleIsOn, setRuleOn } from '../lib/lint/ruleSettings';
  import { t } from '../lib/i18n/index.svelte';
  import { settings } from '../lib/settings/settings.svelte';
  import { save, track } from './save.svelte';
</script>

<div class="field">
  <label class="switch-row">
    <input
      type="checkbox"
      role="switch"
      aria-describedby="lint-folder-hint"
      checked={settings.lint.enabled}
      onchange={(e) => save({ lint: { enabled: e.currentTarget.checked } })}
    />
    {t('settings.lint.enabled')}
  </label>
</div>

<div class="field">
  <h3 class="field-label" id="lint-rules-label">{t('settings.lint.rulesHeading')}</h3>
  <p class="hint note" id="lint-folder-hint">{t('settings.lint.folderHint')}</p>
  <ul class="rules" aria-labelledby="lint-rules-label">
    {#each LINT_RULES as rule (rule.id)}
      <li>
        <label class="switch-row">
          <input
            type="checkbox"
            role="switch"
            aria-describedby="rule-{rule.id}"
            checked={ruleIsOn(settings.lint.rules, rule)}
            onchange={(e) => track(setRuleOn(ruleKey(rule), e.currentTarget.checked))}
          />
          <span class="rule-name">{rule.id} {ruleKey(rule)}</span>
        </label>
        <span class="hint" id="rule-{rule.id}">{ruleDescription(rule.id)}</span>
      </li>
    {/each}
  </ul>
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

  .rules {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .rules li {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .note {
    margin: 0 0 10px;
  }

  .rules .hint {
    padding-left: 21px;
  }

  .rule-name {
    font-family: var(--font-edit);
    font-size: 12px;
  }
</style>
