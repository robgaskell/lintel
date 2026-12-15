import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync, tick } from 'svelte';
import { get } from 'svelte/store';
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { EditorView } from '@codemirror/view';
import { fakePreviewLayout } from '../../test/layout';
import { cssRule, readSource } from '../../test/source';
import { createDoc, docs, type ViewMode } from '../docs/store.svelte';
import FilesPanel from '../files/FilesPanel.svelte';
import { largeFileNotices } from '../os/open';
import { announced } from '../ui/announce';
import DocPane from './DocPane.svelte';
import { outlineSources } from './outline.svelte';
import { revealSidebar, setSidebarFolded, sidebar, type SidebarMode } from './sidebar.svelte';
import WindowSidebar, { SIDEBAR_MODES, type SidebarModeEntry } from './WindowSidebar.svelte';
import { sidebarStop } from './sidebarStop';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { pseudoLocalize } from '../i18n/pseudo';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/path')>()),
  homeDir: vi.fn(async () => '/Users/me'),
}));
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  classifyPaths: vi.fn(async (paths: string[]) => paths.map(() => 'folder' as const)),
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

const column = () => document.querySelector<HTMLElement>('.sidebar');
const nav = () => screen.queryByRole('navigation', { name: 'Outline' });
const tablist = () => screen.getByRole('tablist', { name: 'Sidebar view' });
const tab = (name: string) => screen.getByRole('tab', { name });
const panel = () => screen.getByRole('tabpanel');
const strip = () => document.querySelector<HTMLElement>('.sidebar .strip');
const foldButton = () => screen.getByRole('button', { name: 'Fold Sidebar' });
const unfoldButton = () => screen.getByRole('button', { name: 'Unfold Sidebar' });

beforeEach(() => {
  docs.clear();
  largeFileNotices.clear();
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.width = 210;
  sidebar.mode = 'outline';
  sidebar.folder = null;
  outlineSources.clear();
  resizeWindow(1024);
});

afterEach(() => vi.useRealTimers());

function resizeWindow(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event('resize'));
  flushSync();
}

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

