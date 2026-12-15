import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { EditorView } from '@codemirror/view';
import { runHistory, type MenuHandlers } from '../os/menu';
import { isMac } from '../os/platform';
import { readSource } from '../../test/source';
import WindowToolbar from './WindowToolbar.svelte';
import { SIDEBAR_MODES } from '../layout/WindowSidebar.svelte';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';

vi.mock('../os/menu', () => ({ runHistory: vi.fn(async () => {}) }));
vi.mock('../os/platform', () => ({ isMac: vi.fn(() => true) }));

const source = readSource('src/lib/ui/WindowToolbar.svelte');

const NAMES = ['New', 'Open', 'Save', 'Undo', 'Redo', 'Split Right', 'Split Down', 'Sidebar'];

function handlers() {
  return { newDoc: vi.fn(), open: vi.fn(), save: vi.fn(), split: vi.fn(), toggleSidebar: vi.fn() };
}

function toolbar({ canSplit = true, sidebarVisible = true } = {}) {
  const h = handlers();
  const view = render(WindowToolbar, { handlers: h as unknown as MenuHandlers, canSplit, sidebarVisible });
  const buttons = () => view.getAllByRole('button') as HTMLButtonElement[];
  const button = (name: string) => view.getByRole('button', { name }) as HTMLButtonElement;
  return { ...view, h, buttons, button };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isMac).mockReturnValue(true);
});

