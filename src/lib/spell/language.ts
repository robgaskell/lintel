import type { SpellLang } from '../ipc';
import { parseFrontMatter, splitFrontMatter } from '../render/frontMatter';

// The English codes spec item 5 lists as UK spelling.
const UK_CODES = new Set(['en-gb', 'en-au', 'en-nz', 'en-ie', 'en-za', 'en-in', 'en-ca']);

/**
 * The language to check a document in. A front matter `lang` wins only if it is a listed
 * code; any other value leaves the app language and comes back in `unknownDocLang`.
 */
export function resolveSpellLang(
  setting: 'auto' | SpellLang,
  docLang: string | null,
  systemLang: string,
): { lang: SpellLang; source: 'document' | 'app'; unknownDocLang: string | null } {
  const fromDoc = docLang === null ? null : listedLang(docLang);
  if (fromDoc) return { lang: fromDoc, source: 'document', unknownDocLang: null };
  const lang = setting === 'auto' ? systemSpellLang(systemLang) : setting;
  return { lang, source: 'app', unknownDocLang: docLang };
}

/** The front matter `lang` value as text, or null if there is none. */
export function docLangOf(text: string): string | null {
  const { yaml } = splitFrontMatter(frontMatterHead(text));
  if (yaml === null) return null;
  const frontMatter = parseFrontMatter(yaml).frontMatter ?? {};
  const key = langKeyOf(frontMatter);
  const lang = key === undefined ? undefined : frontMatter[key];
  if (lang === undefined || lang === null) return null;
  // A list or number is kept as text, so the status bar can say it was not understood.
  const value = (typeof lang === 'object' ? asJson(lang) : String(lang)).trim();
  return value === '' ? null : value;
}

/** The first top-level key that reads `lang` in any case (Ruling 97). */
export function langKeyOf(frontMatter: Record<string, unknown>): string | undefined {
  return Object.keys(frontMatter).find((key) => key.toLowerCase() === 'lang');
}

// The App reads this on every keystroke, so a long body is never split into lines.
function frontMatterHead(text: string): string {
  if (!/^\uFEFF?---/.test(text)) return '';
  const close = /\n---[ \t]*\r?(?:\n|$)/.exec(text);
  return close ? text.slice(0, close.index + close[0].length) : '';
}

// A YAML alias can make a value contain itself, which JSON.stringify throws on.
function asJson(value: object): string {
  try {
    return JSON.stringify(value);
  } catch {
    // String() gives '' for a list that holds itself, which would read as no lang.
    return String(value) || '[]';
  }
}

function listedLang(code: string): SpellLang | null {
  const key = normalise(code);
  if (key === 'en-us') return 'en-US';
  return UK_CODES.has(key) ? 'en-GB' : null;
}

// Spec item 5: any English but en-US is UK. A bare `en` is US (Ruling 43).
function systemSpellLang(code: string): SpellLang {
  const [language, ...rest] = normalise(code ?? '').split(/[-.@]/);
  if (language !== 'en') return 'en-US';
  // A one-letter subtag starts an extension such as -u-ca-gregory; no region follows it.
  const end = rest.findIndex((part) => /^[a-z0-9]$/.test(part));
  const region = (end === -1 ? rest : rest.slice(0, end)).find((part) => /^([a-z]{2}|\d{3})$/.test(part));
  return region === undefined || region === 'us' ? 'en-US' : 'en-GB';
}

function normalise(code: string): string {
  return code.trim().toLowerCase().replaceAll('_', '-');
}
