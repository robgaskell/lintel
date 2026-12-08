import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { resetFakes, updateState } from '../../test/fakes';
import { LINT_RULES } from '../lint/rules';
import { ruleKey } from '../lint/ruleNames';
import type { UpdateState } from '../os/updater';
import { currentPlatform } from '../os/platform';
import { installCli, makeDefaultHandler } from '../ipc';
import { DEFAULT_SETTINGS, loadSettings, settings, updateSettings, type Settings } from '../settings/settings.svelte';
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
  installCli: vi.fn(async () => RUST_INSTALLED),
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
// Text Rust sends, one token each, so the exception below allows nothing else.
const RUST_INSTALLED = 'RUST-installed-text';
const RUST_FAILED = 'RUST-failure-text';
const RUST_UPDATE_ERROR = 'RUST-update-error';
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
    reason: 'text Rust sends (update error, install and default outcomes) stays English until M3.1/M3.2 (Ruling 61)',
    allows: (token) => [RUST_INSTALLED, RUST_FAILED, RUST_UPDATE_ERROR].includes(token),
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
      expect(headings(container)).toEqual(['H2 settings-section-heading', heading]);
      unmount();
    }
  });

  it('shows Files and its outcomes only from the catalog, apart from what Rust says', async () => {
    const { container, getAllByRole } = await openSection('files');
    expectOnlyCatalog(container);
    expect(headings(container)).toEqual(['H2 settings-section-heading']);

    const [install, makeDefault] = getAllByRole('button').filter((b) => b.closest('main'));
    await fireEvent.click(install!);
    await fireEvent.click(makeDefault!);
    await vi.waitFor(() => expect(container.querySelector('#default-outcome')!.textContent).not.toBe(''));
    expect(container.querySelector('#install-outcome')!.textContent).toBe(RUST_INSTALLED);
    expectOnlyCatalog(container);

    vi.mocked(currentPlatform).mockReturnValue('windows');
    vi.mocked(installCli).mockRejectedValueOnce(new Error(RUST_FAILED));
    await fireEvent.click(install!);
    await fireEvent.click(makeDefault!);
    await vi.waitFor(() => expect(container.querySelector('#install-outcome')!.textContent).toBe(RUST_FAILED));
    expectOnlyCatalog(container);

    vi.mocked(makeDefaultHandler).mockRejectedValueOnce(new Error(RUST_FAILED));
    await fireEvent.click(makeDefault!);
    await vi.waitFor(() => expect(container.querySelector('#default-outcome')!.textContent).toBe(RUST_FAILED));
    expectOnlyCatalog(container);
  });

  it('shows the hint naming the File and Open Recent menus from the catalog', async () => {
    const { container } = await openSection('files');

    const hint = container.querySelector('#recent-limit-hint')!.textContent!;
    expect(hint).toContain('⟦File~~⟧');
    expect(hint).toContain('⟦Open Recent~~~~~⟧');
  });

  it('shows Updates in every state only from the catalog, apart from what Rust says', async () => {
    const { container } = await openSection('updates');
    expect(headings(container)).toEqual(['H2 settings-section-heading']);
    const states: Partial<UpdateState>[] = [
      {},
      { lastChecked: Date.UTC(2026, 11, 8, 9, 30) },
      { status: 'checking' },
      { status: 'downloading', version: '9.9.9' },
      { status: 'installing', version: '9.9.9' },
      { status: 'error' },
      { status: 'error', error: RUST_UPDATE_ERROR },
      { status: 'ready', version: '9.9.9' },
    ];
    for (const state of states) {
      send(state);
      expect(container.querySelector('#update-result')!.textContent, JSON.stringify(state)).not.toBe('');
      expectOnlyCatalog(container);
    }

    const [checkNow, restartNow] = [...container.querySelectorAll('main button')] as HTMLButtonElement[];
    // Check now on a downloaded update says it is ready, without asking again.
    await fireEvent.click(checkNow!);
    expectOnlyCatalog(container);

    rust.restart.mockRejectedValueOnce(RUST_FAILED);
    await fireEvent.click(restartNow!);
    await settle();
    expect(container.querySelector('#update-result')!.textContent).toContain(RUST_FAILED);
    expectOnlyCatalog(container);

    rust.noWindow();
    flushSync();
    expectOnlyCatalog(container);

    send({});
    rust.check.mockRejectedValueOnce(RUST_FAILED);
    await fireEvent.click(checkNow!);
    await settle();
    expect(container.querySelector('#update-result')!.textContent).toContain(RUST_FAILED);
    expectOnlyCatalog(container);
  });

  it('shows a failed load and a failed save only from the catalog', async () => {
    load.fail = RUST_FAILED;
    history.replaceState(null, '', '/?view=settings&section=editor');
    const failed = render(SettingsApp);
    await vi.waitFor(() => expect(failed.container.querySelector('.error')?.textContent).toContain(RUST_FAILED));
    // With no settings, the window speaks the system's language; a switch relabels the message.
    setUiLanguage('en-XA');
    flushSync();
    expectOnlyCatalog(failed.container);
    failed.unmount();

    load.fail = null;
    const view = await openSection('editor');
    vi.mocked(updateSettings).mockRejectedValueOnce(new Error(RUST_FAILED));
    await fireEvent.click(view.container.querySelector('[aria-pressed="false"]')!);
    await vi.waitFor(() => expect(view.container.querySelector('.error')?.textContent).toContain(RUST_FAILED));
    expectOnlyCatalog(view.container);
  });

  it('wraps the window title, and changes it with the language', async () => {
    await openSection('appearance');
    expect(win.setTitle).toHaveBeenLastCalledWith('⟦Settings~~~~⟧');

    setUiLanguage('en');
    flushSync();

    expect(win.setTitle).toHaveBeenLastCalledWith('Settings');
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

  it('dates the last check in the UI language, and as the system does when it speaks English', async () => {
    const checked = Date.UTC(2026, 11, 8, 9, 30);
    settings.ui.language = 'en';
    const { container } = await openSection('updates');
    send({ lastChecked: checked });
    const result = () => container.querySelector('#update-result')!.textContent;
    expect(result()).toBe(`Lintel is up to date. Last checked ${new Date(checked).toLocaleString()}.`);

    registerLanguage({ tag: 'ar-x-fixture', nativeName: 'Fixture', messages: {} });
    setUiLanguage('ar-x-fixture');
    flushSync();

    expect(result()).toBe(`Lintel is up to date. Last checked ${new Date(checked).toLocaleString('ar-x-fixture')}.`);
    expect(new Date(checked).toLocaleString('ar-x-fixture')).not.toBe(new Date(checked).toLocaleString());
  });
});
