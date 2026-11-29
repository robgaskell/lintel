import type { MenuShortcut } from './menu';
import type { Platform } from './platform';

/**
 * Runs the menu's shortcuts from the page off macOS. On Windows, WebView2 keeps most menu
 * accelerators from the host (v0.2 Ruling 58), so the page reads each item's accelerator
 * itself. Native accelerators that still fire are paired off by runOncePerPress.
 */
export function listenMenuKeys(shortcuts: MenuShortcut[], platform: Platform): () => void {
  if (platform === 'macos') return () => {};
  const table = shortcuts.flatMap((shortcut) => {
    if (LEFT_TO_WEBVIEW.has(shortcut.id)) return [];
    const chord = parseAccelerator(shortcut.accelerator);
    if (!chord) console.error(`No key handler for the accelerator ${shortcut.accelerator}`);
    return chord ? [{ ...shortcut, chord }] : [];
  });
  const onKeydown = (e: KeyboardEvent) => {
    // AltGr arrives as Ctrl+Alt on Windows, and types characters on many layouts.
    if (e.getModifierState('AltGraph')) return;
    const hit = table.find((entry) => matches(entry.chord, e));
    if (!hit || (EDITOR_OWNED.has(hit.id) && inEditor(e.target))) return;
    e.preventDefault();
    e.stopPropagation();
    runOncePerPress(hit.id, 'key', hit.action);
  };
  window.addEventListener('keydown', onKeydown, true);
  return () => window.removeEventListener('keydown', onKeydown, true);
}

// WebView2 runs its own print for Ctrl+P before the page sees the key (its documented key
// order), so taking the key as well would print twice (v0.2 Ruling 58).
const LEFT_TO_WEBVIEW = new Set(['print']);

// With focus in the editor, its own keymap runs these, on its history and search panel.
const EDITOR_OWNED = new Set(['undo', 'redo', 'find', 'find-replace']);

function inEditor(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.cm-editor') !== null;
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
  key: { letter: string } | { code: string };
}

// Physical keys (e.code), so AZERTY's Ctrl+& is still Ctrl+1.
const KEY_CODES: Record<string, string> = {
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
  tab: 'Tab',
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
  if (/^[a-z]$/i.test(keyToken)) return { ...chord, key: { letter: keyToken.toLowerCase() } };
  if (/^[0-9]$/.test(keyToken)) return { ...chord, key: { code: `Digit${keyToken}` } };
  const code = KEY_CODES[keyToken.toLowerCase()];
  return code ? { ...chord, key: { code } } : null;
}

function matches(chord: Chord, e: KeyboardEvent): boolean {
  if (e.ctrlKey !== chord.ctrl || e.shiftKey !== chord.shift) return false;
  if (e.altKey !== chord.alt || e.metaKey !== chord.meta) return false;
  if ('code' in chord.key) return e.code === chord.key.code;
  // Letters by the character typed, as the native menus read them, so AZERTY's Ctrl+A
  // (on QWERTY's Q key) never quits.
  const typed = e.key.toLowerCase();
  if (/^[a-z]$/.test(typed)) return typed === chord.key.letter;
  // A non-Latin layout types another letter; Windows then reads the key's position.
  const nonLatin = e.key.length === 1 && e.key.charCodeAt(0) > 127;
  return nonLatin && e.code === `Key${chord.key.letter.toUpperCase()}`;
}
