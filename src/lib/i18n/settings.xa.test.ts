import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { resetFakes, updateState } from '../../test/fakes';
import { LINT_RULES } from '../lint/rules';
import { ruleKey } from '../lint/ruleNames';
import type { UpdateState } from '../os/updater';
import { currentPlatform } from '../os/platform';
import { installCli, makeDefaultHandler, spellRemoveWord, spellWords } from '../ipc';
import { DEFAULT_SETTINGS, loadSettings, NotLoadedError, settings, updateSettings, type Settings } from '../settings/settings.svelte';
import SettingsApp from '../../settings/SettingsApp.svelte';
import { saveError } from '../../settings/save.svelte';
import { EDITOR_FONTS, READING_FONTS } from '../../settings/AppearanceSection.svelte';
import { languages, registerLanguage, setUiLanguage } from './index.svelte';
import { en } from './en';
import { pseudoLocalize } from './pseudo';

// The Settings window in en-XA shows nothing outside ⟦…⟧ (spec item 3, Ruling 60).
const load = vi.hoisted(() => ({ fail: null as unknown }));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/event', () => import('../../test/fakes').then((f) => f.eventModule));
vi.mock('@tauri-apps/api/core', () => import('../../test/fakes').then((f) => f.coreModule));
vi.mock('../settings/settings.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../settings/settings.svelte')>();
  return {
    ...real,
    loadSettings: vi.fn(async () => {
      if (load.fail) throw load.fail;
      return real.settings;
    }),
    onSettingsChanged: vi.fn(() => () => {}),
    updateSettings: vi.fn(async () => {}),
  };
});
vi.mock('../theme/theme', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../theme/theme')>()),
  followTheme: vi.fn(() => () => {}),
}));
const win = vi.hoisted(() => ({ destroy: vi.fn(async () => {}), setTitle: vi.fn(async (_title: string) => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => win }));
vi.mock('../os/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../os/platform')>()),
  isMac: vi.fn(() => true),
  currentPlatform: vi.fn(() => 'macos'),
}));
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  spellWords: vi.fn(async () => [SAVED_WORD]),
  spellRemoveWord: vi.fn(async () => {}),
  installCli: vi.fn(async () => INSTALLED),
  makeDefaultHandler: vi.fn(async () => {}),
}));
// Rust's update service, as Settings hears it.
const rust = vi.hoisted(() => ({
  send: (_state: UpdateState) => {},
  noWindow: () => {},
  check: vi.fn(async () => {}),
  restart: vi.fn(async () => {}),
}));
vi.mock('../os/updater', () => ({
  followUpdatesInSettings: vi.fn((onState: (state: UpdateState) => void) => {
    rust.send = onState;
    return () => {};
  }),
  checkForUpdates: rust.check,
  restartFromSettings: rust.restart,
  followQuitRounds: vi.fn(() => () => {}),
  followRestartRefusals: vi.fn((onNoWindow: () => void) => {
    rust.noWindow = onNoWindow;
    return () => {};
  }),
}));

const VERSION = '9.8.7';
const SAVED_WORD = 'fixtureword';
// What Rust sends: a code the catalog words. Its English message must never show (Ruling 81).
const rustSays = (code: string, args: Record<string, string> = {}) => ({ code, args, message: 'Rust English' });
const INSTALLED = rustSays('os.cliInstalled', { path: '/h/.local/bin/lintel' });
// Spelling's failures are logged, never shown.
const SPELL_ENGINE_FAILED = new Error('spell-engine-text');
// A library's own error text: the store plugin's, or Tauri's for an event it could not send.
const LIBRARY_FAILED = 'LIBRARY-failure-text';
// The six real family names; "System" and "System mono" are text (Ruling 60).
const FAMILIES = [...READING_FONTS, ...EDITOR_FONTS].flatMap((font) => font.family ?? []);

