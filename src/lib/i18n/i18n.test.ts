import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { catalogProblems } from './check';
import { en } from './en';
import { enRules } from './en.rules';
import { pseudoLocalize } from './pseudo';
import type { Catalog, LanguageInfo, Messages, Translation } from './types';

let i18n: typeof import('./index.svelte');

// A fresh registry for each test, so fixture languages never leak.
beforeEach(async () => {
  vi.resetModules();
  i18n = await import('./index.svelte');
});

// Fixture keys are not in en.ts, so they are cast.
const FILES = 'test.files' as keyof Messages;
// Fixture tags never ship, so no test replaces the real German (Ruling 95). This one formats as German.
const DE = 'de-x-fixture';
const XX = 'xx-x-fixture';

function fixture(tag: string, messages: Record<string, unknown>): LanguageInfo {
  return { tag, nativeName: tag, messages: messages as Translation };
}

const LANGUAGE_FILES = import.meta.glob<Record<string, unknown>>(
  // `*.rules.ts` are generated parts of a catalog, not languages (Ruling 22).
  ['./*.ts', '!./*.test.ts', '!./*.rules.ts', '!./{en,types,index.svelte,pseudo,check,uiError}.ts'],
  { eager: true },
);

function isLanguageInfo(v: unknown): v is LanguageInfo {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.tag === 'string' && typeof o.nativeName === 'string' && typeof o.messages === 'object' && o.messages !== null;
}

// Each language file must export exactly one LanguageInfo, or the shape check never sees it.
function languageExports(files: Record<string, Record<string, unknown>>): { infos: LanguageInfo[]; problems: string[] } {
  const found = Object.entries(files).map(([path, module]) => [path, Object.values(module).filter(isLanguageInfo)] as const);
  return {
    infos: found.flatMap(([, infos]) => infos),
    problems: found.filter(([, infos]) => infos.length !== 1).map(([path, infos]) => `${path} exports ${infos.length} LanguageInfo, not 1`),
  };
}

const RULE_FILES = import.meta.glob<Record<string, unknown>>(['./*.rules.ts', '!./en.rules.ts'], { eager: true });

// A blank entry shows nothing, which is worse than English (spec item 7).
function missingKeys(info: LanguageInfo, source: Catalog = en): string[] {
  const own = info.messages as Record<string, unknown>;
  const blank = (entry: unknown): boolean =>
    typeof entry === 'string' ? entry.trim() === '' : typeof entry === 'object' && Object.values(entry!).some(blank);
  return Object.keys(source).filter((key) => !Object.hasOwn(own, key) || own[key] === undefined || blank(own[key]));
}

type RuleFiles = Record<string, Record<string, unknown>>;

// `<tag>.rules.ts` exports `<tag>Rules`, its rule text, and `<tag>RulesFrom`, the English it was translated from.
function rulesExport(tag: string, suffix: 'Rules' | 'RulesFrom', files: RuleFiles): Record<string, unknown> | undefined {
  const file = files[`./${tag}.rules.ts`];
  return Object.entries(file ?? {}).find(([name]) => name.endsWith(suffix))?.[1] as Record<string, unknown> | undefined;
}

function missingRules(tag: string, files: RuleFiles = RULE_FILES): string[] {
  const rules = rulesExport(tag, 'Rules', files);
  if (!rules) return [`./${tag}.rules.ts`];
  return Object.keys(enRules).filter((key) => typeof rules[key] !== 'string');
}

// A rule whose English changed since it was translated, so the translation may say the old thing.
function staleRules(tag: string, files: RuleFiles = RULE_FILES): string[] {
  const from = rulesExport(tag, 'RulesFrom', files) ?? {};
  return Object.entries(enRules)
    .filter(([key, english]) => from[key] !== english)
    .map(([key, english]) => `${key}: English is now "${english}"; ${tag} was translated from "${from[key] ?? 'nothing'}"`);
}