describe('WindowSidebar (sidebar spec items 1, 4, 5)', () => {
  it('builds a fresh outline for each doc, so no scroll or focus carries over', async () => {
    outlineSources.set('a', source('Intro'));
    outlineSources.set('b', source('Intro'));
    const { container, rerender } = render(WindowSidebar, { panelId: 'a' });
    const first = container.querySelector('nav');
    expect(first).not.toBeNull();

    await rerender({ panelId: 'b' });

    const second = container.querySelector('nav');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it('stays with no tabs, and Outline then shows only one line of help (frame 4)', () => {
    outlineSources.set('a', source('Intro'));
    render(WindowSidebar, { panelId: null });

    expect(column()).not.toBeNull();
    expect(tablist()).toBeTruthy();
    expect(panel().textContent?.trim()).toBe('Open a document to see its outline.');
    expect(nav()).toBeNull();
  });

  it("heads the outline with the focused tab's title, above today's rows (frame 2)", () => {
    const doc = createDoc({ path: '/notes/chapter-10.md', raw: '# Intro\n', hash: 'h', mode: 'edit' });
    outlineSources.set(doc.id, source('Intro'));
    render(WindowSidebar, { panelId: doc.id });

    expect(within(panel()).getByText('chapter-10.md')).toBeTruthy();
    expect(within(nav()!).getByRole('link', { name: 'Intro, heading level 1' }).getAttribute('aria-current')).toBe('true');
  });

  it('keeps the frame, with an empty panel, until the doc has published its headings', () => {
    render(WindowSidebar, { panelId: 'a' });
    expect(column()).not.toBeNull();
    expect(nav()).toBeNull();
    expect(panel().textContent?.trim()).toBe('');
  });

  it('has no Collapse button of its own any more', () => {
    outlineSources.set('a', source('Intro'));
    render(WindowSidebar, { panelId: 'a' });

    expect(document.querySelector('button.collapse')).toBeNull();
    expect(screen.queryByRole('button', { name: /Collapse|Expand/ })).toBeNull();
  });

  it.each([null, 'a'])('says "No folder open." in Files (panel %s)', (panelId) => {
    outlineSources.set('a', source('Intro'));
    sidebar.mode = 'files';
    render(WindowSidebar, { panelId });

    expect(panel().querySelector('.note')?.textContent?.trim()).toBe('No folder open.');
    expect(nav()).toBeNull();
  });

  it.each([false, true])('hides the whole sidebar while Show Sidebar is off (folded: %s)', (folded) => {
    outlineSources.set('a', source('Intro'));
    sidebar.folded = folded;
    render(WindowSidebar, { panelId: 'a' });
    expect(column()).not.toBeNull();

    sidebar.visible = false;
    flushSync();

    expect(column()).toBeNull();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});

describe('WindowSidebar mode tabs (sidebar spec item 1)', () => {
  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
  });

  it('is a tablist named "Sidebar view" with Files and Outline, and one panel labelled by the selected tab', () => {
    render(WindowSidebar, { panelId: 'a' });

    const tabs = within(tablist()).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(['Files', 'Outline']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    expect(tabs.map((t) => t.tabIndex)).toEqual([-1, 0]);
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(panel().getAttribute('aria-labelledby')).toBe(tab('Outline').id);
    expect(tab('Outline').getAttribute('aria-controls')).toBe(panel().id);
  });

  it('selects a mode on a click, and labels the panel by it', async () => {
    render(WindowSidebar, { panelId: 'a' });

    await fireEvent.click(tab('Files'));

    expect(sidebar.mode).toBe('files');
    expect(tab('Files').getAttribute('aria-selected')).toBe('true');
    expect(tab('Files').tabIndex).toBe(0);
    expect(tab('Outline').tabIndex).toBe(-1);
    expect(panel().getAttribute('aria-labelledby')).toBe(tab('Files').id);
    expect(panel().querySelector('.note')?.textContent?.trim()).toBe('No folder open.');
  });

  it.each([
    ['ArrowRight', 'outline', 'files'],
    ['ArrowRight', 'files', 'outline'],
    ['ArrowLeft', 'outline', 'files'],
    ['ArrowLeft', 'files', 'outline'],
    ['Home', 'outline', 'files'],
    ['End', 'files', 'outline'],
  ] as const)('%s from %s selects %s and focuses it at once', async (key, from, to) => {
    sidebar.mode = from;
    render(WindowSidebar, { panelId: 'a' });
    const start = within(tablist()).getByRole('tab', { selected: true });
    start.focus();

    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    start.dispatchEvent(event);
    await tick();

    expect(event.defaultPrevented).toBe(true);
    expect(sidebar.mode).toBe(to);
    await vi.waitFor(() => expect(document.activeElement).toBe(within(tablist()).getByRole('tab', { selected: true })));
    expect(document.activeElement?.textContent?.trim()).toBe(to === 'files' ? 'Files' : 'Outline');
  });

  it('builds its tabs, panels and strip buttons from SIDEBAR_MODES, one place per mode', async () => {
    expect(SIDEBAR_MODES.map((m) => m.mode)).toEqual(['files', 'outline']);
    // Only here: SidebarMode has no third mode.
    const third: SidebarModeEntry = { mode: 'third' as SidebarMode, label: 'find.field', icon: 'M4 4h16', panel: FilesPanel };
    render(WindowSidebar, { panelId: 'a', modes: [...SIDEBAR_MODES, third] });

    expect(within(tablist()).getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Files', 'Outline', 'Find']);
    await fireEvent.click(tab('Find'));
    expect(sidebar.mode).toBe('third');
    expect(panel().getAttribute('aria-labelledby')).toBe(tab('Find').id);
    expect(panel().querySelector('.note')?.textContent?.trim()).toBe('No folder open.');

    await fireEvent.click(foldButton());
    expect(within(strip()!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Files',
      'Outline',
      'Find',
      'Unfold Sidebar',
    ]);
  });

  // Three tabs, so Home and End land where Left and Right do not.
  it.each([
    ['Home', 'third', 'files'],
    ['End', 'files', 'third'],
    ['ArrowLeft', 'third', 'outline'],
    ['ArrowRight', 'files', 'outline'],
  ] as const)('%s from %s selects %s among three tabs', async (key, from, to) => {
    const third: SidebarModeEntry = { mode: 'third' as SidebarMode, label: 'find.field', icon: 'M4 4h16', panel: FilesPanel };
    sidebar.mode = from as SidebarMode;
    render(WindowSidebar, { panelId: 'a', modes: [...SIDEBAR_MODES, third] });
    const start = within(tablist()).getByRole('tab', { selected: true });
    start.focus();

    start.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await tick();

    expect(sidebar.mode).toBe(to);
  });

  it.each([
    ['ArrowRight', { altKey: true }],
    ['ArrowLeft', { metaKey: true }],
    ['ArrowRight', { ctrlKey: true }],
    ['End', { shiftKey: true }],
  ] as const)('leaves %s with a modifier alone (%o)', async (key, modifier) => {
    render(WindowSidebar, { panelId: 'a' });
    tab('Outline').focus();

    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifier });
    tab('Outline').dispatchEvent(event);
    await tick();

    expect(event.defaultPrevented).toBe(false);
    expect(sidebar.mode).toBe('outline');
    expect(document.activeElement).toBe(tab('Outline'));
  });

  it('moves focus to a clicked tab when focus was in the panel, which the click replaces', async () => {
    render(WindowSidebar, { panelId: 'a' });
    const row = screen.getByRole('link', { name: 'Intro, heading level 1' });
    row.focus();

    await mouseClick(tab('Files'));

    expect(sidebar.mode).toBe('files');
    expect(document.activeElement).toBe(tab('Files'));
  });

  // APG tabs: a panel with nothing to focus is a tab stop itself, so its text can be reached.
  it.each([
    ['Outline with no tab', 'outline', null],
    ['Outline before the headings come', 'outline', 'b'],
    ['Outline with no headings', 'outline', 'empty'],
  ] as const)('makes the panel a tab stop in %s', (_name, mode, panelId) => {
    outlineSources.set('empty', { headings: [], activeLine: 1, pick: vi.fn() });
    sidebar.mode = mode;
    render(WindowSidebar, { panelId });

    expect(panel().getAttribute('tabindex')).toBe('0');
  });

  it('leaves the panel out of the tab order in Files with no folder, where Open Folder… is the stop (Ruling 62)', () => {
    sidebar.mode = 'files';
    render(WindowSidebar, { panelId: 'a' });

    expect(panel().hasAttribute('tabindex')).toBe(false);
    expect(within(panel()).getByRole('button', { name: 'Open Folder…' })).toBeTruthy();
  });

  it('takes the panel out of the tab order once it holds a heading row, and back when it goes', async () => {
    render(WindowSidebar, { panelId: 'b' });
    expect(panel().getAttribute('tabindex')).toBe('0');

    outlineSources.set('b', source('Intro'));
    flushSync();
    expect(screen.getByRole('link', { name: 'Intro, heading level 1' })).toBeTruthy();
    await vi.waitFor(() => expect(panel().hasAttribute('tabindex')).toBe(false));

    outlineSources.delete('b');
    flushSync();
    await vi.waitFor(() => expect(panel().getAttribute('tabindex')).toBe('0'));
  });

  it('shows a focus ring on the panel', () => {
    const css = readSource('src/lib/layout/WindowSidebar.svelte').replace(/\r\n/g, '\n');
    expect(cssRule(css, '.panel:focus-visible')).toMatch(/outline: 2px solid var\(--accent\)/);
  });
});

// The labels at 12.5 px in SF Pro, the macOS system font, measured with AppKit: the widest
// pair, one label semibold (selected), the other regular.
const LABEL_PX = { en: 26.9 + 44.0, de: 44.8 + 67.1 };

describe('WindowSidebar tab labels at the narrowest width (sidebar spec item 1)', () => {
  const css = readSource('src/lib/layout/WindowSidebar.svelte').replace(/\r\n/g, '\n');
  const px = (rule: string, property: string) => {
    const value = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(rule)?.[1] ?? '';
    return value.split(/\s+/).map((part) => Number.parseFloat(part) || 0);
  };
  // CSS shorthand: one value is all four sides; two are block, then inline.
  const inline = (rule: string) => {
    const [a = 0, b = a] = px(rule, 'padding');
    return 2 * b;
  };

  it('shows each label whole, never cut off with an ellipsis', () => {
    const tabRule = cssRule(css, "[role='tab']");
    expect(tabRule).toMatch(/white-space: nowrap;/);
    expect(tabRule).toMatch(/flex: 1 0 auto;/);
    expect(tabRule).not.toMatch(/text-overflow|overflow: hidden/);
    expect(tabRule).toMatch(/font-size: 12\.5px;/);
    expect(cssRule(css, '.tabs')).toMatch(/flex: 1 0 auto;/);
  });

  it('lets Fold wrap below the tabs when both do not fit on one line', () => {
    expect(cssRule(css, '.bar')).toMatch(/flex-wrap: wrap;/);
  });

  it.each(['en', 'de'] as const)("fits both '%s' tabs on one line in a 160 px sidebar", (lang) => {
    const room = 160 - 1 - inline(cssRule(css, '.bar'));
    const needed = LABEL_PX[lang] + 2 * inline(cssRule(css, "[role='tab']")) + inline(cssRule(css, '.tabs'));
    // 8 px spare for a UI font a little wider than SF Pro.
    expect(needed).toBeLessThanOrEqual(room - 8);
  });
});

describe('WindowSidebar fold strip (sidebar spec item 2)', () => {
  let editor: HTMLTextAreaElement;

  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
    editor = document.createElement('textarea');
    document.body.append(editor);
  });
  afterEach(() => editor.remove());

  it('folds to a 40 px strip of Files, Outline and Unfold, and unfolds back', async () => {
    render(WindowSidebar, { panelId: 'a' });

    await fireEvent.click(foldButton());

    expect(sidebar.folded).toBe(true);
    expect(nav()).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(getComputedStyle(column()!).width).toBe('40px');
    expect(within(column()!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Files',
      'Outline',
      'Unfold Sidebar',
    ]);
    expect(document.querySelector('button.expand')).toBeNull();

    await fireEvent.click(unfoldButton());

    expect(sidebar.folded).toBe(false);
    expect(nav()).not.toBeNull();
    expect(column()!.style.width).toBe('210px');
  });

  it("marks the strip's button for the current mode", () => {
    sidebar.folded = true;
    render(WindowSidebar, { panelId: 'a' });

    const marked = within(strip()!).getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'true');
    expect(marked.map((b) => b.getAttribute('aria-label'))).toEqual(['Outline']);
  });

  it('unfolds in Files from the strip and focuses its stop', async () => {
    sidebar.folded = true;
    render(WindowSidebar, { panelId: 'a' });
    editor.focus();

    await mouseClick(within(strip()!).getByRole('button', { name: 'Files' }));

    expect(sidebar.folded).toBe(false);
    expect(sidebar.mode).toBe('files');
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open Folder…' })));
  });

  it('unfolds in Outline from the strip and focuses the current heading', async () => {
    sidebar.folded = true;
    sidebar.mode = 'files';
    render(WindowSidebar, { panelId: 'a' });

    await fireEvent.click(within(strip()!).getByRole('button', { name: 'Outline' }));

    expect(sidebar.mode).toBe('outline');
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Intro, heading level 1' })));
  });

  it('unfolds in the last mode from Unfold', async () => {
    sidebar.folded = true;
    sidebar.mode = 'files';
    render(WindowSidebar, { panelId: 'a' });

    await fireEvent.click(unfoldButton());

    expect(sidebar.folded).toBe(false);
    expect(sidebar.mode).toBe('files');
  });

  it('keeps focus in the editor when Fold and then Unfold are clicked', async () => {
    render(WindowSidebar, { panelId: 'a' });
    editor.focus();

    await mouseClick(foldButton());
    expect(sidebar.folded).toBe(true);
    expect(document.activeElement).toBe(editor);

    await mouseClick(unfoldButton());
    expect(sidebar.folded).toBe(false);
    expect(document.activeElement).toBe(editor);
  });

  it('keeps focus in the editor on a click on a mode tab', async () => {
    render(WindowSidebar, { panelId: 'a' });
    editor.focus();

    await mouseClick(tab('Files'));

    expect(sidebar.mode).toBe('files');
    expect(document.activeElement).toBe(editor);
  });

  it('keeps focus in the editor on a click in the empty part of the strip', async () => {
    sidebar.folded = true;
    render(WindowSidebar, { panelId: 'a' });
    editor.focus();

    await mouseClick(strip()!);

    expect(document.activeElement).toBe(editor);
    expect(sidebar.folded).toBe(true);
  });

  it("keeps focus in the editor on a click on the outline's header", async () => {
    render(WindowSidebar, { panelId: 'a' });
    editor.focus();

    await mouseClick(document.querySelector<HTMLElement>('.sidebar .label')!);

    expect(document.activeElement).toBe(editor);
  });

  it('keeps focus in the editor on a click in the empty space below the headings', async () => {
    render(WindowSidebar, { panelId: 'a' });
    editor.focus();

    await mouseClick(nav()!);

    expect(document.activeElement).toBe(editor);
  });

  // The New File field takes caret clicks and drag-select (Ruling 94).
  it.each([
    ['an input', '<input type="text">'],
    ['a textarea', '<textarea></textarea>'],
    ['text inside an editable element', '<div contenteditable="true"><b>x</b></div>'],
  ])('lets %s in the sidebar take the press', (_, html) => {
    render(WindowSidebar, { panelId: 'a' });
    const holder = column()!.appendChild(document.createElement('div'));
    holder.innerHTML = html;
    const target = holder.querySelector<HTMLElement>('input, textarea, b')!;

    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    target.dispatchEvent(down);

    expect(down.defaultPrevented).toBe(false);
  });

  it('lets a left press on a Files row focus the row, and still cancels a right press or a press on its button', () => {
    render(WindowSidebar, { panelId: 'a' });
    const holder = column()!.appendChild(document.createElement('div'));
    holder.innerHTML = '<ul role="tree"><li role="treeitem" tabindex="-1"><div class="row"><span>a.md</span><button>Try Again</button></div></li></ul>';
    const press = (target: Element, button: number) => {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button });
      target.dispatchEvent(down);
      return down.defaultPrevented;
    };

    expect(press(holder.querySelector('span')!, 0)).toBe(false);
    expect(press(holder.querySelector('span')!, 2)).toBe(true);
    expect(press(holder.querySelector('button')!, 0)).toBe(true);
  });

  // Ruling 122: a name field closes when it loses focus, so a press beside it must not take focus.
  it('keeps focus in a New or Rename field on a click on its reason or its blank row', async () => {
    render(WindowSidebar, { panelId: 'a' });
    const holder = column()!.appendChild(document.createElement('div'));
    holder.innerHTML = `<ul role="tree">
      <li role="treeitem" class="new"><div class="row"><span class="twisty"></span><input id="new"></div><p class="problem">Taken.</p></li>
      <li role="treeitem" tabindex="-1"><div class="row"><span class="twisty"></span><input id="rename"></div><p class="problem">Taken.</p></li>
    </ul>`;
    const [newField, renameField] = [holder.querySelector<HTMLElement>('#new')!, holder.querySelector<HTMLElement>('#rename')!];

    for (const field of [newField, renameField]) {
      const item = field.closest('li')!;
      for (const target of [item.querySelector<HTMLElement>('.problem')!, item.querySelector<HTMLElement>('.twisty')!]) {
        field.focus();
        await mouseClick(target);
        expect(document.activeElement, target.className).toBe(field);
      }
    }
  });

  // The field would close as the button goes down and the rows below it move up, so the
  // click would land on another row (0.4.0 cancelled every press).
  it('cancels a press on a row while a New or Rename field is open', () => {
    render(WindowSidebar, { panelId: 'a' });
    const holder = column()!.appendChild(document.createElement('div'));
    holder.innerHTML = `<ul role="tree">
      <li role="treeitem" class="new"><div class="row"><input></div><p class="problem">Taken.</p></li>
      <li role="treeitem" tabindex="-1"><div class="row"><span class="name">b.md</span></div></li>
    </ul>`;

    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    holder.querySelector('.name')!.dispatchEvent(down);

    expect(down.defaultPrevented).toBe(true);
  });

  it('selects no text in a Files or Outline row, and still does in a name field', () => {
    outlineSources.set('a', source('Intro'));
    render(WindowSidebar, { panelId: 'a' });
    const css = readSource('src/lib/layout/WindowSidebar.svelte').replace(/\r\n/g, '\n');

    for (const prefix of ['', '-webkit-']) {
      expect(cssRule(css, '.sidebar')).toMatch(new RegExp(`(^|\\s)${prefix}user-select: none;`));
      expect(cssRule(css, '.sidebar :global(input)')).toMatch(new RegExp(`(^|\\s)${prefix}user-select: text;`));
    }
    expect(column()!.contains(nav()!.querySelector('a.row'))).toBe(true);
  });

  it('still cancels a press on an element that is not editable', () => {
    render(WindowSidebar, { panelId: 'a' });
    const holder = column()!.appendChild(document.createElement('div'));
    holder.innerHTML = '<div contenteditable="false"><b>x</b></div>';

    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    holder.querySelector('b')!.dispatchEvent(down);

    expect(down.defaultPrevented).toBe(true);
  });

  it('moves keyboard focus to the button that replaces the one pressed', async () => {
    render(WindowSidebar, { panelId: 'a' });

    foldButton().focus();
    await fireEvent.click(foldButton());
    await vi.waitFor(() => expect(document.activeElement).toBe(unfoldButton()));

    await fireEvent.click(unfoldButton());
    await vi.waitFor(() => expect(document.activeElement).toBe(foldButton()));
  });

  // The buttons are found by class, not by their English names (Ruling 43).
  it('moves keyboard focus to the button that replaces the one pressed, in any language', async () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
    onTestFinished(() => setUiLanguage('en'));
    render(WindowSidebar, { panelId: 'a' });
    const button = (name: 'fold' | 'unfold') => document.querySelector<HTMLElement>(`.sidebar button.${name}`)!;

    button('fold').focus();
    await fireEvent.click(button('fold'));
    await vi.waitFor(() => expect(document.activeElement).toBe(button('unfold')));
    expect(button('unfold').getAttribute('aria-label')).toMatch(/^⟦Unfold Sidebar~+⟧$/u);

    await fireEvent.click(button('unfold'));
    await vi.waitFor(() => expect(document.activeElement).toBe(button('fold')));
  });

  it('moves no focus when the state folds from outside, such as a restored session', async () => {
    render(WindowSidebar, { panelId: 'a' });
    editor.focus();

    setSidebarFolded(true);
    await tick();
    expect(sidebar.folded).toBe(true);
    expect(document.activeElement).toBe(editor);

    setSidebarFolded(false);
    await tick();
    expect(sidebar.folded).toBe(false);
    expect(document.activeElement).toBe(editor);
  });
});