const EXCEPTIONS: { reason: string; allows: (token: string, where: Where) => boolean }[] = [
  {
    reason: "a lint rule's id and name in Settings > Lint: markdownlint's names, not text",
    allows: (token, where) =>
      where.kind === 'text' && LINT_RULES.some((rule) => token === rule.id || token === ruleKey(rule)),
  },
  {
    reason: "a word saved to the user's dictionary: their data, not text",
    allows: (token, where) => where.kind === 'text' && token === SAVED_WORD,
  },
  {
    reason: 'each language is named in its own language (spec item 4)',
    allows: (_token, where) =>
      where.lang !== null && languages().some((l) => l.tag === where.lang && l.nativeName === where.whole),
  },
  {
    reason: "library text: the store plugin's load error, and Tauri's when Check now or Restart now cannot reach Rust (Ruling 74)",
    allows: (token) => token === LIBRARY_FAILED,
  },
];

const SKIPPED = 'style, script';
const ATTRIBUTES = ['aria-label', 'aria-valuetext', 'aria-description', 'aria-roledescription', 'title', 'placeholder', 'alt'] as const;

type Where = { kind: 'text' | (typeof ATTRIBUTES)[number]; whole: string; lang: string | null };

// Brackets go innermost first. The version and font names are data (Ruling 60).
function outsideBrackets(text: string): string {
  let rest = text.split(VERSION).join(' ');
  for (const family of FAMILIES) rest = rest.split(family).join(' ');
  for (let before = ''; before !== rest; ) {
    before = rest;
    rest = rest.replace(/⟦[^⟦⟧]*⟧/g, ' ');
  }
  return rest;
}

/** Every token outside ⟦…⟧ that no exception allows, with where it was found. */
function leaks(root: HTMLElement): string[] {
  const found: string[] = [];
  const check = (value: string, where: Where) => {
    const rest = outsideBrackets(value);
    for (const token of rest.split(/\s+/).filter(Boolean)) {
      if (EXCEPTIONS.some((exception) => exception.allows(token, where))) continue;
      const at = rest.indexOf(token);
      const near = rest.slice(Math.max(0, at - 30), at + token.length + 30).replace(/\s+/g, ' ');
      found.push(`${where.kind}: ${JSON.stringify(token)} near ${JSON.stringify(near)}`);
    }
  };
  // One string, spaced at each node, so a sentence split by markup (tParts) is still one ⟦…⟧.
  // Text in an element with its own lang is checked on its own.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const lang = node.parentElement?.closest('[lang]');
    if (lang && root.contains(lang)) check(node.nodeValue ?? '', { kind: 'text', whole: node.nodeValue ?? '', lang: lang.getAttribute('lang') });
    else text += ` ${node.nodeValue}`;
  }
  check(text, { kind: 'text', whole: text, lang: null });
  for (const kind of ATTRIBUTES) {
    for (const el of root.querySelectorAll(`[${kind}]`)) {
      const value = el.getAttribute(kind)!;
      check(value, { kind, whole: value, lang: null });
    }
  }
  return found;
}

function expectOnlyCatalog(root: HTMLElement): void {
  expect(root.textContent).toContain('⟦');
  expect(leaks(root)).toEqual([]);
}

// Every message on screen follows a switch (Ruling 63); then back to en-XA, so the scan goes on.
function expectFollowsSwitch(root: HTMLElement): void {
  setUiLanguage('en');
  flushSync();
  const attributes = ATTRIBUTES.flatMap((kind) => [...root.querySelectorAll(`[${kind}]`)].map((el) => el.getAttribute(kind)!));
  expect([root.textContent!, ...attributes].filter((text) => text.includes('⟦'))).toEqual([]);
  setUiLanguage('en-XA');
  flushSync();
  expectOnlyCatalog(root);
}

const headings = (root: HTMLElement) =>
  [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => `${h.tagName} ${h.id}`);

async function openSection(id: string) {
  history.replaceState(null, '', `/?view=settings&section=${id}`);
  const view = render(SettingsApp);
  await vi.waitFor(() => expect(view.container.querySelector('fieldset')!.disabled).toBe(false));
  return view;
}

const send = (state: Partial<UpdateState>) => {
  rust.send(updateState({ appVersion: VERSION, ...state }));
  flushSync();
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetFakes();
  load.fail = null;
  saveError.error = null;
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS) as Settings);
  // SettingsApp applies the saved language once settings load.
  settings.ui.language = 'en-XA';
  vi.clearAllMocks();
  vi.mocked(currentPlatform).mockReturnValue('macos');
  registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
  setUiLanguage('en-XA');
});

afterEach(() => {
  setUiLanguage('en');
  history.replaceState(null, '', '/');
});

