import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync, tick } from 'svelte';
import { get } from 'svelte/store';
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { EditorView } from '@codemirror/view';
import { fakePreviewLayout } from '../../test/layout';
import { cssRule, readSource } from '../../test/source';
import { createDoc, docs, type ViewMode } from '../docs/store.svelte';
import { largeFileNotices } from '../os/open';
import { announced } from '../ui/announce';
import DocPane from './DocPane.svelte';
import { outlineSources } from './outline.svelte';
import { sidebar } from './sidebar.svelte';
import WindowOutline from './WindowOutline.svelte';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { pseudoLocalize } from '../i18n/pseudo';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
}));
// Stubbed, so real markdownlint never runs on live 400 ms timers here (Ruling 275).
vi.mock('../lint/lintExtension', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lint/lintExtension')>()),
  lintExtension: vi.fn(() => []),
}));

function source(text: string) {
  return { headings: [{ level: 1 as const, text, id: 'h-intro', line: 1 }], activeLine: 1, pick: vi.fn() };
}

const column = () => document.querySelector<HTMLElement>('.outline-column');
const nav = () => screen.queryByRole('navigation', { name: 'Outline' });

beforeEach(() => {
  docs.clear();
  largeFileNotices.clear();
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.width = 210;
  outlineSources.clear();
  resizeWindow(1024);
});

afterEach(() => vi.useRealTimers());

function resizeWindow(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event('resize'));
  flushSync();
}

