import { beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogProblems } from './check';
import { en } from './en';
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

function fixture(tag: string, messages: Record<string, unknown>): LanguageInfo {
  return { tag, nativeName: tag, messages: messages as Translation };
}

describe('t', () => {
  it('fills a key moved from the a11y strings', () => {
    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('notes.md, Markdown source');
  });

  it('shows English for a key the language in use lacks', () => {
    i18n.registerLanguage(fixture('de', { [FILES]: { one: '{n} Datei', other: '{n} Dateien' } }));
    i18n.setUiLanguage('de');

    expect(i18n.uiLanguage.tag).toBe('de');
    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('notes.md, Markdown source');
  });

  it('shows the language in use for a key it has', () => {
    i18n.registerLanguage(fixture('de', { 'a11y.editorName': '{title}, Markdown-Quelltext' }));
    i18n.setUiLanguage('de');

    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('notes.md, Markdown-Quelltext');
  });

  it('calls a function entry with the values', () => {
    i18n.registerLanguage(fixture('de', { 'a11y.editorName': (v: Record<string, string>) => `«${v.title}»` }));
    i18n.setUiLanguage('de');

    expect(i18n.t('a11y.editorName', { title: 'notes.md' })).toBe('«notes.md»');
  });
});

describe('plural', () => {
  it('picks the form and formats the count in English', () => {
    i18n.registerLanguage(fixture('en', { [FILES]: { one: '{n} file', other: '{n} files' } }));

    expect(i18n.plural(FILES, 1)).toBe('1 file');
    expect(i18n.plural(FILES, 1234)).toBe('1,234 files');
  });

  it('formats the count for the language in use', () => {
    i18n.registerLanguage(fixture('de', { [FILES]: { one: '{n} Datei', other: '{n} Dateien' } }));
    i18n.setUiLanguage('de');

    expect(i18n.plural(FILES, 1)).toBe('1 Datei');
    expect(i18n.plural(FILES, 1234)).toBe('1.234 Dateien');
  });

  it('fills other named values beside the count', () => {
    i18n.registerLanguage(fixture('en', { [FILES]: { one: '{n} file in {dir}', other: '{n} files in {dir}' } }));

    expect(i18n.plural(FILES, 2, { dir: 'docs' })).toBe('2 files in docs');
  });
});

describe('uiLanguage', () => {
  it('is English until a registered language is set', () => {
    expect(i18n.uiLanguage.tag).toBe('en');
    i18n.setUiLanguage('de');
    expect(i18n.uiLanguage.tag).toBe('en');
  });

  it('lists English and each registered language', () => {
    i18n.registerLanguage(fixture('de', {}));

    expect(i18n.languages().map((l) => l.tag)).toEqual(['en', 'de']);
  });
});

describe('resolveLanguage', () => {
  it('matches a system language by its base language once that is registered', () => {
    expect(i18n.resolveLanguage('auto', ['de-AT', 'en'])).toBe('en');

    i18n.registerLanguage(fixture('de', {}));

    expect(i18n.resolveLanguage('auto', ['de-AT', 'en'])).toBe('de');
  });

  it('prefers language and region, then language', () => {
    i18n.registerLanguage(fixture('pt', {}));
    expect(i18n.resolveLanguage('auto', ['pt-BR'])).toBe('pt');

    i18n.registerLanguage(fixture('pt-BR', {}));
    expect(i18n.resolveLanguage('auto', ['pt-BR'])).toBe('pt-BR');
  });

  it('uses a chosen language, and the system for one Lintel lacks', () => {
    i18n.registerLanguage(fixture('de', {}));

    expect(i18n.resolveLanguage('de', ['en-GB'])).toBe('de');
    expect(i18n.resolveLanguage('fr', ['de-CH'])).toBe('de');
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

describe('catalog shape', () => {
  const SOURCE: Catalog = {
    'x.text': 'Text',
    'x.fn': (v) => `Hi ${v.name}`,
    'x.files': { one: '{n} file', other: '{n} files' },
  };

  it('passes a language that matches English', () => {
    const de = fixture('de', { 'x.text': 'Text', 'x.fn': () => 'Hallo', 'x.files': { one: '{n} Datei', other: '{n} Dateien' } });

    expect(catalogProblems(de, SOURCE)).toEqual([]);
  });

  it('fails a key English lacks', () => {
    expect(catalogProblems(fixture('de', { 'x.extra': 'Extra' }), SOURCE)).toEqual(['de: x.extra is not in English']);
  });

  it('fails a value whose shape differs from English', () => {
    expect(catalogProblems(fixture('de', { 'x.fn': 'Hallo' }), SOURCE)).toEqual([
      'de: x.fn is a string, English has a function',
    ]);
    expect(catalogProblems(fixture('de', { 'x.text': () => 'Text' }), SOURCE)).toEqual([
      'de: x.text is a function, English has a string',
    ]);
    expect(catalogProblems(fixture('de', { 'x.files': '{n} Dateien' }), SOURCE)).toEqual([
      'de: x.files is a string, English has a plural',
    ]);
  });

  it('fails a plural without every form the language needs', () => {
    const pl = fixture('pl', { 'x.files': { one: '{n} plik', other: '{n} pliku' } });

    expect(catalogProblems(pl, SOURCE)).toEqual(['pl: x.files lacks few, many']);
    expect(
      catalogProblems(fixture('pl', { 'x.files': { one: '{n} plik', few: '{n} pliki', many: '{n} plików', other: '{n} pliku' } }), SOURCE),
    ).toEqual([]);
  });

  it('passes English, en-XA and every language file', () => {
    const files = import.meta.glob<Record<string, unknown>>(
      ['./*.ts', '!./*.test.ts', '!./{en,types,index.svelte,pseudo,check}.ts'],
      { eager: true },
    );
    const shipped = Object.values(files)
      .flatMap((module) => Object.values(module))
      .filter((v): v is LanguageInfo => typeof v === 'object' && v !== null && 'tag' in v && 'messages' in v);
    const all = [fixture('en', en), { tag: 'en-XA', nativeName: 'Pseudo', messages: pseudoLocalize(en) }, ...shipped];

    expect(all.flatMap((info) => catalogProblems(info))).toEqual([]);
  });
});
