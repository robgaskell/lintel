import { getCurrentWindow } from '@tauri-apps/api/window';

export function syncWindowTitle(title: string): void {
  getCurrentWindow()
    .setTitle(title)
    .catch((err) => console.error('Could not set the window title:', err));
}
