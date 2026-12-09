import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync, tick } from 'svelte';
import { get } from 'svelte/store';
import { fireEvent, render, within } from '@testing-library/svelte';
import { StateField, Text } from '@codemirror/state';
import { EditorView, runScopeHandlers, type BlockInfo } from '@codemirror/view';
import { fakePreviewLayout } from '../../test/layout';
import { cursorOf, cursors, setStartCursor, setStartTopLine, topLineOf } from '../docs/cursor.svelte';
import { createDoc, docs, hasUnsavedEdits, saveDocAs, untitledCounter, type ViewMode } from '../docs/store.svelte';
import { save } from '@tauri-apps/plugin-dialog';
import { dispatchToDoc } from '../editor/docState';
import { writeTextFile } from '../ipc';
import {
  activeFind,
  goTo,
  setActiveDocSource,
  setPendingGoTo,
  takePendingGoTo,
  viewPanelId,
} from '../editor/views';
import { menuEntries, menuShortcuts, runHistory } from '../os/menu';
import { byId, handlers } from '../../test/menu';
import { renderMarkdown } from '../render/markdown';
import { announced } from '../ui/announce';
import { listenMenuKeys, PAIR_MS } from '../os/menuKeys';
import { largeFileNotices } from '../os/open';
import type { LintIssue } from '../lint/lint';
import { lintExtension } from '../lint/lintExtension';
import { lintIssues } from '../lint/lintState.svelte';
import { DEFAULT_SETTINGS, settings } from '../settings/settings.svelte';
import { readSource } from '../../test/source';
import { setUiLanguage } from '../i18n/index.svelte';
import { contrastRatio, cssVariables } from '../theme/theme';
import DocPane, { PANE_MOVED, readFocusTarget, shownPreview } from './DocPane.svelte';
import { outlineSources } from './outline.svelte';
import { sidebar } from './sidebar.svelte';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
// Passed through, so a test can make one render fail.
vi.mock('../render/markdown', async (importOriginal) => {
  const real = await importOriginal<typeof import('../render/markdown')>();
  return { ...real, renderMarkdown: vi.fn(real.renderMarkdown) };
});
vi.mock('../os/recent', () => ({ recordRecent: vi.fn() }));
vi.mock('../../settings/settingsWindow', () => ({ focusedSettingsWindow: vi.fn(async () => null) }));
// Load disk version reads the file again (Ruling 263).
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  // Save As claims and releases paths through these, as in store.test.ts.
  normalizePath: vi.fn(async (path: string) => path),
  claimPath: vi.fn(async () => null),
  releasePath: vi.fn(async () => {}),
  readTextFile: vi.fn(async () => ({ text: 'theirs\n', hash: 'h-theirs' })),
  writeTextFile: vi.fn(async () => 'h-saved'),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  spellCheck: vi.fn(async (_lang: string, words: string[]) => words.map((word) => word !== 'teh')),
  onSpellingWordsChanged: vi.fn(async () => () => {}),
}));
 // Stubbed, so real markdownlint never runs on live 400 ms timers here (Ruling 275).
vi.mock('../lint/lintExtension', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lint/lintExtension')>()),
  lintExtension: vi.fn(() => []),
}));

const NOTICE = 'Large file: preview is off. Switch to Split or Read to render it.';
const SPOKEN_NOTICE = 'big.md is a large file: preview is off. Switch to Split or Read to render it.';

beforeEach(() => {
  docs.clear();
  largeFileNotices.clear();
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.mode = 'outline';
  settings.showToolbar = true;
});

afterEach(() => vi.useRealTimers());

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

function pane(mode: ViewMode, raw = '# Title\n') {
  const doc = createDoc({ path: '/notes/a.md', raw, hash: 'h', mode });
  const view = render(DocPane, { doc, panelId: doc.id });
  const q = (selector: string) => view.container.querySelector(selector);
  return { doc, ...view, q };
}

describe('lint (M6.1)', () => {
  it("lints the pane's editor and keeps its issues for the status bar until the pane goes", () => {
    const { doc, unmount } = pane('edit');
    const report = vi.mocked(lintExtension).mock.lastCall![1];
    const issues = [{ rule: 'MD004' }] as LintIssue[];

    report(issues);
    expect(lintIssues.get(doc.id)).toBe(issues);

    unmount();
    expect(lintIssues.has(doc.id)).toBe(false);
  });
});

describe('spelling (spec item 1)', () => {
  it("underlines a misspelt word in the pane's editor (Ruling 48)", async () => {
    const { q, unmount } = pane('edit', 'teh cat\n');

    await vi.waitFor(() => expect(q('.cm-editor .cm-spellError')?.textContent).toBe('teh'));
    unmount();
  });
});

describe('a doc moved from another window', () => {
  it('starts with the cursor where it was there, line and column (Rulings 186, 201)', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'one\ntwo\nthree\nfour\n', hash: 'h', mode: 'edit' });
    setStartCursor(doc.id, { line: 3, col: 4 });

    render(DocPane, { doc, panelId: doc.id });

    expect(cursors.get(doc.id)).toEqual({ line: 3, col: 4 });
  });

  it('keeps the cursor inside a line that is shorter than its column', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'one\nab\n', hash: 'h', mode: 'edit' });
    setStartCursor(doc.id, { line: 2, col: 9 });

    render(DocPane, { doc, panelId: doc.id });

    expect(cursors.get(doc.id)).toEqual({ line: 2, col: 3 });
  });

  it('uses the line once; the next editor for the doc starts at the top', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'one\ntwo\nthree\n', hash: 'h', mode: 'edit' });
    setStartCursor(doc.id, { line: 2, col: 1 });
    render(DocPane, { doc, panelId: doc.id }).unmount();

    render(DocPane, { doc, panelId: doc.id });

    expect(cursors.get(doc.id)).toEqual({ line: 1, col: 1 });
  });
});

