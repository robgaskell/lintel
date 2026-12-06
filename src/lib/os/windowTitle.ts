import { getCurrentWindow } from '@tauri-apps/api/window';

// Every document window opens titled Lintel. Skipping an unchanged title means a restored
// window says its tab title once, not "Lintel" first.
let shown = 'Lintel';

export function syncWindowTitle(title: string): void {
  if (title === shown) return;
  shown = title;
  getCurrentWindow()
    .setTitle(title)
    .catch((err) => console.error('Could not set the window title:', err));
}
