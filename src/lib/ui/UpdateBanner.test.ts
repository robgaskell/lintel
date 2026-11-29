import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import UpdateBanner from './UpdateBanner.svelte';

// The tsconfig has no Node types, as in theme.test.ts.
const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
};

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
  // jsdom applies no component CSS, so the rules themselves are checked.
  const css = readFileSync('src/lib/ui/UpdateBanner.svelte', 'utf8');

  it('copies ConflictBanner: buttons on one line, the message wraps instead', () => {
    expect(css).toMatch(/\.update-banner \{[^}]*flex-wrap: nowrap[^}]*padding: 10px 16px/);
    expect(css).toMatch(/\.actions \{[^}]*flex: none[^}]*flex-wrap: nowrap/);
    expect(css).toMatch(/\.message \{[^}]*min-width: 0/);
    expect(css).toMatch(/button \{[^}]*white-space: nowrap[^}]*height: 30px/);
  });

  it('has one primary button, Restart now, in the accent colour', () => {
    expect(css).toMatch(/\.restart \{[^}]*background: var\(--accent\)/);
    expect(css).not.toMatch(/\.later \{[^}]*background: var\(--accent\)/);
  });
});
