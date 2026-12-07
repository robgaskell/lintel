import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import { readSource } from '../../test/source';
import { announced } from './announce';
import UpdateBanner from './UpdateBanner.svelte';

function banner() {
  const props = { version: '0.2.1', onRestart: vi.fn(), onLater: vi.fn() };
  return { ...render(UpdateBanner, props), ...props };
}

describe('UpdateBanner (spec item 4a)', () => {
  it('names the version and offers Restart now and Later', () => {
    const { container } = banner();

    expect(container.querySelector('.update-banner')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Lintel 0.2.1 is ready to install. Later Restart now',
    );
  });

  it('is read through the announcer when it appears, with no live role of its own (spec item 5)', async () => {
    const { container } = banner();

    await vi.waitFor(() => expect(get(announced).polite).toBe('Lintel 0.2.1 is ready to install.'));
    expect(container.querySelector('[role], [aria-live]')).toBeNull();
  });

  it('is not read again when Restart now turns busy (Ruling 70)', async () => {
    const { rerender } = banner();
    await vi.waitFor(() => expect(get(announced).polite).toBe('Lintel 0.2.1 is ready to install.'));

    await rerender({ restarting: true });
    flushSync();

    expect(get(announced).polite).toBe('Lintel 0.2.1 is ready to install.');
  });

  it('takes its text back from the announcer when it goes, as after Later (Ruling 67)', async () => {
    const { unmount } = banner();
    await vi.waitFor(() => expect(get(announced).polite).toBe('Lintel 0.2.1 is ready to install.'));

    unmount();

    expect(get(announced).polite).toBe('');
  });

  it('calls one handler per button', async () => {
    const { getByRole, onRestart, onLater } = banner();

    await fireEvent.click(getByRole('button', { name: 'Restart now' }));
    expect(onRestart).toHaveBeenCalledOnce();
    expect(onLater).not.toHaveBeenCalled();
    await fireEvent.click(getByRole('button', { name: 'Later' }));
    expect(onLater).toHaveBeenCalledOnce();
    expect(onRestart).toHaveBeenCalledOnce();
  });
});

describe('UpdateBanner while restarting', () => {
  it('turns Restart now off, and leaves Later on', () => {
    const { getByRole } = render(UpdateBanner, { version: '0.2.1', onRestart: vi.fn(), onLater: vi.fn(), restarting: true });

    expect((getByRole('button', { name: 'Restart now' }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole('button', { name: 'Later' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('UpdateBanner layout', () => {
  // jsdom applies no component CSS, so the sources are checked.
  const component = readSource('src/lib/ui/UpdateBanner.svelte');
  const css = readSource('src/app.css');

  it('wears the shared banner rules and carries only its own colours', () => {
    const { container, getByRole } = banner();
    const bar = container.querySelector('.update-banner')!;
    expect(bar.classList.contains('banner')).toBe(true);
    expect(getByRole('button', { name: 'Restart now' }).classList.contains('banner-primary')).toBe(true);
    expect(getByRole('button', { name: 'Later' }).classList.contains('banner-primary')).toBe(false);
    expect(component).not.toMatch(/(?:white-space|flex-wrap|min-width|height|padding):/);
    const rule = component.match(/\.update-banner \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/--banner-bg: var\(--chrome\)/);
    expect(rule).toMatch(/--banner-line: var\(--toolbar-border\)/);
    // Ruling 63: every banner button takes --control-border from app.css.
    expect(rule).not.toMatch(/--banner-button-line/);
  });

  it('has one primary button, Restart now, in the accent colour', () => {
    expect(css).toMatch(/\.banner-primary \{[^}]*background: var\(--accent\)/);
    expect(css).toMatch(/\.banner-primary:disabled,\s*\.banner-primary\[aria-disabled='true'\] \{[^}]*opacity: 0\.6/);
  });
});
