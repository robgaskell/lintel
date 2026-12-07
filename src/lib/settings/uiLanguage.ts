import { resolveLanguage, setUiLanguage } from '../i18n/index.svelte';
import { onSettingsChanged, type Settings } from './settings.svelte';

/** Sets the UI language from the Language setting and the system's languages. */
export function applyUiLanguage(current: Settings): void {
  setUiLanguage(resolveLanguage(current.ui.language, navigator.languages));
}

/**
 * Call before settings load: uses the system's languages until then, so a Match-system user
 * sees no flash of English, and hears every change saved meanwhile. Returns an unsubscribe.
 */
export function followUiLanguage(): () => void {
  setUiLanguage(resolveLanguage('auto', navigator.languages));
  return onSettingsChanged(applyUiLanguage);
}
