import type { en } from './en';

/** A count's forms; '{n}' is the count. */
export type Plural = { [K in Intl.LDMLPluralRule]?: string } & { other: string };
export type Entry = string | Plural | ((values: Record<string, string | number>) => string);
export type Catalog = { readonly [key: string]: Entry };
/** The key set every language is checked against. */
export type Messages = typeof en;
// en.ts is `as const`, so a string entry is widened here, or no translation could differ from English.
export type Translation = {
  [K in keyof Messages]?: Messages[K] extends string ? string : Messages[K] extends Plural ? Plural : Messages[K];
};

export interface LanguageInfo {
  /** BCP 47, e.g. 'de'. */
  tag: string;
  /** The language's name in itself, e.g. 'Deutsch'. */
  nativeName: string;
  messages: Translation;
}
