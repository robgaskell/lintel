import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from './en';
import { pseudoLocalize } from './pseudo';

let i18n: typeof import('./index.svelte');
let ui: typeof import('./uiError');

// A fresh registry for each test, so en-XA never leaks.
beforeEach(async () => {
  vi.resetModules();
  i18n = await import('./index.svelte');
  ui = await import('./uiError');
});

function useXa() {
  i18n.registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
  i18n.setUiLanguage('en-XA');
}

describe('uiErrorText', () => {
  it("gives the catalog entry for a code, filled with the error's args", () => {
    const err = { code: 'files.notRead', args: { path: '/a.md', reason: 'gone' }, message: 'x' };

    expect(ui.uiErrorText(err)).toBe('Could not read /a.md: gone');
  });

  // Ruling 69: a code whose English already names a file.
  it('follows the UI language, naming the file', () => {
    useXa();

    const text = ui.uiErrorText({ code: 'files.readTimedOut', args: { path: '/a.md' }, message: 'x' });

    expect(text).toMatch(/^⟦Timed out reading \/a\.md\.~+⟧$/);
  });

  it("gives Rust's message for a code the catalog lacks", () => {
    expect(ui.uiErrorText({ code: 'files.fromTheFuture', args: {}, message: 'Rust says no.' })).toBe('Rust says no.');
  });

  // Ruling 68: only the catalog's own keys count, never one an object inherits.
  it('gives the message for a key the catalog only inherits', () => {
    const key = 'errors.fixture.inherited';
    Object.defineProperty(Object.prototype, key, { value: 'Inherited text', configurable: true });
    try {
      expect(ui.uiErrorText({ code: 'fixture.inherited', args: {}, message: 'm' })).toBe('m');
    } finally {
      delete (Object.prototype as Record<string, unknown>)[key];
    }
  });

  it('passes a string through', () => {
    expect(ui.uiErrorText('The tab menu broke.')).toBe('The tab menu broke.');
  });

  it("gives an Error's message", () => {
    expect(ui.uiErrorText(new Error('no window'))).toBe('no window');
  });

  it('never throws, whatever it is given', () => {
    const odd = [
      undefined,
      null,
      42,
      Object.create(null),
      { code: 'files.notRead', message: 'no args' },
      { code: 'files.notRead', args: null, message: 'null args' },
      { code: 'files.notRead', args: { path: 7, reason: {} }, message: 'odd args' },
      { code: 7, message: 'odd code' },
    ];

    expect(odd.map((err) => ui.uiErrorText(err))).toEqual([
      'undefined',
      'null',
      '42',
      '[object Object]',
      'Could not read {path}: {reason}',
      'Could not read {path}: {reason}',
      'Could not read {path}: {reason}',
      '[object Object]',
    ]);
  });
});

// Ruling 69: a dialog that showed String(err) reads as before for anything but a UiError.
describe('rejectionText', () => {
  it('gives a UiError in words, and anything else as String() gives it', () => {
    expect(ui.rejectionText({ code: 'files.readOnly', args: {}, message: 'm' })).toBe('This file is read-only.');
    expect(ui.rejectionText(new Error('gone'))).toBe('Error: gone');
    expect(ui.rejectionText('gone')).toBe('gone');
    expect(ui.rejectionText(Object.create(null))).toBe('[object Object]');
  });
});

describe('hasCatalogText', () => {
  it('is true only for a UiError whose code the catalog has', () => {
    expect(ui.hasCatalogText({ code: 'files.readOnly', args: {}, message: 'm' })).toBe(true);
    expect(ui.hasCatalogText({ code: 'files.fromTheFuture', args: {}, message: 'm' })).toBe(false);
    expect(ui.hasCatalogText('files.readOnly')).toBe(false);
  });
});

