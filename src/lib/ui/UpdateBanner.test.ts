import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { readSource } from '../../test/source';
import UpdateBanner from './UpdateBanner.svelte';

function banner() {
  const props = { version: '0.2.1', onRestart: vi.fn(), onLater: vi.fn() };
  return { ...render(UpdateBanner, props), ...props };
}

describe('UpdateBanner (spec item 4a)', () => {
  it('names the version and offers Restart now and Later', () => {
    const { getByRole } = banner();

    expect(getByRole('status').textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Lintel 0.2.1 is ready to install. Later Restart now',
    );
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
    const { getByRole } = banner();
    const bar = getByRole('status');
    expect(bar.classList.contains('banner')).toBe(true);
    expect(getByRole('button', { name: 'Restart now' }).classList.contains('banner-primary')).toBe(true);
    expect(getByRole('button', { name: 'Later' }).classList.contains('banner-primary')).toBe(false);
    expect(component).not.toMatch(/(?:white-space|flex-wrap|min-width|height|padding):/);
    const rule = component.match(/\.update-banner \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/--banner-bg: var\(--chrome\)/);
    expect(rule).toMatch(/--banner-line: var\(--toolbar-border\)/);
    expect(rule).toMatch(/--banner-button-line: var\(--border\)/);
  });

  it('has one primary button, Restart now, in the accent colour', () => {
    expect(css).toMatch(/\.banner-primary \{[^}]*background: var\(--accent\)/);
    expect(css).toMatch(/\.banner-primary:disabled,\s*\.banner-primary\[aria-disabled='true'\] \{[^}]*opacity: 0\.6/);
  });
});
