import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { screen } from '@testing-library/svelte';
import { EditorView } from '@codemirror/view';
import { handlers } from '../../test/menu';
import { selectedPath, setTreeRoot } from '../files/tree.svelte';
import { listFolder } from '../ipc';
import { outlineSources } from '../layout/outline.svelte';
import { sidebar } from '../layout/sidebar.svelte';
import WindowSidebar from '../layout/WindowSidebar.svelte';
import EmptyState from '../ui/EmptyState.svelte';
import StatusBar from '../ui/StatusBar.svelte';
import WindowToolbar from '../ui/WindowToolbar.svelte';
import { focusArea } from './areas';

vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  listFolder: vi.fn(),
}));

const PANEL = 'doc-1';

type Options = {
  toolbar?: boolean;
  outlineShown?: boolean;
  mode?: 'edit' | 'split' | 'read';
  renderError?: boolean;
  statusControls?: boolean;
  empty?: boolean;
};

/**
 * A window laid out as App lays it out: the real toolbar, outline and status bar, and an
 * active pane in a dockview group, with a real editor and a preview.
 */
function windowParts({
  toolbar = true,
  outlineShown = true,
  mode = 'edit',
  renderError = false,
  statusControls = true,
  empty = false,
}: Options = {}) {
  const panelId = empty ? null : PANEL;
  const app = document.body.appendChild(document.createElement('div'));
  app.className = 'app';
  onTestFinished(() => app.remove());
  const parts: ReturnType<typeof mount>[] = [];
  onTestFinished(() => parts.forEach((part) => unmount(part)));

  if (toolbar) parts.push(mount(WindowToolbar, { target: app, props: { handlers: handlers(), canSplit: true, sidebarVisible: true } }));
  const work = app.appendChild(document.createElement('div'));
  work.className = 'work';
  sidebar.visible = outlineShown;
  parts.push(mount(WindowSidebar, { target: work, props: { panelId } }));

  const mainArea = work.appendChild(document.createElement('div'));
  mainArea.className = 'main-area';
  const dock = mainArea.appendChild(document.createElement('main'));
  dock.className = 'dock';
  if (empty) parts.push(mount(EmptyState, { target: mainArea, props: { recent: [], onOpen: () => {}, onNew: () => {}, onOpenRecent: () => {} } }));
  else dock.innerHTML = `
    <div class="dv-groupview">
      <div class="dv-tabs-and-actions-container"><div class="dv-tab" tabindex="0">a.md</div></div>
      <div class="dv-content-container">
        <div class="doc-pane" data-doc-pane="${PANEL}">
          <div class="toolbar"><button type="button">Bold</button></div>
          <div class="panes mode-${mode}">
            <div class="editor-host"></div>
            <div class="preview-host">${renderError ? '<p class="render-error" tabindex="-1">Broken</p>' : '<div class="preview" tabindex="0"></div>'}</div>
          </div>
        </div>
      </div>
    </div>`;
  const editorHost = dock.querySelector<HTMLElement>('.editor-host');
  // As Svelte sets it: the property, which jsdom does not reflect to the attribute (Ruling 30).
  if (editorHost) (editorHost as HTMLElement & { inert: boolean }).inert = mode === 'read';
  const view = new EditorView({ parent: editorHost ?? undefined, doc: '# Intro' });
  onTestFinished(() => view.destroy());

  parts.push(
    mount(StatusBar, {
      target: app,
      props: {
        line: 1,
        col: 1,
        words: 1,
        saveState: 'saved',
        lintCount: statusControls ? 2 : null,
        lintFixable: false,
        onLintList: () => {},
        notice: null,
        update: 'none',
      },
    }),
  );
  flushSync();

  return {
    app,
    view,
    tabStrip: dock.querySelector<HTMLElement>('.dv-tab')!,
    formatting: dock.querySelector<HTMLElement>('.toolbar button')!,
    preview: () => dock.querySelector<HTMLElement>('.preview, .render-error')!,
    statusBar: () => app.querySelector<HTMLElement>('.status-bar')!,
    next: () => focusArea(1, app, panelId),
    previous: () => focusArea(-1, app, panelId),
  };
}

const focused = () => document.activeElement;
const button = (name: string) => screen.getByRole('button', { name });
const heading = (name: string) => screen.getByRole('link', { name });
const tab = (name: string) => screen.getByRole('tab', { name });
const stripButton = (name: string) => screen.getByRole('button', { name, current: true });

beforeEach(() => {
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.mode = 'outline';
  outlineSources.clear();
  outlineSources.set(PANEL, { headings: [{ level: 1, text: 'Intro', id: 'intro', line: 1 }], activeLine: 1, pick: () => {} });
});

afterEach(() => {
  outlineSources.clear();
  sidebar.visible = true;
  sidebar.folder = null;
  setTreeRoot(null);
  selectedPath.current = null;
});

