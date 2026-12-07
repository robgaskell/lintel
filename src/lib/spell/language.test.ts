import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { Text } from '@codemirror/state';
import { docLangOf, resolveSpellLang } from './language';

vi.mock('yaml', async (actual) => {
  const yaml = await actual<typeof import('yaml')>();
  return { ...yaml, parse: vi.fn(yaml.parse) };
});

const app = (lang: 'en-GB' | 'en-US') => ({ lang, source: 'app', unknownDocLang: null });

describe('resolveSpellLang: Automatic follows the system language (spec item 5)', () => {
  it('gives English (US) for en-US', () => {
    expect(resolveSpellLang('auto', null, 'en-US')).toEqual(app('en-US'));
  });

  it('gives English (UK) for each other listed English', () => {
    for (const code of ['en-GB', 'en-AU', 'en-NZ', 'en-IE', 'en-ZA', 'en-IN', 'en-CA']) {
      expect(resolveSpellLang('auto', null, code), code).toEqual(app('en-GB'));
    }
  });

  it('gives English (US) for a language that is not English', () => {
    for (const code of ['fr-FR', 'de', 'ja-JP', '']) {
      expect(resolveSpellLang('auto', null, code), code).toEqual(app('en-US'));
    }
  });

  it('ignores case and reads _ as - (Ruling 43)', () => {
    expect(resolveSpellLang('auto', null, 'EN-gb').lang).toBe('en-GB');
    expect(resolveSpellLang('auto', null, 'en_AU').lang).toBe('en-GB');
    expect(resolveSpellLang('auto', null, 'en_us').lang).toBe('en-US');
  });

  it('gives English (US) for a bare en (Ruling 43)', () => {
    expect(resolveSpellLang('auto', null, 'en')).toEqual(app('en-US'));
  });

  it('gives English (UK) for an English region not in the list ("any other English")', () => {
    expect(resolveSpellLang('auto', null, 'en-SG').lang).toBe('en-GB');
    expect(resolveSpellLang('auto', null, 'en-001').lang).toBe('en-GB');
  });

  it('reads the region past a script subtag or a Linux encoding', () => {
    expect(resolveSpellLang('auto', null, 'en-Latn-US').lang).toBe('en-US');
    expect(resolveSpellLang('auto', null, 'en_GB.UTF-8').lang).toBe('en-GB');
    expect(resolveSpellLang('auto', null, 'en_US.UTF-8').lang).toBe('en-US');
    expect(resolveSpellLang('auto', null, 'en_GB@euro').lang).toBe('en-GB');
  });

  it('stops at an extension, so a bare en with one stays US (Ruling 46)', () => {
    expect(resolveSpellLang('auto', null, 'en-u-ca-gregory').lang).toBe('en-US');
    expect(resolveSpellLang('auto', null, 'en-u-nu-latn').lang).toBe('en-US');
    expect(resolveSpellLang('auto', null, 'en-GB-u-ca-gregory').lang).toBe('en-GB');
  });

  it('gives US for an empty or missing system language, without throwing (Ruling 46)', () => {
    expect(resolveSpellLang('auto', null, '')).toEqual(app('en-US'));
    expect(resolveSpellLang('auto', null, undefined as unknown as string)).toEqual(app('en-US'));
  });
});

describe('resolveSpellLang: a chosen app language', () => {
  it('beats the system language', () => {
    expect(resolveSpellLang('en-GB', null, 'en-US')).toEqual(app('en-GB'));
    expect(resolveSpellLang('en-US', null, 'en-GB')).toEqual(app('en-US'));
  });
});

describe('resolveSpellLang: a front matter lang (spec item 6)', () => {
  it('wins over the app language, whatever its case', () => {
    expect(resolveSpellLang('en-GB', 'EN-us', 'en-GB')).toEqual({
      lang: 'en-US',
      source: 'document',
      unknownDocLang: null,
    });
    expect(resolveSpellLang('auto', 'en-us', 'en-GB').lang).toBe('en-US');
  });

  it('maps each listed English as the system language does', () => {
    for (const code of ['en-GB', 'en-AU', 'en-NZ', 'en-IE', 'en-ZA', 'en-IN', 'en-CA', 'en_ca']) {
      expect(resolveSpellLang('en-US', code, 'en-US'), code).toEqual({
        lang: 'en-GB',
        source: 'document',
        unknownDocLang: null,
      });
    }
  });

  it('leaves the app language in force for any other value, and reports it', () => {
    expect(resolveSpellLang('auto', 'de', 'en-GB')).toEqual({
      lang: 'en-GB',
      source: 'app',
      unknownDocLang: 'de',
    });
    expect(resolveSpellLang('en-US', 'fr-FR', 'en-GB')).toEqual({
      lang: 'en-US',
      source: 'app',
      unknownDocLang: 'fr-FR',
    });
  });

  it('treats a bare en, or an English region not listed, as unknown (Ruling 43)', () => {
    expect(resolveSpellLang('en-GB', 'en', 'en-GB')).toEqual({ lang: 'en-GB', source: 'app', unknownDocLang: 'en' });
    expect(resolveSpellLang('en-GB', 'en-SG', 'en-GB').unknownDocLang).toBe('en-SG');
  });
});

