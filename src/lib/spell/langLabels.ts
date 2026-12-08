import { t } from '../i18n/index.svelte';
import type { SpellLang } from '../ipc';

// Whole entries per spelling language, so each state reads as one sentence (Ruling 2).
export function langName(lang: SpellLang): string {
  return t(lang === 'en-US' ? 'spell.langNameUS' : 'spell.langNameUK');
}

export function langUnknown(lang: SpellLang, code: string): string {
  return t(lang === 'en-US' ? 'spell.langUnknownUS' : 'spell.langUnknownUK', { code });
}

export function pickerLabel(lang: SpellLang): string {
  return t(lang === 'en-US' ? 'spell.pickerLabelUS' : 'spell.pickerLabelUK');
}

export function pickerLabelUnknown(lang: SpellLang, code: string): string {
  return t(lang === 'en-US' ? 'spell.pickerLabelUnknownUS' : 'spell.pickerLabelUnknownUK', { code });
}
