import { de } from './de';
import { en } from './en';
import type { Entry, LanguageInfo, Messages, Plural } from './types';

type Values = Record<string, string | number>;

const registry = new Map<string, LanguageInfo>([
  ['en', { tag: 'en', nativeName: 'English', messages: en }],
  ['de', de],
]);

const state = $state({ tag: 'en' });
/** The UI language in use; 'en' when nothing matches. */
export const uiLanguage: { readonly tag: string } = state;

export function registerLanguage(info: LanguageInfo): void {
  registry.set(info.tag, info);
}

export function languages(): readonly LanguageInfo[] {
  return [...registry.values()];
}

/** Uses `tag` if it is registered, else English, and sets the page's `lang` to match. */
export function setUiLanguage(tag: string): void {
  state.tag = registry.has(tag) ? tag : 'en';
  if (typeof document !== 'undefined') document.documentElement.lang = state.tag;
}

/**
 * The registered tag for a setting: a chosen language, then each system language, matched by
 * language and region, then language. A chosen tag Lintel lacks counts as 'auto'.
 */
export function resolveLanguage(setting: 'auto' | string, system: readonly string[]): string {
  const wanted = setting === 'auto' ? system : [setting, ...system];
  for (const tag of wanted) {
    const match = registeredTag(tag) ?? registeredTag(tag.split('-')[0]);
    if (match) return match;
  }
  return 'en';
}

export function t(key: keyof Messages, values: Values = {}): string {
  const entry = lookup(key);
  if (typeof entry === 'function') return entry(values);
  return fill(typeof entry === 'string' ? entry : entry.other, values);
}

/** The entry's form for `n`, with `{n}` as a number in the UI language. */
export function plural(key: keyof Messages, n: number, values: Values = {}): string {
  const entry = lookup(key);
  const all = { ...values, n: formatNumber(n) };
  if (typeof entry === 'function') return entry(all);
  if (typeof entry === 'string') return fill(entry, all);
  const form = (entry as Plural)[new Intl.PluralRules(state.tag).select(n)] ?? entry.other;
  return fill(form, all);
}

/** A piece of a sentence from `tParts`: plain text, or the text of a named slot. */
export type Part = { text: string; slot: string | null };

/**
 * `t` for a sentence with markup in it (Ruling 40). `<name>…</name>` in the entry marks a slot,
 * which the component renders as its own element. Values go in after the split, so a value
 * such as a file name can never make a slot.
 */
export function tParts(key: keyof Messages, values: Values = {}): Part[] {
  const held: string[] = [];
  const masked: Values = {};
  for (const [name, value] of Object.entries(values)) {
    masked[name] = typeof value === 'number' ? value : `\u0000${held.push(value) - 1}\u0000`;
  }
  const unmask = (text: string) => text.replace(/\u0000(\d+)\u0000/g, (_, i: string) => held[Number(i)]!);
  const filled = t(key, masked);
  const parts: Part[] = [];
  let last = 0;
  for (const match of filled.matchAll(/<(\w+)>(.*?)<\/\1>/gs)) {
    if (match.index > last) parts.push({ text: unmask(filled.slice(last, match.index)), slot: null });
    parts.push({ text: unmask(match[2]!), slot: match[1]! });
    last = match.index + match[0].length;
  }
  if (last < filled.length) parts.push({ text: unmask(filled.slice(last)), slot: null });
  return parts;
}

function lookup(key: keyof Messages): Entry {
  const own = (registry.get(state.tag)?.messages as Record<string, Entry | undefined> | undefined)?.[key];
  return own ?? (en as Record<string, Entry>)[key];
}

function registeredTag(tag: string): string | undefined {
  const lower = tag.toLowerCase();
  return [...registry.keys()].find((known) => known.toLowerCase() === lower);
}

// A number value is formatted for the UI language; an unknown name is left as it is.
function fill(template: string, values: Values): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    if (value === undefined) return whole;
    return typeof value === 'number' ? formatNumber(value) : value;
  });
}

// One formatter per language: the outline names up to 5,000 rows at once.
const numberFormats = new Map<string, Intl.NumberFormat>();

function formatNumber(n: number): string {
  let format = numberFormats.get(state.tag);
  if (!format) {
    format = new Intl.NumberFormat(state.tag);
    numberFormats.set(state.tag, format);
  }
  return format.format(n);
}
