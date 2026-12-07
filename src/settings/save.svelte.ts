import { updateSettings, type SettingsPatch } from '../lib/settings/settings.svelte';
import { announce } from '../lib/ui/announce';

/** The last change this window could not save; SettingsApp shows it. */
export const saveError = $state({ message: '' });

/** Saves a change from a Settings control. The window has no dialogs (Ruling 160). */
export function save(patch: SettingsPatch): void {
  track(updateSettings(patch));
}

/** Shows whether a save made some other way, such as a rule switch, failed. */
export function track(saving: Promise<void>): void {
  saving.then(
    () => (saveError.message = ''),
    // Read on each failure, as the same message again changes nothing on screen (Ruling 69).
    (err) => {
      saveError.message = `Could not save: ${err instanceof Error ? err.message : err}`;
      announce(saveError.message, 'assertive');
    },
  );
}