describe('revealSidebar (sidebar spec items 2, 3)', () => {
  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
  });

  it.each([
    ['hidden', { visible: false }],
    ['folded', { folded: true }],
    ['in the other mode', { mode: 'files' as const }],
  ])('shows, unfolds and selects Outline when %s, then focuses its stop', async (_name, from) => {
    Object.assign(sidebar, from);
    render(WindowSidebar, { panelId: 'a' });

    revealSidebar('outline');

    expect({ visible: sidebar.visible, folded: sidebar.folded, mode: sidebar.mode }).toEqual({
      visible: true,
      folded: false,
      mode: 'outline',
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Intro, heading level 1' })));
  });

  it("focuses Files' stop, Open Folder…, in Files with no folder (sidebar spec item 17)", async () => {
    sidebar.folded = true;
    render(WindowSidebar, { panelId: 'a' });

    revealSidebar('files');

    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open Folder…' })));
  });
});

describe('sidebarStop (sidebar spec item 17)', () => {
  const stop = () => sidebarStop(document.body);

  it("is the current heading in Outline, the list's one tab stop", () => {
    outlineSources.set('a', {
      headings: [
        { level: 1, text: 'Intro', id: 'intro', line: 1 },
        { level: 2, text: 'Goals', id: 'goals', line: 5 },
      ],
      activeLine: 6,
      pick: vi.fn(),
    });
    render(WindowSidebar, { panelId: 'a' });
    expect(stop()).toBe(screen.getByRole('link', { name: 'Goals, heading level 2' }));
  });

  it.each([
    ['no headings', 'a'],
    ['no tab', null],
  ])('is the selected mode tab in Outline with %s (Ruling 10)', (_name, panelId) => {
    if (panelId) outlineSources.set(panelId, { headings: [], activeLine: 1, pick: vi.fn() });
    render(WindowSidebar, { panelId });
    expect(stop()).toBe(tab('Outline'));
  });

  it('is Open Folder… in Files with no folder', () => {
    sidebar.mode = 'files';
    render(WindowSidebar, { panelId: null });
    expect(stop()).toBe(screen.getByRole('button', { name: 'Open Folder…' }));
  });

  it('is the selected mode tab in Files with a folder but no tree yet', () => {
    sidebar.mode = 'files';
    sidebar.folder = '/notes';
    render(WindowSidebar, { panelId: null });
    expect(stop()).toBe(tab('Files'));
  });

  it.each(['files', 'outline'] as const)("is the strip's button for the current mode when folded (%s)", (mode) => {
    outlineSources.set('a', source('Intro'));
    sidebar.mode = mode;
    sidebar.folded = true;
    render(WindowSidebar, { panelId: 'a' });
    expect(stop()).toBe(within(strip()!).getByRole('button', { name: mode === 'files' ? 'Files' : 'Outline' }));
  });

  it('finds the stop from the sidebar itself too, and nothing while it is hidden', () => {
    outlineSources.set('a', source('Intro'));
    render(WindowSidebar, { panelId: 'a' });
    expect(sidebarStop(column()!)).toBe(screen.getByRole('link', { name: 'Intro, heading level 1' }));

    sidebar.visible = false;
    flushSync();
    expect(stop()).toBeNull();
  });
});