describe('The Settings window in en-XA (spec item 3, Ruling 60)', () => {
  it('shows Appearance, its palette editor and its sample text only from the catalog, with h2, h3 and h4 kept', async () => {
    // A text colour equal to the page gives the palette editor a problem list to show.
    settings.palettes.light.text = settings.palettes.light.background;
    const { container } = await openSection('appearance');
    await fireEvent.click(container.querySelector('[aria-controls="palette-editor"]')!);

    expectOnlyCatalog(container);

    expectFollowsSwitch(container);
    expect(container.querySelector('.problems li')).not.toBeNull();
    expect(headings(container)).toEqual([
      'H2 settings-section-heading',
      'H3 theme-label',
      'H3 accent-label',
      'H4 palette-light',
      'H4 palette-dark',
      'H3 preview-label',
      'H3 remote-label',
    ]);
  });

  it('names each language in the Language select by its own name', async () => {
    registerLanguage({ tag: 'en-x-fixture', nativeName: 'Fixture-own-name', messages: {} });
    const { container } = await openSection('appearance');

    const named = [...container.querySelectorAll('option[lang]')].map((o) => [o.getAttribute('lang'), o.textContent]);
    expect(named).toEqual(languages().map((l) => [l.tag, l.nativeName]));
    expect(named).toContainEqual(['en-x-fixture', 'Fixture-own-name']);
  });

  it('shows Editor, Lint and Spelling only from the catalog, with their headings kept', async () => {
    for (const [id, heading] of [
      ['editor', 'H3 default-mode-label'],
      ['lint', 'H3 lint-rules-label'],
      ['spelling', 'H3 spell-words-label'],
    ]) {
      const { container, unmount } = await openSection(id);
      if (id === 'spelling') await vi.waitFor(() => expect(container.querySelector('.hint + ul, ul li')).not.toBeNull());

      expectOnlyCatalog(container);

      expectFollowsSwitch(container);
      expect(headings(container)).toEqual(['H2 settings-section-heading', heading]);
      unmount();
    }
  });

  it("shows Files and its outcomes only from the catalog, Rust's included", async () => {
    const { container, getAllByRole } = await openSection('files');
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);
    expect(headings(container)).toEqual(['H2 settings-section-heading']);

    const [install, makeDefault] = getAllByRole('button').filter((b) => b.closest('main'));
    await fireEvent.click(install!);
    await fireEvent.click(makeDefault!);
    await vi.waitFor(() => expect(container.querySelector('#default-outcome')!.textContent).not.toBe(''));
    expect(container.querySelector('#install-outcome')!.textContent).toMatch(/^⟦Installed the lintel command at \/h\/\.local\/bin\/lintel\.~+⟧$/);
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);

    vi.mocked(currentPlatform).mockReturnValue('windows');
    vi.mocked(installCli).mockRejectedValueOnce(rustSays('os.cliNotReplaced', { path: '/h/.local/bin/lintel' }));
    await fireEvent.click(install!);
    await fireEvent.click(makeDefault!);
    await vi.waitFor(() => expect(container.querySelector('#install-outcome')!.textContent).toMatch(/^⟦A different `lintel` already exists at \/h\/\.local\/bin\/lintel,/));
    // The Windows sentence must be on screen for the scan to see it (Ruling 76).
    await vi.waitFor(() => expect(container.querySelector('#default-outcome')!.textContent).toMatch(/Default apps/));
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);

    vi.mocked(makeDefaultHandler).mockRejectedValueOnce(rustSays('os.appNotFound'));
    await fireEvent.click(makeDefault!);
    await vi.waitFor(() => expect(container.querySelector('#default-outcome')!.textContent).toMatch(/^⟦macOS does not know where Lintel is installed\./));
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);

    // The real request, left unanswered: Settings words the timeout itself (Ruling 80).
    const { installCli: ask } = await vi.importActual<typeof import('../ipc')>('../ipc');
    vi.mocked(installCli).mockImplementationOnce(ask);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    await fireEvent.click(install!);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(container.querySelector('#install-outcome')!.textContent).toMatch(/^⟦Lintel did not answer\. Try again\.~+⟧$/);
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);
  });

  it('shows the hint naming the File and Open Recent menus from the catalog', async () => {
    const { container } = await openSection('files');

    const hint = container.querySelector('#recent-limit-hint')!.textContent!;
    expect(hint).toContain('⟦File~~⟧');
    expect(hint).toContain('⟦Open Recent~~~~~⟧');
  });

  it("shows Spelling's two failures only from the catalog", async () => {
    vi.mocked(spellWords).mockRejectedValueOnce(SPELL_ENGINE_FAILED);
    const unread = await openSection('spelling');
    await vi.waitFor(() => expect(unread.container.querySelector('.problem')).not.toBeNull());
    expectOnlyCatalog(unread.container);
    expectFollowsSwitch(unread.container);
    unread.unmount();

    vi.mocked(spellRemoveWord).mockRejectedValueOnce(SPELL_ENGINE_FAILED);
    const { container } = await openSection('spelling');
    await vi.waitFor(() => expect(container.querySelector('.remove')).not.toBeNull());
    await fireEvent.click(container.querySelector('.remove')!);
    await vi.waitFor(() => expect(container.querySelector('.problem')?.textContent).toContain(SAVED_WORD));
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);
  });

  it('names the menus in the hint without their access-key marks (Ruling 62)', async () => {
    registerLanguage({
      tag: 'en-x-access',
      nativeName: 'Fixture keys',
      messages: { 'menu.file': '&Fixture-file', 'menu.openRecent': 'Open &Recent && more' },
    });
    settings.ui.language = 'en-x-access';
    const { container } = await openSection('files');

    expect(container.querySelector('#recent-limit-hint')!.textContent).toBe('0 hides Fixture-file > Open Recent & more.');
  });

  it("shows Updates in every state only from the catalog, Rust's error included", async () => {
    const { container } = await openSection('updates');
    expect(headings(container)).toEqual(['H2 settings-section-heading']);
    const states: Partial<UpdateState>[] = [
      {},
      { lastChecked: Date.UTC(2026, 11, 8, 9, 30) },
      { status: 'checking' },
      { status: 'downloading', version: '9.9.9' },
      { status: 'installing', version: '9.9.9' },
      { status: 'error' },
      { status: 'error', error: rustSays('updater.checkFailed', { reason: 'offline' }) },
      { status: 'error', error: rustSays('updater.checksOff') },
      { status: 'ready', version: '9.9.9' },
    ];
    for (const state of states) {
      send(state);
      expect(container.querySelector('#update-result')!.textContent, JSON.stringify(state)).not.toBe('');
      expectOnlyCatalog(container);
      expectFollowsSwitch(container);
    }

    const [checkNow, restartNow] = [...container.querySelectorAll('main button')] as HTMLButtonElement[];
    // Check now on a downloaded update says it is ready, without asking again.
    await fireEvent.click(checkNow!);
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);

    rust.restart.mockRejectedValueOnce(LIBRARY_FAILED);
    await fireEvent.click(restartNow!);
    await settle();
    expect(container.querySelector('#update-result')!.textContent).toContain(LIBRARY_FAILED);
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);

    rust.noWindow();
    flushSync();
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);

    send({});
    rust.check.mockRejectedValueOnce(LIBRARY_FAILED);
    await fireEvent.click(checkNow!);
    await settle();
    expect(container.querySelector('#update-result')!.textContent).toContain(LIBRARY_FAILED);
    expectOnlyCatalog(container);
    expectFollowsSwitch(container);
  });

  it('shows a failed load and a failed save only from the catalog', async () => {
    load.fail = LIBRARY_FAILED;
    history.replaceState(null, '', '/?view=settings&section=editor');
    const failed = render(SettingsApp);
    await vi.waitFor(() => expect(failed.container.querySelector('.error')?.textContent).toContain(LIBRARY_FAILED));
    // With no settings, the window speaks the system's language; a switch relabels the message.
    expect(win.setTitle.mock.calls).toEqual([['Settings']]);
    setUiLanguage('en-XA');
    flushSync();
    expectOnlyCatalog(failed.container);
    expect(win.setTitle.mock.calls).toEqual([['Settings'], ['⟦Settings~~~~⟧']]);
    failed.unmount();

    load.fail = null;
    const view = await openSection('editor');
    // As settings.rs rejects; the reason is the OS's own text (Ruling 74).
    vi.mocked(updateSettings).mockRejectedValueOnce({
      code: 'settings.notSaved',
      args: { reason: 'disk-full' },
      message: 'Could not save settings: disk-full',
    });
    await fireEvent.click(view.container.querySelector('[aria-pressed="false"]')!);
    await vi.waitFor(() => expect(view.container.querySelector('.error')?.textContent).toContain('disk-full'));
    expectOnlyCatalog(view.container);
    expectFollowsSwitch(view.container);
  });

  // A file of another version whose backup cannot be written: Rust's UiError (Ruling 74).
  it("shows Rust's error in a failed load from the catalog", async () => {
    load.fail = { code: 'files.readOnly', args: {}, message: 'Rust English' };
    history.replaceState(null, '', '/?view=settings&section=editor');
    const { container } = render(SettingsApp);
    setUiLanguage('en-XA');
    flushSync();

    await vi.waitFor(() => expect(container.querySelector('.error')?.textContent).toMatch(/⟦This file is read-only\.~+⟧/));
    expectOnlyCatalog(container);
  });

  it('shows a save refused after a failed load only from the catalog', async () => {
    const view = await openSection('editor');
    vi.mocked(updateSettings).mockRejectedValueOnce(new NotLoadedError());
    await fireEvent.click(view.container.querySelector('[aria-pressed="false"]')!);

    await vi.waitFor(() => expect(view.container.querySelector('.error')?.textContent).toMatch(/⟦Settings could not be loaded[^⟧]*Restart Lintel to try again\.~+⟧/));
    expectOnlyCatalog(view.container);
    expectFollowsSwitch(view.container);
  });

  // The whole call list: an English title before the en-XA one would flash, or land last (Ruling 76).
  it('names the window once the language is applied, then follows a switch', async () => {
    await openSection('appearance');
    expect(win.setTitle.mock.calls).toEqual([['⟦Settings~~~~⟧']]);

    setUiLanguage('en');
    flushSync();

    expect(win.setTitle.mock.calls).toEqual([['⟦Settings~~~~⟧'], ['Settings']]);
  });

  it('allows only what its exception list names', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<span>MD001 heading-increment Leak ⟦ok~⟧ Georgia 9.8.7</span><option lang="en">English</option><option lang="en">Other</option>';
    expect(leaks(root)).toEqual(['text: "Other" near "Other"', 'text: "Leak" near " MD001 heading-increment Leak "']);
  });
});