describe('DocPane modes', () => {
  it('switches mode from the toolbar and marks the pressed button', async () => {
    const { doc, getByRole, q } = pane('split');
    expect(getByRole('button', { name: 'Split' }).getAttribute('aria-pressed')).toBe('true');

    await fireEvent.click(getByRole('button', { name: 'Read' }));

    expect(doc.mode).toBe('read');
    expect(getByRole('button', { name: 'Read' }).getAttribute('aria-pressed')).toBe('true');
    expect(q('.panes')?.classList.contains('mode-read')).toBe(true);
  });

  it('keeps the editor mounted but inert in Read, and hides the formatting buttons', async () => {
    const { doc, q } = pane('split');
    const editor = q('.cm-editor');
    // Svelte sets the inert property; jsdom does not reflect it to the attribute.
    const editorHost = () => q('.editor-host') as HTMLElement;

    doc.mode = 'read';
    flushSync();

    expect(q('.cm-editor')).toBe(editor);
    expect(editorHost().inert).toBe(true);
    expect(q('[aria-label="Formatting"]')).toBeNull();

    doc.mode = 'edit';
    flushSync();
    expect(editorHost().inert).toBe(false);
    expect(q('[aria-label="Formatting"]')).not.toBeNull();
  });

  it('hides the formatting buttons but keeps the Edit/Split/Read switch while Show Toolbar is off (Ruling 5)', () => {
    const { q, getByRole } = pane('edit');
    const modeNames = () =>
      within(getByRole('group', { name: 'View mode' }))
        .getAllByRole('button')
        .map((b) => b.textContent);
    expect(q('[aria-label="Formatting"]')).not.toBeNull();

    settings.showToolbar = false;
    flushSync();
    expect(q('[aria-label="Formatting"]')).toBeNull();
    expect(q('.toolbar button[aria-label="Bold"]')).toBeNull();
    expect(modeNames()).toEqual(['Edit', 'Split', 'Read']);

    settings.showToolbar = true;
    flushSync();
    expect(q('[aria-label="Formatting"]')).not.toBeNull();
    expect(modeNames()).toEqual(['Edit', 'Split', 'Read']);
  });

  it('does not render in Edit, and renders at once when the preview is shown', () => {
    const { doc, q } = pane('edit');
    expect(q('.preview')).toBeNull();

    doc.mode = 'split';
    flushSync();

    expect(q('.preview h1')?.textContent).toBe('Title');
  });

  it('re-renders an edit only after the debounce', () => {
    vi.useFakeTimers();
    const { doc, q } = pane('split');

    doc.text = '# Changed\n';
    flushSync();
    vi.advanceTimersByTime(149);
    expect(q('.preview h1')?.textContent).toBe('Title');

    vi.advanceTimersByTime(1);
    flushSync();
    expect(q('.preview h1')?.textContent).toBe('Changed');
  });

  it('times the preview debounce without encoding the document on each edit', () => {
    vi.useFakeTimers();
    const { doc, q } = pane('split');
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    onTestFinished(() => encode.mockRestore());

    doc.text = '# Changed\n';
    flushSync();
    vi.advanceTimersByTime(150);
    flushSync();

    expect(q('.preview h1')?.textContent).toBe('Changed');
    // jsdom's URL parser encodes too, so only the document's own text counts.
    expect(encode).not.toHaveBeenCalledWith(doc.text);
  });

  it('re-renders each of several debounced edits', () => {
    vi.useFakeTimers();
    const { doc, q } = pane('split', '# One\n');

    for (const [from, to, title] of [[2, 5, 'Two'], [2, 5, 'Six'], [2, 5, 'Ten']] as const) {
      dispatchToDoc(doc.id, { changes: { from, to, insert: title } });
      flushSync();
      vi.advanceTimersByTime(150);
      flushSync();
      expect(q('.preview h1')?.textContent).toBe(title);
    }
  });

  it('copies the text for the preview only when the debounce ends, not on each key (spec: Large files)', () => {
    vi.useFakeTimers();
    const { doc, q } = pane('split');
    const built = vi.spyOn(Text.prototype, 'toString');
    onTestFinished(() => built.mockRestore());

    dispatchToDoc(doc.id, { changes: { from: 2, to: 7, insert: 'Changed' } });
    dispatchToDoc(doc.id, { changes: { from: 9, insert: '!' } });
    flushSync();
    expect(built).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);
    flushSync();
    expect(q('.preview h1')?.textContent).toBe('Changed!');
    expect(built).toHaveBeenCalledTimes(1);
  });
});

describe('DocPane large-file notice', () => {
  it('shows the notice until Split or Read is chosen, and not again after', () => {
    const doc = createDoc({ path: '/big.md', raw: 'x', hash: 'h', mode: 'edit' });
    largeFileNotices.add(doc.id);
    const { container, queryByText } = render(DocPane, { doc, panelId: doc.id });

    expect(container.querySelector('.doc-column > .notice')?.textContent).toBe(NOTICE);

    doc.mode = 'split';
    flushSync();
    expect(queryByText(NOTICE)).toBeNull();

    doc.mode = 'edit';
    flushSync();
    expect(queryByText(NOTICE)).toBeNull();
  });

  it('shows no notice for an ordinary doc', () => {
    const { queryByText } = pane('edit');
    expect(queryByText(NOTICE)).toBeNull();
  });

  it('is read through the announcer, naming the doc, when its pane shows, with no live role of its own (spec item 5, Ruling 65)', async () => {
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    const doc = createDoc({ path: '/big.md', raw: 'x', hash: 'h', mode: 'edit' });
    largeFileNotices.add(doc.id);
    const { getByText } = render(DocPane, { doc, panelId: doc.id });
    observers.resize(500);

    await vi.waitFor(() => expect(get(announced).polite).toBe(SPOKEN_NOTICE));
    expect(getByText(NOTICE).closest('[role], [aria-live]')).toBeNull();
  });

  // Dockview keeps a background tab's pane mounted but out of the page (Ruling 65).
  // Dockview 8.10.0 detaches a background tab's pane, so its observer never reports at all.
  it('says nothing from a pane whose size was never reported (Ruling 65)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    const doc = createDoc({ path: '/big.md', raw: 'x', hash: 'h', mode: 'edit' });
    largeFileNotices.add(doc.id);
    const { getByText } = render(DocPane, { doc, panelId: doc.id });
    flushSync();
    vi.advanceTimersByTime(0);

    expect(getByText(NOTICE)).toBeTruthy();
    expect(get(announced).polite).toBe('');
  });

  it('says nothing from a hidden pane, and is read once the pane shows', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    const doc = createDoc({ path: '/big.md', raw: 'x', hash: 'h', mode: 'edit' });
    largeFileNotices.add(doc.id);
    render(DocPane, { doc, panelId: doc.id });

    observers.resize(0);
    flushSync();
    vi.advanceTimersByTime(0);
    expect(get(announced).polite).toBe('');

    observers.resize(500);
    flushSync();
    vi.advanceTimersByTime(0);
    expect(get(announced).polite).toBe(SPOKEN_NOTICE);
  });
});

