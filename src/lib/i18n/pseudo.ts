import type { Entry, Messages, Plural, Translation } from './types';

/**
 * The `en-XA` pseudo-language: every entry wrapped in ⟦…⟧ and 40 % longer, so text outside
 * the catalog, and text that would clip, shows. i18n.test.ts fails if app code imports it.
 */
export function pseudoLocalize(messages: Messages): Translation {
  return Object.fromEntries(Object.entries(messages).map(([key, entry]) => [key, pseudo(entry as Entry)])) as Translation;
}

function pseudo(entry: Entry): Entry {
  if (typeof entry === 'string') return wrap(entry);
  if (typeof entry === 'function') return (values) => wrap(entry(values));
  return Object.fromEntries(Object.entries(entry).map(([form, text]) => [form, wrap(text as string)])) as Plural;
}

function wrap(text: string): string {
  return `⟦${text}${'~'.repeat(Math.ceil(text.length * 0.4))}⟧`;
}
