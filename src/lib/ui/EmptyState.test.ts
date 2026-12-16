import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { cssRule, readSource } from '../../test/source';
import EmptyState from './EmptyState.svelte';
import { currentPlatform, isMac } from '../os/platform';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';

vi.mock('../os/platform', () => ({ isMac: vi.fn(() => true), currentPlatform: vi.fn(() => 'macos') }));
vi.mock('@tauri-apps/api/path', () => ({ homeDir: vi.fn(async () => '/home/me') }));

function empty(recent: string[] = []) {
  const props = { recent, onOpen: vi.fn(), onNew: vi.fn(), onOpenRecent: vi.fn() };
  return { ...render(EmptyState, props), ...props };
}

describe('EmptyState (Ruling 106)', () => {
  it('offers Open and New with their shortcuts', async () => {
    const { container, getByRole, onOpen, onNew } = empty();

    expect(container.textContent?.replace(/\s+/g, ' ')).toContain(
      'Open a file (Cmd+O) or create one (Cmd+N)',
    );
    await fireEvent.click(getByRole('button', { name: 'Open a file' }));
    await fireEvent.click(getByRole('button', { name: 'create one' }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onNew).toHaveBeenCalledOnce();
  });

  it.each([
    [true, 'Befehl'],
    [false, 'Strg'],
  ])('names the key in the UI language, and again in a new one, on macOS: %s (Ruling 55)', (mac, key) => {
    registerLanguage({
      tag: 'xx-keys',
      nativeName: 'xx-keys',
      messages: { 'keys.ctrl': 'Strg', 'keys.shift': 'Umschalt', 'keys.cmd': 'Befehl' } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
    vi.mocked(isMac).mockReturnValue(mac);
    onTestFinished(() => void vi.mocked(isMac).mockReturnValue(true));
    const { container } = empty();

    setUiLanguage('xx-keys');
    flushSync();

    expect(container.textContent?.replace(/\s+/g, ' ')).toContain(`Open a file (${key}+O) or create one (${key}+N)`);
  });

  it('lists recent files and opens the one clicked', async () => {
    const { getAllByRole, onOpenRecent } = empty(['/notes/a.md', '/work/b.md']);
    const items = getAllByRole('button').filter((b) => b.closest('ul'));

    expect(items.map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'a.md /notes',
      'b.md /work',
    ]);
    await fireEvent.click(items[1]);
    expect(onOpenRecent).toHaveBeenCalledWith('/work/b.md');
  });

  // As the recent folders list does (sidebar spec item 5).
  it.each([
    ['macos', ['~', '~/notes', '/srv/me']],
    ['linux', ['~', '~/notes', '/srv/me']],
    ['windows', ['/home/me', '/home/me/notes', '/srv/me']],
  ] as const)('shows the home folder as ~ on %s, as Recent folders does', async (platform, folders) => {
    vi.mocked(currentPlatform).mockReturnValue(platform);
    onTestFinished(() => void vi.mocked(currentPlatform).mockReturnValue('macos'));
    const { container } = empty(['/home/me/a.md', '/home/me/notes/b.md', '/srv/me/c.md']);

    await vi.waitFor(() =>
      expect([...container.querySelectorAll('.recent .folder')].map((f) => f.textContent)).toEqual(folders),
    );
    expect(container.querySelector('.recent')?.getAttribute('title')).toBe('/home/me/a.md');
  });

  it('shows no recent section when there are none', () => {
    expect(empty([]).queryByText('Recent')).toBeNull();
  });
});

describe('EmptyState focus (spec item 4, Ruling 31)', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  it('focuses Open a file when nothing in the window has focus', async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    const { getByRole } = empty();

    await settle();

    expect(document.activeElement).toBe(getByRole('button', { name: 'Open a file' }));
  });

  it('focuses Open a file when the focused element leaves the page just after it mounts', async () => {
    const leaving = document.body.appendChild(document.createElement('button'));
    leaving.focus();
    const { getByRole } = empty();

    leaving.remove();
    await settle();

    expect(document.activeElement).toBe(getByRole('button', { name: 'Open a file' }));
  });

  it('guard: leaves focus on a control that is still in the page', async () => {
    const other = document.body.appendChild(document.createElement('button'));
    other.focus();
    empty();

    await settle();

    expect(document.activeElement).toBe(other);
    other.remove();
  });
});

describe('EmptyState heading (spec item 9)', () => {
  it('has a level 1 heading "Lintel"', () => {
    const { queryByRole } = empty();

    expect(queryByRole('heading', { level: 1, name: 'Lintel' })).not.toBeNull();
  });

  // An unseen focus stop would fail WCAG 2.4.7.
  it('keeps the hidden heading out of the tab order', () => {
    const { queryByRole } = empty();

    expect(queryByRole('heading', { level: 1 })?.hasAttribute('tabindex')).toBe(false);
  });

  // Out of flow, so the centred card does not move (Ruling 164).
  it('hides the heading from sight but not from screen readers', () => {
    const { queryByRole } = empty();
    const heading = queryByRole('heading', { level: 1 });
    const rule = cssRule(readSource('src/lib/ui/EmptyState.svelte'), '.visually-hidden');

    expect(heading?.classList.contains('visually-hidden')).toBe(true);
    expect(rule).toMatch(/(?:^|\s)position: absolute;/);
    expect(rule).toMatch(/(?:^|\s)width: 1px;/);
    expect(rule).toMatch(/(?:^|\s)height: 1px;/);
    expect(rule).toMatch(/(?:^|\s)overflow: hidden;/);
    expect(rule).toMatch(/(?:^|\s)clip-path: inset\(50%\);/);
    expect(rule).not.toMatch(/display: none|visibility: hidden/);
  });
});