describe('WindowSidebar controls: targets and names (sidebar spec items 8, 16; WCAG 2.5.8, 2.5.3)', () => {
  const controls = () => [
    ...(screen.queryAllByRole('tab') as HTMLElement[]),
    ...[...document.querySelectorAll<HTMLElement>('.sidebar button:not([role="tab"])')],
  ];
  const px = (value: string) => Number.parseFloat(value) || 0;

  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
  });

  it.each([false, true])('makes every mode tab, Fold, Unfold and strip button at least 24 by 24 px (folded: %s)', (folded) => {
    sidebar.folded = folded;
    render(WindowSidebar, { panelId: 'a' });

    const found = controls();
    expect(found).toHaveLength(3);
    for (const el of found) {
      const style = getComputedStyle(el);
      expect(Math.max(px(style.width), px(style.minWidth)), el.outerHTML).toBeGreaterThanOrEqual(24);
      expect(Math.max(px(style.height), px(style.minHeight)), el.outerHTML).toBeGreaterThanOrEqual(24);
    }
  });

  it.each([
    ['en', ['Files', 'Outline', 'Fold Sidebar'], ['Files', 'Outline', 'Unfold Sidebar']],
    ['de', ['Dateien', 'Gliederung', 'Seitenleiste einklappen'], ['Dateien', 'Gliederung', 'Seitenleiste ausklappen']],
  ])("names each control with the words it shows, or its title, in '%s'", async (tag, open, folded) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    render(WindowSidebar, { panelId: 'a' });

    const check = (expected: string[]) => {
      const found = controls();
      const shown = found.map((el) => el.textContent?.trim() || el.title);
      expect(shown).toEqual(expected);
      for (const [i, el] of found.entries()) {
        const name = el.getAttribute('aria-label') ?? el.textContent!.trim();
        expect(name.toLowerCase()).toContain(shown[i]!.toLowerCase());
      }
    };
    check(open);
    expect(screen.getByRole('tablist').getAttribute('aria-label')).toBe(tag === 'de' ? 'Seitenleistenansicht' : 'Sidebar view');

    await fireEvent.click(document.querySelector<HTMLElement>('.sidebar button.fold')!);
    check(folded);
  });
});