describe('WindowOutline', () => {
  it('builds a fresh outline for each doc, so no scroll or focus carries over', async () => {
    outlineSources.set('a', source('Intro'));
    outlineSources.set('b', source('Intro'));
    const { container, rerender } = render(WindowOutline, { panelId: 'a' });
    const first = container.querySelector('nav');
    expect(first).not.toBeNull();

    await rerender({ panelId: 'b' });

    const second = container.querySelector('nav');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it('shows nothing until the doc has published its headings', () => {
    const { container } = render(WindowOutline, { panelId: 'a' });
    expect(container.querySelector('nav')).toBeNull();
    expect(column()).toBeNull();
  });

  it('shows nothing with no active tab, as in an empty window (Ruling 9 of the v0.2 ledger)', () => {
    outlineSources.set('a', source('Intro'));
    render(WindowOutline, { panelId: null });
    expect(column()).toBeNull();
  });

  it('shows no rail either before the doc has published its headings', () => {
    sidebar.folded = true;
    render(WindowOutline, { panelId: 'a' });
    expect(column()).toBeNull();
  });
});

describe('WindowOutline collapse (v0.2 item 8)', () => {
  it('collapses to a 28 px rail with an expand button, and expands back', async () => {
    outlineSources.set('a', source('Intro'));
    render(WindowOutline, { panelId: 'a' });

    await fireEvent.click(screen.getByRole('button', { name: 'Collapse Outline' }));

    expect(sidebar.folded).toBe(true);
    expect(nav()).toBeNull();
    expect(getComputedStyle(column()!).width).toBe('28px');
    expect(within(column()!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Expand Outline',
    ]);

    await fireEvent.click(screen.getByRole('button', { name: 'Expand Outline' }));

    expect(sidebar.folded).toBe(false);
    expect(nav()).not.toBeNull();
    expect(column()!.style.width).toBe('210px');
  });

  it('puts the collapse button at the top of the column, in the Outline label row', () => {
    outlineSources.set('a', source('Intro'));
    render(WindowOutline, { panelId: 'a' });

    const button = screen.getByRole('button', { name: 'Collapse Outline' });
    expect(button.closest('.label')?.textContent).toContain('Outline');
  });

  it.each([false, true])('hides the whole column while Show Outline is off (collapsed: %s)', (collapsed) => {
    outlineSources.set('a', source('Intro'));
    sidebar.folded = collapsed;
    render(WindowOutline, { panelId: 'a' });
    expect(column()).not.toBeNull();

    sidebar.visible = false;
    flushSync();

    expect(column()).toBeNull();
    expect(screen.queryByRole('button', { name: /Outline/ })).toBeNull();
  });
});

describe('WindowOutline width (v0.2 item 8)', () => {
  const edge = () => screen.getByRole('separator', { name: 'Resize Outline' });
  const pointer = (type: string, clientX: number, button = 0, buttons = 1) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, clientX, button, buttons, pointerId: 1 });
  const resizing = () => document.body.classList.contains('outline-resizing');

  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
  });

  it('is as wide as the outline width', () => {
    sidebar.width = 300;
    render(WindowOutline, { panelId: 'a' });
    expect(column()!.style.width).toBe('300px');
  });

  it("shows the split sashes' resize arrow over the edge", () => {
    render(WindowOutline, { panelId: 'a' });
    expect(getComputedStyle(edge()).cursor).toBe('ew-resize');
  });

  it('follows a drag of the edge, clamped to 160-480, until the pointer is let go', () => {
    render(WindowOutline, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 300));
    flushSync();
    expect(sidebar.width).toBe(300);
    expect(column()!.style.width).toBe('300px');

    document.dispatchEvent(pointer('pointermove', 1000));
    expect(sidebar.width).toBe(480);
    document.dispatchEvent(pointer('pointermove', 0));
    expect(sidebar.width).toBe(160);

    document.dispatchEvent(pointer('pointerup', 0, 0, 0));
    document.dispatchEvent(pointer('pointermove', 300));
    expect(sidebar.width).toBe(160);
  });

  it('moves the width by how far the pointer moved, wherever the press began', () => {
    render(WindowOutline, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 100));
    document.dispatchEvent(pointer('pointermove', 150));

    expect(sidebar.width).toBe(260);
  });

  it('cancels the press, so focus stays where it was and no text selection starts', () => {
    render(WindowOutline, { panelId: 'a' });
    const down = pointer('pointerdown', 210);

    edge().dispatchEvent(down);

    expect(down.defaultPrevented).toBe(true);
  });

  it('marks the page as resizing once the pointer has moved, and only until it is let go', () => {
    render(WindowOutline, { panelId: 'a' });
    expect(resizing()).toBe(false);

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 212));
    expect(resizing()).toBe(false);
    expect(sidebar.width).toBe(210);

    document.dispatchEvent(pointer('pointermove', 250));
    expect(resizing()).toBe(true);
    expect(sidebar.width).toBe(250);

    document.dispatchEvent(pointer('pointerup', 250, 0, 0));
    expect(resizing()).toBe(false);
  });

  it('turns off pointer events under the page during a drag, so nothing takes hover or sets its cursor', () => {
    render(WindowOutline, { panelId: 'a' });
    const tab = document.createElement('div');
    document.body.append(tab);
    expect(getComputedStyle(tab).pointerEvents).not.toBe('none');

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 250));
    expect(getComputedStyle(tab).pointerEvents).toBe('none');
    expect(getComputedStyle(document.body).cursor).toBe('ew-resize');

    document.dispatchEvent(pointer('pointerup', 250, 0, 0));
    expect(getComputedStyle(tab).pointerEvents).not.toBe('none');
    tab.remove();
  });

  it('stops following the pointer when a context menu opens', () => {
    render(WindowOutline, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 250));
    document.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(250);
    expect(resizing()).toBe(false);
  });

  // A pointerup outside the window can be lost; these keep the drag from sticking (Ruling 16 of the v0.2 ledger).
  it('stops following the pointer when the window loses focus', () => {
    render(WindowOutline, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 250));
    window.dispatchEvent(new Event('blur'));
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(250);
    expect(resizing()).toBe(false);
  });

  it('stops following the pointer once it moves with no button held', () => {
    render(WindowOutline, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 250));
    document.dispatchEvent(pointer('pointermove', 300, 0, 0));
    document.dispatchEvent(pointer('pointermove', 350));

    expect(sidebar.width).toBe(250);
    expect(resizing()).toBe(false);
  });

  it('stops following the pointer on a cancel too', () => {
    render(WindowOutline, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointercancel', 250, 0, 0));
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(210);
  });

  it('ignores a press with a button other than the main one', () => {
    render(WindowOutline, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210, 2, 2));
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(210);
  });

  // Chrome sends each event to the element under the pointer, which is body while the
  // page is marked as resizing; a click goes to what the press and the release share.
  function pressOnEdge(detail: number) {
    const down = edge();
    down.dispatchEvent(pointer('pointerdown', 400));
    down.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail }));
    const up = resizing() ? document.body : edge();
    up.dispatchEvent(pointer('pointerup', 400, 0, 0));
    up.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, detail }));
    const clicked = up === down ? down : document.body;
    clicked.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
    return clicked;
  }

  it('goes back to 210 px on a real double-click of the edge', () => {
    sidebar.width = 400;
    render(WindowOutline, { panelId: 'a' });

    pressOnEdge(1);
    const clicked = pressOnEdge(2);
    clicked.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));

    expect(sidebar.width).toBe(210);
    expect(resizing()).toBe(false);
  });

  it('lets go of the pointer when the column goes mid-drag', () => {
    const { unmount } = render(WindowOutline, { panelId: 'a' });
    edge().dispatchEvent(pointer('pointerdown', 210));

    unmount();
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(210);
  });
});