describe('WindowToolbar (v0.2 item 5)', () => {
  // German keyboards say Strg and Umschalt (Ruling 55).
  it('names the keys in its tooltips in the UI language on Windows and Linux, and again in a new one', () => {
    registerLanguage({
      tag: 'xx-keys',
      nativeName: 'xx-keys',
      messages: { 'keys.ctrl': 'Strg', 'keys.shift': 'Umschalt', 'keys.cmd': 'Befehl' } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
    vi.mocked(isMac).mockReturnValue(false);
    const { button } = toolbar();

    setUiLanguage('xx-keys');
    flushSync();

    expect(button('New').title).toBe('New (Strg+N)');
    expect(button('Redo').title).toBe('Redo (Strg+Umschalt+Z)');
    expect(button('Split Right').title).toBe('Split Right (Strg+\\)');
  });

  it('shows New, Open, Save, Undo, Redo, Split Right, Split Down and Sidebar in that order', () => {
    const { buttons, getByRole } = toolbar();

    expect(getByRole('toolbar', { name: 'Window' })).toBeTruthy();
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual(NAMES);
  });

  it("shows each name with its menu shortcut in the mode switch's symbol form on macOS (Ruling 11)", () => {
    const { buttons } = toolbar();

    expect(buttons().map((b) => b.title)).toEqual([
      'New (⌘N)',
      'Open (⌘O)',
      'Save (⌘S)',
      'Undo (⌘Z)',
      'Redo (⇧⌘Z)',
      'Split Right (⌘\\)',
      'Split Down',
      'Sidebar',
    ]);
  });

  it('uses Ctrl in the tooltips on Windows and Linux, in the order the Windows menu shows', () => {
    vi.mocked(isMac).mockReturnValue(false);
    const { buttons } = toolbar();

    expect(buttons().map((b) => b.title)).toEqual([
      'New (Ctrl+N)',
      'Open (Ctrl+O)',
      'Save (Ctrl+S)',
      'Undo (Ctrl+Z)',
      'Redo (Ctrl+Shift+Z)',
      'Split Right (Ctrl+\\)',
      'Split Down',
      'Sidebar',
    ]);
  });

  it('calls the same handler as each menu item', async () => {
    const { h, button } = toolbar();

    await fireEvent.click(button('New'));
    expect(h.newDoc).toHaveBeenCalledOnce();
    await fireEvent.click(button('Open'));
    expect(h.open).toHaveBeenCalledOnce();
    await fireEvent.click(button('Save'));
    expect(h.save).toHaveBeenCalledOnce();
    await fireEvent.click(button('Undo'));
    expect(runHistory).toHaveBeenLastCalledWith('undo');
    await fireEvent.click(button('Redo'));
    expect(runHistory).toHaveBeenLastCalledWith('redo');
    expect(runHistory).toHaveBeenCalledTimes(2);
    await fireEvent.click(button('Split Right'));
    expect(h.split).toHaveBeenLastCalledWith('right');
    await fireEvent.click(button('Split Down'));
    expect(h.split).toHaveBeenLastCalledWith('below');
    expect(h.split).toHaveBeenCalledTimes(2);
    await fireEvent.click(button('Sidebar'));
    expect(h.toggleSidebar).toHaveBeenCalledOnce();
  });

  it('greys out only Split Right and Split Down while splitting is off', async () => {
    const { h, buttons, button, rerender } = toolbar({ canSplit: false });
    const greyed = () =>
      buttons()
        .filter((b) => b.getAttribute('aria-disabled') === 'true')
        .map((b) => b.getAttribute('aria-label'));

    expect(greyed()).toEqual(['Split Right', 'Split Down']);
    await fireEvent.click(button('Split Right'));
    await fireEvent.click(button('Split Down'));
    expect(h.split).not.toHaveBeenCalled();

    await rerender({ canSplit: true });
    expect(greyed()).toEqual([]);
    await fireEvent.click(button('Split Right'));
    expect(h.split).toHaveBeenCalledWith('right');
  });

  it('presses Sidebar while the sidebar is shown (sidebar spec item 2)', async () => {
    const { button, buttons, rerender } = toolbar({ sidebarVisible: true });

    expect(button('Sidebar').getAttribute('aria-pressed')).toBe('true');
    expect(buttons().filter((b) => b.hasAttribute('aria-pressed'))).toHaveLength(1);

    await rerender({ sidebarVisible: false });
    expect(button('Sidebar').getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps focus where it is on mouse down, so Undo acts on the editor that had it', async () => {
    const { buttons } = toolbar();

    for (const b of buttons()) expect(await fireEvent.mouseDown(b)).toBe(false);
  });

  describe('a press on a greyed button, a divider or the row itself (critic M2.1 #1)', () => {
    let editor: EditorView;
    let findField: HTMLInputElement;
    beforeEach(() => {
      editor = new EditorView({ parent: document.body, doc: 'text' });
      findField = document.body.appendChild(document.createElement('input'));
    });
    afterEach(() => {
      editor.destroy();
      findField.remove();
    });

    // What Chrome (WebView2) does on a mouse press: a disabled control gets no mouse events, and an
    // uncancelled press moves focus to the focusable element under it, or to the body.
    function press(target: Element) {
      const cancelled =
        !target.closest('button:disabled') &&
        !target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      if (cancelled) return;
      const focusable = target.closest<HTMLElement>('button:not(:disabled), input, [tabindex]');
      if (focusable) focusable.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    }

    const targets = (container: HTMLElement, button: (name: string) => HTMLButtonElement) => ({
      'greyed Split Right': button('Split Right'),
      'greyed Split Down': button('Split Down'),
      divider: container.querySelector('.divider')!,
      'toolbar row': container.querySelector('[role="toolbar"]')!,
    });

    for (const where of ['greyed Split Right', 'greyed Split Down', 'divider', 'toolbar row'] as const) {
      it(`leaves the editor focused after a press on the ${where}`, () => {
        const { container, button } = toolbar({ canSplit: false });
        editor.focus();
        expect(document.activeElement).toBe(editor.contentDOM);

        press(targets(container, button)[where]);

        expect(document.activeElement).toBe(editor.contentDOM);
      });

      it(`leaves the find field focused after a press on the ${where}`, () => {
        const { container, button } = toolbar({ canSplit: false });
        findField.focus();

        press(targets(container, button)[where]);

        expect(document.activeElement).toBe(findField);
      });
    }
  });

  it('draws each icon as inline 16 px SVG in currentColor at stroke-width 2 (Ruling 6)', () => {
    const { buttons, container } = toolbar();

    for (const b of buttons()) {
      const svg = b.querySelector('svg');
      expect(svg, b.title).not.toBeNull();
      expect([svg!.getAttribute('width'), svg!.getAttribute('height')]).toEqual(['16', '16']);
      expect(svg!.getAttribute('stroke')).toBe('currentColor');
      expect(svg!.getAttribute('stroke-width')).toBe('2');
      expect(svg!.getAttribute('aria-hidden')).toBe('true');
    }
    expect(container.querySelector('img')).toBeNull();
  });

  it("draws Sidebar as a panel with a left column, not the strip's Outline icon (sidebar spec item 2)", () => {
    const { button } = toolbar();
    const svg = button('Sidebar').querySelector('svg')!;
    const outlineIcon = SIDEBAR_MODES.find((entry) => entry.mode === 'outline')!.icon;

    expect([...svg.querySelectorAll('path')].map((p) => p.getAttribute('d'))).not.toContain(outlineIcon);
    expect(svg.querySelector('rect')).not.toBeNull();
  });

  it('dims a disabled button to 0.4 with no hover, and gives the pressed one the hover tint in accent (Ruling 6)', () => {
    expect(source).toMatch(/button\[aria-disabled='true'\] \{[^}]*opacity: 0\.4;/);
    expect(source).toMatch(/button:hover:not\(\[aria-disabled='true'\]\) \{[^}]*background: var\(--toolbar-hover\)/);
    expect(source).not.toMatch(/button:hover \{/);
    expect(source).toMatch(/button\[aria-pressed='true'\] \{[^}]*background: var\(--hover\);[^}]*color: var\(--accent\);/);
  });

  it("matches the formatting bar's button size, radius, colour and focus ring", () => {
    expect(source).toMatch(/button \{[^}]*width: 32px;[^}]*height: 30px;[^}]*border-radius: 6px;[^}]*color: var\(--toolbar-icon\);/);
    expect(source).toMatch(/button:focus-visible \{[^}]*outline: 2px solid var\(--accent\);[^}]*outline-offset: -2px;/);
    expect(source).toMatch(/\.window-toolbar \{[^}]*background: var\(--chrome\);[^}]*border-bottom: 1px solid var\(--toolbar-border\);/);
  });
});