// Fixture tags that will never ship, with digits or a language the system lacks (Ruling 58).
describe('Settings numbers and dates in the UI language', () => {
  it('shows the text size with Intl.NumberFormat for the UI language', async () => {
    const tag = 'en-u-nu-arab-x-fixture';
    registerLanguage({ tag, nativeName: 'Fixture digits', messages: {} });
    settings.ui.language = tag;
    settings.fontSize = 16;
    const { container } = await openSection('appearance');

    const label = [...container.querySelectorAll('.field-label')].find((el) => el.textContent!.startsWith('Text size'));
    expect(label?.textContent).toBe('Text size: ١٦ px');
  });

  // The code reads the system locale from Intl; it is stubbed, so the host's own cannot decide.
  it('dates the last check in the system format when the system speaks the UI language, else in the UI language', async () => {
    const checked = Date.UTC(2026, 11, 8, 9, 30);
    const date = (tag: string) => new Date(checked).toLocaleString(tag);
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    let system = 'en-GB';
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...real.call(this), locale: system };
      });
    onTestFinished(() => spy.mockRestore());
    expect(date('en-GB')).not.toBe(date('en'));
    expect(date('de-DE')).not.toBe(date('en'));
    settings.ui.language = 'en';
    const { container } = await openSection('updates');
    const result = () => container.querySelector('#update-result')!.textContent;

    send({ lastChecked: checked });
    expect(result()).toBe(`Lintel is up to date. Last checked ${date('en-GB')}.`);

    system = 'de-DE';
    send({ lastChecked: checked });
    expect(result()).toBe(`Lintel is up to date. Last checked ${date('en')}.`);

    system = 'en-GB';
    registerLanguage({ tag: 'ar-x-fixture', nativeName: 'Fixture', messages: {} });
    setUiLanguage('ar-x-fixture');
    flushSync();
    expect(result()).toBe(`Lintel is up to date. Last checked ${date('ar-x-fixture')}.`);
  });
});