describe('WindowOutline edge by keyboard (spec item 8)', () => {
  const edge = () => screen.getByRole('separator', { name: 'Resize Outline' });
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    edge().dispatchEvent(event);
    flushSync();
    return event;
  };
  const values = () => ['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map((name) => edge().getAttribute(name));

  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
  });

  it('is a tab stop that says its width and its limits', () => {
    render(WindowOutline, { panelId: 'a' });

    expect(edge().getAttribute('tabindex')).toBe('0');
    expect(values()).toEqual(['210', '160', '480']);
  });

  it('widens by 16 px on Right Arrow and narrows by 16 px on Left Arrow', () => {
    render(WindowOutline, { panelId: 'a' });

    const right = press('ArrowRight');
    expect(right.defaultPrevented).toBe(true);
    expect(sidebar.width).toBe(226);
    expect(column()!.style.width).toBe('226px');
    expect(values()[0]).toBe('226');

    press('ArrowLeft');
    press('ArrowLeft');
    expect(sidebar.width).toBe(194);
    expect(values()[0]).toBe('194');
  });

  it('stops at 160 px and at 480 px', () => {
    sidebar.width = 170;
    render(WindowOutline, { panelId: 'a' });

    press('ArrowLeft');
    expect(sidebar.width).toBe(160);
    press('ArrowLeft');
    expect(sidebar.width).toBe(160);

    sidebar.width = 470;
    flushSync();
    press('ArrowRight');
    expect(sidebar.width).toBe(480);
    press('ArrowRight');
    expect(sidebar.width).toBe(480);
  });

  it('in a narrow window says, and stops at, the widest the window allows (Ruling 101)', () => {
    resizeWindow(600);
    sidebar.width = 270;
    render(WindowOutline, { panelId: 'a' });
    expect(values()).toEqual(['270', '160', '280']);

    press('ArrowRight');
    expect(sidebar.width).toBe(280);
    expect(values()).toEqual(['280', '160', '280']);
  });

  it('never lowers the saved width on Right Arrow when a narrow window already caps it (Ruling 117)', () => {
    resizeWindow(600);
    sidebar.width = 400;
    render(WindowOutline, { panelId: 'a' });
    expect(values()).toEqual(['280', '160', '280']);

    expect(edge().getAttribute('aria-valuetext')).toBe('280 pixels');
    expect(press('ArrowRight').defaultPrevented).toBe(true);
    expect(sidebar.width).toBe(400);

    resizeWindow(1200);
    expect(column()!.style.width).toBe('400px');
  });

  it('never changes the saved width on Left Arrow when a narrow window already shows the narrowest (Ruling 117)', () => {
    resizeWindow(400);
    render(WindowOutline, { panelId: 'a' });
    expect(values()).toEqual(['160', '160', '160']);

    expect(press('ArrowLeft').defaultPrevented).toBe(true);
    expect(sidebar.width).toBe(210);
  });

  it('says its width in pixels (Ruling 124)', () => {
    render(WindowOutline, { panelId: 'a' });
    expect(edge().getAttribute('aria-valuetext')).toBe('210 pixels');

    press('ArrowRight');
    expect(edge().getAttribute('aria-valuetext')).toBe('226 pixels');
  });

  it('leaves other keys, and arrows with a modifier, alone', () => {
    render(WindowOutline, { panelId: 'a' });

    expect(press('ArrowUp').defaultPrevented).toBe(false);
    expect(press('ArrowRight', { altKey: true }).defaultPrevented).toBe(false);
    expect(press('ArrowLeft', { metaKey: true }).defaultPrevented).toBe(false);
    expect(press('ArrowRight', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press('ArrowLeft', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(sidebar.width).toBe(210);
  });

  it('shows a focus ring', () => {
    render(WindowOutline, { panelId: 'a' });
    const css = readSource('src/lib/layout/WindowOutline.svelte');

    expect(cssRule(css, '.edge:focus-visible')).toMatch(/outline: 2px solid var\(--accent\)/);
  });
});

describe('WindowOutline focus on collapse and expand (Ruling 16 of the v0.2 ledger)', () => {
  let editor: HTMLTextAreaElement;
  const collapseButton = () => screen.getByRole('button', { name: 'Collapse Outline' });
  const expandButton = () => screen.getByRole('button', { name: 'Expand Outline' });

  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
    editor = document.createElement('textarea');
    document.body.append(editor);
  });
  afterEach(() => editor.remove());

  // As a browser does: unless its mousedown is cancelled, a press focuses what it lands on,
  // or takes focus away when that cannot be focused.
  async function mouseClick(target: HTMLElement) {
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    target.dispatchEvent(down);
    if (!down.defaultPrevented) {
      if (target.matches('button, a[href], input, textarea, [tabindex]')) target.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    }
    await fireEvent.click(target, { detail: 1 });
    await tick();
  }

  it('keeps focus in the editor when Collapse and then Expand are clicked', async () => {
    render(WindowOutline, { panelId: 'a' });
    editor.focus();

    await mouseClick(collapseButton());
    expect(sidebar.folded).toBe(true);
    expect(document.activeElement).toBe(editor);

    await mouseClick(expandButton());
    expect(sidebar.folded).toBe(false);
    expect(document.activeElement).toBe(editor);
  });

  it('keeps focus in the editor on a click in the empty part of the rail', async () => {
    sidebar.folded = true;
    render(WindowOutline, { panelId: 'a' });
    editor.focus();

    await mouseClick(column()!);

    expect(document.activeElement).toBe(editor);
    expect(sidebar.folded).toBe(true);
  });

  it('keeps focus in the editor on a click on the Outline label', async () => {
    render(WindowOutline, { panelId: 'a' });
    editor.focus();

    await mouseClick(document.querySelector<HTMLElement>('.outline-column .label')!);

    expect(document.activeElement).toBe(editor);
  });

  it('keeps focus in the editor on a click in the empty space below the headings', async () => {
    render(WindowOutline, { panelId: 'a' });
    editor.focus();

    await mouseClick(nav()!);

    expect(document.activeElement).toBe(editor);
  });

  it('moves keyboard focus to the button that replaces the one pressed', async () => {
    render(WindowOutline, { panelId: 'a' });

    collapseButton().focus();
    await fireEvent.click(collapseButton());
    await vi.waitFor(() => expect(document.activeElement).toBe(expandButton()));

    await fireEvent.click(expandButton());
    await vi.waitFor(() => expect(document.activeElement).toBe(collapseButton()));
  });

  // The buttons are found by class, not by their English names (Ruling 43).
  it('moves keyboard focus to the button that replaces the one pressed, in any language', async () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
    onTestFinished(() => setUiLanguage('en'));
    render(WindowOutline, { panelId: 'a' });
    const button = (name: 'collapse' | 'expand') => document.querySelector<HTMLElement>(`.outline-column button.${name}`)!;

    button('collapse').focus();
    await fireEvent.click(button('collapse'));
    await vi.waitFor(() => expect(document.activeElement).toBe(button('expand')));
    expect(button('expand').getAttribute('aria-label')).toMatch(/^⟦Expand Outline~+⟧$/u);

    await fireEvent.click(button('expand'));
    await vi.waitFor(() => expect(document.activeElement).toBe(button('collapse')));
  });
});

