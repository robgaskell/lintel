import { beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('ignores a second Check now sent before Rust reports the check (Ruling 37)', async () => {
    let sent = () => {};
    vi.mocked(checkForUpdates).mockImplementationOnce(() => new Promise<void>((resolve) => (sent = resolve)));
    const { getByRole } = render(UpdatesSection);
    const button = getByRole('button', { name: 'Check now' });

    await fireEvent.click(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledOnce();

    sent();
    await settle();
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    await fireEvent.click(button);
    expect(checkForUpdates).toHaveBeenCalledTimes(2);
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
    send({ status: 'error', error: 'Could not download the update: offline' });
    expect(result(container)).toBe('Could not download the update: offline');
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
