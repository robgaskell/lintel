import type { Text } from '@codemirror/state';
import type { SpellLang } from '../ipc';
import { FENCE, OPEN_FENCE, parseFrontMatter, splitFrontMatter } from '../render/frontMatter';
import { frontMatterBlock } from './words';

// The English codes spec item 5 lists as UK spelling.
const UK_CODES = new Set(['en-gb', 'en-au', 'en-nz', 'en-ie', 'en-za', 'en-in', 'en-ca']);

export type ResolvedSpellLang = { lang: SpellLang; source: 'document' | 'app'; unknownDocLang: string | null };

/**
 * The language to check a document in. A front matter `lang` wins only if it is a listed
 * code; any other value leaves the app language and comes back in `unknownDocLang`.
 */
export function resolveSpellLang(
  setting: 'auto' | SpellLang,
  docLang: string | null,
  systemLang: string,
): ResolvedSpellLang {
  const fromDoc = docLang === null ? null : listedLang(docLang);
  if (fromDoc) return { lang: fromDoc, source: 'document', unknownDocLang: null };
  const lang = setting === 'auto' ? systemSpellLang(systemLang) : setting;
  return { lang, source: 'app', unknownDocLang: docLang };
}

/** The front matter `lang` value as text, or null if there is none. */
export function docLangOf(text: string | Text): string | null {
  return yamlLangOf(splitFrontMatter(frontMatterHead(text)).yaml);
}

/** The `lang` value in a front matter block's YAML, as docLangOf gives it. */
export function yamlLangOf(yaml: string | null): string | null {
  if (yaml === null) return null;
  // A body edit leaves the YAML as it was, so it is not parsed again.
  if (yaml !== lastYaml) {
    lastYaml = yaml;
    lastLang = parseLang(yaml);
  }
  return lastLang;
}

let lastYaml: string | null = null;
let lastLang: string | null = null;

function parseLang(yaml: string): string | null {
  const frontMatter = parseFrontMatter(yaml).frontMatter ?? {};
  const key = langKeyOf(frontMatter);
  const lang = key === undefined ? undefined : frontMatter[key];
  if (lang === undefined || lang === null) return null;
  // A list or number is kept as text, so the status bar can say it was not understood.
  const value = (typeof lang === 'object' ? asJson(lang) : String(lang)).trim();
  return value === '' ? null : value;
}

/** The first top-level key that reads `lang` in any case (Ruling 97). */
function langKeyOf(frontMatter: Record<string, unknown>): string | undefined {
  return Object.keys(frontMatter).find((key) => key.toLowerCase() === 'lang');
}

// The App reads this on every keystroke, so it reads lines only up to the closing fence.
function frontMatterHead(text: string | Text): string {
  if (typeof text !== 'string') {
    const block = frontMatterBlock(text);
    return block ? text.sliceString(0, text.line(block.close).to) : '';
  }
  let end = text.indexOf('\n');
  if (end === -1 || !OPEN_FENCE.test(withoutCR(text.slice(0, end)))) return '';
  while (end !== -1) {
    const start = end + 1;
    end = text.indexOf('\n', start);
    const lineEnd = end === -1 ? text.length : end;
    if (FENCE.test(withoutCR(text.slice(start, lineEnd)))) return text.slice(0, lineEnd);
  }
  return '';
}

function withoutCR(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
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