describe('WindowOutline in a narrow window (Ruling 15 of the v0.2 ledger)', () => {
  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
  });

  it.each([
    [480, 480, '160px'],
    [600, 480, '280px'],
    [600, 250, '250px'],
    [800, 480, '480px'],
    [1200, 480, '480px'],
    [1200, 210, '210px'],
  ])('in a %i px window, shows a saved %i px column at %s, leaving the tabs 320 px', (windowWidth, saved, shown) => {
    resizeWindow(windowWidth);
    sidebar.width = saved;
    render(WindowOutline, { panelId: 'a' });

    expect(column()!.style.width).toBe(shown);
  });

  it('narrows the column as the window narrows and shows the saved width again as it widens, without changing it', () => {
    sidebar.width = 480;
    render(WindowOutline, { panelId: 'a' });

    resizeWindow(600);
    expect(column()!.style.width).toBe('280px');
    expect(sidebar.width).toBe(480);

    resizeWindow(1200);
    expect(column()!.style.width).toBe('480px');
    expect(sidebar.width).toBe(480);
  });

  it('starts a drag from the width shown and saves no more than the window allows', () => {
    resizeWindow(600);
    sidebar.width = 480;
    render(WindowOutline, { panelId: 'a' });
    const at = (type: string, clientX: number, buttons = 1) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX, button: 0, buttons });
    const edge = screen.getByRole('separator', { name: 'Resize Outline' });

    edge.dispatchEvent(at('pointerdown', 280));
    document.dispatchEvent(at('pointermove', 250));
    expect(sidebar.width).toBe(250);

    document.dispatchEvent(at('pointermove', 400));
    expect(sidebar.width).toBe(280);
    document.dispatchEvent(at('pointerup', 400, 0));
  });
});

