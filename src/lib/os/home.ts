import { homeDir } from '@tauri-apps/api/path';

/**
 * The home folder, or '' when it cannot be found. Asked for on each call, not kept: it costs
 * one message to Rust, and a kept failure would never be tried again.
 */
export function homeFolder(): Promise<string> {
  return homeDir().catch((err: unknown) => {
    console.error('Could not find the home folder:', err);
    return '';
  });
}
