import { t } from '../i18n/index.svelte';
import { isMac } from '../os/platform';

/**
 * A shortcut as Lintel shows it: ⇧⌘Z on macOS, Ctrl+Shift+Z elsewhere. Key names come from the
 * catalog, as German keyboards say Strg (Ruling 55); macOS symbols are the same in every language.
 */
export function shortcut(key: string, { shift = false, mac = isMac() } = {}): string {
  if (mac) return `${shift ? '⇧' : ''}⌘${key}`;
  return [t('keys.ctrl'), ...(shift ? [t('keys.shift')] : []), key].join('+');
}
