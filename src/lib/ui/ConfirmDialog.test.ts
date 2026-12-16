import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render } from '@testing-library/svelte';
import { cssRule, readSource } from '../../test/source';
import ConfirmDialog from './ConfirmDialog.svelte';

const TITLE = 'Move “chapter-10.md” to the Trash?';
const MESSAGE = 'It is open with unsaved changes. The tab closes and the changes are lost.';

function dialog(message = MESSAGE) {
  const onAnswer = vi.fn();
  const view = render(ConfirmDialog, { title: TITLE, message, confirm: 'Move to Trash', cancel: 'Cancel', onAnswer });
  flushSync();
  const box = view.getByRole('alertdialog');
  const cancel = view.getByRole('button', { name: 'Cancel' });
  const confirm = view.getByRole('button', { name: 'Move to Trash' });
  return { ...view, box, cancel, confirm, onAnswer };
}

function key(target: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const px = (value: string | undefined) => Number.parseFloat(value ?? '') || 0;
const css = () => readSource('src/lib/ui/ConfirmDialog.svelte').replace(/\r\n/g, '\n');

describe('ConfirmDialog (sidebar spec item 14, Ruling 133)', () => {
  it('is a modal alert dialog named by its title and described by its message', () => {
    const { box } = dialog();
    expect(box.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(box.getAttribute('aria-labelledby')!)?.textContent).toBe(TITLE);
    expect(document.getElementById(box.getAttribute('aria-describedby')!)?.textContent).toBe(MESSAGE);
  });

  it('has no description when there is no message', () => {
    const { box } = dialog('');
    expect(box.hasAttribute('aria-describedby')).toBe(false);
  });

  it('puts focus on Cancel when it opens', () => {
    const { cancel } = dialog();
    expect(document.activeElement).toBe(cancel);
  });

  it('keeps Tab and Shift+Tab inside', () => {
    const { cancel, confirm } = dialog();
    const tab = key(cancel, { key: 'Tab' });
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(confirm);

    key(confirm, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);

    key(cancel, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirm);

    key(confirm, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(cancel);
  });

  it('answers false on Escape, and marks the key handled', () => {
    const { confirm, onAnswer } = dialog();
    confirm.focus();
    const escape = key(confirm, { key: 'Escape' });
    expect(escape.defaultPrevented).toBe(true);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('leaves Escape to an input method while it composes', () => {
    const { cancel, onAnswer } = dialog();
    key(cancel, { key: 'Escape', isComposing: true });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('answers false from Cancel and true from the confirm button', async () => {
    const { cancel, confirm, onAnswer } = dialog();
    await fireEvent.click(cancel);
    expect(onAnswer).toHaveBeenLastCalledWith(false);
    await fireEvent.click(confirm);
    expect(onAnswer).toHaveBeenLastCalledWith(true);
  });

  it('keeps focus on its button when the backdrop is pressed', async () => {
    const { container, cancel } = dialog();
    const backdrop = container.querySelector('.backdrop')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    backdrop.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(cancel);
  });

  // Chromium sends a press on a scrollbar as a mousedown; cancelling it stops the drag.
  it('lets a press on the dialog through, so its scrollbar can be dragged', () => {
    const { container } = dialog();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    container.querySelector('.dialog')!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
  });

  it('gives its buttons a 24 by 24 px target and a visible focus ring (WCAG 2.5.8, 2.4.7)', () => {
    const button = cssRule(css(), 'button');
    expect(px(button.match(/min-width:\s*([\d.]+px)/)?.[1])).toBeGreaterThanOrEqual(24);
    expect(px(button.match(/min-height:\s*([\d.]+px)/)?.[1])).toBeGreaterThanOrEqual(24);
    expect(cssRule(css(), 'button:focus-visible')).toMatch(/outline:\s*2px solid var\(--accent\)/);
  });
});

describe('the prompt layer (Ruling 138 F3)', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sources(path);
      return /\.(svelte|css)$/.test(entry.name) ? [path] : [];
    });
  }

  // An upper bound: dockview's var(--dv-overlay-z-index) is 999, and every number is added.
  const highest = (value: string) =>
    [...value.replace(/var\(--dv-overlay-z-index\)/g, '999').matchAll(/\d+/g)].reduce((sum, m) => sum + Number(m[0]), 0);

  // jsdom lays nothing out, so the rules are checked.
  it('sits in the middle of the window, and scrolls in a small window or at 200% zoom (WCAG 1.4.10)', () => {
    const backdrop = cssRule(css(), '.backdrop');
    expect(backdrop).toMatch(/align-items: center;/);
    expect(backdrop).toMatch(/justify-content: center;/);
    expect(backdrop).not.toMatch(/overflow/);
    const box = cssRule(css(), '.dialog');
    expect(box).toMatch(/max-height: 100%;/);
    expect(box).toMatch(/overflow: auto;/);
    expect(cssRule(css(), 'p')).toMatch(/overflow-wrap: anywhere;/);
  });

  it('sits above every other layer in the app', () => {
    const prompt = Number(cssRule(css(), '.backdrop').match(/z-index:\s*(\d+)/)?.[1]);
    expect(prompt).toBeGreaterThan(0);
    const others = sources('src')
      .filter((path) => !path.endsWith('ConfirmDialog.svelte'))
      .flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/z-index:\s*([^;]+)/g)].map((m) => ({ path, z: highest(m[1]!) })));
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter(({ z }) => z >= prompt)).toEqual([]);
  });
});