// Every UiError::new in Rust names its code and its English entry as literals.
const RUST_DIR = 'src-tauri/src';
const CALL = /UiError::new\(\s*"([\w.]+)",\s*"((?:[^"\\]|\\.)*)",\s*\[([^\]]*)\]/g;
// The front end puts these in a sentence of their own (Ruling 73).
const LIVE_RELOAD_OFF = 'Live reload is off: ';

function rustErrors(): { file: string; code: string; english: string; args: string[] }[] {
  return readdirSync(RUST_DIR)
    .filter((name) => name.endsWith('.rs'))
    .flatMap((file) => {
      // Test modules make errors of their own.
      const source = readFileSync(join(RUST_DIR, file), 'utf8').replace(/\r\n/g, '\n').split('#[cfg(test)]\nmod tests')[0]!;
      return [...source.matchAll(CALL)].map((m) => ({
        file,
        code: m[1]!,
        english: m[2]!.replace(/\\(.)/g, '$1'),
        args: [...m[3]!.matchAll(/\(\s*"(\w+)"\s*,/g)].map((arg) => arg[1]!),
      }));
    });
}

describe("Rust's error codes", () => {
  const found = rustErrors();
  const catalog = en as Record<string, unknown>;

  it('are found', () => {
    expect(found.length).toBeGreaterThan(30);
  });

  it("each has an English entry that reads as Rust's message (Ruling 69)", () => {
    const wrong = found.flatMap(({ file, code, english }) => {
      const want = code.startsWith('watch.') ? LIVE_RELOAD_OFF + english : english;
      const have = catalog[`errors.${code}`];
      return have === want ? [] : [`${file}: errors.${code} is ${JSON.stringify(have)}, Rust says ${JSON.stringify(want)}`];
    });

    expect(wrong).toEqual([]);
  });

  it('name an arg for each placeholder in their English, and no other', () => {
    const sorted = (names: Iterable<string>) => [...new Set(names)].sort().join(', ');
    const wrong = found.flatMap(({ file, code, english, args }) => {
      const placeholders = sorted([...english.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
      return placeholders === sorted(args) ? [] : [`${file}: ${code} fills {${placeholders}} with args (${sorted(args)})`];
    });

    expect(wrong).toEqual([]);
  });

  it('cover every errors.* entry', () => {
    const codes = new Set(found.map(({ code }) => `errors.${code}`));
    const orphans = Object.keys(en).filter((key) => key.startsWith('errors.') && !codes.has(key));

    expect(orphans).toEqual([]);
  });

  it('include the Files sidebar errors, each naming the folder', () => {
    const folders = found.filter(({ file }) => file === 'folders.rs');
    for (const code of ['folders.notFound', 'folders.unreadable', 'folders.notAFolder']) {
      expect(folders.find((error) => error.code === code)?.args).toEqual(['name']);
    }
  });

  it('include the folder watch errors, the limit naming nothing and the other its reason', () => {
    const watch = found.filter(({ file }) => file === 'folder_watch.rs');
    expect(watch.find((error) => error.code === 'folders.watchLimit')?.args).toEqual([]);
    expect(watch.find((error) => error.code === 'folders.watchFailed')?.args).toEqual(['reason']);
  });

  it('include the rename failure, naming the item and the reason', () => {
    const folders = found.filter(({ file }) => file === 'folders.rs');
    expect(folders.find((error) => error.code === 'files.renameFailed')?.args).toEqual(['name', 'reason']);
  });

  it('include the trash failure, naming the item and the reason', () => {
    const folders = found.filter(({ file }) => file === 'folders.rs');
    expect(folders.find((error) => error.code === 'trash.failed')?.args).toEqual(['name', 'reason']);
  });

  it('name one English text each', () => {
    const seen = new Map<string, string>();
    const clashes = found.flatMap(({ code, english }) => {
      const before = seen.get(code);
      seen.set(code, english);
      return before === undefined || before === english ? [] : [code];
    });

    expect(clashes).toEqual([]);
  });
});
