import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { cssRule, readSource } from '../../test/source';
import { announced } from './announce';
import RemoteImagesBanner from './RemoteImagesBanner.svelte';

function banner() {
  const props = { onLoad: vi.fn(), onAlwaysLoad: vi.fn(), onDismiss: vi.fn() };
  return { ...render(RemoteImagesBanner, props), ...props };
}

describe('RemoteImagesBanner', () => {
  it("says why the images are blocked, in the spec's words", () => {
    const { container } = banner();

    expect(container.querySelector('.remote-images')?.textContent?.replace(/\s+/g, ' ')).toContain(
      'This document has remote images. They were blocked to protect your privacy.',
    );
  });

  it('is read through the announcer when it appears, with no live role of its own (spec item 5)', async () => {
    const { container } = banner();

    await vi.waitFor(() =>
      expect(get(announced).polite).toBe('This document has remote images. They were blocked to protect your privacy.'),
    );
    expect(container.querySelector('[role], [aria-live]')).toBeNull();
  });

  it('calls one handler per button', async () => {
    const { getByRole, onLoad, onAlwaysLoad, onDismiss } = banner();

    await fireEvent.click(getByRole('button', { name: 'Load images' }));
    expect(onLoad).toHaveBeenCalledOnce();
    await fireEvent.click(getByRole('button', { name: 'Always load' }));
    expect(onAlwaysLoad).toHaveBeenCalledOnce();
    await fireEvent.click(getByRole('button', { name: 'Keep images blocked' }));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onLoad).toHaveBeenCalledOnce();
  });
});

describe('RemoteImagesBanner: target size and wrapping (spec item 10)', () => {
  const css = readSource('src/lib/ui/RemoteImagesBanner.svelte');

  it('gives the × a 24 by 24 px target', () => {
    expect(cssRule(css, '.close')).toMatch(/min-width: 24px;/);
    expect(cssRule(css, '.close')).toMatch(/min-height: 24px;/);
  });

  // Seen in Split at 500 px: the text ran under the buttons and Always load was cut off.
  it('moves its buttons below the text when the pane is narrow', () => {
    expect(cssRule(css, '.remote-images')).toMatch(/flex-wrap: wrap;/);
    expect(cssRule(css, '.text')).toMatch(/flex: 1 1 \d+em;/);
    expect(cssRule(css, '.action')).toMatch(/min-height: 24px;/);
  });

  it('wraps its text instead of cutting it short', () => {
    expect(cssRule(css, '.text')).toMatch(/min-width: 0;/);
    expect(css).not.toMatch(/white-space: nowrap|text-overflow: ellipsis/);
  });
});
