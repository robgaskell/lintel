import type { MenuShortcut } from './menu';
import type { Platform } from './platform';

/** AltGr arrives as Ctrl+Alt on Windows, and types characters on many layouts. */
export function isAltGr(e: KeyboardEvent): boolean {
  return e.getModifierState('AltGraph');
}

/**
 * Runs the menu's shortcuts from the page off macOS. On Windows, WebView2 keeps most menu
 * accelerators from the host (v0.2 Ruling 58), so the page reads each item's accelerator
 * itself. Native accelerators that still fire are paired off by runOncePerPress.
 */
export function listenMenuKeys(shortcuts: MenuShortcut[], platform: Platform): () => void {
  if (platform === 'macos') return () => {};
  const table = shortcuts.flatMap((shortcut) => {
    const chord = parseAccelerator(shortcut.accelerator);
    if (!chord) console.error(`No key handler for the accelerator ${shortcut.accelerator}`);
    return chord ? [{ ...shortcut, chord }] : [];
  });
  // Ctrl+Y is Redo off macOS, as in the editor, but no menu item can hold a second key.
  const redo = table.find((entry) => entry.id === 'redo');
  const ctrlY = parseAccelerator('Ctrl+Y');
  if (redo && ctrlY) table.push({ ...redo, chord: ctrlY });
  const onKeydown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (isAltGr(e)) return;
    const hit = table.find((entry) => matches(entry.chord, e));
    if (!hit || (EDITOR_OWNED.has(hit.id) && inEditor(e.target))) return;
    if (TEXT_ONLY.has(hit.id) && inEditor(e.target) && !inText(e.target)) {
      // Claimed, so its menu echo is dropped, but left to the find panel or card.
      runOncePerPress(hit.id, 'key', () => {});
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat && NO_REPEAT.has(hit.id)) return;
    runOncePerPress(hit.id, 'key', hit.action);
  };
  window.addEventListener('keydown', onKeydown, true);
  return () => window.removeEventListener('keydown', onKeydown, true);
}

// A held key must not reopen a dialog or card the first press already opened, nor skip past
// the card Next Misspelling or Next Lint Problem just opened, nor spin focus round the areas
// faster than a screen reader can name them, nor keep pulling focus into the sidebar.
const NO_REPEAT = new Set([
  'print',
  'open',
  'save-as',
  'settings',
  'next-misspelling',
  'next-lint-problem',
  'show-fixes',
  'focus-next-area',
  'focus-previous-area',
  'show-files',
  'show-outline',
]);

// With focus in the editor, its own keymap runs these, on its history and search panel.
// Find and Replace and Show Fixes at Cursor are not here: the page runs them in the editor
// too, which pairs the key with its menu echo (v0.2 Ruling 62, Ruling 91).
const EDITOR_OWNED = new Set(['undo', 'redo', 'find']);

// In the editor's find panel and cards, Alt+Enter keeps its meaning there, as on macOS
// (Ruling 111): find next, replace next, or nothing in a card.
const TEXT_ONLY = new Set(['show-fixes']);

function inEditor(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.cm-editor') !== null;
}

function inText(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.cm-content') !== null;
}

export type PressSource = 'key' | 'menu';

// Long enough for a native menu event queued behind a busy page. A second real press still
// runs, as a run cancels at most one other; a menu click this soon after the key is dropped.
export const PAIR_MS = 1000;
const unpaired = new Map<string, { source: PressSource; at: number }[]>();

/**
 * Runs a shortcut's action once per press, whether the key handler, the native accelerator
 * or both see it, in either order: a run from one source cancels the next run of the same
 * item from the other source within PAIR_MS.
 */
export function runOncePerPress(id: string, source: PressSource, action: () => void): void {
  const now = Date.now();
  const runs = (unpaired.get(id) ?? []).filter((run) => now - run.at < PAIR_MS);
  const twin = runs.findIndex((run) => run.source !== source);
  unpaired.set(id, runs);
  if (twin !== -1) {
    runs.splice(twin, 1);
    return;
  }
  runs.push({ source, at: now });
  action();
}

interface Chord {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: { char: string; code: string } | { code: string };
}

// The key each character has on a US keyboard, used only when the layout types a
// non-ASCII character there.
const PUNCTUATION_CODES: Record<string, string> = {
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  '`': 'Backquote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '-': 'Minus',
  '=': 'Equal',
};

/** Reads a menu accelerator as Windows and Linux do: CmdOrCtrl is Ctrl. Null if unknown. */
export function parseAccelerator(accelerator: string): Chord | null {
  const chord = { ctrl: false, shift: false, alt: false, meta: false };
  const tokens = accelerator.split('+');
  const keyToken = tokens.pop() ?? '';
  for (const token of tokens) {
    const modifier = token.toLowerCase();
    if (['cmdorctrl', 'commandorcontrol', 'ctrl', 'control'].includes(modifier)) chord.ctrl = true;
    else if (modifier === 'shift') chord.shift = true;
    else if (['alt', 'option'].includes(modifier)) chord.alt = true;
    else if (['cmd', 'command', 'super', 'meta'].includes(modifier)) chord.meta = true;
    else return null;
  }
  if (/^[a-z]$/i.test(keyToken)) {
    return { ...chord, key: { char: keyToken.toLowerCase(), code: `Key${keyToken.toUpperCase()}` } };
  }
  // Digits by position, so AZERTY's Ctrl+& is still Ctrl+1.
  if (/^[0-9]$/.test(keyToken)) return { ...chord, key: { code: `Digit${keyToken}` } };
  if (keyToken.toLowerCase() === 'tab') return { ...chord, key: { code: 'Tab' } };
  if (keyToken.toLowerCase() === 'enter') return { ...chord, key: { code: 'Enter' } };
  const fn = /^F([1-9]|1[0-9]|2[0-4])$/i.exec(keyToken);
  if (fn) return { ...chord, key: { code: `F${fn[1]}` } };
  const code = PUNCTUATION_CODES[keyToken];
  return code ? { ...chord, key: { char: keyToken, code } } : null;
}

function matches(chord: Chord, e: KeyboardEvent): boolean {
  if (e.ctrlKey !== chord.ctrl || e.shiftKey !== chord.shift) return false;
  if (e.altKey !== chord.alt || e.metaKey !== chord.meta) return false;
  if (!('char' in chord.key)) {
    return e.code === chord.key.code || (chord.key.code === 'Enter' && e.code === 'NumpadEnter');
  }
  // Letters and punctuation by the character typed, as the native menus read them: AZERTY's
  // Ctrl+A (on QWERTY's Q key) never quits, and the UK backslash key still splits.
  // A layout that types a non-ASCII character there falls back to the key's position.
  if (/^[^\x00-\x7f]$/u.test(e.key)) return e.code === chord.key.code;
  return e.key.toLowerCase() === chord.key.char;
}
