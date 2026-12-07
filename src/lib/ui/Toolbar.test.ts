import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { isMac } from '../os/platform';
import Toolbar from './Toolbar.svelte';

vi.mock('../os/platform', async (original) => ({
  ...(await original<typeof import('../os/platform')>()),
  isMac: vi.fn(() => true),
}));

const NAMES = ['Bold', 'Italic', 'Heading', 'Link', 'Bulleted list', 'Task list', 'Insert table', 'Code block'];

function formatting() {
  const view = render(Toolbar, { panelId: 'p1', mode: 'edit', formatting: true, onModeChange: vi.fn() });
  const toolbar = view.getByRole('toolbar', { name: 'Formatting' });
  return [...toolbar.querySelectorAll('button')];
}

beforeEach(() => {
  vi.mocked(isMac).mockReturnValue(true);
});

describe('Toolbar: shortcut hints (M4.5)', () => {
  it('keeps each name and gives the editor key in the tooltip and description on macOS', () => {
    const buttons = formatting();

    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(NAMES);
    expect(buttons.map((b) => b.title)).toEqual([
      'Bold (⌘B)',
      'Italic (⌘I)',
      'Heading (⇧⌘H)',
      'Link (⌘K)',
      'Bulleted list (⇧⌘8)',
      'Task list (⇧⌘9)',
      'Insert table (⇧⌘T)',
      'Code block (⇧⌘C)',
    ]);
  });

  it('uses Ctrl in the hints on Windows and Linux, in the order the Windows menu shows', () => {
    vi.mocked(isMac).mockReturnValue(false);
    const buttons = formatting();

    expect(buttons.map((b) => b.title)).toEqual([
      'Bold (Ctrl+B)',
      'Italic (Ctrl+I)',
      'Heading (Ctrl+Shift+H)',
      'Link (Ctrl+K)',
      'Bulleted list (Ctrl+Shift+8)',
      'Task list (Ctrl+Shift+9)',
      'Insert table (Ctrl+Shift+T)',
      'Code block (Ctrl+Shift+C)',
    ]);
  });

  // The name stays the action; the hint is the accessible description, from the title.
  it('names each button by its action and describes it with the hint', () => {
    const { getByRole } = render(Toolbar, { panelId: 'p1', mode: 'edit', formatting: true, onModeChange: vi.fn() });

    expect(getByRole('button', { name: 'Bold', description: 'Bold (⌘B)' })).toBeTruthy();
    expect(getByRole('button', { name: 'Code block', description: 'Code block (⇧⌘C)' })).toBeTruthy();
  });
});
