import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { resetFakes, updateState } from '../test/fakes';
import { DEFAULT_SETTINGS, settings, updateSettings } from '../lib/settings/settings.svelte';
import { checkForUpdates, restartFromSettings, type UpdateState } from '../lib/os/updater';
import UpdatesSection from './UpdatesSection.svelte';

vi.mock('@tauri-apps/plugin-store', () => import('../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/event', () => import('../test/fakes').then((f) => f.eventModule));
vi.mock('@tauri-apps/api/core', () => import('../test/fakes').then((f) => f.coreModule));
vi.mock('../lib/settings/settings.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/settings/settings.svelte')>();
  return { ...real, updateSettings: vi.fn(real.updateSettings) };
});
// Rust's update service, as Settings hears it.
const rust = vi.hoisted(() => ({
  send: (_state: UpdateState) => {},
  rounds: (_running: boolean) => {},
  noWindow: () => {},
}));
vi.mock('../lib/os/updater', () => ({
  followUpdatesInSettings: vi.fn((onState: (state: UpdateState) => void) => {
    rust.send = onState;
    return () => {};
  }),
  checkForUpdates: vi.fn(async () => {}),
  restartFromSettings: vi.fn(async () => {}),
  followQuitRounds: vi.fn((onRunning: (running: boolean) => void) => {
    rust.rounds = onRunning;
    return () => {};
  }),
  followRestartRefusals: vi.fn((onNoWindow: () => void) => {
    rust.noWindow = onNoWindow;
    return () => {};
  }),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function send(state: Partial<UpdateState>) {
  rust.send(updateState(state));
  flushSync();
}

const result = (container: HTMLElement) => container.querySelector('#update-result')?.textContent;

beforeEach(() => {
  resetFakes();
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
  vi.mocked(updateSettings).mockClear();
  vi.mocked(checkForUpdates).mockClear();
  vi.mocked(restartFromSettings).mockClear();
});

describe('UpdatesSection (Ruling 343)', () => {
  it('shows the running version from Rust', () => {
    const { getByText } = render(UpdatesSection);

    send({});

    expect(getByText('Lintel 0.1.0')).toBeTruthy();
  });

  it('saves the auto-check switch', async () => {
    const { getByRole } = render(UpdatesSection);
    const toggle = getByRole('switch', { name: 'Check for updates automatically' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    await fireEvent.click(toggle);
    await settle();

    expect(updateSettings).toHaveBeenLastCalledWith({ updates: { autoCheck: false } });
  });

  it('Check now asks Rust, and is busy but keeps focus while a check runs (spec item 4)', async () => {
    const { getByRole } = render(UpdatesSection);
    const button = getByRole('button', { name: 'Check now' }) as HTMLButtonElement;

    button.focus();
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledOnce();

    send({ status: 'checking' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledOnce();
    send({ status: 'none', lastChecked: 0, revision: 2 });
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('ignores a second Check now until Rust reports a state, then works again (Ruling 46)', async () => {
    let sent = () => {};
    vi.mocked(checkForUpdates).mockImplementationOnce(() => new Promise<void>((resolve) => (sent = resolve)));
    const { getByRole } = render(UpdatesSection);
    const button = getByRole('button', { name: 'Check now' });

    await fireEvent.click(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    sent();
    await settle();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledOnce();

    send({ status: 'none', lastChecked: 0, revision: 2 });
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('frees Check now after 10 s with no state from Rust (Ruling 46)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { getByRole } = render(UpdatesSection);
    const button = getByRole('button', { name: 'Check now' });

    await fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1);
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('leaves no give-up timer behind when Settings closes mid-check (Ruling 49)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { getByRole, unmount } = render(UpdatesSection);

    await fireEvent.click(getByRole('button', { name: 'Check now' }));
    expect(vi.getTimerCount()).toBe(1);
    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives a new check its own 10 s, not what was left of the last one (Ruling 49)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { getByRole } = render(UpdatesSection);
    const button = getByRole('button', { name: 'Check now' });

    await fireEvent.click(button);
    send({ status: 'none', lastChecked: 0, revision: 2 });
    await vi.advanceTimersByTimeAsync(5_000);
    await fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(button.getAttribute('aria-disabled')).toBe('true');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('guard: frees Check now at once when the request cannot be sent (Ruling 46)', async () => {
    vi.mocked(checkForUpdates).mockRejectedValueOnce('no core');
    const { container, getByRole } = render(UpdatesSection);
    const button = getByRole('button', { name: 'Check now' });

    await fireEvent.click(button);
    await settle();

    expect(result(container)).toBe('Could not check for updates: no core');
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('guard: keeps #update-result in the page, empty, before the first update state (Ruling 51)', () => {
    const { container } = render(UpdatesSection);

    const region = container.querySelector('#update-result');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region?.textContent).toBe('');
  });

  it('shows the last result', () => {
    const { container } = render(UpdatesSection);

    send({});
    expect(result(container)).toBe('Not checked yet.');
    send({ lastChecked: 0 });
    expect(result(container)).toMatch(/^Lintel is up to date\. Last checked /);
    send({ status: 'downloading', version: '0.1.1' });
    expect(result(container)).toBe('Downloading Lintel 0.1.1…');
    send({ status: 'ready', version: '0.1.1' });
    expect(result(container)).toBe('Lintel 0.1.1 is ready to install.');
    send({ status: 'installing', version: '0.1.1' });
    expect(result(container)).toBe('Installing Lintel 0.1.1…');
    // Rust's message is not shown: the catalog words the code (Ruling 81).
    send({ status: 'error', error: { code: 'updater.downloadFailed', args: { reason: 'offline' }, message: 'Rust English' } });
    expect(result(container)).toBe('Could not download the update: offline');
    send({ status: 'error', error: { code: 'updater.fromTheFuture', args: {}, message: 'A newer Rust said this.' } });
    expect(result(container)).toBe('A newer Rust said this.');
    send({ status: 'error' });
    expect(result(container)).toBe('The last check failed.');
  });

  it('Check now with an update ready says so, and asks Rust nothing (Ruling 349)', async () => {
    const { container, getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });

    await fireEvent.click(getByRole('button', { name: 'Check now' }));

    expect(result(container)).toBe('Lintel 0.1.1 is ready to install.');
    expect(container.textContent).not.toContain('Restart to install it');
    expect(checkForUpdates).not.toHaveBeenCalled();
    send({ status: 'ready', version: '0.1.1', revision: 2 });
    expect(result(container)).toBe('Lintel 0.1.1 is ready to install.');
  });

  it('shows Restart now only when an update is ready, and it asks Rust to restart (spec item 4b)', async () => {
    const { queryByRole, getByRole } = render(UpdatesSection);
    send({ status: 'downloading', version: '0.1.1' });
    expect(queryByRole('button', { name: 'Restart now' })).toBeNull();

    send({ status: 'ready', version: '0.1.1', revision: 2 });
    await fireEvent.click(getByRole('button', { name: 'Restart now' }));

    expect(restartFromSettings).toHaveBeenCalledOnce();
    expect(checkForUpdates).not.toHaveBeenCalled();
    send({ status: 'installing', version: '0.1.1', revision: 3 });
    expect(queryByRole('button', { name: 'Restart now' })).toBeNull();
  });

  it('makes Restart now busy while a window runs its quit prompts, so a second click cannot install twice', async () => {
    const { getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });
    const button = () => getByRole('button', { name: 'Restart now' }) as HTMLButtonElement;
    expect(button().getAttribute('aria-disabled')).not.toBe('true');

    button().focus();
    await fireEvent.click(button());
    rust.rounds(true);
    flushSync();
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().disabled).toBe(false);
    await fireEvent.click(button());
    expect(restartFromSettings).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(button());

    rust.rounds(false);
    flushSync();
    expect(button().getAttribute('aria-disabled')).not.toBe('true');
  });

  // Stands in for SettingsApp's section heading.
  function sectionHeading() {
    const heading = document.createElement('h2');
    heading.id = 'settings-section-heading';
    heading.tabIndex = -1;
    document.body.append(heading);
    onTestFinished(() => heading.remove());
    return heading;
  }

  it('moves focus to the section heading when a focused Restart now goes away (Ruling 47)', async () => {
    const heading = sectionHeading();
    const { getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });

    getByRole('button', { name: 'Restart now' }).focus();
    await fireEvent.click(getByRole('button', { name: 'Restart now' }));
    send({ status: 'installing', version: '0.1.1', revision: 2 });

    await vi.waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('puts focus back on Restart now when a failed install brings it back (Ruling 47)', async () => {
    sectionHeading();
    const { getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });
    getByRole('button', { name: 'Restart now' }).focus();
    send({ status: 'installing', version: '0.1.1', revision: 2 });
    await settle();

    send({ status: 'ready', version: '0.1.1', revision: 3 });

    await vi.waitFor(() => expect(document.activeElement).toBe(getByRole('button', { name: 'Restart now' })));
  });

  it('guard: leaves focus where the user moved it when Restart now comes back (Ruling 47)', async () => {
    sectionHeading();
    const { getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });
    getByRole('button', { name: 'Restart now' }).focus();
    send({ status: 'installing', version: '0.1.1', revision: 2 });
    await settle();
    const check = getByRole('button', { name: 'Check now' });
    check.focus();

    send({ status: 'ready', version: '0.1.1', revision: 3 });
    await settle();

    expect(document.activeElement).toBe(check);
  });

  it('puts focus back on Restart now from body too, when there is no heading to hold it (Ruling 49)', async () => {
    const { getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });
    getByRole('button', { name: 'Restart now' }).focus();
    send({ status: 'installing', version: '0.1.1', revision: 2 });
    await settle();
    expect(document.activeElement).toBe(document.body);

    send({ status: 'ready', version: '0.1.1', revision: 3 });

    await vi.waitFor(() => expect(document.activeElement).toBe(getByRole('button', { name: 'Restart now' })));
  });

  it('leaves focus on the heading when the install ends some other way and an update is ready later (Ruling 49)', async () => {
    const heading = sectionHeading();
    const { getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });
    getByRole('button', { name: 'Restart now' }).focus();
    send({ status: 'installing', version: '0.1.1', revision: 2 });
    await settle();
    send({
      status: 'error',
      error: { code: 'updater.installFailed', args: { reason: 'disk full' }, message: 'Could not install the update: disk full' },
      revision: 3,
    });
    await settle();

    send({ status: 'ready', version: '0.1.2', revision: 4 });
    await settle();

    expect(document.activeElement).toBe(heading);
  });

  it('leaves focus alone when an update state arrives and Restart now never had focus (Ruling 49)', async () => {
    sectionHeading();
    const { getByRole } = render(UpdatesSection);
    const check = getByRole('button', { name: 'Check now' });
    check.focus();

    send({ status: 'checking', revision: 2 });
    await settle();

    expect(document.activeElement).toBe(check);
  });

  it('returns focus to Restart now only once after a failed install (Ruling 49)', async () => {
    sectionHeading();
    const { getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });
    getByRole('button', { name: 'Restart now' }).focus();
    send({ status: 'installing', version: '0.1.1', revision: 2 });
    await settle();
    send({ status: 'ready', version: '0.1.1', revision: 3 });
    await vi.waitFor(() => expect(document.activeElement).toBe(getByRole('button', { name: 'Restart now' })));

    (document.activeElement as HTMLElement).blur();
    send({ status: 'ready', version: '0.1.1', revision: 4 });
    await settle();

    expect(document.activeElement).toBe(document.body);
  });

  it('says to open a document window when Rust has none to restart from, and keeps Restart now on', async () => {
    const { container, getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });
    const button = () => getByRole('button', { name: 'Restart now' }) as HTMLButtonElement;

    await fireEvent.click(button());
    rust.noWindow();
    flushSync();

    expect(result(container)).toBe('Open a document window, then try again.');
    expect(button().disabled).toBe(false);
    await fireEvent.click(button());
    expect(restartFromSettings).toHaveBeenCalledTimes(2);
  });

  it('says so when the restart request cannot be sent', async () => {
    vi.mocked(restartFromSettings).mockRejectedValueOnce('no core');
    const { container, getByRole } = render(UpdatesSection);
    send({ status: 'ready', version: '0.1.1' });

    await fireEvent.click(getByRole('button', { name: 'Restart now' }));
    await settle();

    expect(result(container)).toBe('Could not restart Lintel: no core');
  });
});

describe('UpdatesSection description (spec item 9)', () => {
  it('describes the auto-check switch with its hint', () => {
    const { queryByRole } = render(UpdatesSection);

    expect(
      queryByRole('switch', {
        name: 'Check for updates automatically',
        description: 'Lintel checks GitHub once a day and downloads an update in the background.',
      }),
    ).not.toBeNull();
  });
});
