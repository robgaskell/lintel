import { resolveLanguage, setUiLanguage } from '../i18n/index.svelte';
import { onSettingsChanged, settings, type Settings } from './settings.svelte';

/** Sets the UI language from the Language setting and the system's languages. */
export function applyUiLanguage(current: Settings): void {
  setUiLanguage(resolveLanguage(current.ui.language, navigator.languages));
}

/** Applies the Language setting now and after every settings change. Returns an unsubscribe. */
export function followUiLanguage(): () => void {
  applyUiLanguage(settings);
  return onSettingsChanged(applyUiLanguage);
}
