import { getCurrentWindow } from '@tauri-apps/api/window';

// Every document window opens titled Lintel. Skipping an unchanged title means a restored
// window says its tab title once, not "Lintel" first.
let shown: string | null = 'Lintel';

export function syncWindowTitle(title: string): void {
  if (title === shown) return;
  // Kept before setTitle settles, so a quick switch back is not skipped; a failure forgets it
  // so the next call tries again (Ruling 185).
  shown = title;
  getCurrentWindow()
    .setTitle(title)
    .catch((err) => {
      if (shown === title) shown = null;
      console.error('Could not set the window title:', err);
    });
}
