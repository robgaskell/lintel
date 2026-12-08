import { enRules } from '../i18n/en.rules';
import { t } from '../i18n/index.svelte';
import type { LintIssue } from './lint';

type RuleKey = keyof typeof enRules;

function isRuleKey(key: string): key is RuleKey {
  return Object.hasOwn(enRules, key);
}

/**
 * A rule's description in the UI language. A rule the catalog lacks, as after a markdownlint
 * upgrade before the generator runs, shows `fallback`: markdownlint's own description.
 */
export function ruleDescription(id: string, fallback: string = id): string {
  const key = `lint.rules.${id}`;
  return isRuleKey(key) ? t(key) : fallback;
}

/** The text the lint card, the lint list and the editor show for `issue`. */
export function issueMessage(issue: LintIssue): string {
  const description = ruleDescription(issue.rule, issue.description);
  return issue.detail === null ? description : t('lint.issueWithDetail', { description, detail: issue.detail });
}
