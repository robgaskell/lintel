import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { emit, listen } from '@tauri-apps/api/event';
import { OS_ACTION, OS_ACTION_RESULT, type OsActionEvent } from '../lib/ipc';
import { resetFakes, updateState } from '../test/fakes';
import { readSource } from '../test/source';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  onSettingsChanged,
  settings,
  updateSettings,
  type Settings,
} from '../lib/settings/settings.svelte';
import { DEFAULT_PALETTES, followTheme } from '../lib/theme/theme';
import { isMac } from '../lib/os/platform';
import SettingsApp, { sections } from './SettingsApp.svelte';
import { announced } from '../lib/ui/announce';
import { followUpdatesInSettings } from '../lib/os/updater';
import { flushSync } from 'svelte';
import { registerLanguage, setUiLanguage, t, uiLanguage } from '../lib/i18n/index.svelte';
import { en } from '../lib/i18n/en';
import { pseudoLocalize } from '../lib/i18n/pseudo';

const order = vi.hoisted(() => [] as string[]);
const load = vi.hoisted(() => ({ finish: (_err?: unknown) => {} }));

vi.mock('../lib/settings/settings.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/settings/settings.svelte')>();
  return {
    ...real,
    loadSettings: vi.fn(
      () =>
        new Promise<Settings>((resolve, reject) => {
          order.push('load');
          load.finish = (err) => {
            order.push(err ? 'load failed' : 'loaded');
            if (err) reject(err);
            else resolve(structuredClone(real.DEFAULT_SETTINGS) as Settings);
          };
        }),
    ),
    onSettingsChanged: vi.fn(() => {
      order.push('subscribe');
      return () => {};
    }),
    updateSettings: vi.fn(async () => {}),
  };
});
vi.mock('../lib/theme/theme', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/theme/theme')>()),
  followTheme: vi.fn(() => {
    order.push('theme');
    return () => {};
  }),
}));
vi.mock('@tauri-apps/api/event', () => import('../test/fakes').then((f) => f.eventModule));
const win = vi.hoisted(() => ({ destroy: vi.fn(async () => {}), setTitle: vi.fn(async (_title: string) => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => win }));
vi.mock('../lib/os/platform', () => ({ isMac: vi.fn(() => true) }));
vi.mock('../lib/os/updater', () => ({
  followUpdatesInSettings: vi.fn(() => () => {}),
  followQuitRounds: vi.fn(() => () => {}),
  followRestartRefusals: vi.fn(() => () => {}),
  checkForUpdates: vi.fn(async () => {}),
}));

beforeEach(() => {
  resetFakes();
  order.length = 0;
  vi.mocked(loadSettings).mockClear();
  vi.mocked(followTheme).mockClear();
  vi.mocked(onSettingsChanged).mockClear();
  win.destroy.mockClear();
  vi.mocked(isMac).mockReturnValue(true);
  history.replaceState(null, '', '/?view=settings');
});

afterEach(() => history.replaceState(null, '', '/'));

function controls(container: HTMLElement): boolean {
  return container.querySelector('fieldset')!.disabled;
}

describe('SettingsApp', () => {
  // Spec item 4: with no height on the mount element, 100% resolves to auto and main never scrolls.
  it('fills the window from the mount element down, so main scrolls', async () => {
    const sheet = document.createElement('style');
    sheet.textContent = readSource('src/app.css').replace(/@import[^;]*;/g, '');
    document.head.append(sheet);
    const mountEl = document.createElement('div');
    mountEl.id = 'app';
    document.body.append(mountEl);
    onTestFinished(() => {
      sheet.remove();
      mountEl.remove();
    });
    const { container } = render(SettingsApp, { target: mountEl });

    expect(container).toBe(mountEl);
    expect(getComputedStyle(document.documentElement).height).toBe('100%');
    expect(getComputedStyle(document.body).height).toBe('100%');
    expect(getComputedStyle(mountEl).height).toBe('100%');
    expect(getComputedStyle(container.querySelector('.settings-app')!).height).toBe('100%');
    expect(getComputedStyle(container.querySelector('main')!).overflowY).toBe('auto');
  });

  it('lists Appearance, Editor, Files, Lint, Spelling and Updates', () => {
    expect(sections.map((s) => [s.id, s.label])).toEqual([
      ['appearance', 'Appearance'],
      ['editor', 'Editor'],
      ['files', 'Files'],
      ['lint', 'Lint'],
      ['spelling', 'Spelling'],
      ['updates', 'Updates'],
    ]);
  });

  it('takes the Spelling label from the catalog (Ruling 106)', () => {
    expect(sections.find((s) => s.id === 'spelling')?.label).toBe(t('spell.settingsSection'));
    expect(readSource('src/settings/SettingsApp.svelte')).toMatch(/section\('spelling', 'spell\.settingsSection'/);
  });

  // Ruling 359: the section's own warning colour must beat the shared hint grey.
  it('shows a failed update check in the warning colour, not the hint grey', () => {
    history.replaceState(null, '', '/?view=settings&section=updates');
    const { container } = render(SettingsApp);
    const onState = vi.mocked(followUpdatesInSettings).mock.calls.at(-1)![0];
    onState(
      updateState({
        status: 'error',
        error: { code: 'updater.checkFailed', args: { reason: 'offline' }, message: 'Could not check for updates: offline' },
      }),
    );
    flushSync();

    // Stand-ins for the theme's --muted and --lint-warning, so the two can be told apart.
    const tokens = document.createElement('style');
    tokens.textContent = ':root { --muted: rgb(1, 2, 3); --lint-warning: rgb(4, 5, 6); }';
    document.head.append(tokens);
    const result = container.querySelector('#update-result')!;
    const hint = container.querySelector('.hint:not(#update-result)')!;
    expect(getComputedStyle(hint).color).toBe('rgb(1, 2, 3)');
    expect(getComputedStyle(result).color).toBe('rgb(4, 5, 6)');
    tokens.remove();
  });

  // Ruling 360: the same trap as above, in Files.
  it('shows a failed install or Make default in the warning colour, not the hint grey', async () => {
    history.replaceState(null, '', '/?view=settings&section=files');
    void listen(OS_ACTION, ({ payload }) => {
      const { action, requestId } = payload as OsActionEvent;
      const text = `${action} broke`;
      void emit(OS_ACTION_RESULT, { requestId, ok: false, code: 'uiError.plain', args: { text }, message: text });
    });
    const { container, getByRole, getByText } = render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(controls(container)).toBe(false));
    await fireEvent.click(getByRole('button', { name: 'Install command-line tool' }));
    await fireEvent.click(getByRole('button', { name: 'Make Lintel the default' }));
    await vi.waitFor(() => getByText('make-default broke'));

    const tokens = document.createElement('style');
    tokens.textContent = ':root { --muted: rgb(1, 2, 3); --lint-warning: rgb(4, 5, 6); }';
    document.head.append(tokens);
    expect(getComputedStyle(container.querySelector('#recent-limit-hint')!).color).toBe('rgb(1, 2, 3)');
    expect(getComputedStyle(getByText('install-cli broke')).color).toBe('rgb(4, 5, 6)');
    expect(getComputedStyle(getByText('make-default broke')).color).toBe('rgb(4, 5, 6)');
    tokens.remove();
  });

  it('opens on Updates when asked, with Check now (Ruling 343)', () => {
    history.replaceState(null, '', '/?view=settings&section=updates');
    const { getByRole } = render(SettingsApp);

    expect(getByRole('button', { name: 'Updates' }).getAttribute('aria-current')).toBe('page');
    expect(getByRole('button', { name: 'Check now' })).toBeTruthy();
  });

  it('loads settings, follows the theme and listens for changes before enabling controls (Ruling 140)', async () => {
    const { container } = render(SettingsApp);
    expect(controls(container)).toBe(true);

    load.finish();

    await vi.waitFor(() => expect(controls(container)).toBe(false));
    expect(order).toEqual(['subscribe', 'load', 'loaded', 'theme']);
  });

  it('wears the default palette, never the one being edited, and does not save it as the theme (Ruling 158)', async () => {
    render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(followTheme).toHaveBeenCalled());
    const [getSettings, options] = vi.mocked(followTheme).mock.calls[0];

    settings.palettes.light.text = '#FFFFFF';
    settings.fontSize = 20;

    expect(getSettings().palettes).toEqual(DEFAULT_PALETTES);
    expect(getSettings().fontSize).toBe(20);
    expect(options).toEqual({ remember: false });
    Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
  });

  it('shows a change that could not be saved in the window, since it has no dialogs (Ruling 160)', async () => {
    const { container, getByRole } = render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(getByRole('button', { name: 'Dark' })).toHaveProperty('disabled', false));
    vi.mocked(updateSettings).mockRejectedValueOnce(new Error('Settings could not be loaded'));

    await fireEvent.click(getByRole('button', { name: 'Dark' }));

    await vi.waitFor(() => expect(container.querySelector('p.error')?.textContent).toContain('Settings could not be loaded'));
    await vi.waitFor(() => expect(getByRole('alert').textContent).toContain('Settings could not be loaded'));
    expect(container.querySelector('p.error')?.getAttribute('role')).toBeNull();
  });

  it('reads each failed save, even when the reason is the same (Ruling 69)', async () => {
    const { getByRole } = render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(getByRole('button', { name: 'Dark' })).toHaveProperty('disabled', false));
    const reads: string[] = [];
    onTestFinished(announced.subscribe((r) => reads.push(r.assertive)));
    const filled = () => reads.filter((text) => text === 'Could not save: disk full').length;
    vi.mocked(updateSettings).mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('disk full'));

    await fireEvent.click(getByRole('button', { name: 'Dark' }));
    await vi.waitFor(() => expect(filled()).toBe(1));
    await fireEvent.click(getByRole('button', { name: 'Light' }));

    await vi.waitFor(() => expect(filled()).toBe(2));
  });

  it('keeps controls disabled and says why when settings cannot be loaded', async () => {
    const { container, getByRole } = render(SettingsApp);

    load.finish('disk full');

    await vi.waitFor(() => expect(container.querySelector('p.error')?.textContent).toContain('disk full'));
    await vi.waitFor(() => expect(getByRole('alert').textContent).toContain('disk full'));
    expect(container.querySelector('p.error')?.getAttribute('role')).toBeNull();
    expect(controls(container)).toBe(true);
    expect(followTheme).not.toHaveBeenCalled();
  });

  it('opens on Appearance, and switches section from the sidebar', async () => {
    const { getByRole, queryByLabelText } = render(SettingsApp);
    expect(getByRole('button', { name: 'Appearance' }).getAttribute('aria-current')).toBe('page');
    expect(queryByLabelText('Reading font')).toBeTruthy();

    await fireEvent.click(getByRole('button', { name: 'Files' }));

    expect(getByRole('button', { name: 'Files' }).getAttribute('aria-current')).toBe('page');
    expect(getByRole('button', { name: 'Appearance' }).getAttribute('aria-current')).toBeNull();
    expect(queryByLabelText('Recent files to show')).toBeTruthy();
    expect(queryByLabelText('Reading font')).toBeNull();
  });

  it('moves focus to the chosen section heading, also when that section is already shown (spec item 4)', async () => {
    const { getByRole } = render(SettingsApp);
    const heading = () => getByRole('heading', { level: 2, name: 'Files' });

    await fireEvent.click(getByRole('button', { name: 'Files' }));
    await vi.waitFor(() => expect(document.activeElement).toBe(heading()));

    getByRole('button', { name: 'Files' }).focus();
    await fireEvent.click(getByRole('button', { name: 'Files' }));
    await vi.waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it('names the section fieldset by its heading, with no hidden legend (Ruling 33)', () => {
    const { container, getByRole } = render(SettingsApp);
    const heading = getByRole('heading', { level: 2, name: 'Appearance' });
    const group = getByRole('group', { name: 'Appearance' });

    expect(group.tagName).toBe('FIELDSET');
    expect(group.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(group.firstElementChild).toBe(heading);
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(container.querySelector('legend')).toBeNull();
  });

  it('guard: leaves focus where it is when the window first opens (Ruling 34)', async () => {
    history.replaceState(null, '', '/?view=settings&section=files');
    const { container } = render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(controls(container)).toBe(false));

    expect(document.activeElement).toBe(document.body);
  });

  it('keeps focus on Check now while a check runs, and marks it busy (spec item 4)', async () => {
    history.replaceState(null, '', '/?view=settings&section=updates');
    const { container, getByRole } = render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(controls(container)).toBe(false));
    const check = getByRole('button', { name: 'Check now' }) as HTMLButtonElement;

    check.focus();
    await fireEvent.click(check);
    vi.mocked(followUpdatesInSettings).mock.calls.at(-1)![0](updateState({ status: 'checking' }));
    flushSync();

    expect(check.getAttribute('aria-disabled')).toBe('true');
    expect(check.disabled).toBe(false);
    expect(document.activeElement).toBe(check);
  });

  it('greys a busy Check now as it did a disabled one (Ruling 36)', async () => {
    history.replaceState(null, '', '/?view=settings&section=updates');
    const { container, getByRole } = render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(controls(container)).toBe(false));
    vi.mocked(followUpdatesInSettings).mock.calls.at(-1)![0](updateState({ status: 'checking' }));
    flushSync();

    const tokens = document.createElement('style');
    tokens.textContent = ':root { --muted: rgb(1, 2, 3); --text: rgb(4, 5, 6); }';
    document.head.append(tokens);
    const check = getByRole('button', { name: 'Check now' });
    expect(getComputedStyle(check).color).toBe('rgb(1, 2, 3)');
    expect(getComputedStyle(check).cursor).toBe('default');
    tokens.remove();
  });

  it('opens on the section named in the query (Ruling 144)', () => {
    history.replaceState(null, '', '/?view=settings&section=files');
    const { queryByLabelText } = render(SettingsApp);

    expect(queryByLabelText('Recent files to show')).toBeTruthy();
  });

  it('ignores a section it does not have', () => {
    history.replaceState(null, '', '/?view=settings&section=nonsense');
    const { queryByLabelText } = render(SettingsApp);

    expect(queryByLabelText('Reading font')).toBeTruthy();
  });

  it('shows the section another window asks for once it is open (Ruling 144)', async () => {
    const { queryByLabelText } = render(SettingsApp);
    await Promise.resolve();

    await emit('lintel://settings-section', 'editor');

    await vi.waitFor(() => expect(queryByLabelText('Recent files to show')).toBeNull());
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-current="page"]')?.textContent).toBe('Editor'),
    );
  });

  it('moves focus to the heading of the section another window asks for (Ruling 34)', async () => {
    const { getByRole } = render(SettingsApp);
    await Promise.resolve();

    await emit('lintel://settings-section', 'editor');

    await vi.waitFor(() =>
      expect(document.activeElement).toBe(getByRole('heading', { level: 2, name: 'Editor' })),
    );
  });

  it('guard: ignores a section it does not have from another window, and leaves focus alone (Ruling 48)', async () => {
    const { getByRole } = render(SettingsApp);
    await Promise.resolve();
    const files = getByRole('button', { name: 'Files' });
    files.focus();

    await emit('lintel://settings-section', 'nonsense');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getByRole('button', { name: 'Appearance' }).getAttribute('aria-current')).toBe('page');
    expect(document.activeElement).toBe(files);
  });

  it('closes on Ctrl+W on Windows and Linux, where it has no menu bar (Ruling 142)', async () => {
    vi.mocked(isMac).mockReturnValue(false);
    render(SettingsApp);

    await fireEvent.keyDown(window, { key: 'w', ctrlKey: true });

    expect(win.destroy).toHaveBeenCalledOnce();
  });

  it('leaves Cmd+W to the menu bar on macOS', async () => {
    render(SettingsApp);

    await fireEvent.keyDown(window, { key: 'w', metaKey: true });
    await fireEvent.keyDown(window, { key: 'w', ctrlKey: true });

    expect(win.destroy).not.toHaveBeenCalled();
  });
});