describe('DocPane remote images banner (Ruling 65)', () => {
  it('says nothing from a hidden pane, and is read once the pane shows', async () => {
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    const doc = createDoc({ path: '/notes/pics.md', raw: '![A chart](https://example.com/c.png)\n', hash: 'h', mode: 'read' });
    const { container } = render(DocPane, { doc, panelId: doc.id });
    observers.resize(0);
    flushSync();
    expect(container.querySelector('.remote-images')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(get(announced).polite).toBe('');

    observers.resize(500);
    flushSync();

    await vi.waitFor(() =>
      expect(get(announced).polite).toBe('This document has remote images. They were blocked to protect your privacy.'),
    );
  });
});

describe('DocPane conflict banner', () => {
  const SPOKEN = 'a.md changed on disk while you have unsaved edits.';
  let observers: ReturnType<typeof fakeResizeObservers>;
  beforeEach(() => (observers = fakeResizeObservers()));
  afterEach(() => observers.restore());

  function conflicted(height = 500) {
    const view = pane('edit', 'old\n');
    observers.resize(height);
    const editor = EditorView.findFromDOM(view.container.querySelector('.cm-editor') as HTMLElement)!;
    editor.dispatch({ changes: { from: 3, insert: ' mine' } });
    view.doc.external = 'conflict';
    view.doc.diskText = 'theirs\n';
    flushSync();
    return { ...view, editor };
  }

  it('shows the banner for a conflict only, and Load disk version puts the disk text in the editor', async () => {
    const { doc, editor, getByRole, container } = conflicted();
    expect(container.querySelector('.banner')?.textContent).toContain('a.md changed on disk');
    await vi.waitFor(() => expect(get(announced).assertive).toBe(SPOKEN));

    await fireEvent.click(getByRole('button', { name: 'Load disk version' }));

    await vi.waitFor(() => expect(editor.state.doc.toString()).toBe('theirs\n'));
    expect(doc.text).toBe('theirs\n');
    expect(container.querySelector('.banner')).toBeNull();
  });

  it('Keep my edits hides the banner, takes its text back from the announcer and leaves the editor alone', async () => {
    const { doc, editor, getByRole, container } = conflicted();
    await vi.waitFor(() => expect(get(announced).assertive).toBe(SPOKEN));

    await fireEvent.click(getByRole('button', { name: 'Keep my edits' }));

    expect(editor.state.doc.toString()).toBe('old mine\n');
    expect(doc.external).toBe('none');
    expect(container.querySelector('.banner')).toBeNull();
    expect(get(announced).assertive).toBe('');
  });

  it('says nothing from a hidden pane, and is read once the pane shows (Ruling 65)', async () => {
    conflicted(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
    expect(get(announced).assertive).toBe('');

    observers.resize(500);
    flushSync();

    await vi.waitFor(() => expect(get(announced).assertive).toBe(SPOKEN));
  });
});

describe('DocPane scroll sync', () => {
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => restoreLayout());

  const src = '# A\n\nb\n\nc\n\nd\n';

  function userScroll(el: Element, top?: number) {
    if (top !== undefined) el.scrollTop = top;
    el.dispatchEvent(new Event('scroll'));
  }

  it('does not send the editor scroll that following the preview caused back to it', () => {
    const { q } = pane('split', src);
    const preview = q('.preview')!;
    const editorScroller = q('.cm-scroller')!;

    userScroll(preview, 200);
    userScroll(editorScroller); // the echo of the editor following line 5
    expect(preview.scrollTop).toBe(200);

    // The next editor scroll is the user's own, so the preview follows it.
    userScroll(editorScroller, 0);
    expect(preview.scrollTop).toBe(0);
  });

  it('brings the preview back to its line after a move to another group', () => {
    const { q } = pane('read', src);
    const preview = q('.preview')!;
    userScroll(preview, 200);
    preview.scrollTop = 0; // what leaving the page does

    q('[data-doc-pane]')!.dispatchEvent(new Event(PANE_MOVED));

    expect(preview.scrollTop).toBe(200);
  });

  it('leaves the scroll alone when moved while out of the page, as a hidden tab is', () => {
    const { q, container } = pane('read', src);
    const preview = q('.preview')!;
    userScroll(preview, 200);
    preview.scrollTop = 0;
    const root = q('[data-doc-pane]')!;
    root.remove();

    root.dispatchEvent(new Event(PANE_MOVED));

    expect(preview.scrollTop).toBe(0);
    container.append(root);
  });

  it('brings the editor to the line being read when leaving Read', () => {
    const { doc, q } = pane('read', src);
    userScroll(q('.preview')!, 200);
    const view = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    const measure = vi.spyOn(view, 'requestMeasure');
    const dispatch = vi.spyOn(view, 'dispatch');

    doc.mode = 'split';
    flushSync();

    expect(measure).toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ effects: expect.anything() }));
  });

  it('applies a pending go-to after its own scroll when leaving Read, so the jump stands (Ruling 23)', async () => {
    const { doc, q } = pane('read', src);
    userScroll(q('.preview')!, 200); // reading line 5
    const view = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    const dispatch = vi.spyOn(view, 'dispatch');
    const at = view.state.doc.line(7).from;
    setPendingGoTo(doc.id, at);

    doc.mode = 'split';
    flushSync();
    await tick();

    // scrollIntoView's target is not public; its range says where the editor is sent.
    const targets = dispatch.mock.calls.flatMap(([spec]) =>
      [(spec as { effects?: unknown }).effects]
        .flat()
        .map((effect) => (effect as { value?: { range?: { head: number } } } | undefined)?.value?.range?.head)
        .filter((head) => head !== undefined),
    );
    expect(targets).toEqual([view.state.doc.line(5).from, at]);
    expect(view.state.selection.main.head).toBe(at);
    expect(q('.preview')!.scrollTop).toBe(300); // line 7
    expect(document.activeElement).toBe(view.contentDOM);

    // Taken once: the next switch from Read goes to the line being read.
    doc.mode = 'read';
    flushSync();
    dispatch.mockClear();
    doc.mode = 'split';
    flushSync();
    expect(view.state.selection.main.head).toBe(at);
    expect(dispatch.mock.calls).toHaveLength(1);
  });

  it('keeps a pending go-to inside a text that has since got shorter', () => {
    const { doc, q } = pane('read', src);
    const view = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    setPendingGoTo(doc.id, view.state.doc.length + 50);

    doc.mode = 'edit';
    flushSync();

    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it('drops a pending go-to whose switch out of Read did not come within 1000 ms (Ruling 28)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { doc, q } = pane('read', src);
    const view = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    // As the app sets it from Read; the switch it asked for never happened.
    setPendingGoTo(doc.id, view.state.doc.line(7).from);
    vi.setSystemTime(Date.now() + 1001);

    doc.mode = 'edit';
    flushSync();

    expect(view.state.selection.main.head).toBe(0);
    expect(takePendingGoTo(doc.id)).toBeUndefined();
  });

  it('still applies a pending go-to whose switch comes at 1000 ms', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { doc, q } = pane('read', src);
    const view = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    setPendingGoTo(doc.id, view.state.doc.line(7).from);
    vi.setSystemTime(Date.now() + 1000);

    doc.mode = 'split';
    flushSync();

    expect(view.state.selection.main.head).toBe(view.state.doc.line(7).from);
  });

  it('publishes the first visible line as a whole number, for the session (Ruling 208)', () => {
    const { doc, q } = pane('read', src);
    userScroll(q('.preview')!, 225); // line 5.5
    flushSync();
    expect(topLineOf(doc.id)).toBe(5);
  });

  it('opens a restored doc with its saved line at the top of the preview', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: src, hash: 'h', mode: 'read' });
    setStartTopLine(doc.id, 5);

    const { container } = render(DocPane, { doc, panelId: doc.id });

    expect(container.querySelector('.preview')!.scrollTop).toBe(200);
    expect(topLineOf(doc.id)).toBe(5);
  });

  it('scrolls a restored editor so its saved line is at the top once the pane shows', () => {
    const observers = fakeResizeObservers();
    try {
      const scroll = vi.spyOn(EditorView, 'scrollIntoView');
      const doc = createDoc({ path: '/notes/a.md', raw: src, hash: 'h', mode: 'edit' });
      setStartTopLine(doc.id, 5);
      render(DocPane, { doc, panelId: doc.id });
      expect(scroll).not.toHaveBeenCalled();

      observers.resize(300);

      // Line 5 starts at offset 8; y 'start', not centred (Ruling 208).
      expect(scroll).toHaveBeenCalledWith(8, { y: 'start', yMargin: 0 });
      scroll.mockClear();
      observers.resize(0);
      observers.resize(300);
      expect(scroll).toHaveBeenCalledTimes(1);
      scroll.mockRestore();
    } finally {
      observers.restore();
    }
  });

  describe('a restored line while the pane settles (M5.4)', () => {
    const eighty = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}`).join('\n');
    let observers: ReturnType<typeof fakeResizeObservers>;
    beforeEach(() => (observers = fakeResizeObservers()));
    afterEach(() => {
      vi.restoreAllMocks();
      observers.restore();
    });

    // Scrolled to the end, the view saved line 65 at its top (GUI batch 3, item 15).
    function restored(mode: ViewMode) {
      const doc = createDoc({ path: '/notes/lint.md', raw: eighty, hash: 'h', mode });
      setStartTopLine(doc.id, 65);
      const { container } = render(DocPane, { doc, panelId: doc.id });
      const view = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!;
      const scroll = vi.spyOn(EditorView, 'scrollIntoView');
      const toLine = (line: number) => [view.state.doc.line(line).from, { y: 'start', yMargin: 0 }];
      return { doc, view, scroll, toLine, q: (s: string) => container.querySelector(s)! };
    }

    // What the browser does to the editor: no input, just a scroll event with `line` at the top.
    // jsdom has no layout, so the line under the top edge is faked.
    function editorShows(view: EditorView, line: number) {
      const from = view.state.doc.line(line).from;
      vi.spyOn(view, 'lineBlockAtHeight').mockReturnValue({ from, top: 0, height: 0 } as BlockInfo);
      view.scrollDOM.dispatchEvent(new Event('scroll'));
    }

    it('puts the line back when the pane changes size, as a scroll clamped in a taller pane loses it', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { doc, view, scroll, toLine } = restored('edit');
      observers.resize(500); // shown before the pane has its final size
      expect(scroll).toHaveBeenLastCalledWith(...toLine(65));
      editorShows(view, 57); // the end of the doc is reached with line 57 at the top
      scroll.mockClear();

      observers.resize(300); // shrinking keeps scrollTop, so no scroll event follows
      expect(scroll).toHaveBeenLastCalledWith(...toLine(65));

      // Past the scroll lock's 300 ms, so this scroll is not taken as the echo of that one.
      vi.setSystemTime(Date.now() + 301);
      scroll.mockClear();
      editorShows(view, 57);
      flushSync();
      expect(topLineOf(doc.id)).toBe(65);
      expect(scroll).toHaveBeenLastCalledWith(...toLine(65));
    });

    it('puts the line back when the editor moves with no input, as when lines rewrap', () => {
      const { doc, view, scroll, toLine } = restored('edit');
      observers.resize(300);
      editorShows(view, 65); // the restore's own scroll
      scroll.mockClear();

      editorShows(view, 57);

      flushSync();
      expect(topLineOf(doc.id)).toBe(65);
      expect(scroll).toHaveBeenCalledWith(...toLine(65));
    });

    it("keeps the preview's line too, so a clamped preview never moves the editor in Split", () => {
      const restoreLayout = fakePreviewLayout();
      try {
        const { doc, scroll, q } = restored('split');
        observers.resize(300);
        const preview = q('.preview');
        const at65 = preview.scrollTop;
        scroll.mockClear();

        preview.scrollTop = 1000; // clamped at the preview's end
        preview.dispatchEvent(new Event('scroll'));

        flushSync();
        expect(topLineOf(doc.id)).toBe(65);
        expect(scroll).not.toHaveBeenCalled();
        expect(preview.scrollTop).toBe(at65);
      } finally {
        restoreLayout();
      }
    });

    it.each(['wheel', 'pointerdown', 'keydown', 'touchstart'])('lets the user scroll away after a %s, for good', (type) => {
      const { doc, view, scroll } = restored('edit');
      observers.resize(300);
      editorShows(view, 65);
      scroll.mockClear();

      view.scrollDOM.dispatchEvent(new Event(type, { bubbles: true }));
      editorShows(view, 40);
      observers.resize(250);
      editorShows(view, 45);
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\nmore' } });
      observers.resize(300);
      editorShows(view, 50);

      flushSync();
      expect(scroll).not.toHaveBeenCalled();
      expect(topLineOf(doc.id)).toBe(50);
    });

    // MD041 sits at 0, where a restored view's cursor already is (critic M5.4, item 1).
    it("ends the hold on a go-to to the cursor's own place, which stays at the top", () => {
      const { doc, view, scroll, toLine } = restored('edit');
      observers.resize(300);
      editorShows(view, 65);
      expect(view.state.selection.main.head).toBe(0);
      scroll.mockClear();

      goTo(view, 0);
      editorShows(view, 1);

      flushSync();
      expect(scroll).not.toHaveBeenCalledWith(...toLine(65));
      expect(topLineOf(doc.id)).toBe(1);
    });

    it('ends the hold for good on a selection or scroll request, but not on its own scroll', () => {
      const { doc, view, scroll } = restored('edit');
      observers.resize(300);
      editorShows(view, 65);
      // An edit from the doc's other view sets no selection here: the hold stays.
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\nmore' } });
      editorShows(view, 57);
      flushSync();
      expect(topLineOf(doc.id)).toBe(65);

      view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(30).from) }); // as find does
      scroll.mockClear();
      editorShows(view, 30);
      // Later transactions with neither, and layout scrolls, do not bring the hold back.
      view.dispatch({ changes: { from: 0, insert: 'x' } });
      editorShows(view, 31);
      observers.resize(250);
      editorShows(view, 32);

      flushSync();
      expect(scroll).not.toHaveBeenCalled();
      expect(topLineOf(doc.id)).toBe(32);
    });

    it('ends the hold on a transaction that asks to scroll its selection into view', () => {
      const { doc, view } = restored('edit');
      observers.resize(300);
      editorShows(view, 65);
      view.dispatch({ scrollIntoView: true });
      editorShows(view, 1);
      flushSync();
      expect(topLineOf(doc.id)).toBe(1);
    });

    it('lets typing move the view: it sets the selection', () => {
      const { doc, view } = restored('edit');
      observers.resize(300);
      editorShows(view, 65);
      view.dispatch({ changes: { from: 0, insert: 'a' }, selection: { anchor: 1 }, userEvent: 'input.type' });
      editorShows(view, 20);
      flushSync();
      expect(topLineOf(doc.id)).toBe(20);
    });
  });

  // scrollIntoView lines up line 1's text, below the 18 px content padding (GUI batch 5).
  describe('putting line 1 back', () => {
    let observers: ReturnType<typeof fakeResizeObservers>;
    beforeEach(() => (observers = fakeResizeObservers()));
    afterEach(() => {
      vi.restoreAllMocks();
      observers.restore();
    });

    function editorPane(startLine?: number) {
      const doc = createDoc({ path: '/notes/a.md', raw: src, hash: 'h', mode: 'edit' });
      if (startLine !== undefined) setStartTopLine(doc.id, startLine);
      const { container } = render(DocPane, { doc, panelId: doc.id });
      const view = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!;
      return { view, root: container.querySelector('[data-doc-pane]')!, scroll: vi.spyOn(EditorView, 'scrollIntoView') };
    }

    it('restores a view saved at line 1 to the very top, and keeps it there', () => {
      const { view, scroll } = editorPane(1);
      observers.resize(300);
      expect(scroll).not.toHaveBeenCalled();
      expect(view.scrollDOM.scrollTop).toBe(0);

      view.scrollDOM.scrollTop = 22; // the layout moved it
      view.scrollDOM.dispatchEvent(new Event('scroll'));

      expect(scroll).not.toHaveBeenCalled();
      expect(view.scrollDOM.scrollTop).toBe(0);
    });

    it('brings a view at line 1 back to the very top after a move, as when a view splits off', () => {
      const { view, root, scroll } = editorPane();
      view.scrollDOM.scrollTop = 22;

      root.dispatchEvent(new Event(PANE_MOVED));

      expect(scroll).not.toHaveBeenCalled();
      expect(view.scrollDOM.scrollTop).toBe(0);
    });
  });
});

// The column's own tests, with a pane beside it, are in WindowSidebar.test.ts.
describe('DocPane outline source', () => {
  const src = '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n';
  const headingsOf = (id: string) => outlineSources.get(id)?.headings.map((h) => h.text);

  it('gives the window outline its headings while mounted, and takes them back after', () => {
    const { doc, unmount } = pane('split', src);
    expect(headingsOf(doc.id)).toEqual(['A', 'C', 'E']);

    unmount();
    expect(outlineSources.has(doc.id)).toBe(false);
  });

  it('extracts no Edit-mode headings while the column is collapsed, then extracts at once on expand', () => {
    vi.useFakeTimers();
    sidebar.folded = true;
    const { doc } = pane('edit', src);

    vi.advanceTimersByTime(1000);
    flushSync();
    expect(headingsOf(doc.id)).toEqual([]);

    sidebar.folded = false;
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['A', 'C', 'E']);
  });

  it('extracts no Edit-mode headings while the outline is hidden, then extracts at once when shown', () => {
    vi.useFakeTimers();
    sidebar.visible = false;
    const { doc } = pane('edit', src);

    vi.advanceTimersByTime(1000);
    flushSync();
    expect(headingsOf(doc.id)).toEqual([]);

    sidebar.visible = true;
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['A', 'C', 'E']);
  });

  it('extracts no Edit-mode headings in Files, then extracts at once in Outline (sidebar spec item 4)', () => {
    vi.useFakeTimers();
    sidebar.mode = 'files';
    const { doc } = pane('edit', src);

    vi.advanceTimersByTime(1000);
    flushSync();
    expect(headingsOf(doc.id)).toEqual([]);

    sidebar.mode = 'outline';
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['A', 'C', 'E']);
  });

  it.each<[string, () => void, () => void]>([
    ['the mode is Files', () => void (sidebar.mode = 'files'), () => void (sidebar.mode = 'outline')],
    ['folded', () => void (sidebar.folded = true), () => void (sidebar.folded = false)],
    ['hidden', () => void (sidebar.visible = false), () => void (sidebar.visible = true)],
  ])('stops extracting Edit-mode headings after edits when %s, and runs again in Outline', (_name, leave, back) => {
    vi.useFakeTimers();
    const { doc } = pane('edit', src);
    vi.advanceTimersByTime(150);
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['A', 'C', 'E']);

    leave();
    flushSync();
    doc.text = '# Z\n';
    flushSync();
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['A', 'C', 'E']);

    back();
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['Z']);
  });

  it('still waits for the debounce when a tab opens with the column shown (Ruling 119)', () => {
    vi.useFakeTimers();
    const { doc } = pane('edit', src);
    flushSync();
    expect(headingsOf(doc.id)).toEqual([]);

    vi.advanceTimersByTime(150);
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['A', 'C', 'E']);
  });

  it('times the Edit-mode heading debounce without encoding the document on each edit', () => {
    vi.useFakeTimers();
    const { doc } = pane('edit', src);
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    onTestFinished(() => encode.mockRestore());

    doc.text = '# Only\n';
    flushSync();
    vi.advanceTimersByTime(150);
    flushSync();

    expect(headingsOf(doc.id)).toEqual(['Only']);
    expect(encode).not.toHaveBeenCalledWith(doc.text);
  });

  it('copies the text for Edit-mode headings only when the debounce ends, not on each key (spec: Large files)', () => {
    vi.useFakeTimers();
    const { doc } = pane('edit', src);
    vi.advanceTimersByTime(150);
    flushSync();
    const built = vi.spyOn(Text.prototype, 'toString');
    onTestFinished(() => built.mockRestore());

    dispatchToDoc(doc.id, { changes: { from: 2, to: 3, insert: 'Z' } });
    dispatchToDoc(doc.id, { changes: { from: 3, insert: '!' } });
    flushSync();
    expect(built).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['Z!', 'C', 'E']);
    expect(built).toHaveBeenCalledTimes(1);
  });

  it('takes the preview headings at once on a switch to Edit', () => {
    vi.useFakeTimers();
    const { doc } = pane('split', src);
    dispatchToDoc(doc.id, { changes: { from: 2, to: 3, insert: 'Z' } });
    flushSync();
    vi.advanceTimersByTime(150);
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['Z', 'C', 'E']);

    doc.mode = 'edit';
    flushSync();
    expect(headingsOf(doc.id)).toEqual(['Z', 'C', 'E']);
  });
});

describe('DocPane cursor', () => {
  it('reports the cursor line and column for the status bar (Ruling 109)', () => {
    const { doc, q } = pane('edit', 'ab\ncdef\n');
    expect(cursors.get(doc.id)).toEqual({ line: 1, col: 1 });

    const view = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    view.dispatch({ selection: { anchor: 6 } });
    expect(cursors.get(doc.id)).toEqual({ line: 2, col: 4 });

    view.dispatch({ changes: { from: 0, insert: 'x\n' } });
    expect(cursors.get(doc.id)).toEqual({ line: 3, col: 4 });
  });

  it('forgets the cursor when the pane goes', () => {
    const { doc, unmount } = pane('edit', 'a');
    unmount();
    expect(cursors.has(doc.id)).toBe(false);
  });
});

// No app path makes a second view before M4.3, so these mount two panes of one doc directly.
describe('two panes of one doc (M4.1)', () => {
  const src = '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n';
  const editorOf = (container: HTMLElement) =>
    EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!;

  function twoPanes(mode: ViewMode, raw = src) {
    const doc = createDoc({ path: '/notes/a.md', raw, hash: 'h', mode });
    // The second view mounts first, so a lookup by doc id alone would find the first.
    const second = render(DocPane, { doc, panelId: viewPanelId(doc.id, 2) });
    const first = render(DocPane, { doc, panelId: viewPanelId(doc.id, 1) });
    return { doc, first, second };
  }

  it("runs a formatting button on its own pane's selection; the one document shows it in both (M4.2)", async () => {
    const { doc, first, second } = twoPanes('edit', 'one two\n');
    const one = editorOf(first.container);
    const two = editorOf(second.container);
    one.dispatch({ selection: { anchor: 0, head: 3 } });
    two.dispatch({ selection: { anchor: 4, head: 7 } });
    one.focus();

    await fireEvent.click(second.container.querySelector('.toolbar button[aria-label="Bold"]')!);

    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(Array(3).fill('one **two**\n'));
    expect([one.state.selection.main.from, one.state.selection.main.to]).toEqual([0, 3]);
  });

  it("keeps the other pane's cursor tracking and lint after an edit in one pane (Ruling 31 f)", () => {
    const marker = StateField.define<number>({ create: () => 0, update: (n, tr) => n + (tr.docChanged ? 1 : 0) });
    vi.mocked(lintExtension).mockImplementation(() => marker);
    try {
      const { doc, first, second } = twoPanes('edit', 'one\ntwo\n');
      const one = editorOf(first.container);
      const two = editorOf(second.container);

      one.dispatch({ changes: { from: 0, insert: 'zero\n' }, userEvent: 'input.type' });
      two.dispatch({ selection: { anchor: two.state.doc.line(3).from + 1 } });

      expect(cursorOf(viewPanelId(doc.id, 2))).toEqual({ line: 3, col: 2 });
      expect([one.state.field(marker, false), two.state.field(marker, false)]).toEqual([1, 1]);
    } finally {
      vi.mocked(lintExtension).mockImplementation(() => []);
    }
  });

  it("keeps the other pane's outline, cursor and top line when one pane goes", () => {
    const { doc, first, second } = twoPanes('split');
    const panel2 = viewPanelId(doc.id, 2);
    editorOf(second.container).dispatch({ selection: { anchor: src.indexOf('d') } });
    expect(cursorOf(panel2)).toEqual({ line: 7, col: 1 });
    expect(cursorOf(doc.id)).toEqual({ line: 1, col: 1 });

    second.unmount();
    expect(outlineSources.get(doc.id)?.headings.map((h) => h.text)).toEqual(['A', 'C', 'E']);
    expect(cursorOf(doc.id)).toEqual({ line: 1, col: 1 });
    expect(outlineSources.has(panel2)).toBe(false);
    expect(cursorOf(panel2)).toBeUndefined();

    const third = render(DocPane, { doc, panelId: panel2 });
    first.unmount();
    expect(outlineSources.get(panel2)?.headings.map((h) => h.text)).toEqual(['A', 'C', 'E']);
    expect(cursorOf(panel2)).toEqual({ line: 1, col: 1 });
    third.unmount();
  });

  it('starts each pane at its own restored top line', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: src, hash: 'h', mode: 'split' });
    const panel2 = viewPanelId(doc.id, 2);
    setStartTopLine(panel2, 5);

    render(DocPane, { doc, panelId: doc.id });
    render(DocPane, { doc, panelId: panel2 });

    expect(outlineSources.get(doc.id)?.activeLine).toBe(1);
    expect(outlineSources.get(panel2)?.activeLine).toBe(5);
    expect(topLineOf(doc.id)).toBe(1);
    expect(topLineOf(panel2)).toBe(5);
  });

  it('applies a pending go-to only in the pane it was set for', () => {
    const { doc, first, second } = twoPanes('read');
    const one = editorOf(first.container);
    const two = editorOf(second.container);
    const at = two.state.doc.line(7).from;
    setPendingGoTo(viewPanelId(doc.id, 2), at);

    doc.mode = 'split';
    flushSync();

    expect(two.state.selection.main.head).toBe(at);
    expect(one.state.selection.main.head).toBe(0);
  });
});

describe('find in Read (v0.2.1 M1.3)', () => {
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => {
    restoreLayout();
    setActiveDocSource(null);
  });

  // Edit commands first ask which window is focused.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  function typeInto(input: HTMLInputElement, text: string) {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  }

  it("opens the pane's find bar from its panel's find, with the field focused, and closes it when the pane leaves Read", () => {
    const { doc, q } = pane('read', 'Some **bold** text.\n');
    setActiveDocSource({ activePanelId: () => doc.id });

    activeFind()!();
    flushSync();
    const input = q('.find-bar input') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    typeInto(input, 'bold text');
    expect(q('.find-bar .count')?.textContent?.trim()).toBe('1 of 1');

    doc.mode = 'edit';
    flushSync();
    expect(q('.find-bar')).toBeNull();
    expect(q('mark')).toBeNull();
  });

  it("opens the find bar on Ctrl+F in Read off macOS; in Split Ctrl+F opens CodeMirror's find and editor keys never reach a find bar", async () => {
    const stop = listenMenuKeys(menuShortcuts(handlers(), 'windows'), 'windows');
    try {
      const { doc, q } = pane('read', 'Some text.\n');
      setActiveDocSource({ activePanelId: () => doc.id });
      const ctrlF = (target: Element) =>
        target.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }),
        );

      (q('.preview') as HTMLElement).focus();
      ctrlF(q('.preview')!);
      await settle();
      flushSync();
      expect(document.activeElement).toBe(q('.find-bar input'));
      expect(q('.cm-search')).toBeNull();

      doc.mode = 'split';
      flushSync();
      expect(q('.find-bar')).toBeNull();
      const content = q('.cm-content') as HTMLElement;
      content.focus();
      ctrlF(content);
      await settle();
      flushSync();
      expect(q('.cm-search')).not.toBeNull();
      expect(q('.find-bar')).toBeNull();
    } finally {
      stop();
    }
  });

  it("opens CodeMirror's find, not a find bar, from Edit > Find in Split and Edit, as macOS runs it", async () => {
    // Past the pairing window, so a key press in an earlier test does not swallow this run.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 100 * PAIR_MS);
    for (const mode of ['split', 'edit'] as const) {
      const { doc, q, unmount } = pane(mode, 'Some text.\n');
      setActiveDocSource({ activePanelId: () => doc.id });

      byId(menuEntries(handlers(), [], 'macos'), 'find').action!();
      await settle();
      flushSync();

      expect(q('.cm-search')).not.toBeNull();
      expect(q('.find-bar')).toBeNull();
      unmount();
    }
  });

  it("never lets keys typed in an editor reach an open find bar in another pane", () => {
    const reader = pane('read', 'one one one\n');
    const writer = pane('split', 'text\n');
    setActiveDocSource({ activePanelId: () => reader.doc.id });
    activeFind()!();
    flushSync();
    const input = reader.q('.find-bar input') as HTMLInputElement;
    typeInto(input, 'one');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    flushSync();
    const count = () => reader.q('.find-bar .count')?.textContent?.trim();
    expect(count()).toBe('2 of 3');

    const content = writer.q('.cm-content') as HTMLElement;
    content.focus();
    for (const init of [{ key: 'Enter' }, { key: 'Enter', shiftKey: true }, { key: 'Escape' }, { key: 'x' }]) {
      content.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
      flushSync();
    }

    expect(reader.q('.find-bar')).not.toBeNull();
    expect([input.value, count()]).toEqual(['one', '2 of 3']);
    expect(reader.q('mark.current')?.textContent).toBe('one');
  });

  it('opens a find bar asked for before the preview first renders, once it renders', async () => {
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('not yet');
    });
    const { doc, q } = pane('read', 'Some text.\n');
    setActiveDocSource({ activePanelId: () => doc.id });
    expect(q('.preview')).toBeNull();

    activeFind()!();
    flushSync();
    doc.text = 'Some text here.\n';
    await vi.waitFor(() => expect(q('.find-bar input')).not.toBeNull());

    const input = q('.find-bar input') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    typeInto(input, 'text');
    expect(q('.find-bar .count')?.textContent?.trim()).toBe('1 of 1');
  });

  it('drops a find asked for before the first render if the pane leaves Read first', async () => {
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('not yet');
    });
    const { doc, q } = pane('read', 'Some text.\n');
    setActiveDocSource({ activePanelId: () => doc.id });

    activeFind()!();
    doc.mode = 'split';
    flushSync();
    doc.text = 'Some text here.\n';
    await vi.waitFor(() => expect(q('.preview')).not.toBeNull());
    doc.mode = 'read';
    flushSync();

    expect(q('.find-bar')).toBeNull();
  });

  it('gives each Read view of one doc its own find bar and state', () => {
    const doc = createDoc({ path: '/notes/a.md', raw: 'apple pear apple\n', hash: 'h', mode: 'read' });
    const second = viewPanelId(doc.id, 2);
    const one = render(DocPane, { doc, panelId: doc.id });
    const two = render(DocPane, { doc, panelId: second });
    let active = second;
    setActiveDocSource({ activePanelId: () => active });

    activeFind()!();
    flushSync();
    expect(one.container.querySelector('.find-bar')).toBeNull();
    typeInto(two.container.querySelector('.find-bar input')!, 'apple');

    active = doc.id;
    activeFind()!();
    flushSync();
    typeInto(one.container.querySelector('.find-bar input')!, 'pear');

    const count = (view: typeof one) => view.container.querySelector('.find-bar .count')?.textContent?.trim();
    expect([count(one), count(two)]).toEqual(['1 of 1', '1 of 2']);

    (one.container.querySelector('button[aria-label="Close find bar"]') as HTMLButtonElement).click();
    flushSync();
    expect(one.container.querySelector('.find-bar')).toBeNull();
    expect(count(two)).toBe('1 of 2');
    expect(two.container.querySelectorAll('mark')).toHaveLength(2);
  });
});

describe('task boxes in Read and Split (v0.2.2 M1.3)', () => {
  it.each(['read', 'split'] as const)('toggles the task in the doc and the editor from %s, and never saves', async (mode) => {
    const { doc, q } = pane(mode, '- [ ] a\n- [ ] b\n');
    const editor = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    const clicked = q('.content li:nth-child(2) input') as HTMLInputElement;

    await fireEvent.click(clicked);

    expect([doc.text, editor.state.doc.toString()]).toEqual(['- [ ] a\n- [x] b\n', '- [ ] a\n- [x] b\n']);
    expect(hasUnsavedEdits(doc)).toBe(true);
    // The preview renders the new text too, so its new box shows the change.
    await vi.waitFor(() => expect(q('.content li:nth-child(2) input')).not.toBe(clicked));
    expect((q('.content li:nth-child(2) input') as HTMLInputElement).checked).toBe(true);
    expect(writeTextFile).not.toHaveBeenCalled();
  });

  it('refuses a click on a box whose line Alt+Down moved before the preview caught up', async () => {
    const { doc, q } = pane('split', '- [ ] buy milk\n- [ ] pay rent\n');
    const editor = EditorView.findFromDOM(q('.cm-editor') as HTMLElement)!;
    editor.dispatch({ selection: { anchor: 0 } });
    runScopeHandlers(editor, new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true }), 'editor');
    expect(doc.text).toBe('- [ ] pay rent\n- [ ] buy milk\n');
    // Still the old render: the debounce has not run.
    const box = q('.content li:first-child input') as HTMLInputElement;
    expect(box.parentElement?.textContent?.trim()).toBe('buy milk');

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    box.dispatchEvent(event);

    expect(doc.text).toBe('- [ ] pay rent\n- [ ] buy milk\n');
    expect([event.defaultPrevented, box.checked]).toEqual([true, false]);
  });

  it('undoes and redoes a toggle in Read from the menu and with Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z (Ruling 17)', async () => {
    const stop = listenMenuKeys(menuShortcuts(handlers(), 'windows'), 'windows');
    vi.mocked(writeTextFile).mockClear();
    try {
      const { doc, q } = pane('read', '- [ ] a\n');
      setActiveDocSource({ activePanelId: () => doc.id });
      await fireEvent.click(q('.content input')!);
      expect(doc.text).toBe('- [x] a\n');
      const press = (target: Element, key: string, shiftKey = false) =>
        target.dispatchEvent(
          new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, ctrlKey: true, shiftKey, bubbles: true, cancelable: true }),
        );
      const preview = q('.preview') as HTMLElement;
      preview.focus();
      const texts: string[] = [];
      const step = async (run: () => unknown) => {
        await run();
        await new Promise((resolve) => setTimeout(resolve, 0));
        texts.push(doc.text);
      };

      await step(() => press(preview, 'z'));
      await step(() => press(preview, 'y'));
      await step(() => press(preview, 'z'));
      await step(() => press(preview, 'Z', true));
      await step(() => runHistory('undo'));
      await step(() => runHistory('redo'));

      expect(texts).toEqual(['- [ ] a\n', '- [x] a\n', '- [ ] a\n', '- [x] a\n', '- [ ] a\n', '- [x] a\n']);
      // Ruling 18: history in Read edits the doc but never saves it.
      expect(writeTextFile).not.toHaveBeenCalled();
    } finally {
      stop();
      setActiveDocSource(null);
    }
  });
});

// v0.2.2 M3.2 (Ruling 36): what a print the browser starts copies.
describe('shownPreview', () => {
  function readPane(path: string, raw: string) {
    const doc = createDoc({ path, raw, hash: 'h', mode: 'read' });
    return { doc, view: render(DocPane, { doc, panelId: doc.id }) };
  }

  it("gives each pane its own preview, not the first in the window, and nothing once the pane goes", () => {
    const left = readPane('/notes/left.md', '# Left\n');
    const right = readPane('/notes/right.md', '# Right\n');
    const preview = (container: HTMLElement) => container.querySelector('.preview');

    expect(shownPreview(right.doc.id)).toBe(preview(right.view.container));
    expect(shownPreview(left.doc.id)).toBe(preview(left.view.container));
    expect(preview(right.view.container)).not.toBe(preview(left.view.container));

    right.view.unmount();
    expect(shownPreview(right.doc.id)).toBeNull();
    expect(shownPreview(left.doc.id)).toBe(preview(left.view.container));
  });

  it("gives nothing while a render error shows, not another pane's preview", () => {
    readPane('/notes/fine.md', '# Fine\n');
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    const { doc, view } = readPane('/notes/broken.md', '# Broken\n');

    expect(view.container.querySelector('.render-error')).not.toBeNull();
    expect(shownPreview(doc.id)).toBeNull();
  });

  // In Split focus stays in the editor, so only the announcer reads it (Ruling 68).
  it('reads a render error at once in Split, naming the doc, with no live role of its own (spec item 5)', async () => {
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    const doc = createDoc({ path: '/notes/broken.md', raw: '# Broken\n', hash: 'h', mode: 'split' });
    const view = render(DocPane, { doc, panelId: doc.id });
    observers.resize(500);

    const error = view.container.querySelector('.render-error')!;
    await vi.waitFor(() => expect(get(announced).assertive).toBe('broken.md could not be shown. Error: render failed'));
    expect(error.textContent).toBe('Error: render failed');
    expect(error.getAttribute('role')).toBeNull();
  });

  // Entering Read focuses the error, and focus reads it already (Ruling 68).
  it('does not announce a render error that has focus when it would be read', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    const { view } = readPane('/notes/broken.md', '# Broken\n');
    observers.resize(500);
    flushSync();

    readFocusTarget(view.container)!.focus();
    vi.advanceTimersByTime(0);
    flushSync();

    expect(document.activeElement?.classList.contains('render-error')).toBe(true);
    expect(get(announced).assertive).toBe('');
  });

  it('does not announce a render error that already has focus when its pane shows (Ruling 68)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    const { view } = readPane('/notes/broken.md', '# Broken\n');
    observers.resize(0);
    flushSync();
    readFocusTarget(view.container)!.focus();

    observers.resize(500);
    flushSync();
    vi.advanceTimersByTime(0);

    expect(document.activeElement?.classList.contains('render-error')).toBe(true);
    expect(get(announced).assertive).toBe('');
  });

  it('says nothing of a render error in a hidden pane (Ruling 65)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const observers = fakeResizeObservers();
    onTestFinished(() => void observers.restore());
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    const doc = createDoc({ path: '/notes/broken.md', raw: '# Broken\n', hash: 'h', mode: 'split' });
    const { container } = render(DocPane, { doc, panelId: doc.id });
    observers.resize(0);
    flushSync();
    vi.advanceTimersByTime(0);

    expect(container.querySelector('.render-error')).not.toBeNull();
    expect(get(announced).assertive).toBe('');
  });
});

describe('accessible names (spec item 1)', () => {
  // The pane() helper fixes the path at /notes/a.md.
  const notes = (mode: ViewMode = 'split') =>
    createDoc({ path: '/notes/notes.md', raw: '# Notes\n', hash: 'h', mode });

  it.each([
    ['en', 'notes.md, Markdown source', 'notes.md, preview'],
    ['de', 'notes.md, Markdown-Quelltext', 'notes.md, Vorschau'],
  ])("names the editor and the preview after the file, in '%s'", async (tag, editor, preview) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const doc = notes();
    const { getByRole, findByRole } = render(DocPane, { doc, panelId: doc.id });

    expect(getByRole('textbox', { name: editor })).toBeTruthy();
    expect(await findByRole('region', { name: preview })).toBeTruthy();
  });

  it('numbers the editors of a second and third view', () => {
    const doc = notes('edit');
    const views = [1, 2, 3].map((n) => render(DocPane, { doc, panelId: viewPanelId(doc.id, n) }));
    const named = (n: number) => within(views[n - 1].container).getByRole('textbox').getAttribute('aria-label');

    expect([named(1), named(2), named(3)]).toEqual([
      'notes.md, Markdown source',
      'notes.md, Markdown source, view 2',
      'notes.md, Markdown source, view 3',
    ]);
  });

  it('numbers each view by its place among the open views, so a restored lone ~2 has no number', async () => {
    const doc = notes();
    const { getByRole, findByRole } = render(DocPane, { doc, panelId: viewPanelId(doc.id, 2) });

    expect(getByRole('textbox', { name: 'notes.md, Markdown source' })).toBeTruthy();
    expect(await findByRole('region', { name: 'notes.md, preview' })).toBeTruthy();
  });

  it('renumbers the third view as view 2 when the middle one closes', () => {
    const doc = notes('edit');
    const views = [1, 2, 3].map((n) => render(DocPane, { doc, panelId: viewPanelId(doc.id, n) }));

    views[1].unmount();
    flushSync();

    expect(within(views[2].container).getByRole('textbox').getAttribute('aria-label')).toBe(
      'notes.md, Markdown source, view 2',
    );
  });

  it("counts only this doc's views, not another doc's", () => {
    const other = createDoc({ path: '/notes/other.md', raw: '# Other\n', hash: 'h', mode: 'edit' });
    render(DocPane, { doc: other, panelId: other.id });
    const doc = notes('edit');
    const { getByRole } = render(DocPane, { doc, panelId: viewPanelId(doc.id, 2) });

    expect(getByRole('textbox', { name: 'notes.md, Markdown source' })).toBeTruthy();
  });

  it('orders views by their number, not by when they opened', () => {
    const doc = notes('edit');
    const third = render(DocPane, { doc, panelId: viewPanelId(doc.id, 3) });
    const first = render(DocPane, { doc, panelId: viewPanelId(doc.id, 1) });
    const named = (view: typeof first) => within(view.container).getByRole('textbox').getAttribute('aria-label');

    expect([named(first), named(third)]).toEqual(['notes.md, Markdown source', 'notes.md, Markdown source, view 2']);
  });

  it('numbers the preview of a second view the same way', async () => {
    const doc = notes();
    const views = [1, 2].map((n) => render(DocPane, { doc, panelId: viewPanelId(doc.id, n) }));

    expect(await within(views[0].container).findByRole('region', { name: 'notes.md, preview' })).toBeTruthy();
    expect(await within(views[1].container).findByRole('region', { name: 'notes.md, preview, view 2' })).toBeTruthy();
  });

  it('renames both after Save As, keeping the same editor', async () => {
    const doc = notes();
    const { getByRole, findByRole } = render(DocPane, { doc, panelId: doc.id });
    const editor = getByRole('textbox', { name: 'notes.md, Markdown source' });
    await findByRole('region', { name: 'notes.md, preview' });
    vi.mocked(save).mockResolvedValueOnce('/notes/other.md');

    expect(await saveDocAs(doc.id)).toBe(true);
    flushSync();

    expect(getByRole('textbox', { name: 'other.md, Markdown source' })).toBe(editor);
    expect(await findByRole('region', { name: 'other.md, preview' })).toBeTruthy();
  });

  it('names an untitled doc by its tab title', async () => {
    untitledCounter.n = 0;
    const doc = createDoc({ path: null, raw: '# New\n', hash: '', mode: 'split' });
    const { getByRole, findByRole } = render(DocPane, { doc, panelId: doc.id });

    expect(getByRole('textbox', { name: 'Untitled-1, Markdown source' })).toBeTruthy();
    expect(await findByRole('region', { name: 'Untitled-1, preview' })).toBeTruthy();
  });
});

describe('focus line (spec item 3)', () => {
  const css = readSource('src/lib/layout/DocPane.svelte').split('<style>')[1];

  /** The body of the rule whose selector list is exactly `selectors`, at the start of a line. */
  function ruleFor(...selectors: string[]): string {
    const list = selectors.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(',\\s*');
    return css.match(new RegExp(`(?:^|\\n)\\s*${list} \\{([^}]*)\\}`))?.[1] ?? '';
  }

  it('draws a 2px accent line along the top of the focused editor or preview', () => {
    expect(ruleFor('.editor-host', '.preview-host')).toContain('position: relative;');
    // Keeps the preview's line inside it, under the lint list and status bar popups.
    // Its own rule, not the one shared with the editor host (Ruling 201).
    expect(css).toMatch(/\*\/\s*\.preview-host \{\s*isolation: isolate;\s*\}/);

    const line = ruleFor('.editor-host:focus-within::before', '.preview-host:focus-within::before');
    for (const declaration of [
      "content: '';",
      'position: absolute;',
      'top: 0;',
      'right: 0;',
      'left: 0;',
      'border-top: 2px solid var(--accent);',
      'pointer-events: none;',
    ]) {
      expect(line).toContain(declaration);
    }
    // The Read find bar sits at the top of the preview.
    expect(Number(css.match(/\*\/\s*\.preview-host:focus-within::before \{\s*z-index: (\d+);/)?.[1])).toBeGreaterThan(300);
  });

  it("never makes the editor host a stacking context, so a card's own z-index beats every other group (Ruling 201)", () => {
    // A context there capped the card: the next group's editor covered it, hovered or focused.
    // Every rule whose selector list names the host, over as many lines as it takes. A rule that
    // only styles the host's ::before is fine: that makes no context on the host.
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
      selectors.split(',').some((s) => s.includes('.editor-host') && !s.includes('::')),
    );
    expect(rules.length).toBeGreaterThan(1);
    for (const [, selectors, body] of rules) {
      expect(`${selectors.trim()} { ${body.trim()} }`).not.toMatch(/(z-index|isolation|transform|filter|contain|will-change):/);
    }
  });

  it("draws the editor's focus line above CodeMirror's find panel, under the outline edge, lint list and popups (Ruling 201)", () => {
    const z = (body: string) => Number(body.match(/z-index: (\d+);/)?.[1]);
    const line = z(ruleFor('.editor-host:focus-within::before'));
    // CodeMirror's own .cm-panels is 300; Lintel's theme brings it down.
    const panels = Number(readSource('src/lib/theme/editorTheme.ts').match(/'\.cm-panels': \{[^}]*zIndex: '(\d+)'/)?.[1]);
    expect(line).toBeGreaterThan(panels);
    const outlineEdge = z(readSource('src/lib/layout/WindowSidebar.svelte').match(/\.edge \{([^}]*)\}/)![1]);
    expect(line).toBeLessThan(outlineEdge);
  });

  // With no stacking context on the host, CodeMirror's own 500 would draw over the lint list (200).
  it("draws CodeMirror's cards above the focus line and dockview's tab marks, under the outline edge (Ruling 201)", () => {
    const z = (body: string) => Number(body.match(/z-index: (\d+);/)?.[1]);
    const card = Number(readSource('src/lib/theme/editorTheme.ts').match(/'\.cm-tooltip': \{[^}]*zIndex: '(\d+)'/)?.[1]);
    expect(card).toBeGreaterThan(z(ruleFor('.editor-host:focus-within::before')));
    expect(card).toBeGreaterThan(10);
    const outlineEdge = z(readSource('src/lib/layout/WindowSidebar.svelte').match(/\.edge \{([^}]*)\}/)![1]);
    expect(card).toBeLessThan(outlineEdge);
  });

  it('guard: the editor and the preview sit inside the hosts the line is drawn on', async () => {
    const { getByRole, findByRole } = pane('split');

    expect(getByRole('textbox').closest('.editor-host')).not.toBeNull();
    expect((await findByRole('region')).closest('.preview-host')).not.toBeNull();
  });

  it('guard: the accent is 3:1 or more on the background and on the chrome in both default palettes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const vars = cssVariables(DEFAULT_SETTINGS, theme);
      expect(contrastRatio(vars['--accent'], vars['--bg']), `${theme} background`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(vars['--accent'], vars['--chrome']), `${theme} chrome`).toBeGreaterThanOrEqual(3);
    }
  });
});