describe('t', () => {
  it('fills a key moved from a11y/strings.ts', () => {
    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('notes.md, Markdown source');
  });

  it('shows English for a key the language in use lacks', () => {
    i18n.registerLanguage(fixture(DE, { [FILES]: { one: '{n} Datei', other: '{n} Dateien' } }));
    i18n.setUiLanguage(DE);

    expect(i18n.uiLanguage.tag).toBe(DE);
    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('notes.md, Markdown source');
  });

  it('shows the language in use for a key it has', () => {
    i18n.registerLanguage(fixture(DE, { 'a11y.editorName': '{title}, Markdown-Quelltext' }));
    i18n.setUiLanguage(DE);

    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('notes.md, Markdown-Quelltext');
  });

  it('formats a number value for the language in use', () => {
    i18n.registerLanguage(fixture(DE, {}));
    i18n.setUiLanguage(DE);

    expect(i18n.t('a11y.outlineWidth', { px: 1234 })).toBe('1.234 pixels');
  });

  it('keeps a number format for each language', () => {
    i18n.registerLanguage(fixture(DE, {}));

    expect(i18n.t('a11y.outlineWidth', { px: 1234 })).toBe('1,234 pixels');
    i18n.setUiLanguage(DE);
    expect(i18n.t('a11y.outlineWidth', { px: 1234 })).toBe('1.234 pixels');
  });

  it('makes one number format per language, not one per call', () => {
    const made = vi.spyOn(Intl, 'NumberFormat');
    onTestFinished(() => made.mockRestore());

    i18n.t('a11y.outlineWidth', { px: 1 });
    i18n.t('a11y.outlineWidth', { px: 2 });
    i18n.plural('a11y.outlineWidth', 3);

    expect(made).toHaveBeenCalledTimes(1);
  });

  it('calls a function entry with the values', () => {
    i18n.registerLanguage(fixture(DE, { 'a11y.editorName': (v: Record<string, string>) => `«${v.title}»` }));
    i18n.setUiLanguage(DE);

    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('«notes.md»');
  });
});

describe('tParts (Ruling 40)', () => {
  it('splits a sentence into text and named slots, in the order the entry puts them', () => {
    expect(i18n.tParts('window.openOrCreate', { mod: 'Cmd' })).toEqual([
      { text: 'Open a file', slot: 'open' },
      { text: ' (Cmd+O) or ', slot: null },
      { text: 'create one', slot: 'create' },
      { text: ' (Cmd+N)', slot: null },
    ]);
    i18n.registerLanguage(
      fixture(DE, { 'window.openOrCreate': '<create>Neu</create> ({mod}+N) oder <open>öffnen</open> ({mod}+O)' }),
    );
    i18n.setUiLanguage(DE);

    expect(i18n.tParts('window.openOrCreate', { mod: 'Strg' }).map((part) => part.slot)).toEqual(['create', null, 'open', null]);
  });

  it('never makes a slot from a value, such as a file name with markup in it', () => {
    expect(i18n.tParts('banner.conflict', { fileName: '<b>x</b> $1.md' })).toEqual([
      { text: '<b>x</b> $1.md changed on disk', slot: 'strong' },
      { text: ' while you have unsaved edits.', slot: null },
    ]);
  });

  it('never makes or ends a slot from a value, in a slot or outside one', () => {
    expect(i18n.tParts('window.openOrCreate', { mod: '<open>x</open>' })).toEqual([
      { text: 'Open a file', slot: 'open' },
      { text: ' (<open>x</open>+O) or ', slot: null },
      { text: 'create one', slot: 'create' },
      { text: ' (<open>x</open>+N)', slot: null },
    ]);
    expect(i18n.tParts('banner.conflict', { fileName: 'a</strong>b.md' })).toEqual([
      { text: 'a</strong>b.md changed on disk', slot: 'strong' },
      { text: ' while you have unsaved edits.', slot: null },
    ]);
  });

  it('splits a function entry too', () => {
    i18n.registerLanguage(fixture(DE, { 'banner.conflict': (v: Record<string, string>) => `«<strong>${v.fileName}</strong>»` }));
    i18n.setUiLanguage(DE);

    expect(i18n.tParts('banner.conflict', { fileName: 'a.md' })).toEqual([
      { text: '«', slot: null },
      { text: 'a.md', slot: 'strong' },
      { text: '»', slot: null },
    ]);
  });

  it("keeps en-XA's brackets outside the slots", () => {
    i18n.registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    i18n.setUiLanguage('en-XA');

    const parts = i18n.tParts('banner.conflict', { fileName: 'a.md' });
    expect(parts.map((part) => part.slot)).toEqual([null, 'strong', null]);
    expect(parts.map((part) => part.text).join('')).toMatch(/^⟦a\.md changed on disk while you have unsaved edits\.~+⟧$/u);
  });
});

