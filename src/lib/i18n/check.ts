import { en } from './en';
import type { Catalog, Entry, LanguageInfo } from './types';

/**
 * What is wrong with a language's catalog, checked against English: a key English lacks, a
 * value of another shape, a `{name}` English lacks, `<slot>`s other than English's, or a plural
 * without a form the language's plural rules use.
 */
export function catalogProblems(info: LanguageInfo, source: Catalog = en): string[] {
  const categories = new Intl.PluralRules(info.tag).resolvedOptions().pluralCategories;
  return Object.entries(info.messages as Record<string, Entry | undefined>).flatMap(([key, entry]): string[] => {
    if (entry === undefined) return [];
    if (!Object.hasOwn(source, key)) return [`${info.tag}: ${key} is not in English`];
    const want = shape(source[key]);
    const have = shape(entry);
    if (have !== want) return [`${info.tag}: ${key} is a ${have}, English has a ${want}`];
    const unknown = [...names(entry)].filter((name) => !names(source[key]).has(name));
    const problems = unknown.map((name) => `${info.tag}: ${key} has {${name}}, which English lacks`);
    const [own, english] = [slots(entry), slots(source[key])];
    if ([...own].sort().join() !== [...english].sort().join()) {
      problems.push(`${info.tag}: ${key} has slots ${list(own)}; English has ${list(english)}`);
    }
    if (have !== 'plural') return problems;
    const missing = categories.filter((form) => !(form in (entry as object)));
    return missing.length ? [...problems, `${info.tag}: ${key} lacks ${missing.join(', ')}`] : problems;
  });
}

function shape(entry: Entry): 'string' | 'function' | 'plural' {
  if (typeof entry === 'string') return 'string';
  return typeof entry === 'function' ? 'function' : 'plural';
}

// The `<name>` slots tParts renders (Ruling 40), in order, once each; a function has none to check.
function slots(entry: Entry): string[] {
  if (typeof entry === 'function') return [];
  const texts = typeof entry === 'string' ? [entry] : Object.values(entry);
  return [...new Set(texts.flatMap((text) => [...(text as string).matchAll(/<(\w+)>/g)].map((m) => m[1]!)))];
}

const list = (names: string[]) => (names.length ? names.map((name) => `<${name}>`).join(', ') : 'none');

// The `{name}` placeholders in a string or in any plural form; a function has none to check.
function names(entry: Entry): Set<string> {
  if (typeof entry === 'function') return new Set();
  const texts = typeof entry === 'string' ? [entry] : Object.values(entry);
  return new Set(texts.flatMap((text) => [...(text as string).matchAll(/\{(\w+)\}/g)].map((m) => m[1])));
}
