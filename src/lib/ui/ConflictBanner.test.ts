import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { announced } from './announce';
import ConflictBanner from './ConflictBanner.svelte';

// The tsconfig has no Node types, as in theme.test.ts.
const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
};

function banner() {
  const props = { fileName: 'plan.md', onKeep: vi.fn(), onLoad: vi.fn() };
  return { ...render(ConflictBanner, props), ...props };
}

describe('ConflictBanner', () => {
  it('names the file, in the words of the Reload artboard', () => {
    const { container } = banner();

    expect(container.querySelector('.banner')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'plan.md changed on disk while you have unsaved edits. Keep my edits Load disk version',
    );
  });

  it('puts the file and what happened to it in bold, as the artboard does', () => {
    const { container } = banner();

    expect([...container.querySelectorAll('.banner-message strong')].map((b) => b.textContent)).toEqual(['plan.md changed on disk']);
  });

  it('is read at once through the announcer when it appears, with no live role of its own (spec item 5)', async () => {
    const { container } = banner();

    await vi.waitFor(() => expect(get(announced).assertive).toBe('plan.md changed on disk while you have unsaved edits.'));
    expect(container.querySelector('[role], [aria-live]')).toBeNull();
  });

  it('takes its text back from the announcer when it goes (Ruling 67)', async () => {
    const { unmount } = banner();
    await vi.waitFor(() => expect(get(announced).assertive).toBe('plan.md changed on disk while you have unsaved edits.'));

    unmount();

    expect(get(announced).assertive).toBe('');
  });

  it('puts both buttons in one row, with room for a third (Ruling 261)', () => {
    const { getByRole } = banner();

    const keep = getByRole('button', { name: 'Keep my edits' });
    const load = getByRole('button', { name: 'Load disk version' });
    expect(keep.parentElement).toBe(load.parentElement);
    expect(keep.parentElement?.children).toHaveLength(2);
  });

  it('calls one handler per button', async () => {
    const { getByRole, onKeep, onLoad } = banner();

    await fireEvent.click(getByRole('button', { name: 'Keep my edits' }));
    expect(onKeep).toHaveBeenCalledOnce();
    expect(onLoad).not.toHaveBeenCalled();
    await fireEvent.click(getByRole('button', { name: 'Load disk version' }));
    expect(onLoad).toHaveBeenCalledOnce();
  });
});

describe('ConflictBanner layout (Ruling 265)', () => {
  // jsdom applies no component CSS, so the sources are checked.
  it('wears the shared banner rules and carries none of its own', () => {
    const { container, getByRole } = banner();
    expect(container.firstElementChild?.classList.contains('banner')).toBe(true);
    expect(getByRole('button', { name: 'Load disk version' }).classList.contains('banner-primary')).toBe(true);
    expect(readFileSync('src/lib/ui/ConflictBanner.svelte', 'utf8')).not.toContain('<style>');
  });
});