describe('plural', () => {
  it('picks the form and formats the count in English', () => {
    i18n.registerLanguage(fixture('en', { [FILES]: { one: '{n} file', other: '{n} files' } }));

    expect(i18n.plural(FILES, 1)).toBe('1 file');
    expect(i18n.plural(FILES, 1234)).toBe('1,234 files');
  });

  it('formats the count for the language in use', () => {
    i18n.registerLanguage(fixture(DE, { [FILES]: { one: '{n} Datei', other: '{n} Dateien' } }));
    i18n.setUiLanguage(DE);

    expect(i18n.plural(FILES, 1)).toBe('1 Datei');
    expect(i18n.plural(FILES, 1234)).toBe('1.234 Dateien');
  });

  it("uses the plural rules of the language in use", () => {
    const forms = { one: '{n} plik', few: '{n} pliki', many: '{n} plików', other: '{n} pliku' };
    i18n.registerLanguage(fixture('pl', { [FILES]: forms }));
    i18n.setUiLanguage('pl');

    expect([1, 2, 5, 1.5].map((n) => i18n.plural(FILES, n))).toEqual(['1 plik', '2 pliki', '5 plików', '1,5 pliku']);
  });

  it('uses the other form when an entry lacks the form asked for', () => {
    i18n.registerLanguage(fixture('pl', { [FILES]: { one: '{n} plik', other: '{n} pliku' } }));
    i18n.setUiLanguage('pl');

    expect(i18n.plural(FILES, 2)).toBe('2 pliku');
  });

  it('calls a function entry with the count and the values', () => {
    i18n.registerLanguage(fixture('en', { [FILES]: (v: Record<string, string>) => `${v.n} item(s) in ${v.dir}` }));

    expect(i18n.plural(FILES, 1234, { dir: 'docs' })).toBe('1,234 item(s) in docs');
  });

  it('fills other named values beside the count', () => {
    i18n.registerLanguage(fixture('en', { [FILES]: { one: '{n} file in {dir}', other: '{n} files in {dir}' } }));

    expect(i18n.plural(FILES, 2, { dir: 'docs' })).toBe('2 files in docs');
  });
});

describe('uiLanguage', () => {
  it('is English until a registered language is set', () => {
    expect(i18n.uiLanguage.tag).toBe('en');
    i18n.setUiLanguage(XX);
    expect(i18n.uiLanguage.tag).toBe('en');
  });

  it("sets the page's lang to the language in use (spec item 5)", () => {
    onTestFinished(() => document.documentElement.setAttribute('lang', 'en'));
    i18n.registerLanguage(fixture(DE, {}));

    i18n.setUiLanguage(DE);
    expect(document.documentElement.lang).toBe(DE);

    i18n.setUiLanguage('xx');
    expect(document.documentElement.lang).toBe('en');
  });

  it('lists English, German and each registered language', () => {
    i18n.registerLanguage(fixture(XX, {}));

    expect(i18n.languages().map((l) => l.tag)).toEqual(['en', 'de', XX]);
  });
});

describe('resolveLanguage', () => {
  it('matches a system language by its base language once that is registered', () => {
    expect(i18n.resolveLanguage('auto', ['xx-AT', 'en'])).toBe('en');

    i18n.registerLanguage(fixture('xx', {}));

    expect(i18n.resolveLanguage('auto', ['xx-AT', 'en'])).toBe('xx');
  });

  it('matches Swiss German to the German Lintel ships', () => {
    expect(i18n.resolveLanguage('auto', ['de-CH'])).toBe('de');
  });

  it('prefers language and region, then language', () => {
    i18n.registerLanguage(fixture('pt', {}));
    expect(i18n.resolveLanguage('auto', ['pt-BR'])).toBe('pt');

    i18n.registerLanguage(fixture('pt-BR', {}));
    expect(i18n.resolveLanguage('auto', ['pt-BR'])).toBe('pt-BR');
  });

  it('ignores case in tags', () => {
    i18n.registerLanguage(fixture('pt-BR', {}));
    i18n.registerLanguage(fixture('xx', {}));

    expect(i18n.resolveLanguage('auto', ['pt-br'])).toBe('pt-BR');
    expect(i18n.resolveLanguage('auto', ['XX-at'])).toBe('xx');
  });

  it('uses a chosen language, and the system for one Lintel lacks', () => {
    i18n.registerLanguage(fixture('xx', {}));

    expect(i18n.resolveLanguage('xx', ['en-GB'])).toBe('xx');
    expect(i18n.resolveLanguage('fr', ['xx-CH'])).toBe('xx');
    expect(i18n.resolveLanguage('auto', ['fr-FR', 'ja'])).toBe('en');
  });
});

