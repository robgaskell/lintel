import { en } from './en';
import type { Catalog, Entry, LanguageInfo } from './types';

/**
 * What is wrong with a language's catalog, checked against English: a key English lacks, a
 * value of another shape, or a plural without a form the language's plural rules use.
 * Used only by tests.
 */
export function catalogProblems(info: LanguageInfo, source: Catalog = en): string[] {
  const categories = new Intl.PluralRules(info.tag).resolvedOptions().pluralCategories;
  return Object.entries(info.messages as Record<string, Entry>).flatMap(([key, entry]): string[] => {
    if (!(key in source)) return [`${info.tag}: ${key} is not in English`];
    const want = shape(source[key]);
    const have = shape(entry);
    if (have !== want) return [`${info.tag}: ${key} is a ${have}, English has a ${want}`];
    if (have !== 'plural') return [];
    const missing = categories.filter((form) => !(form in (entry as object)));
    return missing.length ? [`${info.tag}: ${key} lacks ${missing.join(', ')}`] : [];
  });
}

function shape(entry: Entry): 'string' | 'function' | 'plural' {
  if (typeof entry === 'string') return 'string';
  return typeof entry === 'function' ? 'function' : 'plural';
}