describe('WindowSidebar width (v0.2 item 8)', () => {
  const edge = () => screen.getByRole('separator', { name: 'Resize sidebar' });
  const pointer = (type: string, clientX: number, button = 0, buttons = 1) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, clientX, button, buttons, pointerId: 1 });
  const resizing = () => document.body.classList.contains('sidebar-resizing');

  beforeEach(() => {
    outlineSources.set('a', source('Intro'));
  });

  it('is as wide as the sidebar width', () => {
    sidebar.width = 300;
    render(WindowSidebar, { panelId: 'a' });
    expect(column()!.style.width).toBe('300px');
  });

  it('keeps one width for both modes, with an edge in each', async () => {
    render(WindowSidebar, { panelId: 'a' });
    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 300));
    document.dispatchEvent(pointer('pointerup', 300, 0, 0));

    await fireEvent.click(tab('Files'));

    expect(column()!.style.width).toBe('300px');
    expect(edge().getAttribute('aria-valuenow')).toBe('300');
    await fireEvent.click(tab('Outline'));
    expect(column()!.style.width).toBe('300px');
  });

  it('has no edge while folded', () => {
    sidebar.folded = true;
    render(WindowSidebar, { panelId: 'a' });
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it("shows the split sashes' resize arrow over the edge", () => {
    render(WindowSidebar, { panelId: 'a' });
    expect(getComputedStyle(edge()).cursor).toBe('ew-resize');
  });

  it('follows a drag of the edge, clamped to 160-480, until the pointer is let go', () => {
    render(WindowSidebar, { panelId: 'a' });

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
    render(WindowSidebar, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 100));
    document.dispatchEvent(pointer('pointermove', 150));

    expect(sidebar.width).toBe(260);
  });

  it('cancels the press, so focus stays where it was and no text selection starts', () => {
    render(WindowSidebar, { panelId: 'a' });
    const down = pointer('pointerdown', 210);

    edge().dispatchEvent(down);

    expect(down.defaultPrevented).toBe(true);
  });

  it('marks the page as resizing once the pointer has moved, and only until it is let go', () => {
    render(WindowSidebar, { panelId: 'a' });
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
    render(WindowSidebar, { panelId: 'a' });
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
    render(WindowSidebar, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 250));
    document.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(250);
    expect(resizing()).toBe(false);
  });

  // A pointerup outside the window can be lost; these keep the drag from sticking (Ruling 16 of the v0.2 ledger).
  it('stops following the pointer when the window loses focus', () => {
    render(WindowSidebar, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 250));
    window.dispatchEvent(new Event('blur'));
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(250);
    expect(resizing()).toBe(false);
  });

  it('stops following the pointer once it moves with no button held', () => {
    render(WindowSidebar, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointermove', 250));
    document.dispatchEvent(pointer('pointermove', 300, 0, 0));
    document.dispatchEvent(pointer('pointermove', 350));

    expect(sidebar.width).toBe(250);
    expect(resizing()).toBe(false);
  });

  it('stops following the pointer on a cancel too', () => {
    render(WindowSidebar, { panelId: 'a' });

    edge().dispatchEvent(pointer('pointerdown', 210));
    document.dispatchEvent(pointer('pointercancel', 250, 0, 0));
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(210);
  });

  it('ignores a press with a button other than the main one', () => {
    render(WindowSidebar, { panelId: 'a' });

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
    render(WindowSidebar, { panelId: 'a' });

    pressOnEdge(1);
    const clicked = pressOnEdge(2);
    clicked.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));

    expect(sidebar.width).toBe(210);
    expect(resizing()).toBe(false);
  });

  it('lets go of the pointer when the column goes mid-drag', () => {
    const { unmount } = render(WindowSidebar, { panelId: 'a' });
    edge().dispatchEvent(pointer('pointerdown', 210));

    unmount();
    document.dispatchEvent(pointer('pointermove', 300));

    expect(sidebar.width).toBe(210);
  });
});