// Moved from DocPane.test.ts when the outline left the pane (spec item 7).
describe('WindowOutline beside a pane (Rulings 107, 108, 119, 122)', () => {
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => restoreLayout());

  // With the fake layout each top-level block is 100 px: A at 0, C at 200, E at 400.
  const src = '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n';

  function pane(mode: ViewMode, raw = src) {
    const doc = createDoc({ path: '/notes/a.md', raw, hash: 'h', mode });
    const view = render(DocPane, { doc, panelId: doc.id });
    render(WindowOutline, { panelId: doc.id });
    const q = (selector: string) => view.container.querySelector(selector);
    return { doc, q };
  }

  const links = () => within(nav()!).getAllByRole('link');
  const current = (all: HTMLElement[]) =>
    all.filter((a) => a.getAttribute('aria-current') === 'true').map((a) => a.textContent);
  const editorOf = (q: (s: string) => Element | null) => EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;

  // Lets a test report a pane's size, as dockview's show and hide do.
  function fakeResizeObservers() {
    const real = globalThis.ResizeObserver;
    const callbacks: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    return {
      resize(height: number) {
        const entry = { contentRect: { height } } as ResizeObserverEntry;
        for (const cb of callbacks) cb([entry], {} as ResizeObserver);
      },
      restore: () => (globalThis.ResizeObserver = real),
    };
  }

  it('keeps the large-file notice to the document column, apart from the outline (Ruling 122)', async () => {
    const observers = fakeResizeObservers();
    const doc = createDoc({ path: '/big.md', raw: '# x', hash: 'h', mode: 'edit' });
    largeFileNotices.add(doc.id);
    render(DocPane, { doc, panelId: doc.id });
    render(WindowOutline, { panelId: doc.id });
    observers.resize(500);
    observers.restore();

    const notice = screen.getByText(/^Large file: preview is off\./);
    await vi.waitFor(() =>
      expect(get(announced).polite).toBe('big.md is a large file: preview is off. Switch to Split or Read to render it.'),
    );
    expect(notice.closest('.doc-column')?.querySelector('nav')).toBeNull();
    expect(nav()).not.toBeNull();
    expect(nav()!.contains(notice)).toBe(false);
  });

  it('lists headings in Edit mode, where nothing is rendered, after the debounce (Rulings 107, 119)', () => {
    vi.useFakeTimers();
    const { q } = pane('edit');

    expect(q('.preview')).toBeNull();
    expect(screen.getByText('No headings')).toBeTruthy();
    vi.advanceTimersByTime(150);
    flushSync();
    expect(links().map((a) => a.textContent)).toEqual(['A', 'C', 'E']);
    expect(current(links())).toEqual(['A']);
  });

  it('waits until a hidden tab is shown before extracting its headings (Ruling 119)', () => {
    vi.useFakeTimers();
    const observers = fakeResizeObservers();
    pane('edit');

    observers.resize(0);
    flushSync();
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(screen.getByText('No headings')).toBeTruthy();

    observers.resize(500);
    flushSync();
    vi.advanceTimersByTime(150);
    flushSync();
    expect(links()).toHaveLength(3);
    observers.restore();
  });

  it('marks the last heading once the preview is scrolled to its end (Ruling 122)', () => {
    const { q } = pane('read');
    const preview = q('.preview') as HTMLElement;
    Object.defineProperty(preview, 'scrollHeight', { configurable: true, value: 700 });

    preview.scrollTop = 300;
    preview.dispatchEvent(new Event('scroll'));
    flushSync();

    expect(current(links())).toEqual(['E']);
  });

  it('marks the last heading once the editor is scrolled to its end', () => {
    vi.useFakeTimers();
    const { q } = pane('edit');
    vi.advanceTimersByTime(150);
    const scroller = q('.cm-scroller') as HTMLElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 405 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });

    scroller.scrollTop = 5;
    scroller.dispatchEvent(new Event('scroll'));
    flushSync();

    expect(current(links())).toEqual(['E']);
  });

  it('updates the headings after an edit only after the debounce', () => {
    vi.useFakeTimers();
    const { doc } = pane('edit');
    vi.advanceTimersByTime(150);

    doc.text = '# Only\n';
    flushSync();
    vi.advanceTimersByTime(149);
    flushSync();
    expect(links()).toHaveLength(3);

    vi.advanceTimersByTime(1);
    flushSync();
    expect(links().map((a) => a.textContent)).toEqual(['Only']);
  });

  it('in Split, a pick puts the cursor on the heading and scrolls both sides (Ruling 108)', async () => {
    const { q } = pane('split');
    const view = editorOf(q);
    const dispatch = vi.spyOn(view, 'dispatch');

    await fireEvent.click(links()[1]);

    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ effects: expect.anything() }));
    expect(q('.preview')!.scrollTop).toBe(200);
    expect(current(links())).toEqual(['C']);
  });

  it('in Edit, a pick moves the cursor and marks the heading at once', async () => {
    vi.useFakeTimers();
    const { q } = pane('edit');
    vi.advanceTimersByTime(150);
    flushSync();
    const view = editorOf(q);

    await fireEvent.click(links()[2]);

    expect(view.state.selection.main.head).toBe(view.state.doc.line(9).from);
    expect(current(links())).toEqual(['E']);
  });

  it('in Read, a pick scrolls the preview and leaves the hidden editor alone', async () => {
    const { q } = pane('read');
    const view = editorOf(q);

    await fireEvent.click(links()[1]);

    expect(q('.preview')!.scrollTop).toBe(200);
    expect(view.state.selection.main.head).toBe(0);
    expect(current(links())).toEqual(['C']);
  });

  it('in Read, a pick moves focus to the preview, so the keyboard carries on there (Ruling 9 of the v0.2 ledger)', async () => {
    const { q } = pane('read');
    links()[1].focus();

    await fireEvent.click(links()[1]);

    expect(document.activeElement).toBe(q('.preview'));
  });

  it('marks the heading in view as the user scrolls the preview', () => {
    const { q } = pane('read');
    const preview = q('.preview')!;

    preview.scrollTop = 250;
    preview.dispatchEvent(new Event('scroll'));
    flushSync();

    expect(current(links())).toEqual(['C']);
  });
});