describe('SettingsApp UI language (spec items 4 and 5)', () => {
  beforeEach(() => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    settings.ui.language = 'auto';
  });

  afterEach(() => {
    settings.ui.language = 'auto';
    setUiLanguage('en');
  });

  it('follows a language saved in any window, relabelling in place', async () => {
    const { container, getByRole } = render(SettingsApp);
    load.finish();
    await vi.waitFor(() => expect(controls(container)).toBe(false));
    const field = getByRole('combobox', { name: 'Language' });
    const spelling = getByRole('button', { name: 'Spelling' });
    const changed = vi.mocked(onSettingsChanged).mock.calls[0][0];

    changed({ ...structuredClone(DEFAULT_SETTINGS), ui: { language: 'en-XA' } } as Settings);
    flushSync();

    expect(getByRole('combobox', { name: '⟦Language~~~~⟧' })).toBe(field);
    expect(getByRole('button', { name: '⟦Spelling~~~~⟧' })).toBe(spelling);
    expect(document.documentElement.lang).toBe('en-XA');
  });

  it('uses the stored language once settings load, not before', async () => {
    settings.ui.language = 'en-XA';
    render(SettingsApp);
    expect(uiLanguage.tag).toBe('en');

    load.finish();

    await vi.waitFor(() => expect(uiLanguage.tag).toBe('en-XA'));
  });

  it("follows the system's languages before settings load", () => {
    Object.defineProperty(navigator, 'languages', { value: ['en-XA', 'en-US'], configurable: true });
    onTestFinished(() => {
      delete (navigator as { languages?: unknown }).languages;
    });

    render(SettingsApp);

    expect(uiLanguage.tag).toBe('en-XA');
    expect(document.documentElement.lang).toBe('en-XA');
  });

  it("follows the system's languages after a failed load", async () => {
    Object.defineProperty(navigator, 'languages', { value: ['en-XA', 'en-US'], configurable: true });
    onTestFinished(() => {
      delete (navigator as { languages?: unknown }).languages;
    });
    render(SettingsApp);

    load.finish(new Error('unreadable'));

    await vi.waitFor(() => expect(uiLanguage.tag).toBe('en-XA'));
  });
});
