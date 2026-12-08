import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { render, within } from '@testing-library/svelte';
import { isMac } from '../os/platform';
import { hint } from './formattingHint';
import Toolbar from './Toolbar.svelte';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';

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

  // German keyboards say Strg and Umschalt (Ruling 55).
  it('names the keys in the UI language on Windows and Linux, and again in a new one', () => {
    registerLanguage({
      tag: 'xx-keys',
      nativeName: 'xx-keys',
      messages: { 'keys.ctrl': 'Strg', 'keys.shift': 'Umschalt', 'keys.cmd': 'Befehl' } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
    vi.mocked(isMac).mockReturnValue(false);
    const buttons = formatting();

    setUiLanguage('xx-keys');
    flushSync();

    expect(buttons[0]!.title).toBe('Bold (Strg+B)');
    expect(buttons[2]!.title).toBe('Heading (Strg+Umschalt+H)');
  });

  // The name stays the action; the hint is the accessible description, from the title.
  it('names each button by its action and describes it with the hint', () => {
    const { getByRole } = render(Toolbar, { panelId: 'p1', mode: 'edit', formatting: true, onModeChange: vi.fn() });

    for (const [name, description] of [
      ['Bold', 'Bold (⌘B)'],
      ['Italic', 'Italic (⌘I)'],
      ['Heading', 'Heading (⇧⌘H)'],
      ['Link', 'Link (⌘K)'],
      ['Bulleted list', 'Bulleted list (⇧⌘8)'],
      ['Task list', 'Task list (⇧⌘9)'],
      ['Insert table', 'Insert table (⇧⌘T)'],
      ['Code block', 'Code block (⇧⌘C)'],
    ]) {
      expect(getByRole('button', { name, description })).toBeTruthy();
    }
  });

  it('gives a command with no key binding its plain name', () => {
    expect(hint('Nothing', () => false, true)).toBe('Nothing');
    expect(hint('Nothing', () => false, false)).toBe('Nothing');
  });
});

// WCAG 2.5.3, matched without case (Ruling 42).
describe.each(['en', 'de'])("Toolbar: each name holds the words shown, in '%s'", (tag) => {
  beforeEach(() => setUiLanguage(tag));
  afterEach(() => setUiLanguage('en'));

  const toolbar = () => render(Toolbar, { panelId: 'p1', mode: 'edit', formatting: true, onModeChange: vi.fn() }).container;

  it('names B, I and H with the letter each shows', () => {
    const buttons = [...toolbar().querySelectorAll<HTMLButtonElement>('.formatting button')];
    const glyphs = buttons.filter((b) => /^\p{L}$/u.test(b.textContent!.trim()));

    expect(glyphs.map((b) => b.textContent!.trim())).toEqual(['B', 'I', 'H']);
    // English names hold the letter inside a word; German ones give it as a word of its own (Ruling 96).
    for (const b of glyphs) {
      const name = b.getAttribute('aria-label')!.toLowerCase();
      const letter = b.textContent!.trim().toLowerCase();
      if (tag === 'en') expect(name).toContain(letter);
      else expect(name.split(/[^\p{L}]+/u)).toContain(letter);
    }
  });

  it('names each mode button by the word it shows', () => {
    const group = toolbar().querySelector<HTMLElement>('.mode-switch')!;
    const buttons = [...group.querySelectorAll('button')];

    expect(buttons).toHaveLength(3);
    for (const b of buttons) {
      const shown = b.textContent!.trim().toLowerCase();
      expect(within(group).getByRole('button', { name: (name) => name.toLowerCase().includes(shown) })).toBe(b);
    }
  });
});