describe('focusArea (F6, spec item 8)', () => {
  it("goes from the editor to the status bar's first control, then the toolbar, the outline and back", () => {
    const { view, next } = windowParts();
    view.contentDOM.focus();

    next();
    expect(focused()).toBe(button('2 lint warnings'));
    next();
    expect(focused()).toBe(button('New'));
    next();
    expect(focused()).toBe(heading('Intro, heading level 1'));
    next();
    expect(focused()).toBe(view.contentDOM);
  });

  it('goes the other way for Shift+F6', () => {
    const { view, previous } = windowParts();
    view.contentDOM.focus();

    previous();
    expect(focused()).toBe(heading('Intro, heading level 1'));
    previous();
    expect(focused()).toBe(button('New'));
    previous();
    expect(focused()).toBe(button('2 lint warnings'));
    previous();
    expect(focused()).toBe(view.contentDOM);
  });

  it('focuses a status bar with no control itself, by its name "Status bar"', () => {
    const { view, next, statusBar } = windowParts({ statusControls: false });
    view.contentDOM.focus();

    next();

    expect(focused()).toBe(statusBar());
    expect(focused()).toBe(screen.getByRole('contentinfo', { name: 'Status bar' }));
  });

  it('skips the outline while it is hidden, and the toolbar while it is off', () => {
    const { view, next } = windowParts({ outlineShown: false, toolbar: false });
    view.contentDOM.focus();

    next();
    expect(focused()).toBe(button('2 lint warnings'));
    next();
    expect(focused()).toBe(view.contentDOM);
  });

  it("stops on the outline's current heading, its one tab stop, not its first row (Ruling 120)", () => {
    outlineSources.set(PANEL, {
      headings: [
        { level: 1, text: 'Intro', id: 'intro', line: 1 },
        { level: 2, text: 'Goals', id: 'goals', line: 5 },
      ],
      activeLine: 6,
      pick: () => {},
    });
    const { view, previous } = windowParts();
    view.contentDOM.focus();

    previous();

    expect(focused()).toBe(heading('Goals, heading level 2'));
  });

  it('stops on the selected mode tab when the outline has no headings (sidebar spec item 17, Ruling 10)', () => {
    outlineSources.set(PANEL, { headings: [], activeLine: 1, pick: () => {} });
    const { view, previous } = windowParts();
    view.contentDOM.focus();

    previous();

    expect(focused()).toBe(tab('Outline'));
  });

  it('stops on Open Folder… in Files with no folder (sidebar spec item 17)', () => {
    sidebar.mode = 'files';
    const { next } = windowParts();
    button('New').focus();

    next();

    expect(focused()).toBe(button('Open Folder…'));
  });

  it.each([
    ['its first row', null, 'drafts'],
    ['the selected row', '/notes/todo.md', 'todo.md'],
  ])("stops on the tree's tab stop, %s, in Files with a folder (sidebar spec item 17)", async (_name, selected, row) => {
    vi.mocked(listFolder).mockResolvedValue({
      entries: [
        { name: 'todo.md', path: '/notes/todo.md', kind: 'file', link: false },
        { name: 'drafts', path: '/notes/drafts', kind: 'folder', link: false },
      ],
      truncated: false,
    });
    sidebar.mode = 'files';
    sidebar.folder = '/notes';
    selectedPath.current = selected;
    const { next } = windowParts();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
    button('New').focus();

    next();

    expect(focused()).toBe(screen.getByRole('treeitem', { name: row }));
  });

  it("goes from the toolbar to the strip's button for the current mode while folded", () => {
    sidebar.folded = true;
    const { view, next, previous } = windowParts();
    button('New').focus();

    next();
    expect(focused()).toBe(stripButton('Outline'));
    next();
    expect(focused()).toBe(view.contentDOM);

    sidebar.mode = 'files';
    flushSync();
    previous();
    expect(focused()).toBe(stripButton('Files'));
  });

  it('stops on the preview in Read, where the editor is inert (Ruling 103)', () => {
    const { preview, next, previous } = windowParts({ mode: 'read' });
    tab('Outline').focus();

    next();
    expect(focused()).toBe(preview());
    expect(preview().classList.contains('preview')).toBe(true);
    previous();
    expect(focused()).toBe(heading('Intro, heading level 1'));
  });

  it('stops on the render error in Read when the preview could not be shown (Ruling 106)', () => {
    const { preview, next } = windowParts({ mode: 'read', renderError: true });
    tab('Outline').focus();

    next();

    expect(focused()).toBe(preview());
    expect(preview().classList.contains('render-error')).toBe(true);
  });

  it('stops on the editor in Split', () => {
    const { view, next } = windowParts({ mode: 'split' });
    tab('Outline').focus();

    next();

    expect(focused()).toBe(view.contentDOM);
  });

  it("counts the active pane's tab strip and formatting toolbar as the document (Ruling 107)", () => {
    const { tabStrip, formatting, next, previous } = windowParts();
    tabStrip.focus();
    next();
    expect(focused()).toBe(button('2 lint warnings'));

    formatting.focus();
    previous();
    expect(focused()).toBe(heading('Intro, heading level 1'));
  });

  it.each([
    ['the edge', () => screen.getByRole('separator', { name: 'Resize sidebar' })],
    ['the mode bar', () => tab('Outline')],
    ['Fold Sidebar', () => button('Fold Sidebar')],
  ])('counts %s as the sidebar, so F6 moves on to the document and Shift+F6 back to the toolbar', (_name, start) => {
    const { view, next, previous } = windowParts();
    start().focus();
    next();
    expect(focused()).toBe(view.contentDOM);

    start().focus();
    previous();
    expect(focused()).toBe(button('New'));
  });

  it.each(['Files', 'Unfold Sidebar'])('counts the strip (%s) as the sidebar, so F6 and Shift+F6 move on from it', (name) => {
    sidebar.folded = true;
    const { view, next, previous } = windowParts();
    button(name).focus();
    next();
    expect(focused()).toBe(view.contentDOM);

    button(name).focus();
    previous();
    expect(focused()).toBe(button('New'));
  });

  it.each([1, -1] as const)('moves focus in no area to the shown view (direction %i, Ruling 107)', (direction) => {
    const { app, view } = windowParts();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(focused()).toBe(document.body);

    focusArea(direction, app, PANEL);

    expect(focused()).toBe(view.contentDOM);
  });

  it('stops on Open a file in an empty window, as the shown view, with the sidebar before it (Ruling 121)', () => {
    const { next, previous } = windowParts({ empty: true });
    (document.activeElement as HTMLElement | null)?.blur();

    next();
    expect(focused()).toBe(button('Open a file'));
    next();
    expect(focused()).toBe(button('2 lint warnings'));
    next();
    expect(focused()).toBe(button('New'));
    next();
    expect(focused()).toBe(tab('Outline'));
    next();
    expect(focused()).toBe(button('Open a file'));
    previous();
    expect(focused()).toBe(tab('Outline'));
  });

  it("counts the empty state's other controls as the document too (Ruling 121)", () => {
    const { next } = windowParts({ empty: true });
    button('create one').focus();

    next();

    expect(focused()).toBe(button('2 lint warnings'));
  });

  it.each([
    [1, 'New'],
    [-1, '2 lint warnings'],
  ] as const)('with no shown view at all, moves focus in no area to the first area that way (%i)', (direction, name) => {
    const { app } = windowParts({ empty: true });
    app.querySelector('.empty-state')!.remove();
    (document.activeElement as HTMLElement | null)?.blur();

    focusArea(direction, app, null);

    expect(focused()).toBe(button(name));
  });

  it('focuses the editor through its view, as the app does (Ruling 123)', () => {
    const { view, next } = windowParts();
    heading('Intro, heading level 1').focus();
    const viewFocus = vi.spyOn(view, 'focus');

    next();

    expect(viewFocus).toHaveBeenCalledOnce();
    expect(focused()).toBe(view.contentDOM);
  });

  it('focuses the preview and the other stops without scrolling (Ruling 123)', () => {
    const { preview, next } = windowParts({ mode: 'read' });
    heading('Intro, heading level 1').focus();
    const previewFocus = vi.spyOn(preview(), 'focus');
    const statusFocus = vi.spyOn(button('2 lint warnings'), 'focus');

    next();
    next();

    expect(previewFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(statusFocus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('skips an area marked hidden, and one inside an inert element', () => {
    const { app, view, next, statusBar } = windowParts();
    app.querySelector<HTMLElement>('.window-toolbar')!.hidden = true;
    const wrapper = document.createElement('div');
    statusBar().before(wrapper);
    wrapper.append(statusBar());
    (wrapper as HTMLElement & { inert: boolean }).inert = true;
    view.contentDOM.focus();

    next();

    expect(focused()).toBe(heading('Intro, heading level 1'));
  });

  it('skips a disabled control and focuses the next one in the area', () => {
    const { view, next } = windowParts({ statusControls: false });
    const bar = document.querySelector<HTMLElement>('.status-bar')!;
    const off = bar.appendChild(document.createElement('button'));
    off.disabled = true;
    off.textContent = 'Off';
    const on = bar.appendChild(document.createElement('button'));
    on.textContent = 'On';
    view.contentDOM.focus();

    next();

    expect(focused()).toBe(on);
  });

  it('moves nothing while the whole window is inert, as during an update', () => {
    const { app, view, next } = windowParts();
    view.contentDOM.focus();
    (app as HTMLElement & { inert: boolean }).inert = true;

    next();

    expect(focused()).toBe(view.contentDOM);
  });
});