describe('the en-XA pseudo-language', () => {
  beforeEach(() => {
    i18n.registerLanguage({ tag: 'en-XA', nativeName: 'Pseudo', messages: pseudoLocalize(en) });
    i18n.setUiLanguage('en-XA');
  });

  it('wraps text in ⟦…⟧ and lengthens each entry by 40 %', () => {
    const template = en['a11y.editorName'];

    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toMatch(/^⟦notes\.md, Markdown source~+⟧$/u);
    expect(i18n.t('a11y.editorName').length - 2).toBeGreaterThanOrEqual(Math.ceil(template.length * 1.4));
  });

  it('wraps every key', () => {
    for (const key of Object.keys(en) as (keyof Messages)[]) {
      expect(i18n.t(key)).toMatch(/^⟦[^]*⟧$/u);
    }
  });
});

describe('test-only modules', () => {
  // en-XA is registered only in tests (spec item 3), and check.ts is a test aid.
  it('are imported by no app file', () => {
    const app = import.meta.glob<string>(['../../**/*.{ts,svelte}', '!../../**/*.test.ts'], {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const importer = /(?:from|import)\s*['"](?:[^'"]*\/i18n|\.)\/(?:pseudo|check)['"]/;

    expect(Object.keys(app).length).toBeGreaterThan(50);
    expect(Object.keys(app).filter((path) => importer.test(app[path]))).toEqual([]);
  });
});

describe('pseudoLocalize', () => {
  it('wraps each plural form and the result of a function entry', () => {
    const messages = { 'x.files': { one: '{n} file', other: '{n} files' }, 'x.fn': (v: Record<string, string>) => `Hi ${v.name}` };
    const pseudo = pseudoLocalize(messages as unknown as Messages) as unknown as typeof messages;

    expect(pseudo['x.files']).toEqual({ one: '⟦{n} file~~~~⟧', other: '⟦{n} files~~~~⟧' });
    expect(pseudo['x.fn']({ name: 'Ann' })).toBe('⟦Hi Ann~~~⟧');
  });
});

describe('catalog shape', () => {
  const SOURCE: Catalog = {
    'x.text': 'Text',
    'x.fn': (v) => `Hi ${v.name}`,
    'x.files': { one: '{n} file', other: '{n} files' },
  };

  it('passes a language that matches English', () => {
    const xx = fixture('xx', { 'x.text': 'Text', 'x.fn': () => 'Hallo', 'x.files': { one: '{n} Datei', other: '{n} Dateien' } });

    expect(catalogProblems(xx, SOURCE)).toEqual([]);
  });

  it('fails a key English lacks', () => {
    expect(catalogProblems(fixture('xx', { 'x.extra': 'Extra' }), SOURCE)).toEqual(['xx: x.extra is not in English']);
  });

  it('skips a key whose value is undefined', () => {
    expect(catalogProblems(fixture('xx', { 'x.files': undefined }), SOURCE)).toEqual([]);
  });

  it("fails a key that is only on English's prototype", () => {
    expect(catalogProblems(fixture('xx', { toString: 'Text' }), SOURCE)).toEqual(['xx: toString is not in English']);
  });

  it('fails a placeholder English does not have, and allows one left out', () => {
    expect(catalogProblems(fixture('xx', { 'x.text': 'Text {titel}' }), SOURCE)).toEqual(['xx: x.text has {titel}, which English lacks']);
    expect(catalogProblems(fixture('xx', { 'x.files': { one: 'eine Datei', other: '{n} Dateien' } }), SOURCE)).toEqual([]);
  });

  it('fails a value whose shape differs from English', () => {
    expect(catalogProblems(fixture('xx', { 'x.fn': 'Hallo' }), SOURCE)).toEqual([
      'xx: x.fn is a string, English has a function',
    ]);
    expect(catalogProblems(fixture('xx', { 'x.text': () => 'Text' }), SOURCE)).toEqual([
      'xx: x.text is a function, English has a string',
    ]);
    expect(catalogProblems(fixture('xx', { 'x.files': '{n} Dateien' }), SOURCE)).toEqual([
      'xx: x.files is a string, English has a plural',
    ]);
  });

  // A slot the component does not know, or one left out, drops a button or the bold (Ruling 40).
  it("fails slots that differ from English's, in name or number", () => {
    const source: Catalog = { ...SOURCE, 'x.slots': '<open>Open</open> or <create>new</create>' };
    const slots = (text: string) => catalogProblems(fixture('xx', { 'x.slots': text }), source);

    expect(slots('<create>Neu</create> oder <open>Öffnen</open>')).toEqual([]);
    expect(slots('<Open>Öffnen</Open> oder <create>neu</create>')).toEqual([
      'xx: x.slots has slots <Open>, <create>; English has <open>, <create>',
    ]);
    expect(slots('Öffnen oder <create>neu</create>')).toEqual(['xx: x.slots has slots <create>; English has <open>, <create>']);
  });

  it('fails a plural without every form the language needs', () => {
    const pl = fixture('pl', { 'x.files': { one: '{n} plik', other: '{n} pliku' } });

    expect(catalogProblems(pl, SOURCE)).toEqual(['pl: x.files lacks few, many']);
    expect(
      catalogProblems(fixture('pl', { 'x.files': { one: '{n} plik', few: '{n} pliki', many: '{n} plików', other: '{n} pliku' } }), SOURCE),
    ).toEqual([]);
  });

  it('counts a file that exports no LanguageInfo, or more than one', () => {
    const info = fixture('xx', {});
    const { infos, problems } = languageExports({
      './de.ts': { de: info },
      './fr.ts': { fr: { 'x.text': 'Texte' } },
      './it.ts': { it: { tag: 'it', messages: {} } },
      './nl.ts': { a: info, b: info },
    });

    expect(infos).toEqual([info, info, info]);
    expect(problems).toEqual([
      './fr.ts exports 0 LanguageInfo, not 1',
      './it.ts exports 0 LanguageInfo, not 1',
      './nl.ts exports 2 LanguageInfo, not 1',
    ]);
  });

  // Each language file found must be checked; completeness is the next describe's job.
  it(`passes English, en-XA and all ${Object.keys(LANGUAGE_FILES).length} language files`, () => {
    const { infos, problems } = languageExports(LANGUAGE_FILES);
    const all = [fixture('en', en), { tag: 'en-XA', nativeName: 'Pseudo', messages: pseudoLocalize(en) }, ...infos];

    expect(problems).toEqual([]);
    expect(infos).toHaveLength(Object.keys(LANGUAGE_FILES).length);
    expect(all.flatMap((info) => catalogProblems(info))).toEqual([]);
  });
});

describe('shipped languages are complete (Ruling 94)', () => {
  const { infos } = languageExports(LANGUAGE_FILES);

  it('finds a key a language lacks, leaves undefined or leaves blank', () => {
    const { 'menu.file': _dropped, ...rest } = en;
    const info = fixture(XX, { ...rest, 'menu.edit': undefined, 'menu.view': ' ', 'status.words': { one: '{n} Wort', other: '' } });

    expect(missingKeys(info)).toEqual(['menu.file', 'menu.edit', 'menu.view', 'status.words']);
    expect(missingKeys(fixture(XX, en))).toEqual([]);
  });

  it('finds a rule a rules file lacks, and a missing rules file', () => {
    const { 'lint.rules.MD018': _dropped, ...rest } = enRules;

    expect(missingRules(XX, { './xx-x-fixture.rules.ts': { xxRules: rest } })).toEqual(['lint.rules.MD018']);
    expect(missingRules(XX, { './xx-x-fixture.rules.ts': { xxRules: enRules } })).toEqual([]);
    expect(missingRules(XX, {})).toEqual(['./xx-x-fixture.rules.ts']);
  });

  it('names a rule whose English changed since it was translated', () => {
    const from = { ...enRules, 'lint.rules.MD013': 'Line length (old)' };

    expect(staleRules(XX, { './xx-x-fixture.rules.ts': { xxRules: enRules, xxRulesFrom: from } })).toEqual([
      'lint.rules.MD013: English is now "Line length"; xx-x-fixture was translated from "Line length (old)"',
    ]);
    expect(staleRules(XX, { './xx-x-fixture.rules.ts': { xxRules: enRules, xxRulesFrom: enRules } })).toEqual([]);
  });

  it('ships German', () => {
    expect(infos.map((info) => [info.tag, info.nativeName])).toEqual([['de', 'Deutsch']]);
  });

  it('registers every language file, so Settings lists each one', () => {
    expect(i18n.languages().map((l) => l.tag)).toEqual(['en', ...infos.map((info) => info.tag)]);
  });

  it.each(infos.map((info) => [info.tag, info] as const))('%s has every English key, none blank, so none falls back', (_tag, info) => {
    expect(missingKeys(info)).toEqual([]);
  });

  // A markdownlint upgrade that adds a rule fails here until each language has it.
  it.each(infos.map((info) => [info.tag] as const))('%s.rules.ts has every rule en.rules.ts has', (tag) => {
    expect(missingRules(tag)).toEqual([]);
  });

  // A reworded English rule fails here until the translator checks that rule again.
  it.each(infos.map((info) => [info.tag] as const))('%s.rules.ts was translated from the English en.rules.ts has now', (tag) => {
    expect(staleRules(tag)).toEqual([]);
  });
});
