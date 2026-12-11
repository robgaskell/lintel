// The name rules for New File, New Folder and Rename (spec item 11). Rust's name_problem in
// folders.rs applies the same rules; both pass src/test/name-cases.json.

import { t } from '../i18n/index.svelte';
import type { Platform } from '../os/platform';

export type NameProblem = 'empty' | 'dots' | 'separator' | 'badChar' | 'reserved' | 'trailing' | 'notMarkdown' | 'tooLong' | 'hidden' | 'exists';

const MAX_BYTES = 255;
// Windows also reserves COM and LPT with a superscript 1 to 3.
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
// U+0000 to U+001F, the characters Windows refuses, and a lone surrogate, which is no text Rust can take.
const BAD_CHAR = /[<>:"|?*\u0000-\u001f]|\p{Cs}/u;
const encoder = new TextEncoder();

/** The extension rule: `notes` becomes `notes.md`; a name with any extension comes back unchanged. */
export function withMarkdownExtension(name: string): string {
  return extensionStart(name) === null ? `${name}.md` : name;
}

/** The name an item gets: for a file, withMarkdownExtension's. */
export function finalName(name: string, kind: 'file' | 'folder'): string {
  return kind === 'file' ? withMarkdownExtension(name) : name;
}

/**
 * The first rule `name` breaks, in the spec's order, or null. The extension and length rules
 * apply to files only. `self` is the name being renamed, which the exists rule skips.
 */
export function nameProblem(name: string, kind: 'file' | 'folder', siblings: readonly string[], self: string | null, platform: Platform): NameProblem | null {
  if (/^ *$/.test(name)) return 'empty';
  if (name === '.' || name === '..') return 'dots';
  if (/[/\\]/.test(name)) return 'separator';
  if (BAD_CHAR.test(name)) return 'badChar';
  if (RESERVED.test(stem(name))) return 'reserved';
  if (name.endsWith(' ') || name.endsWith('.')) return 'trailing';
  if (kind === 'file' && !isMarkdownName(withMarkdownExtension(name))) return 'notMarkdown';
  const final = finalName(name, kind);
  if (encoder.encode(final).length > MAX_BYTES) return 'tooLong';
  if (name.startsWith('.') || name === 'node_modules') return 'hidden';
  const fold = folded(platform);
  const key = fold(final);
  if (siblings.some((sibling) => sibling !== self && fold(sibling) === key)) return 'exists';
  return null;
}

/** The reason as the field shows it. */
export function nameProblemText(problem: NameProblem, name: string): string {
  return t(`errors.names.${problem}`, { name: problem === 'reserved' ? stem(name) : name });
}

/** Where a selection of the name without its extension ends. */
export function selectionEnd(name: string): number {
  return extensionStart(name) ?? name.length;
}

// The dot before the extension; a leading dot starts a hidden name, not an extension.
function extensionStart(name: string): number | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? dot : null;
}

// Windows reserves a device name whatever follows its first dot, and drops spaces before it.
function stem(name: string): string {
  const dot = name.indexOf('.');
  return (dot < 0 ? name : name.slice(0, dot)).replace(/ +$/, '');
}

function isMarkdownName(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

// Two names are the same when folded alike. APFS and NTFS ignore case by default; Linux file systems do not.
function folded(platform: Platform): (name: string) => string {
  return platform === 'linux' ? (name) => name : (name) => name.normalize('NFC').toLowerCase();
}
