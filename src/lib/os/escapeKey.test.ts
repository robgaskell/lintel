import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorView, keymap } from '@codemirror/view';
import { keepUnhandledEscape } from './escapeKey';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  document.body.replaceChildren();
});

function escapeOn(target: EventTarget, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function field(): HTMLTextAreaElement {
  const el = document.createElement('textarea');
  document.body.append(el);
  return el;
}

describe('an Escape nobody handled, on macOS (Ruling 73)', () => {
  it('is marked handled, so WebKit sends no cancelOperation: and full screen stays', () => {
    stops.push(keepUnhandledEscape('macos'));
    expect(escapeOn(field()).defaultPrevented).toBe(true);
  });

  it('is left alone on Windows and Linux', () => {
    stops.push(keepUnhandledEscape('windows'), keepUnhandledEscape('linux'));
    expect(escapeOn(field()).defaultPrevented).toBe(false);
  });

  it('leaves other keys, and an Escape that ends an IME composition, alone', () => {
    stops.push(keepUnhandledEscape('macos'));
    expect(escapeOn(field(), { key: 'Enter' }).defaultPrevented).toBe(false);
    expect(escapeOn(field(), { isComposing: true }).defaultPrevented).toBe(false);
  });

  it('does not mark again an Escape a handler took', () => {
    stops.push(keepUnhandledEscape('macos'));
    const el = field();
    el.addEventListener('keydown', (e) => e.preventDefault());
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const prevent = vi.spyOn(event, 'preventDefault');
    el.dispatchEvent(event);
    expect(prevent).toHaveBeenCalledTimes(1);
  });

  // The find panel, lint card, lint list and drag cancel all run before the window's bubble
  // phase; a handler added on the window later still hears the key.
  it('stops nothing: handlers in the page and later window handlers all still run', () => {
    const heard: string[] = [];
    const el = field();
    el.addEventListener('keydown', (e) => heard.push(`element: ${e.defaultPrevented}`));
    window.addEventListener('keydown', () => heard.push('window capture'), { capture: true, once: true });
    stops.push(keepUnhandledEscape('macos'));
    window.addEventListener('keydown', (e) => heard.push(`window after: ${e.defaultPrevented}`), { once: true });

    escapeOn(el);

    expect(heard).toEqual(['window capture', 'element: false', 'window after: true']);
  });

  it("still lets CodeMirror's own Escape binding run, as the find panel's does", () => {
    stops.push(keepUnhandledEscape('macos'));
    const run = vi.fn(() => true);
    const view = new EditorView({ parent: document.body, extensions: keymap.of([{ key: 'Escape', run }]) });
    escapeOn(view.contentDOM);
    expect(run).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('stops when told', () => {
    keepUnhandledEscape('macos')();
    expect(escapeOn(field()).defaultPrevented).toBe(false);
  });
});
