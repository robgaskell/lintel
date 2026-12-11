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
  const final = kind === 'file' ? withMarkdownExtension(name) : name;
  if (encoder.encode(final).length > MAX_BYTES) return 'tooLong';
  if (name.startsWith('.') || name === 'node_modules') return 'hidden';
  const same = sameName(platform);
  if (siblings.some((sibling) => sibling !== self && same(sibling, final))) return 'exists';
  return null;
}

/** The reason as the field shows it. */
export function nameProblemText(problem: NameProblem, name: string): string {
  return t(`names.${problem}`, { name: problem === 'reserved' ? stem(name) : name });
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

// APFS and NTFS ignore case by default; Linux file systems do not.
function sameName(platform: Platform): (a: string, b: string) => boolean {
  if (platform === 'linux') return (a, b) => a === b;
  const fold = (name: string) => name.normalize('NFC').toLowerCase();
  return (a, b) => fold(a) === fold(b);
}

/** True for `target` and every path inside it. Exact case, as Rust spells both; on macOS and Linux a backslash is part of a name. */
export function isAtOrUnder(path: string, target: string, platform: Platform): boolean {
  if (path === target) return true;
  if (!path.startsWith(target)) return false;
  const next = path[target.length];
  return next === '/' || (next === '\\' && platform === 'windows');
}