describe('WindowSidebar edge by keyboard (spec item 8)', () => {
  const edge = () => screen.getByRole('separator', { name: 'Resize sidebar' });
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
    render(WindowSidebar, { panelId: 'a' });

    expect(edge().getAttribute('tabindex')).toBe('0');
    expect(values()).toEqual(['210', '160', '480']);
  });

  it('widens by 16 px on Right Arrow and narrows by 16 px on Left Arrow', () => {
    render(WindowSidebar, { panelId: 'a' });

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
    render(WindowSidebar, { panelId: 'a' });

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
    render(WindowSidebar, { panelId: 'a' });
    expect(values()).toEqual(['270', '160', '280']);

    press('ArrowRight');
    expect(sidebar.width).toBe(280);
    expect(values()).toEqual(['280', '160', '280']);
  });

  it('never lowers the saved width on Right Arrow when a narrow window already caps it (Ruling 117)', () => {
    resizeWindow(600);
    sidebar.width = 400;
    render(WindowSidebar, { panelId: 'a' });
    expect(values()).toEqual(['280', '160', '280']);

    expect(edge().getAttribute('aria-valuetext')).toBe('280 pixels');
    expect(press('ArrowRight').defaultPrevented).toBe(true);
    expect(sidebar.width).toBe(400);

    resizeWindow(1200);
    expect(column()!.style.width).toBe('400px');
  });

  it('never changes the saved width on Left Arrow when a narrow window already shows the narrowest (Ruling 117)', () => {
    resizeWindow(400);
    render(WindowSidebar, { panelId: 'a' });
    expect(values()).toEqual(['160', '160', '160']);

    expect(press('ArrowLeft').defaultPrevented).toBe(true);
    expect(sidebar.width).toBe(210);
  });

  it('says its width in pixels (Ruling 124)', () => {
    render(WindowSidebar, { panelId: 'a' });
    expect(edge().getAttribute('aria-valuetext')).toBe('210 pixels');

    press('ArrowRight');
    expect(edge().getAttribute('aria-valuetext')).toBe('226 pixels');
  });

  it('leaves other keys, and arrows with a modifier, alone', () => {
    render(WindowSidebar, { panelId: 'a' });

    expect(press('ArrowUp').defaultPrevented).toBe(false);
    expect(press('ArrowRight', { altKey: true }).defaultPrevented).toBe(false);
    expect(press('ArrowLeft', { metaKey: true }).defaultPrevented).toBe(false);
    expect(press('ArrowRight', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press('ArrowLeft', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(sidebar.width).toBe(210);
  });

  it('shows a focus ring', () => {
    render(WindowSidebar, { panelId: 'a' });
    const css = readSource('src/lib/layout/WindowSidebar.svelte');

    expect(cssRule(css, '.edge:focus-visible')).toMatch(/outline: 2px solid var\(--accent\)/);
  });
});

describe('WindowSidebar in a narrow window (Ruling 15 of the v0.2 ledger)', () => {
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
    render(WindowSidebar, { panelId: 'a' });

    expect(column()!.style.width).toBe(shown);
  });

  it('narrows the column as the window narrows and shows the saved width again as it widens, without changing it', () => {
    sidebar.width = 480;
    render(WindowSidebar, { panelId: 'a' });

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
    render(WindowSidebar, { panelId: 'a' });
    const at = (type: string, clientX: number, buttons = 1) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX, button: 0, buttons });
    const edge = screen.getByRole('separator', { name: 'Resize sidebar' });

    edge.dispatchEvent(at('pointerdown', 280));
    document.dispatchEvent(at('pointermove', 250));
    expect(sidebar.width).toBe(250);

    document.dispatchEvent(at('pointermove', 400));
    expect(sidebar.width).toBe(280);
    document.dispatchEvent(at('pointerup', 400, 0));
  });
});

// Moved from DocPane.test.ts when the outline left the pane (spec item 7).
describe('WindowSidebar beside a pane (Rulings 107, 108, 119, 122)', () => {
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => restoreLayout());

  // With the fake layout each top-level block is 100 px: A at 0, C at 200, E at 400.
  const src = '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n';

  function pane(mode: ViewMode, raw = src) {
    const doc = createDoc({ path: '/notes/a.md', raw, hash: 'h', mode });
    const view = render(DocPane, { doc, panelId: doc.id });
    render(WindowSidebar, { panelId: doc.id });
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
    render(WindowSidebar, { panelId: doc.id });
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
