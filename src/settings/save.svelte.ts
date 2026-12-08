import { t } from '../lib/i18n/index.svelte';
import { uiErrorText } from '../lib/i18n/uiError';
import { updateSettings, type SettingsPatch } from '../lib/settings/settings.svelte';
import { announce } from '../lib/ui/announce';

/** Why the last change this window could not save failed, as it was rejected; null after a good save. */
export const saveError = $state({ error: null as unknown });

/** The save problem SettingsApp shows, made at display time so it follows the language (Ruling 63). */
export function saveErrorText(): string {
  return saveError.error === null ? '' : t('settings.saveError', { error: uiErrorText(saveError.error) });
}

/** Saves a change from a Settings control. The window has no dialogs (Ruling 160). */
export function save(patch: SettingsPatch): void {
  track(updateSettings(patch));
}

/** Shows whether a save made some other way, such as a rule switch, failed. */
export function track(saving: Promise<void>): void {
  saving.then(
    () => (saveError.error = null),
    // Read on each failure, as the same message again changes nothing on screen (Ruling 69).
    (err) => {
      saveError.error = err;
      announce(saveErrorText(), 'assertive');
    },
  );
}
