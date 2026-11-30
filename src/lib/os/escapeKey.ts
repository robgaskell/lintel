import type { Platform } from './platform';

/**
 * macOS: WebKit turns an Escape nothing handled into cancelOperation:, which wry's view does
 * not take, so the window leaves full screen (Ruling 73). Bubble phase on the window runs
 * after every handler in the page, so marking the key handled there stops only that.
 */
export function keepUnhandledEscape(platform: Platform, target: Window = window): () => void {
  if (platform !== 'macos') return () => {};
  const onKeydown = (e: KeyboardEvent) => {
    if (isUnhandledEscape(e)) e.preventDefault();
  };
  target.addEventListener('keydown', onKeydown);
  return () => target.removeEventListener('keydown', onKeydown);
}

/** An Escape no handler has taken yet. During composition, Escape belongs to the input method. */
export function isUnhandledEscape(e: KeyboardEvent): boolean {
  return e.key === 'Escape' && !e.defaultPrevented && !e.isComposing;
}