describe('docLangOf', () => {
  it('reads lang from the front matter as written', () => {
    expect(docLangOf('---\ntitle: Notes\nlang: EN-us\n---\nthe color\n')).toBe('EN-us');
  });

  it('reads the key in any case, taking the first top-level one (Ruling 97)', () => {
    expect(docLangOf('---\nLANG: en-GB\n---\n')).toBe('en-GB');
    expect(docLangOf('---\nLang: en-US\n---\n')).toBe('en-US');
    expect(docLangOf('---\nLang: en-US\nlang: en-GB\n---\n')).toBe('en-US');
    expect(docLangOf('---\nmeta:\n  lang: en-GB\n---\n')).toBeNull();
  });

  it('is null with no front matter, no lang key or an empty lang', () => {
    expect(docLangOf('lang: en-GB\n\ntext')).toBeNull();
    expect(docLangOf('---\ntitle: Notes\n---\ntext')).toBeNull();
    expect(docLangOf('---\nlang:\n---\ntext')).toBeNull();
    expect(docLangOf("---\nlang: '  '\n---\ntext")).toBeNull();
  });

  it('is null when the front matter is not valid YAML', () => {
    expect(docLangOf('---\nlang: [en-GB\n---\ntext')).toBeNull();
  });

  it('trims the value, and reads one after a BOM or with CRLF line ends', () => {
    expect(docLangOf("---\nlang: ' en-GB '\n---\n")).toBe('en-GB');
    expect(docLangOf('﻿---\r\nlang: en-GB\r\n---\r\ntext')).toBe('en-GB');
  });

  it('reads the fences as the preview does', () => {
    expect(docLangOf('--- \t\nlang: en-GB\n---\t \ntext')).toBe('en-GB');
    expect(docLangOf('---\nlang: en-GB\n---')).toBe('en-GB');
    expect(docLangOf('---\nlang: en-GB\n\n---\n\n---\nlang: en-US\n')).toBe('en-GB');
    expect(docLangOf('---\nlang: en-GB\ntext')).toBeNull();
    expect(docLangOf('---\nlang: en-GB\n...\ntext')).toBeNull();
    expect(docLangOf('----\nlang: en-GB\n---\n')).toBeNull();
    expect(docLangOf('---x\nlang: en-GB\n---\n')).toBeNull();
    expect(docLangOf('---\nlang: en-GB\n --- \n---x\n')).toBeNull();
    expect(docLangOf('\n---\nlang: en-GB\n---\n')).toBeNull();
    expect(docLangOf('---')).toBeNull();
  });

  it('returns a lang that is not a string as text, so it can be reported', () => {
    expect(docLangOf('---\nlang: 42\n---\n')).toBe('42');
    expect(docLangOf('---\nlang: [en-GB, en-US]\n---\n')).toBe('["en-GB","en-US"]');
  });

  it("reads an editor's Text as it reads the same string, so an edit needs no copy (spec: Large files)", () => {
    const cases = [
      '---\ntitle: Notes\nlang: EN-us\n---\nthe color\n',
      '---\nLang: en-US\nlang: en-GB\n---\n',
      'lang: en-GB\n\ntext',
      '---\nlang: [en-GB\n---\ntext',
      '\uFEFF---\r\nlang: en-GB\r\n---\r\ntext',
      '--- \t\nlang: en-GB\n---\t \ntext',
      '---\nlang: en-GB\n---',
      '---\nlang: en-GB\n\n---\n\n---\nlang: en-US\n',
      '---\nlang: en-GB\ntext',
      '---\nlang: en-GB\n --- \n---x\n',
      '\n---\nlang: en-GB\n---\n',
      '---\n---\n',
      '---',
    ];
    for (const raw of cases) {
      expect(docLangOf(Text.of(raw.split(/\r\n?|\n/))), raw).toBe(docLangOf(raw));
    }
  });

  it('parses the YAML again only when the front matter changes, as App reads it per keystroke', () => {
    vi.mocked(parse).mockClear();
    expect(docLangOf('---\nlang: en-AU\n---\nthe body')).toBe('en-AU');
    expect(docLangOf('---\nlang: en-AU\n---\nthe body, edited')).toBe('en-AU');
    expect(parse).toHaveBeenCalledTimes(1);
    expect(docLangOf('---\nlang: en-NZ\n---\nthe body, edited')).toBe('en-NZ');
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it('never throws on a value that refers to itself (Ruling 46)', () => {
    expect(docLangOf('---\nlang: &a [*a]\n---\n')).toEqual(expect.any(String));
    expect(docLangOf('---\nlang: &a {x: *a}\n---\n')).toEqual(expect.any(String));
  });
});
