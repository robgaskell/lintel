import { en } from './en';
import { t } from './index.svelte';

/** What Rust rejects with for an error a user sees (spec item 7). */
export interface UiError {
  code: string;
  args: Record<string, string>;
  /** Rust's English, for a code this catalog lacks. */
  message: string;
}

type ErrorKey = Extract<keyof typeof en, `errors.${string}`>;

export function isUiError(err: unknown): err is UiError {
  if (typeof err !== 'object' || err === null) return false;
  const { code, message } = err as Partial<Record<string, unknown>>;
  return typeof code === 'string' && typeof message === 'string';
}

/** True for a UiError whose code has a catalog entry. */
export function hasCatalogText(err: unknown): boolean {
  return isUiError(err) && errorKey(err.code) !== null;
}

/**
 * The text to show for a rejection: a UiError's catalog entry in the UI language, or its
 * English message when the catalog lacks the code; an Error's message; a string as it is.
 * Never throws, as it runs inside error handlers (Ruling 68).
 */
export function uiErrorText(err: unknown): string {
  if (isUiError(err)) {
    const key = errorKey(err.code);
    return key === null ? err.message : t(key, uiErrorArgs(err));
  }
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return safeString(err);
}

/**
 * As uiErrorText for a UiError; anything else as String() gives it, so a dialog that showed
 * String(err) reads as before, "Error: " and all (Ruling 69).
 */
export function rejectionText(err: unknown): string {
  return isUiError(err) ? uiErrorText(err) : safeString(err);
}

function safeString(err: unknown): string {
  try {
    return String(err);
  } catch {
    // An object with no prototype has no toString.
    return Object.prototype.toString.call(err);
  }
}

/** A UiError's string args; none for anything else. */
export function uiErrorArgs(err: unknown): Record<string, string> {
  return isUiError(err) ? stringArgs(err.args) : {};
}

// Own keys only, as in ruleText.ts (Ruling 21): a code is data from another process.
function errorKey(code: string): ErrorKey | null {
  const key = `errors.${code}`;
  return isErrorKey(key) ? key : null;
}

function isErrorKey(key: string): key is ErrorKey {
  return Object.hasOwn(en, key);
}

// Rust sends strings; anything else is left out, so its `{name}` shows as it is.
function stringArgs(args: unknown): Record<string, string> {
  if (typeof args !== 'object' || args === null) return {};
  return Object.fromEntries(Object.entries(args).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}
