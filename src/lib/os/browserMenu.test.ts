import { afterEach, describe, expect, it } from 'vitest';
import { blockBrowserMenu } from './browserMenu';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

function add<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.textContent = text;
  document.body.append(el);
  return el;
}

function rightClick(target: EventTarget): MouseEvent {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
  target.dispatchEvent(event);
  return event;
}

describe("the web engine's own right-click menu", () => {
  it('is blocked where Lintel has no menu, such as the lint list', () => {
    stops.push(blockBrowserMenu());
    const item = add('li', 'MD013 Line too long');
    expect(rightClick(item).defaultPrevented).toBe(true);
    expect(rightClick(document.body).defaultPrevented).toBe(true);
  });

  it('stays in text fields, so the find boxes keep Cut, Copy and Paste', () => {
    stops.push(blockBrowserMenu());
    expect(rightClick(add('input')).defaultPrevented).toBe(false);
    expect(rightClick(add('textarea')).defaultPrevented).toBe(false);
    const search = add('input');
    search.type = 'search';
    expect(rightClick(search).defaultPrevented).toBe(false);
  });

  it('is blocked on inputs that take no text, such as a checkbox', () => {
    stops.push(blockBrowserMenu());
    const box = add('input');
    box.type = 'checkbox';
    expect(rightClick(box).defaultPrevented).toBe(true);
  });

  it('stays while text is selected, so selected preview text can be copied', () => {
    stops.push(blockBrowserMenu());
    const para = add('p', 'Some preview text');
    window.getSelection()!.selectAllChildren(para);
    expect(rightClick(para).defaultPrevented).toBe(false);
  });

  it('is blocked when the selection is only a caret', () => {
    stops.push(blockBrowserMenu());
    const para = add('p', 'Some preview text');
    window.getSelection()!.collapse(para.firstChild!, 3);
    expect(rightClick(para).defaultPrevented).toBe(true);
  });

  it("leaves the tab and editor menus' own handlers to run first", () => {
    stops.push(blockBrowserMenu());
    const tab = add('div', 'notes.md');
    let sawDefault: boolean | null = null;
    tab.addEventListener('contextmenu', (e) => {
      sawDefault = e.defaultPrevented;
      e.preventDefault();
    });
    expect(rightClick(tab).defaultPrevented).toBe(true);
    expect(sawDefault).toBe(false);
  });

  it('is left alone again once stopped', () => {
    blockBrowserMenu()();
    expect(rightClick(add('li', 'item')).defaultPrevented).toBe(false);
  });
});
