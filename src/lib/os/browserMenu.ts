// Input types that take typed text; the rest (checkbox, range, button…) get no browser menu.
const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'password', 'number', 'tel']);

/**
 * WebView2 and WebKitGTK show their own right-click menu (Back, Refresh, Save as, Print) where
 * Lintel has none. Bubble phase on the window runs after the tab and editor menus, which have
 * already prevented the default by then.
 */
export function blockBrowserMenu(target: Window = window): () => void {
  const onContextMenu = (e: MouseEvent) => {
    if (!e.defaultPrevented && !keepsBrowserMenu(e, target)) e.preventDefault();
  };
  target.addEventListener('contextmenu', onContextMenu);
  return () => target.removeEventListener('contextmenu', onContextMenu);
}

// Text fields keep Cut, Copy and Paste; a selection keeps Copy.
function keepsBrowserMenu(e: MouseEvent, win: Window): boolean {
  const el = e.target;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type)) return true;
  return (win.getSelection()?.toString() ?? '') !== '';
}
