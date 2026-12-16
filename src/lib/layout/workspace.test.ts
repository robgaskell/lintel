import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest';
import { flushSync, tick } from 'svelte';
import { within } from '@testing-library/svelte';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { message } from '@tauri-apps/plugin-dialog';
import { setTopLine, topLineOf } from '../docs/cursor.svelte';
import { followWorkspace } from '../docs/reload';
import { createDoc, docs, untitledCounter, type DocState } from '../docs/store.svelte';
import { renderMarkdown } from '../render/markdown';
import { DEFAULT_SETTINGS, type Settings } from '../settings/settings.svelte';
import { fakePreviewLayout } from '../../test/layout';
import { fakeHitTest, mouse } from '../../test/pointerDrag';
import { applyTheme } from '../theme/theme';
import { sidebar } from './sidebar.svelte';
import {
  DockviewWillShowOverlayLocationEvent,
  getPanelData,
  LocalSelectionTransfer,
  PanelTransfer,
  type DockviewApi,
  type DockviewGroupPanel,
  type ITabRenderer,
  type TabPartInitParameters,
} from 'dockview-core';
import { viewPanelId } from '../editor/views';
import { PANE_MOVED } from './DocPane.svelte';
import { Workspace } from './workspace';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';

vi.mock('../ipc', () => ({
  spellCheck: vi.fn(async (_lang: string, words: string[]) => words.map(() => true)),
  onSpellingWordsChanged: vi.fn(async () => () => {}),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
  normalizePath: vi.fn(async (path: string) => path),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  claimPath: vi.fn(async () => null),
  frontendReady: vi.fn(async () => []),
  releasePath: vi.fn(async () => {}),
  transferPath: vi.fn(async () => 1),
  completeHandoff: vi.fn(async () => true),
  cancelHandoff: vi.fn(async () => true),
  // applyTheme sets the window appearance too (Ruling 195).
  setWindowAppearance: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ setBackgroundColor: async () => {} }),
}));
// The real renderer, so a test can make one doc fail to render.
vi.mock('../render/markdown', async (importOriginal) => {
  const real = await importOriginal<typeof import('../render/markdown')>();
  return { ...real, renderMarkdown: vi.fn(real.renderMarkdown) };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({
  message: vi.fn(),
  save: vi.fn(),
}));

const messageDialog = vi.mocked(message);
let host: HTMLElement;
let ws: Workspace;

function fileDoc(name: string): DocState {
  return createDoc({ path: `/notes/${name}`, raw: `# ${name}\n`, hash: 'h', mode: 'split' });
}

// A real pointer press: pointerdown then pointerup on the same element.
function press(el: Element): void {
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
  el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0 }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
}

function tabFor(id: string): HTMLElement {
  const tab = host.querySelector<HTMLElement>(`.lintel-tab[data-doc-id="${id}"]`);
  if (!tab) throw new Error(`no tab for ${id}`);
  return tab;
}

beforeEach(() => {
  docs.clear();
  untitledCounter.n = 0;
  sidebar.visible = true;
  messageDialog.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  ws = new Workspace(host);
});

afterEach(() => {
  ws.dispose();
  host.remove();
});

describe('Workspace', () => {
  // dockview speaks these through its own live region; the language may change at any time.
  it("says a tab opened or closed in the UI language, through dockview's live region", async () => {
    registerLanguage({
      tag: 'xx',
      nativeName: 'xx',
      messages: { 'a11y.tabOpened': '{title} geöffnet', 'a11y.tabClosed': '{title} geschlossen' } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
    const region = () => document.querySelector('.dv-live-region[aria-live="polite"]')?.textContent;
    const a = fileDoc('a.md');
    ws.openDoc(a);
    expect(region()).toBe('a.md opened');

    setUiLanguage('xx');
    const b = fileDoc('b.md');
    ws.openDoc(b);
    expect(region()).toBe('b.md geöffnet');
    await ws.closeDoc(b.id);
    expect(region()).toBe('b.md geschlossen');
  });

  it('shows each doc in a panel with its own tab and editor', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');

    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();

    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
    expect(tabFor(a.id).textContent).toContain('a.md');
    expect(tabFor(b.id).textContent).toContain('b.md');
    expect(host.querySelectorAll('.cm-editor').length).toBeGreaterThan(0);
  });

  it('makes the newest doc active and lets activate switch back', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    expect(ws.activeDocId()).toBe(b.id);

    ws.activate(a.id);

    expect(ws.activeDocId()).toBe(a.id);
  });

  it('reports active changes until unlistened', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    const seen: (string | null)[] = [];
    const stop = ws.onActiveChange((id) => seen.push(id));

    ws.openDoc(a);
    ws.openDoc(b);
    ws.activate(a.id);
    stop();
    ws.activate(b.id);

    expect(seen).toEqual([a.id, b.id, a.id]);
  });

  it('places docs beside or below a reference doc and lists them in visual order', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    const c = fileDoc('c.md');

    ws.openDoc(a);
    ws.openDoc(b, { referenceId: a.id, direction: 'right' });
    ws.openDoc(c, { referenceId: a.id, direction: 'below' });

    expect(ws.docIdsInOrder()).toEqual([a.id, c.id, b.id]);
  });

  it('shows a dot on the tab of a dirty doc', () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    flushSync();
    expect(tabFor(a.id).querySelector('.dirty')).toBeNull();

    a.text = 'changed';
    flushSync();

    expect(tabFor(a.id).querySelector('.dirty')).not.toBeNull();
  });

  it('keeps a dirty doc open when the close prompt is cancelled', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    a.text = 'changed';
    messageDialog.mockResolvedValue('Cancel');

    expect(await ws.closeDoc(a.id)).toBe(false);
    expect(ws.docIdsInOrder()).toEqual([a.id]);
    expect(docs.has(a.id)).toBe(true);
  });

  it('removes the panel and the doc once the close is confirmed', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    b.text = 'changed';
    messageDialog.mockResolvedValue("Don't Save");

    expect(await ws.closeDoc(b.id)).toBe(true);
    expect(ws.docIdsInOrder()).toEqual([a.id]);
    expect(docs.has(b.id)).toBe(false);
    expect(ws.activeDocId()).toBe(a.id);
  });

  it('reports no active doc after the last one closes', async () => {
    const a = fileDoc('a.md');
    const seen: (string | null)[] = [];
    ws.onActiveChange((id) => seen.push(id));
    ws.openDoc(a);

    await ws.closeDoc(a.id);

    expect(ws.activeDocId()).toBeNull();
    expect(seen.at(-1)).toBeNull();
  });

  it('closes a tab from its close button', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    flushSync();

    press(tabFor(a.id).querySelector('.close')!);
    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([]));
    expect(docs.has(a.id)).toBe(false);
  });

  it('shows a pin and no close button on a pinned tab', () => {
    const a = fileDoc('a.md');
    a.pinned = true;
    ws.openDoc(a);
    flushSync();

    expect(tabFor(a.id).querySelector('.pin')).not.toBeNull();
    expect(tabFor(a.id).querySelector('.close')).toBeNull();
  });

  it('stores only the doc id in the layout, never the text', () => {
    const a = fileDoc('a.md');
    a.text = 'secret buffer text';
    ws.openDoc(a);

    const json = JSON.stringify(ws.toJSON());

    expect(json).toContain(a.id);
    expect(json).not.toContain('secret buffer text');
  });

  it('restores a layout from toJSON', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b, { referenceId: a.id, direction: 'right' });
    ws.activate(a.id);
    const layout = ws.toJSON();
    ws.dispose();
    host.replaceChildren();

    ws = new Workspace(host);
    ws.fromJSON(layout);
    flushSync();

    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
    expect(ws.activeDocId()).toBe(a.id);
    expect(tabFor(b.id).textContent).toContain('b.md');
  });

  it('activates a doc that is already open instead of adding a second panel', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);

    ws.openDoc(a);

    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
    expect(ws.activeDocId()).toBe(a.id);
  });

  it('drops panels whose doc is no longer open when restoring a layout', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    const layout = ws.toJSON();
    docs.delete(b.id);

    ws.fromJSON(layout);

    expect(ws.docIdsInOrder()).toEqual([a.id]);
  });

  it('keeps a tab for an open doc the restored layout leaves out, even a broken layout', () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    const layout = ws.toJSON();
    const late = fileDoc('late.md');
    ws.openDoc(late);

    ws.fromJSON(layout);
    expect(ws.docIdsInOrder()).toEqual([a.id, late.id]);

    expect(() => ws.fromJSON({ grid: 'broken' })).toThrow();
    expect(ws.docIdsInOrder().sort()).toEqual([a.id, late.id].sort());
  });

  it('refreshTab updates the stored title after a rename', () => {
    const a = createDoc({ path: null, raw: '', hash: '', mode: 'split' });
    ws.openDoc(a);
    a.name = { kind: 'file', file: 'saved.md' };

    ws.refreshTab(a.id);

    expect(JSON.stringify(ws.toJSON())).toContain('saved.md');
  });

  it('gives the editor keyboard focus when a doc opens and when its tab activates', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b, { referenceId: a.id, direction: 'right' });
    const editorOf = (id: string) =>
      host.querySelector(`[data-doc-pane="${id}"] .cm-content`) as HTMLElement;

    await vi.waitFor(() => expect(document.activeElement).toBe(editorOf(b.id)));

    ws.activate(a.id);
    await vi.waitFor(() => expect(document.activeElement).toBe(editorOf(a.id)));
  });

  it.each(['Backspace', 'Delete'])('asks before %s on a focused tab closes a dirty doc', async (key) => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    flushSync();
    a.text = 'changed';
    messageDialog.mockResolvedValue('Cancel');
    const tab = tabFor(a.id).closest<HTMLElement>('.dv-tab')!;
    tab.focus();

    tab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(ws.docIdsInOrder()).toEqual([a.id]);
    expect(docs.has(a.id)).toBe(true);
  });

  it('closes a clean doc on Backspace on its tab, through the same path', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    flushSync();
    const tab = tabFor(a.id).closest<HTMLElement>('.dv-tab')!;

    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([]));
    expect(docs.has(a.id)).toBe(false);
  });

  it('destroys the editor when its doc closes', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    flushSync();
    const destroy = vi.spyOn(EditorView.prototype, 'destroy');

    await ws.closeDoc(a.id);

    expect(destroy).toHaveBeenCalledTimes(1);
    destroy.mockRestore();
  });

  it('shares one prompt when the same doc is closed twice at once', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    a.text = 'changed';
    let answer: (label: string) => void = () => {};
    messageDialog.mockImplementation(() => new Promise((resolve) => (answer = resolve)));

    const first = ws.closeDoc(a.id);
    const second = ws.closeDoc(a.id);
    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    answer("Don't Save");

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(messageDialog).toHaveBeenCalledTimes(1);
  });

  it.each(['Backspace', 'Delete'])('does nothing on %s on a pinned tab (Rulings 48, 165)', async (key) => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    ws.setPinned(a.id, true);
    flushSync();
    const tab = tabFor(a.id).closest<HTMLElement>('.dv-tab')!;
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });

    tab.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(event.defaultPrevented).toBe(true);
    expect(ws.docIdsInOrder()).toEqual([a.id]);
    expect(docs.has(a.id)).toBe(true);
  });

  it('selects a tab when its body is clicked, and never closes it (Rulings 135, 168)', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();

    tabFor(a.id).querySelector<HTMLElement>('.name')!.click();
    expect(ws.activeDocId()).toBe(a.id);
    tabFor(b.id).closest<HTMLElement>('.dv-tab')!.click();
    expect(ws.activeDocId()).toBe(b.id);

    const tab = tabFor(b.id).closest<HTMLElement>('.dv-tab')!;
    for (const key of ['Enter', ' ']) {
      tab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
    expect(docs.size).toBe(2);
  });

  it('gives a tab no pressable or focusable control inside it (Ruling 171)', () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    b.text = 'unsaved';
    flushSync();

    for (const doc of [a, b]) {
      const tab = tabFor(doc.id).closest('.dv-tab')!;
      const controls = tab.querySelectorAll('button, input, select, textarea, a[href], [tabindex], [role=button]');
      expect(controls.length, doc.title).toBe(0);
      expect(tab.querySelector('.close')?.getAttribute('aria-hidden'), doc.title).toBe('true');
    }
  });

  it('selects, never closes, on a click with no pointer press, even on the close mark (Ruling 171)', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();

    // An accessibility press sends a click with no pointerdown or pointerup.
    tabFor(a.id).querySelector<HTMLElement>('.close')!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
    expect(ws.activeDocId()).toBe(a.id);
  });

  it('closes only when the pointer goes down and up on the close mark', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();
    const close = tabFor(a.id).querySelector('.close')!;

    // Down on the mark, then dragged away before release.
    close.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    close.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
    close.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    // Down elsewhere, released over the mark.
    tabFor(b.id).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    close.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);

    press(close);
    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([b.id]));
  });

  it('focuses the editor when the already-active doc is activated again', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    const editor = () => host.querySelector(`[data-doc-pane="${a.id}"] .cm-content`) as HTMLElement;
    await vi.waitFor(() => expect(document.activeElement).toBe(editor()));
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();

    ws.activate(a.id);

    await vi.waitFor(() => expect(document.activeElement).toBe(editor()));
    elsewhere.remove();
  });
});

describe('Workspace theme (Ruling 152)', () => {
  it("switches dockview's theme class with the resolved theme", () => {
    const themed = () => host.querySelector('.lintel-dock')!;
    expect(themed().classList.contains('dockview-theme-light')).toBe(true);

    applyTheme({ ...structuredClone(DEFAULT_SETTINGS), theme: 'dark' } as Settings);
    expect(themed().classList.contains('dockview-theme-dark')).toBe(true);
    expect(themed().classList.contains('dockview-theme-light')).toBe(false);

    applyTheme({ ...structuredClone(DEFAULT_SETTINGS), theme: 'light' } as Settings);
    expect(themed().classList.contains('dockview-theme-light')).toBe(true);
  });
});

describe('Workspace pinning (Ruling 165)', () => {
  it('moves a pinned tab left of the unpinned ones, after tabs pinned before it', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);

    ws.setPinned(b.id, true);
    expect(ws.docIdsInOrder()).toEqual([b.id, a.id, c.id]);
    ws.setPinned(c.id, true);
    expect(ws.docIdsInOrder()).toEqual([b.id, c.id, a.id]);
    expect(c.pinned).toBe(true);
  });

  it('moves an unpinned tab right of the tabs still pinned', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    ws.setPinned(b.id, true);
    ws.setPinned(c.id, true);

    ws.setPinned(b.id, false);

    expect(ws.docIdsInOrder()).toEqual([c.id, b.id, a.id]);
    expect(b.pinned).toBe(false);
  });

  it('keeps the active tab active while sorting', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    ws.activate(a.id);

    ws.setPinned(c.id, true);

    expect(ws.activeDocId()).toBe(a.id);
  });

  it('shows the pin and drops the close button once pinned', () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);

    ws.setPinned(a.id, true);
    flushSync();

    expect(tabFor(a.id).querySelector('.pin')).not.toBeNull();
    expect(tabFor(a.id).querySelector('.close')).toBeNull();
  });

  it("keeps each group's shown tab when pinning in another group (Ruling 175)", () => {
    const [a1, a2, b1, b2, b3] = ['a1.md', 'a2.md', 'b1.md', 'b2.md', 'b3.md'].map(fileDoc);
    ws.openDoc(a1);
    ws.openDoc(a2);
    ws.openDoc(b1, { referenceId: a1.id, direction: 'right' });
    ws.openDoc(b2, { referenceId: b1.id });
    ws.openDoc(b3, { referenceId: b1.id });
    ws.activate(a1.id);
    const api = (ws as unknown as { api: DockviewApi }).api;
    const shownInB = () => api.getPanel(b1.id)!.group.activePanel?.id;
    expect(shownInB()).toBe(b3.id);

    ws.setPinned(b2.id, true);
    expect([ws.activeDocId(), shownInB()]).toEqual([a1.id, b3.id]);
    ws.setPinned(b3.id, true);
    expect([ws.activeDocId(), shownInB()]).toEqual([a1.id, b3.id]);
    expect(ws.docIdsInOrder()).toEqual([a1.id, a2.id, b2.id, b3.id, b1.id]);
  });

  it('never moves a tab from inside its own move event (Ruling 175)', () => {
    const [p1, p2, a] = ['p1.md', 'p2.md', 'a.md'].map(fileDoc);
    for (const doc of [p1, p2, a]) ws.openDoc(doc);
    ws.setPinned(p1.id, true);
    ws.setPinned(p2.id, true);
    const api = (ws as unknown as { api: DockviewApi }).api;
    const proto = Object.getPrototypeOf(api.getPanel(a.id)!.api) as { moveTo: (o: unknown) => void };
    const moveTo = proto.moveTo;
    let depth = 0;
    let deepest = 0;
    proto.moveTo = function (this: unknown, options: unknown) {
      deepest = Math.max(deepest, ++depth);
      try {
        moveTo.call(this, options);
      } finally {
        depth--;
      }
    };
    try {
      // Dropping the unpinned tab first needs two moves to put the pinned ones back in front.
      api.getPanel(a.id)!.api.moveTo({ index: 0 });
    } finally {
      proto.moveTo = moveTo;
    }

    expect(ws.docIdsInOrder()).toEqual([p1.id, p2.id, a.id]);
    expect(deepest).toBe(2);
  });

  it('puts pinned tabs first again after an unpinned tab is moved in front of them', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    ws.setPinned(a.id, true);

    (ws as unknown as { api: DockviewApi }).api.getPanel(c.id)!.api.moveTo({ index: 0 });

    expect(ws.docIdsInOrder()).toEqual([a.id, c.id, b.id]);
  });
});

describe('Workspace tab switching (Ruling 167)', () => {
  it('steps through the active group in visible order, pinned first, and wraps', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    ws.setPinned(c.id, true);
    ws.activate(c.id);

    const seen: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      ws.nextTab();
      seen.push(ws.activeDocId());
    }
    expect(seen).toEqual([a.id, b.id, c.id]);

    seen.length = 0;
    for (let i = 0; i < 3; i++) {
      ws.previousTab();
      seen.push(ws.activeDocId());
    }
    expect(seen).toEqual([b.id, a.id, c.id]);
  });

  it('stays within the active group', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    ws.openDoc(c, { referenceId: a.id, direction: 'right' });
    ws.activate(b.id);

    ws.nextTab();
    expect(ws.activeDocId()).toBe(a.id);
    ws.previousTab();
    expect(ws.activeDocId()).toBe(b.id);
  });

  it('leaves focus alone with one tab', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    await vi.waitFor(() => expect(document.activeElement?.closest('.cm-editor')).not.toBeNull());
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();

    ws.nextTab();
    ws.previousTab();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('does nothing with one tab or none', () => {
    ws.nextTab();
    expect(ws.activeDocId()).toBeNull();

    const a = fileDoc('a.md');
    ws.openDoc(a);
    const seen: (string | null)[] = [];
    ws.onActiveChange((id) => seen.push(id));
    seen.length = 0; // dockview replays the current panel on subscribe

    ws.nextTab();
    ws.previousTab();

    expect(ws.activeDocId()).toBe(a.id);
    expect(seen).toEqual([]);
  });
});

describe('Workspace focus on tab activation (spec item 4, Ruling 26)', () => {
  const MODES = [
    ['guard: Edit', 'edit', '.cm-content'],
    ['Read', 'read', '.preview'],
  ] as const;
  type Mode = (typeof MODES)[number][1];
  // New in both modes, so neither row is a guard.
  const BOTH = [
    ['Edit', 'edit', '.cm-content'],
    ['Read', 'read', '.preview'],
  ] as const;

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  const shown = (docId: string, selector: string) => host.querySelector(`[data-doc-pane="${docId}"] ${selector}`);

  // a and b in one group, b active, and nothing focused.
  async function twoTabs(mode: Mode) {
    const a = createDoc({ path: '/notes/a.md', raw: '# a\n', hash: 'h', mode });
    const b = createDoc({ path: '/notes/b.md', raw: '# b\n', hash: 'h', mode });
    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();
    await settle();
    (document.activeElement as HTMLElement | null)?.blur();
    return { a, b };
  }

  it.each(MODES.flatMap(([title, mode, selector]) => ['Enter', ' '].map((key) => [title, mode, selector, key] as const)))(
    '%s: an arrow, then Enter or Space (%#), on a tab focuses its shown view',
    async (_title, mode, selector, key) => {
      const { a, b } = await twoTabs(mode);
      tabFor(b.id).closest<HTMLElement>('.dv-tab')!.focus();

      // dockview's arrows only move focus; Enter or Space activates.
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(tabFor(a.id).closest('.dv-tab'));
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

      expect(ws.activeDocId()).toBe(a.id);
      await vi.waitFor(() => expect(document.activeElement).toBe(shown(a.id, selector)));
    },
  );

  it.each(MODES)('%s: Next Tab and Previous Tab focus the shown view', async (_title, mode, selector) => {
    const { a, b } = await twoTabs(mode);

    ws.nextTab();
    expect(ws.activeDocId()).toBe(a.id);
    await vi.waitFor(() => expect(document.activeElement).toBe(shown(a.id, selector)));

    (document.activeElement as HTMLElement).blur();
    ws.previousTab();
    await vi.waitFor(() => expect(document.activeElement).toBe(shown(b.id, selector)));
  });

  it.each(MODES)('%s: clicking a tab focuses its shown view', async (_title, mode, selector) => {
    const { a } = await twoTabs(mode);

    press(tabFor(a.id));

    expect(ws.activeDocId()).toBe(a.id);
    await vi.waitFor(() => expect(document.activeElement).toBe(shown(a.id, selector)));
  });

  it.each(MODES)("%s: closing the active tab focuses the newly shown tab's view", async (_title, mode, selector) => {
    const { a, b } = await twoTabs(mode);
    (shown(b.id, selector) as HTMLElement).focus();

    await ws.closeDoc(b.id);

    expect(ws.activeDocId()).toBe(a.id);
    await vi.waitFor(() => expect(document.activeElement).toBe(shown(a.id, selector)));
  });

  it.each(BOTH)(
    '%s: Delete or Backspace on a focused inactive tab moves focus to the tab that takes its place (Ruling 38)',
    async (_title, mode) => {
      const [a, b, c] = ['a', 'b', 'c'].map((n) => createDoc({ path: `/notes/${n}.md`, raw: `# ${n}\n`, hash: 'h', mode }));
      for (const doc of [a, b, c]) ws.openDoc(doc);
      flushSync();
      await settle();
      const dvTab = (id: string) => tabFor(id).closest<HTMLElement>('.dv-tab')!;
      const key = (k: string) =>
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

      // The next tab takes its place.
      dvTab(a.id).focus();
      key('Delete');
      await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([b.id, c.id]));
      await settle();
      expect(document.activeElement).toBe(dvTab(b.id));

      // With no next tab, the one before it.
      ws.activate(b.id);
      await settle();
      dvTab(c.id).focus();
      key('Backspace');
      await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([b.id]));
      await settle();
      expect(document.activeElement).toBe(dvTab(b.id));
    },
  );

  it.each(BOTH)('%s: closing a focused middle tab moves focus to the next tab, not the one before (Ruling 38)', async (_title, mode) => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((n) => createDoc({ path: `/notes/${n}.md`, raw: `# ${n}\n`, hash: 'h', mode }));
    for (const doc of [a, b, c, d]) ws.openDoc(doc);
    flushSync();
    await settle();
    const dvTab = (id: string) => tabFor(id).closest<HTMLElement>('.dv-tab')!;
    dvTab(b.id).focus();

    await ws.closeView(b.id);
    await settle();

    expect(ws.docIdsInOrder()).toEqual([a.id, c.id, d.id]);
    expect(document.activeElement).toBe(dvTab(c.id));
  });

  it.each(BOTH)('%s: cancelling the save prompt for a focused inactive tab keeps the tab and its focus', async (_title, mode) => {
    const [a, b] = ['a', 'b'].map((n) => createDoc({ path: `/notes/${n}.md`, raw: `# ${n}\n`, hash: 'h', mode }));
    for (const doc of [a, b]) ws.openDoc(doc);
    flushSync();
    await settle();
    a.text = 'changed';
    messageDialog.mockResolvedValue('Cancel');
    const dvTab = (id: string) => tabFor(id).closest<HTMLElement>('.dv-tab')!;
    dvTab(a.id).focus();

    expect(await ws.closeView(a.id)).toBe(false);
    await settle();

    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
    expect(document.activeElement).toBe(dvTab(a.id));
  });

  it.each(BOTH)(
    "%s: the tab menu's Close on a focused tab alone in an inactive group focuses the active shown view (Ruling 38)",
    async (_title, mode, selector) => {
      const a = createDoc({ path: '/notes/a.md', raw: '# a\n', hash: 'h', mode });
      const b = createDoc({ path: '/notes/b.md', raw: '# b\n', hash: 'h', mode });
      ws.openDoc(a);
      ws.openDoc(b, { referenceId: a.id, direction: 'right' });
      await vi.waitFor(() => expect(host.querySelectorAll('[data-doc-pane]')).toHaveLength(2));
      await settle();
      tabFor(a.id).closest<HTMLElement>('.dv-tab')!.focus();

      // The tab menu's Close calls closeView.
      await ws.closeView(a.id);

      expect(ws.activeDocId()).toBe(b.id);
      await vi.waitFor(() => expect(document.activeElement).toBe(shown(b.id, selector)));
    },
  );

  it.each(BOTH)(
    "%s: the tab menu's Close on an inactive tab that does not hold focus leaves focus in the shown view (Ruling 42)",
    async (_title, mode, selector) => {
      const { a, b } = await twoTabs(mode);
      (shown(b.id, selector) as HTMLElement).focus();

      await ws.closeView(a.id);
      await settle();

      expect(ws.docIdsInOrder()).toEqual([b.id]);
      expect(document.activeElement).toBe(shown(b.id, selector));
    },
  );

  // Line 167's own case: the panel is active already, so no activation event fires.
  it('focuses the preview when the already-active Read doc is opened again', async () => {
    const a = createDoc({ path: '/notes/a.md', raw: '# a\n', hash: 'h', mode: 'read' });
    ws.openDoc(a);
    flushSync();
    await settle();
    (document.activeElement as HTMLElement | null)?.blur();

    ws.openDoc(a);

    await vi.waitFor(() => expect(document.activeElement).toBe(shown(a.id, '.preview')));
  });

  it('focuses the error message of a Read tab that could not render (Ruling 41)', async () => {
    const real = (await vi.importActual<typeof import('../render/markdown')>('../render/markdown')).renderMarkdown;
    vi.mocked(renderMarkdown).mockImplementation((text, opts) => {
      if (text.includes('BROKEN')) throw new Error('could not render');
      return real(text, opts);
    });
    onTestFinished(() => void vi.mocked(renderMarkdown).mockImplementation(real));
    const a = createDoc({ path: '/notes/a.md', raw: '# BROKEN\n', hash: 'h', mode: 'read' });
    const b = createDoc({ path: '/notes/b.md', raw: '# b\n', hash: 'h', mode: 'read' });
    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();
    await settle();

    ws.nextTab();

    expect(ws.activeDocId()).toBe(a.id);
    await vi.waitFor(() => expect(document.activeElement).toBe(shown(a.id, '.render-error')));
  });

  it('guard: a press inside a Read pane activates its group and leaves focus where it was', async () => {
    const a = createDoc({ path: '/notes/a.md', raw: '# a\n', hash: 'h', mode: 'read' });
    const b = createDoc({ path: '/notes/b.md', raw: '# b\n', hash: 'h', mode: 'read' });
    ws.openDoc(a);
    ws.openDoc(b, { referenceId: a.id, direction: 'right' });
    await vi.waitFor(() => expect(host.querySelectorAll('[data-doc-pane] .preview')).toHaveLength(2));
    await settle();
    const before = document.activeElement;

    shown(a.id, '.preview')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    await settle();

    expect(ws.activeDocId()).toBe(a.id);
    expect(document.activeElement).toBe(before);
  });
});

describe('Workspace split (spec item 11)', () => {
  type Node = { type: 'leaf'; data: { views: string[] } } | { type: 'branch'; data: Node[] };
  type Shape = string[] | Shape[];
  // Branches alternate direction under a HORIZONTAL root: a row of columns of rows.
  const shapeOf = (node: Node): Shape =>
    node.type === 'leaf' ? node.data.views : (node.data.map(shapeOf) as Shape);
  const grid = () => (ws.toJSON() as { grid: { root: Node; orientation: string } }).grid;
  const editorOf = (id: string) => host.querySelector(`[data-doc-pane="${id}"] .cm-editor`);
  const viewOf = (id: string) => EditorView.findFromDOM(editorOf(id) as HTMLElement)!;

  it('keeps the tab in its group and adds a view of the doc in a new group on the right', () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);

    const added = ws.split(a.id, 'right')!;

    expect(added).toBe(viewPanelId(a.id, 2));
    expect(ws.groupCount()).toBe(2);
    expect(grid().orientation).toBe('HORIZONTAL');
    expect(shapeOf(grid().root)).toEqual([[a.id, b.id], [added]]);
    expect(ws.activePanelId()).toBe(added);
    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
  });

  it('adds the view in a new group below', () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);

    const added = ws.split(b.id, 'below')!;

    expect(ws.groupCount()).toBe(2);
    expect(grid().orientation).toBe('HORIZONTAL');
    expect(shapeOf(grid().root)).toEqual([[[a.id, b.id], [added]]]);
  });

  it("keeps the first view's editor, and both views edit one document", () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(b);
    ws.openDoc(a);
    flushSync();
    const editor = editorOf(a.id);
    viewOf(a.id).dispatch({ changes: { from: 0, insert: 'kept ' }, userEvent: 'input.type' });

    const added = ws.split(a.id, 'right')!;
    flushSync();

    expect(editorOf(a.id)).toBe(editor);
    expect(host.querySelectorAll(`.lintel-tab[data-doc-id="${a.id}"]`)).toHaveLength(2);
    expect(viewOf(added).state.doc.toString()).toBe('kept # a.md\n');
    viewOf(added).dispatch({ changes: { from: 0, insert: 'both ' }, userEvent: 'input.type' });
    expect(viewOf(a.id).state.doc.toString()).toBe('both kept # a.md\n');
    expect(a.text).toBe('both kept # a.md\n');
  });

  it('works on a lone tab, right and below', () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);

    const right = ws.split(a.id, 'right')!;
    expect(shapeOf(grid().root)).toEqual([[a.id], [right]]);

    const below = ws.split(a.id, 'below')!;
    expect(below).toBe(viewPanelId(a.id, 3));
    expect(shapeOf(grid().root)).toEqual([[[a.id], [below]], [right]]);
    expect(ws.groupCount()).toBe(3);
  });

  it('never reuses an open view id: Split, Split the new view, close ~2, Split again gives ~2', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);

    const second = ws.split(a.id, 'right')!;
    const third = ws.split(second, 'below')!;
    expect([second, third]).toEqual([viewPanelId(a.id, 2), viewPanelId(a.id, 3)]);
    await ws.closeView(second);

    expect(ws.split(a.id, 'right')).toBe(viewPanelId(a.id, 2));
    expect(ws.panelIdsInOrder()).toHaveLength(3);
  });

  it('after the first view closes, gives the smallest free ~n and never the doc id', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    const second = ws.split(a.id, 'right')!;
    const third = ws.split(a.id, 'below')!;
    await ws.closeView(a.id);

    expect(ws.split(third, 'right')).toBe(viewPanelId(a.id, 4));
    await ws.closeView(second);
    expect(ws.split(third, 'right')).toBe(viewPanelId(a.id, 2));
    expect(ws.panelIdsInOrder()).not.toContain(a.id);
  });

  it('names the view left after the first closes without a number, then numbers the next split', async () => {
    const nameOf = (id: string) => host.querySelector(`[data-doc-pane="${id}"] .cm-content`)?.getAttribute('aria-label');
    const a = fileDoc('a.md');
    ws.openDoc(a);
    flushSync();
    const second = ws.split(a.id, 'right')!;
    flushSync();
    // Both panes mounted, so the first has registered before it closes.
    expect([nameOf(a.id), nameOf(second)]).toEqual(['a.md, Markdown source', 'a.md, Markdown source, view 2']);
    await ws.closeView(a.id);
    flushSync();

    expect(nameOf(second)).toBe('a.md, Markdown source');

    const third = ws.split(second, 'right')!;
    flushSync();
    expect([nameOf(second), nameOf(third)]).toEqual(['a.md, Markdown source', 'a.md, Markdown source, view 2']);
  });

  it('removes a group when its last tab closes', async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    ws.split(c.id, 'right');
    expect(ws.groupCount()).toBe(2);

    await ws.closeDoc(c.id);

    expect(ws.groupCount()).toBe(1);
    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
  });

  it('gives the new view the keyboard focus', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();

    const added = ws.split(b.id, 'right')!;

    expect(added).toBe(viewPanelId(b.id, 2));
    const focusedPane = () => document.activeElement?.closest('[data-doc-pane]')?.getAttribute('data-doc-pane');
    await vi.waitFor(() => expect(focusedPane()).toBe(added));
    elsewhere.remove();
  });

  it('opens the new view at the line the tab it was split from shows', async () => {
    const restoreLayout = fakePreviewLayout();
    const a = createDoc({ path: '/notes/a.md', raw: '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n', hash: 'h', mode: 'split' });
    ws.openDoc(a);
    flushSync();
    const preview = (id: string) => host.querySelector<HTMLElement>(`[data-doc-pane="${id}"] .preview`);
    // With the fake layout, 200 px down the preview is line 5 (## C).
    preview(a.id)!.scrollTop = 200;
    preview(a.id)!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(topLineOf(a.id)).toBe(5));

    const added = ws.split(a.id, 'right')!;

    await vi.waitFor(() => expect(preview(added)?.scrollTop).toBe(200));
    expect(topLineOf(added)).toBe(5);
    restoreLayout();
  });

  it("opens a view split from a later view at that view's line, not the first view's (Ruling 38)", async () => {
    const restoreLayout = fakePreviewLayout();
    const a = createDoc({ path: '/notes/a.md', raw: '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n', hash: 'h', mode: 'split' });
    ws.openDoc(a);
    const second = ws.split(a.id, 'right')!;
    flushSync();
    setTopLine(a.id, 5);
    setTopLine(second, 3);

    const third = ws.split(second, 'below')!;

    expect(topLineOf(third)).toBe(3);
    // With the fake layout, line 3 is 100 px down the preview.
    const preview = () => host.querySelector<HTMLElement>(`[data-doc-pane="${third}"] .preview`);
    await vi.waitFor(() => expect(preview()?.scrollTop).toBe(100));
    restoreLayout();
  });

  // Split below in a row, or right in a column, moves the source group's element out of the page.
  it.each(['below', 'right'] as const)('keeps the source view at its line when Split %s moves its group', async (direction) => {
    const restoreLayout = fakePreviewLayout();
    const a = createDoc({ path: '/notes/a.md', raw: '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n', hash: 'h', mode: 'split' });
    ws.openDoc(a);
    // Split Right only moves a group that sits in a column.
    if (direction === 'right') ws.split(a.id, 'below');
    flushSync();
    const preview = host.querySelector(`[data-doc-pane="${a.id}"] .preview`) as HTMLElement;
    const view = viewOf(a.id);
    // With the fake layout, 200 px down the preview is line 5 (## C).
    preview.scrollTop = 200;
    preview.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(topLineOf(a.id)).toBe(5));
    preview.scrollTop = 0; // what leaving the page does
    const dispatch = vi.spyOn(view, 'dispatch');

    ws.split(a.id, direction);

    const target = (spec: unknown) =>
      (spec as { effects?: { value?: { range?: { head: number } } } }).effects?.value?.range?.head;
    await vi.waitFor(() => expect(dispatch.mock.calls.map(([spec]) => target(spec))).toContain(view.state.doc.line(5).from));
    expect(preview.scrollTop).toBe(200);
    expect(topLineOf(a.id)).toBe(5);
    restoreLayout();
  });

  it("leaves the source view's scroll alone when Split Right does not move its group", async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    flushSync();
    const moved = vi.fn();
    host.querySelector(`[data-doc-pane="${a.id}"]`)!.addEventListener(PANE_MOVED, moved);

    ws.split(a.id, 'right');
    flushSync();

    expect(moved).not.toHaveBeenCalled();
  });

  it('does nothing, quietly, for a tab that has closed or a doc that is not open', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    const second = ws.split(a.id, 'right')!;
    await ws.closeView(second);

    expect(ws.split(second, 'right')).toBeNull();
    expect(ws.split('gone~3', 'below')).toBeNull();
    expect(ws.openView('gone', { referenceId: a.id, direction: 'right' })).toBeNull();
    expect(ws.panelIdsInOrder()).toEqual([a.id]);
    expect(ws.groupCount()).toBe(1);
  });

  it('brings a moved editor and preview back to their line, as a move out of the page resets scroll', async () => {
    const restoreLayout = fakePreviewLayout();
    const a = createDoc({ path: '/notes/a.md', raw: '# A\n\nb\n\n## C\n\nd\n\n### E\n\nf\n', hash: 'h', mode: 'split' });
    const b = fileDoc('b.md');
    ws.openDoc(b);
    ws.openDoc(a);
    flushSync();
    const preview = host.querySelector(`[data-doc-pane="${a.id}"] .preview`) as HTMLElement;
    const view = viewOf(a.id);
    // With the fake layout, 200 px down the preview is line 5 (## C).
    preview.scrollTop = 200;
    preview.dispatchEvent(new Event('scroll'));
    preview.scrollTop = 0; // what leaving the page does
    const dispatch = vi.spyOn(view, 'dispatch');

    // A drag into a new group moves the panel as this does.
    const panel = (ws as unknown as { api: DockviewApi }).api.getPanel(a.id)!;
    panel.api.moveTo({ group: panel.group, position: 'right' });

    // scrollIntoView's target is not public; its range says where the editor is sent.
    const target = (spec: unknown) =>
      (spec as { effects?: { value?: { range?: { head: number } } } }).effects?.value?.range?.head;
    await vi.waitFor(() => expect(dispatch.mock.calls.map(([spec]) => target(spec))).toContain(view.state.doc.line(5).from));
    expect(preview.scrollTop).toBe(200);
    restoreLayout();
  });

  it('counts a doc visible while only its new view is shown (Ruling 30)', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    const added = ws.split(a.id, 'right')!;

    ws.activate(b.id);
    expect(ws.isVisible(a.id)).toBe(true);

    await ws.closeView(added);
    expect(ws.isVisible(a.id)).toBe(false);
  });
});

// Spec Non-goals; Rulings 1, 34 and 40.
describe('a second view of a doc in one group', () => {
  type Kind = 'tab' | 'header_space' | 'content' | 'edge';
  type Place = 'center' | 'left' | 'right' | 'top' | 'bottom';

  // a and c on the left; a's second view on the right.
  function layout() {
    const [a, c] = ['a.md', 'c.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(c);
    const second = ws.split(a.id, 'right')!;
    const api = (ws as unknown as { api: DockviewApi }).api;
    const left = api.getPanel(a.id)!.group;
    const right = api.getPanel(second)!.group;
    return { a, c, second, api, left, right };
  }

  // What a tab or group drag puts in dockview's transfer while it is under way.
  function drag(api: DockviewApi, from: DockviewGroupPanel, panelId: string | null): void {
    LocalSelectionTransfer.getInstance<PanelTransfer>().setData(
      [new PanelTransfer(api.id, from.id, panelId)],
      PanelTransfer.prototype,
    );
  }

  // Fires the event a drop target raises before it lights up; true when it was prevented.
  function overlayRefused(api: DockviewApi, on: DockviewGroupPanel, kind: Kind, position: Place): boolean {
    let prevented = false;
    const raw = {
      position,
      edge: false,
      get defaultPrevented() {
        return prevented;
      },
      preventDefault: () => (prevented = true),
    };
    const event = new DockviewWillShowOverlayLocationEvent(raw as never, {
      kind,
      panel: undefined,
      api,
      group: kind === 'edge' ? undefined : on,
      getData: getPanelData,
    });
    (on.model as unknown as { _onWillShowOverlay: { fire(e: unknown): void } })._onWillShowOverlay.fire(event);
    return prevented;
  }

  const order = () => ws.panelIdsInOrder();

  afterEach(() => LocalSelectionTransfer.getInstance<PanelTransfer>().clearData(PanelTransfer.prototype));

  it("shows no accepting overlay for a view dragged into a group that shows its doc, on the content or the strip", () => {
    const { a, second, api, left, right } = layout();

    drag(api, right, second);
    expect(overlayRefused(api, left, 'content', 'center')).toBe(true);
    expect(overlayRefused(api, left, 'tab', 'center')).toBe(true);
    expect(overlayRefused(api, left, 'header_space', 'center')).toBe(true);

    drag(api, left, a.id);
    expect(overlayRefused(api, right, 'content', 'center')).toBe(true);
  });

  it('lets a view go beside that group, along its own strip, to the layout edge, and other docs anywhere', () => {
    const { c, second, api, left, right } = layout();

    drag(api, right, second);
    expect(overlayRefused(api, left, 'content', 'right')).toBe(false);
    expect(overlayRefused(api, left, 'content', 'bottom')).toBe(false);
    expect(overlayRefused(api, right, 'tab', 'center')).toBe(false);
    expect(overlayRefused(api, left, 'edge', 'left')).toBe(false);

    drag(api, left, c.id);
    expect(overlayRefused(api, right, 'content', 'center')).toBe(false);
    expect(overlayRefused(api, right, 'tab', 'center')).toBe(false);
  });

  it('refuses a whole group whose views would meet another view of their doc', () => {
    const { api, left, right } = layout();

    drag(api, right, null);
    expect(overlayRefused(api, left, 'content', 'center')).toBe(true);
    expect(overlayRefused(api, left, 'content', 'left')).toBe(false);
  });

  it('prevents the drop too, so the layout stays as it was', () => {
    const { a, c, second, api, left } = layout();
    const prevented: boolean[] = [];
    const stop = api.onWillDrop((e) => prevented.push(e.defaultPrevented));
    const drop = left.model as unknown as {
      handleDropEvent(type: 'content' | 'header', e: Event, position: Place, index?: number): void;
    };

    drag(api, api.getPanel(second)!.group, second);
    drop.handleDropEvent('content', new Event('drop'), 'center');
    drop.handleDropEvent('header', new Event('drop'), 'center', 0);

    expect(prevented).toEqual([true, true]);
    expect(order()).toEqual([a.id, c.id, second]);
    expect(ws.groupCount()).toBe(2);
    stop.dispose();
  });

  it("leaves a drag that another dockview started to that dockview", () => {
    const { second, api, left, right } = layout();

    LocalSelectionTransfer.getInstance<PanelTransfer>().setData(
      [new PanelTransfer('another-dockview', right.id, second)],
      PanelTransfer.prototype,
    );

    expect(overlayRefused(api, left, 'content', 'center')).toBe(false);
  });

  it('lets a view move along its own strip when an older layout put two views of its doc there', () => {
    const a = fileDoc('a.md');
    const stand = fileDoc('stand-in.md');
    ws.openDoc(a);
    ws.openDoc(stand, { referenceId: a.id });
    const panel2 = viewPanelId(a.id, 2);
    const saved = JSON.parse(JSON.stringify(ws.toJSON()).replaceAll(`"${stand.id}"`, `"${panel2}"`));
    saved.panels[panel2].params.docId = a.id;
    docs.delete(stand.id);
    ws.fromJSON(saved);
    const api = (ws as unknown as { api: DockviewApi }).api;
    const group = api.getPanel(a.id)!.group;
    expect(api.getPanel(panel2)!.group).toBe(group);

    drag(api, group, panel2);

    expect(overlayRefused(api, group, 'tab', 'center')).toBe(false);
    expect(overlayRefused(api, group, 'header_space', 'center')).toBe(false);
  });
});

// Real pointer drags through dockview, with jsdom's missing hit-testing faked (Ruling 39).
describe('pointer tab drag (M5.1)', () => {
  let hit: ReturnType<typeof fakeHitTest>;
  const apiOf = () => (ws as unknown as { api: DockviewApi }).api;
  const tab = (panelId: string) => host.querySelector(`.lintel-tab[data-panel-id="${CSS.escape(panelId)}"]`)!;
  const content = (group: DockviewGroupPanel) => group.element.querySelector('.dv-content-container')!;
  const groupOf = (panelId: string) => apiOf().getPanel(panelId)!.group;
  const idsIn = (group: DockviewGroupPanel) => group.panels.map((p) => p.id);

  // Press, then move past dockview's 5 px threshold with nothing under the pointer.
  function startDrag(source: Element): void {
    source.dispatchEvent(mouse('pointerdown', 10, 10));
    hit.under(null);
    window.dispatchEvent(mouse('pointermove', 30, 10));
  }

  function moveOver(target: Element, x: number, y: number): void {
    hit.under(target);
    window.dispatchEvent(mouse('pointermove', x, y));
  }

  // Every element is a 100 px square: x 10 is a tab's left half, 50,50 a group's centre, 97 its right edge.
  function dragTo(source: Element, target: Element, x: number, y: number): void {
    startDrag(source);
    moveOver(target, x, y);
    window.dispatchEvent(mouse('pointerup', x, y));
    hit.under(null);
  }

  function click(target: Element, x: number, y: number): void {
    hit.under(target);
    target.dispatchEvent(mouse('pointerdown', x, y));
    window.dispatchEvent(mouse('pointerup', x, y));
    hit.under(null);
  }

  // a and c on the left; a's second view on the right.
  function layout() {
    const [a, c] = ['a.md', 'c.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(c);
    const second = ws.split(a.id, 'right')!;
    return { a, c, second, left: groupOf(a.id), right: groupOf(second) };
  }

  beforeEach(() => {
    hit = fakeHitTest();
  });

  afterEach(() => {
    hit.under(null);
    // A drag a test left open would leak into the next.
    window.dispatchEvent(mouse('pointercancel', 0, 0));
    hit.undo();
  });

  it('makes dockview drag tabs with pointer events, not HTML5 drag (spec: Drag implementation)', () => {
    ws.openDoc(fileDoc('a.md'));

    expect(apiOf().dndCapabilities).toEqual({ html5: false, pointer: true, pointerHandlesMouse: true });
    expect(host.querySelector<HTMLElement>('.dv-tab')!.draggable).toBe(false);
  });

  it('reorders a tab within its strip', () => {
    const { a, c, left } = layout();

    dragTo(tab(c.id), tab(a.id), 10, 50);

    expect(idsIn(left)).toEqual([c.id, a.id]);
  });

  it("moves a tab to another group's centre", () => {
    const { c, second, right } = layout();

    dragTo(tab(c.id), content(right), 50, 50);

    expect(idsIn(right)).toEqual([second, c.id]);
    expect(ws.groupCount()).toBe(2);
  });

  it("drops a tab on a group's split edge as a new group", () => {
    const { a, c, second, right } = layout();

    dragTo(tab(c.id), content(right), 97, 50);

    expect(ws.groupCount()).toBe(3);
    expect(idsIn(groupOf(c.id))).toEqual([c.id]);
    expect(ws.panelIdsInOrder()).toEqual([a.id, second, c.id]);
  });

  it('keeps pinned tabs first after a tab is dragged in front of them', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    ws.setPinned(a.id, true);

    // Dropped left of a, c is sorted back behind it, still in front of b.
    dragTo(tab(c.id), tab(a.id), 10, 50);

    expect(ws.docIdsInOrder()).toEqual([a.id, c.id, b.id]);
  });

  it('tells the moved pane to restore its scroll', () => {
    const { c, right } = layout();
    const moved = vi.fn();
    host.querySelector(`[data-doc-pane="${c.id}"]`)!.addEventListener(PANE_MOVED, moved);

    dragTo(tab(c.id), content(right), 50, 50);

    expect(moved).toHaveBeenCalled();
  });

  it('refuses a second view of a doc dragged onto the group showing its first view, on the content or a tab', () => {
    const { a, c, second, left } = layout();
    const refused: boolean[] = [];
    const stop = apiOf().onWillShowOverlay((e) => refused.push(e.defaultPrevented));

    dragTo(tab(second), content(left), 50, 50);
    dragTo(tab(second), tab(a.id), 10, 50);

    expect(refused.length).toBeGreaterThanOrEqual(2);
    expect(refused.every(Boolean)).toBe(true);
    expect(host.querySelector('.dv-drop-target-dropzone')).toBeNull();
    expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, second]);
    stop.dispose();
  });

  describe('cancel (Rulings 39, 43)', () => {
    // A lost pointerup must not leave the tab to drop on a later click.
    const cancels: [string, () => void][] = [
      ['Escape', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
      ['the window losing focus', () => window.dispatchEvent(new Event('blur'))],
      // Ctrl+click on macOS: the native tab menu can take the release.
      ['a context menu', () => document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))],
      ['a move with no button held', () => window.dispatchEvent(mouse('pointermove', 60, 60, { buttons: 0 }))],
    ];
    const escape = () => {
      const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.body.dispatchEvent(e);
      return e;
    };
    // Whether each overlay shown was refused: one accepted entry means the drag is live.
    let overlays: boolean[];
    let stop: { dispose(): void };

    beforeEach(() => {
      overlays = [];
      stop = apiOf().onWillShowOverlay((e) => overlays.push(e.defaultPrevented));
    });

    afterEach(() => stop.dispose());

    it.each(cancels)('drops nothing on the next click after %s cancels a tab drag', (_name, cancel) => {
      const { a, c, second, right } = layout();

      startDrag(tab(c.id));
      moveOver(content(right), 50, 50);
      expect(overlays).toEqual([false]);
      cancel();
      moveOver(content(right), 50, 50);
      click(content(right), 50, 50);

      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, second]);
      expect(host.querySelector('.dv-drop-target-dropzone')).toBeNull();
    });

    it.each(cancels)('drops nothing on the next click after %s cancels a group drag', (_name, cancel) => {
      const [a, c] = ['a.md', 'c.md'].map(fileDoc);
      ws.openDoc(a);
      ws.openDoc(c, { referenceId: a.id, direction: 'right' });
      const strip = groupOf(c.id).element.querySelector('.dv-void-container')!;

      startDrag(strip);
      moveOver(content(groupOf(a.id)), 50, 50);
      expect(overlays).toEqual([false]);
      cancel();
      moveOver(content(groupOf(a.id)), 50, 50);
      click(content(groupOf(a.id)), 50, 50);

      expect(ws.groupCount()).toBe(2);
      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id]);
    });

    // dockview starts the drag on any later move past 5 px, button held or not; the next move finds the target.
    const startHover = () => {
      hit.under(null);
      window.dispatchEvent(mouse('pointermove', 30, 10));
    };
    it.each(cancels)('drops nothing on the next click after %s ends a tab press whose release was lost before the drag began', (_name, cancel) => {
      const { a, c, second, right } = layout();

      tab(c.id).dispatchEvent(mouse('pointerdown', 10, 10));
      window.dispatchEvent(mouse('pointermove', 12, 10));
      cancel();
      startHover();
      moveOver(content(right), 50, 50);
      click(content(right), 50, 50);

      expect(overlays).toEqual([]);
      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, second]);
    });

    it.each(cancels)('drops nothing on the next click after %s ends a strip press whose release was lost before the drag began', (_name, cancel) => {
      const [a, c] = ['a.md', 'c.md'].map(fileDoc);
      ws.openDoc(a);
      ws.openDoc(c, { referenceId: a.id, direction: 'right' });

      groupOf(c.id).element.querySelector('.dv-void-container')!.dispatchEvent(mouse('pointerdown', 10, 10));
      window.dispatchEvent(mouse('pointermove', 12, 10));
      cancel();
      startHover();
      moveOver(content(groupOf(a.id)), 50, 50);
      click(content(groupOf(a.id)), 50, 50);

      expect(overlays).toEqual([]);
      expect(ws.groupCount()).toBe(2);
    });

    it('drags again normally after a cancel', () => {
      const { c, second, right } = layout();

      startDrag(tab(c.id));
      window.dispatchEvent(new Event('blur'));
      dragTo(tab(c.id), content(right), 50, 50);

      expect(idsIn(right)).toEqual([second, c.id]);
    });

    it('keeps Escape from other handlers, and prevents its default, only while a drag is under way', () => {
      const { a, c, second, right } = layout();
      const seen = vi.fn();
      document.addEventListener('keydown', seen);

      expect(escape().defaultPrevented).toBe(false);
      dragTo(tab(c.id), tab(a.id), 10, 50);
      expect(escape().defaultPrevented).toBe(false);
      expect(seen).toHaveBeenCalledTimes(2);

      startDrag(tab(c.id));
      moveOver(content(right), 50, 50);
      expect(escape().defaultPrevented).toBe(true);
      window.dispatchEvent(mouse('pointerup', 50, 50));

      expect(seen).toHaveBeenCalledTimes(2);
      expect(idsIn(right)).toEqual([second]);
      document.removeEventListener('keydown', seen);
    });

    it('leaves Escape alone while a right button is held on a tab', () => {
      const { c } = layout();

      tab(c.id).dispatchEvent(mouse('pointerdown', 10, 10, { button: 2, buttons: 2 }));

      expect(escape().defaultPrevented).toBe(false);
    });

    it('forgets a drag the browser cancels, so the next Escape reaches other handlers', () => {
      const { c, right } = layout();

      startDrag(tab(c.id));
      moveOver(content(right), 50, 50);
      window.dispatchEvent(mouse('pointercancel', 50, 50));

      expect(escape().defaultPrevented).toBe(false);
    });

    it('stops listening on the window once disposed', () => {
      const otherHost = document.createElement('div');
      document.body.append(otherHost);
      const other = new Workspace(otherHost);
      const d = fileDoc('d.md');
      other.openDoc(d);
      const otherTab = otherHost.querySelector(`.lintel-tab[data-panel-id="${d.id}"]`)!;

      otherTab.dispatchEvent(mouse('pointerdown', 10, 10));
      hit.under(null);
      window.dispatchEvent(mouse('pointermove', 30, 10));
      other.dispose();
      otherHost.remove();

      expect(escape().defaultPrevented).toBe(false);
    });

    // Ruling 45: each of these would end a drag that another, disposed Workspace still tracks.
    it.each(cancels.slice(1))('stops listening for %s once disposed', (_name, cancel) => {
      const otherHost = document.createElement('div');
      document.body.append(otherHost);
      const other = new Workspace(otherHost);
      const d = fileDoc('d.md');
      other.openDoc(d);
      otherHost
        .querySelector(`.lintel-tab[data-panel-id="${d.id}"]`)!
        .dispatchEvent(mouse('pointerdown', 10, 10));
      hit.under(null);
      window.dispatchEvent(mouse('pointermove', 30, 10));
      other.dispose();
      otherHost.remove();
      const cancelled = vi.fn();
      window.addEventListener('pointercancel', cancelled);

      cancel();
      window.removeEventListener('pointercancel', cancelled);

      expect(cancelled).not.toHaveBeenCalled();
    });

    it('ends the drag quietly when the dragged tab closes during it', async () => {
      const { a, c, second, right } = layout();
      const errors = vi.fn((e: ErrorEvent) => e.preventDefault());
      window.addEventListener('error', errors);

      startDrag(tab(c.id));
      moveOver(content(right), 50, 50);
      await ws.closeView(c.id);
      window.dispatchEvent(mouse('pointerup', 50, 50));
      window.removeEventListener('error', errors);

      expect(errors).not.toHaveBeenCalled();
      expect(ws.panelIdsInOrder()).toEqual([a.id, second]);
      expect(escape().defaultPrevented).toBe(false);
    });
  });

  describe('drag out of the window (M5.2)', () => {
    // jsdom's window is 1024x768; x -40 is left of it. The screen point is what the OS reports.
    const OUT = { x: -40, y: 300 };
    const SCREEN = { screenX: 960, screenY: 500 };
    let outside: Mock<(panelId: string, screen: { x: number; y: number }) => void>;
    let stop: () => void;

    function releaseOutside(): void {
      hit.under(null);
      window.dispatchEvent(mouse('pointermove', OUT.x, OUT.y, SCREEN));
      window.dispatchEvent(mouse('pointerup', OUT.x, OUT.y, SCREEN));
    }

    beforeEach(() => {
      outside = vi.fn();
      stop = ws.onDragOutside(outside);
    });

    afterEach(() => stop());

    it('reports a tab released outside the window, with its screen point, and moves nothing here', () => {
      const { a, c, second, right } = layout();

      startDrag(tab(c.id));
      moveOver(content(right), 50, 50);
      releaseOutside();

      expect(outside).toHaveBeenCalledExactlyOnceWith(c.id, { x: 960, y: 500 });
      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, second]);
    });

    it('drops nothing on the target hovered last when the release comes outside with no move first', () => {
      const { a, c, second, right } = layout();

      startDrag(tab(c.id));
      moveOver(content(right), 50, 50);
      window.dispatchEvent(mouse('pointerup', OUT.x, OUT.y, SCREEN));

      expect(outside).toHaveBeenCalledOnce();
      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, second]);
      expect(host.querySelector('.dv-drop-target-dropzone')).toBeNull();
    });

    it('reports a later view by its own panel id', () => {
      const { second } = layout();

      startDrag(tab(second));
      releaseOutside();

      expect(outside).toHaveBeenCalledWith(second, { x: 960, y: 500 });
    });

    it('reports nothing for a release inside the window but off the dock', () => {
      const { a, c, second } = layout();

      startDrag(tab(c.id));
      hit.under(null);
      window.dispatchEvent(mouse('pointerup', 500, 300, SCREEN));

      expect(outside).not.toHaveBeenCalled();
      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, second]);
    });

    it('reports nothing when a whole group is dragged out (Ruling 42)', () => {
      const [a, c] = ['a.md', 'c.md'].map(fileDoc);
      ws.openDoc(a);
      ws.openDoc(c, { referenceId: a.id, direction: 'right' });

      startDrag(groupOf(c.id).element.querySelector('.dv-void-container')!);
      releaseOutside();

      expect(outside).not.toHaveBeenCalled();
      expect(ws.groupCount()).toBe(2);
    });

    // Ruling 50: hovering a group's centre would merge the two; its left edge would swap them.
    it.each([
      ['centre', 50],
      ['left edge', 3],
    ])("drops a whole group nowhere when it is flicked out from another group's %s", (_name, x) => {
      const [a, c] = ['a.md', 'c.md'].map(fileDoc);
      ws.openDoc(a);
      ws.openDoc(c, { referenceId: a.id, direction: 'right' });

      startDrag(groupOf(c.id).element.querySelector('.dv-void-container')!);
      moveOver(content(groupOf(a.id)), x, 50);
      window.dispatchEvent(mouse('pointerup', OUT.x, OUT.y, SCREEN));

      expect(outside).not.toHaveBeenCalled();
      expect(ws.groupCount()).toBe(2);
      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id]);
    });

    it.each([
      ['right', 1024, 300],
      ['bottom', 500, 768],
    ])('counts a release on the first pixel past the window\'s %s edge as outside', (_name, x, y) => {
      const { c } = layout();

      startDrag(tab(c.id));
      hit.under(null);
      window.dispatchEvent(mouse('pointerup', x, y, SCREEN));

      expect(outside).toHaveBeenCalledOnce();
    });

    it('reports nothing when the browser cancels the drag outside the window', () => {
      const { c } = layout();

      startDrag(tab(c.id));
      window.dispatchEvent(mouse('pointercancel', OUT.x, OUT.y, SCREEN));

      expect(outside).not.toHaveBeenCalled();
    });

    it('reports nothing for a press released outside before the drag began', () => {
      const { c } = layout();

      tab(c.id).dispatchEvent(mouse('pointerdown', 10, 10));
      window.dispatchEvent(mouse('pointerup', OUT.x, OUT.y, SCREEN));

      expect(outside).not.toHaveBeenCalled();
    });

    // Ruling 46: a drag from another Lintel window crossing this one sends it a move with the button held.
    it("starts nothing and reports nothing for another window's drag passing over", () => {
      const { a, c, second, right } = layout();
      const overlays: boolean[] = [];
      const listener = apiOf().onWillShowOverlay((e) => overlays.push(e.defaultPrevented));

      moveOver(content(right), 50, 50);
      moveOver(content(right), 60, 60);
      releaseOutside();
      listener.dispose();

      expect(outside).not.toHaveBeenCalled();
      expect(overlays).toEqual([]);
      expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, second]);
    });

    it('reports a later drag after a cancelled one, and nothing once unlistened', () => {
      const { c } = layout();

      startDrag(tab(c.id));
      window.dispatchEvent(new Event('blur'));
      releaseOutside();
      expect(outside).not.toHaveBeenCalled();

      startDrag(tab(c.id));
      releaseOutside();
      expect(outside).toHaveBeenCalledOnce();

      stop();
      startDrag(tab(c.id));
      releaseOutside();
      expect(outside).toHaveBeenCalledOnce();
    });

    it('stops reporting once disposed', () => {
      const otherHost = document.createElement('div');
      document.body.append(otherHost);
      const other = new Workspace(otherHost);
      const d = fileDoc('d.md');
      other.openDoc(d);
      const fromOther = vi.fn();
      other.onDragOutside(fromOther);

      startDrag(otherHost.querySelector(`.lintel-tab[data-panel-id="${d.id}"]`)!);
      other.dispose();
      otherHost.remove();
      window.dispatchEvent(mouse('pointerup', OUT.x, OUT.y, SCREEN));

      expect(fromOther).not.toHaveBeenCalled();
    });
  });

  // The drop takes the pane out of the page, and its focus with it (Ruling 43).
  it.each([
    ['split', '.cm-content'],
    ['read', '.preview'],
  ] as const)('gives the dropped view keyboard focus in %s mode, so typing goes to it', async (mode, shown) => {
    const { c, right } = layout();
    c.mode = mode;
    ws.activate(c.id);
    const pane = () => host.querySelector(`[data-doc-pane="${c.id}"]`)!;
    // Lets the focus that activation gives go first.
    await new Promise((resolve) => setTimeout(resolve, 10));

    dragTo(tab(c.id), content(right), 50, 50);

    expect(groupOf(c.id)).toBe(right);
    await vi.waitFor(() => expect(document.activeElement).toBe(pane().querySelector(shown)));
  });
});

// The outline is one column beside the dock (spec item 7); App.test.ts pins where it goes.
describe('Workspace and the outline (spec item 7)', () => {
  it('puts no outline inside any pane, with one group or several', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    ws.split(b.id, 'below');
    await vi.waitFor(() => expect(host.querySelectorAll('[data-doc-pane] .preview')).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();

    expect(host.querySelector('nav[aria-label="Outline"]')).toBeNull();
  });
});

describe('Workspace layout changes', () => {
  it('reports splits, tab switches and closes until unlistened', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    const changed = vi.fn();
    const stop = ws.onLayoutChange(changed);

    ws.split(b.id, 'right');
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    ws.activate(a.id);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));

    stop();
    await ws.closeDoc(b.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

// The outline's own presses and focus are pinned beside a real Workspace in App.test.ts.
describe('Workspace groups under the pointer (Ruling 195)', () => {
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  };

  // a on the left; b on the right and active.
  async function twoGroups() {
    const a = fileDoc('a.md');
    const b = createDoc({ path: '/notes/b.md', raw: '# B\n\ntext\n\n## Two\n', hash: 'h', mode: 'split' });
    ws.openDoc(a);
    ws.openDoc(b, { referenceId: a.id, direction: 'right' });
    await vi.waitFor(() => expect(host.querySelectorAll('[data-doc-pane] .preview')).toHaveLength(2));
    return { a, b };
  }

  it("makes a group active on a press anywhere in its preview or editor, without moving focus", async () => {
    const { a, b } = await twoGroups();
    const press = (el: Element) =>
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    const before = document.activeElement;

    press(host.querySelector(`[data-doc-pane="${a.id}"] .preview`)!);
    expect(ws.activeDocId()).toBe(a.id);
    await settle();
    expect(document.activeElement).toBe(before);

    press(host.querySelector(`[data-doc-pane="${b.id}"] .cm-scroller`)!);
    expect(ws.activeDocId()).toBe(b.id);
  });
});

describe('live reload marks (M5.3)', () => {
  it("clears a doc's Updated mark when its tab becomes active, and only then", () => {
    const stop = followWorkspace(ws);
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    ws.openDoc(a);
    ws.openDoc(b);
    flushSync();
    a.external = 'updated';
    b.external = 'updated';
    flushSync();
    expect(tabFor(a.id).textContent).toContain('Updated');

    ws.activate(a.id);
    flushSync();

    expect(a.external).toBe('none');
    expect(b.external).toBe('updated');
    expect(tabFor(a.id).textContent).not.toContain('Updated');
    stop();
  });
});

describe('isVisible (Ruling 265)', () => {
  it("is true for each group's shown tab, whichever group is active", () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    const c = fileDoc('c.md');
    ws.openDoc(a);
    ws.openDoc(b);
    ws.openDoc(c);
    ws.split(c.id, 'right');
    ws.activate(a.id);
    flushSync();

    expect(ws.activeDocId()).toBe(a.id);
    expect([a, b, c].map((doc) => ws.isVisible(doc.id))).toEqual([true, false, true]);
    expect(ws.isVisible('no-such-doc')).toBe(false);
  });
});

describe('empty window (Ruling 2)', () => {
  it('lets clicks through the watermark box to the empty state under it', () => {
    // Dockview puts this full-size, z-index 1 box over the dock whenever no group is left.
    const box = host.querySelector<HTMLElement>('.dv-watermark-container');
    expect(box).not.toBeNull();
    expect(getComputedStyle(box!).zIndex).toBe('1');
    expect(getComputedStyle(box!).pointerEvents).toBe('none');
  });
});

// Built from a restored layout that names a second view, as a relaunch does.
describe('Workspace with two views of one doc (M4.1)', () => {
  // a's first view on the left, then `left`; on the right `right`, then a's second view.
  // With `sameGroup`, both of a's views are in one group.
  function twoViews({ left, right, sameGroup }: { left?: DocState; right?: DocState; sameGroup?: boolean } = {}) {
    const a = fileDoc('a.md');
    const stand = fileDoc('stand-in.md');
    ws.openDoc(a);
    if (left) ws.openDoc(left);
    if (sameGroup) {
      ws.openDoc(stand, { referenceId: a.id });
    } else if (right) {
      ws.openDoc(right, { referenceId: a.id, direction: 'right' });
      ws.openDoc(stand, { referenceId: right.id });
    } else {
      ws.openDoc(stand, { referenceId: a.id, direction: 'right' });
    }
    const panel2 = viewPanelId(a.id, 2);
    const layout = JSON.parse(JSON.stringify(ws.toJSON()).replaceAll(`"${stand.id}"`, `"${panel2}"`));
    layout.panels[panel2].params.docId = a.id;
    docs.delete(stand.id);
    ws.fromJSON(layout);
    flushSync();
    return { a, panel2 };
  }

  const tabOf = (panelId: string) => host.querySelector<HTMLElement>(`.lintel-tab[data-panel-id="${panelId}"]`);

  it('restores both views, each with its own tab and pane, and lists panels and docs apart', () => {
    const { a, panel2 } = twoViews();

    expect(ws.panelIdsInOrder()).toEqual([a.id, panel2]);
    expect(ws.docIdsInOrder()).toEqual([a.id]);
    expect(tabOf(panel2)?.dataset.docId).toBe(a.id);
    expect(tabOf(a.id)?.dataset.docId).toBe(a.id);
    expect(host.querySelector(`[data-doc-pane="${panel2}"] .cm-editor`)).not.toBeNull();
    expect(host.querySelector(`[data-doc-pane="${a.id}"] .cm-editor`)).not.toBeNull();
  });

  it('drops a restored view whose saved doc is not the doc its panel id names, so no blank pane is left (Ruling 32)', () => {
    const a = fileDoc('a.md');
    const stand = fileDoc('stand-in.md');
    ws.openDoc(a);
    ws.openDoc(stand, { referenceId: a.id, direction: 'right' });
    const panel2 = viewPanelId(a.id, 2);
    // Its params now name the doc `panel2`, which is not open.
    const layout = JSON.parse(JSON.stringify(ws.toJSON()).replaceAll(`"${stand.id}"`, `"${panel2}"`));
    docs.delete(stand.id);

    ws.fromJSON(layout);
    flushSync();

    expect(ws.panelIdsInOrder()).toEqual([a.id]);
    expect(tabOf(panel2)).toBeNull();
  });

  it('tells the active panel apart from the doc it shows', () => {
    const { a, panel2 } = twoViews();
    const seen: (string | null)[] = [];
    const stop = ws.onActiveChange((id) => seen.push(id));

    ws.activate(panel2);
    expect(ws.activePanelId()).toBe(panel2);
    expect(ws.activeDocId()).toBe(a.id);
    ws.activate(a.id);
    expect(seen).toEqual([panel2, a.id]);
    stop();
  });

  it("activateDoc and openDoc go to the doc's last active view", () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });

    ws.activate(panel2);
    ws.activate(c.id);
    ws.activateDoc(a.id);
    expect(ws.activePanelId()).toBe(panel2);

    ws.activate(a.id);
    ws.activate(c.id);
    ws.openDoc(a);
    expect(ws.activePanelId()).toBe(a.id);
    expect(ws.panelIdsInOrder()).toHaveLength(3);
  });

  it("openDoc on an open doc goes to its last active view, not its first", () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });
    ws.activate(panel2);
    ws.activate(c.id);

    ws.openDoc(a);

    expect(ws.activePanelId()).toBe(panel2);
  });

  it('remembers a view chosen by a press in its pane as the last active one', () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ left: c });
    ws.activate(a.id);
    host
      .querySelector(`[data-doc-pane="${panel2}"] .cm-scroller`)!
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    expect(ws.activePanelId()).toBe(panel2);
    ws.activate(c.id);

    ws.activateDoc(a.id);

    expect(ws.activePanelId()).toBe(panel2);
  });

  it("Close Others from a later view keeps the clicked doc's views and closes the rest of the group", async () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });

    await ws.closeOthers(panel2);

    expect(ws.panelIdsInOrder()).toEqual([a.id, panel2]);
    expect(docs.has(c.id)).toBe(false);
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it("refreshTab stores the doc's title for a later view", () => {
    const { a, panel2 } = twoViews();
    a.name = { kind: 'file', file: 'renamed.md' };

    ws.refreshTab(panel2);

    const panels = (ws.toJSON() as { panels: Record<string, { title?: string }> }).panels;
    expect(panels[panel2].title).toBe('renamed.md');
  });

  it("Delete on a later view's tab closes only that view", async () => {
    const { a, panel2 } = twoViews();

    tabOf(panel2)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(ws.panelIdsInOrder()).toEqual([a.id]));
    expect(docs.has(a.id)).toBe(true);
  });

  it('counts a doc as visible while any of its views is shown', () => {
    const c = fileDoc('c.md');
    const d = fileDoc('d.md');
    const { a, panel2 } = twoViews({ left: c, right: d });
    expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, d.id, panel2]);

    ws.activate(c.id);
    ws.activate(panel2);
    expect(ws.isVisible(a.id)).toBe(true);
    ws.activate(d.id);
    expect(ws.isVisible(a.id)).toBe(false);
    ws.activate(a.id);
    expect(ws.isVisible(a.id)).toBe(true);
  });

  it('sorts a pinned doc left in the group of each of its views', () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });
    expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, panel2]);

    ws.setPinned(a.id, true);

    expect(ws.panelIdsInOrder()).toEqual([a.id, panel2, c.id]);
  });

  it('closes every view of a doc with closeDoc', async () => {
    const { a } = twoViews();

    expect(await ws.closeDoc(a.id)).toBe(true);

    expect(ws.panelIdsInOrder()).toEqual([]);
  });

  it('selects the clicked view, and a press in a pane activates that view', async () => {
    const { a, panel2 } = twoViews();
    ws.activate(a.id);

    tabOf(panel2)!.click();
    expect(ws.activePanelId()).toBe(panel2);

    host
      .querySelector(`[data-doc-pane="${a.id}"] .cm-scroller`)!
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    expect(ws.activePanelId()).toBe(a.id);
  });

  it('clears the Updated mark when a later view of the doc becomes active', () => {
    const stop = followWorkspace(ws);
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });
    ws.activate(c.id);
    a.external = 'updated';

    ws.activate(panel2);

    expect(a.external).toBe('none');
    stop();
  });
});

// Spec items 11 and 12; Ruling 31.
describe('Workspace views of one buffer (M4.2)', () => {
  function twoViews({ right, sameGroup }: { right?: DocState; sameGroup?: boolean } = {}) {
    const a = fileDoc('a.md');
    const stand = fileDoc('stand-in.md');
    ws.openDoc(a);
    if (sameGroup) {
      ws.openDoc(stand, { referenceId: a.id });
    } else if (right) {
      ws.openDoc(right, { referenceId: a.id, direction: 'right' });
      ws.openDoc(stand, { referenceId: right.id });
    } else {
      ws.openDoc(stand, { referenceId: a.id, direction: 'right' });
    }
    const panel2 = viewPanelId(a.id, 2);
    const layout = JSON.parse(JSON.stringify(ws.toJSON()).replaceAll(`"${stand.id}"`, `"${panel2}"`));
    layout.panels[panel2].params.docId = a.id;
    docs.delete(stand.id);
    ws.fromJSON(layout);
    flushSync();
    return { a, panel2 };
  }

  const tabOf = (panelId: string) => host.querySelector<HTMLElement>(`.lintel-tab[data-panel-id="${panelId}"]`);
  const editorOf = (panelId: string) =>
    EditorView.findFromDOM(host.querySelector<HTMLElement>(`[data-doc-pane="${panelId}"] .cm-editor`)!)!;

  function pressClose(panelId: string): void {
    const close = tabOf(panelId)!.querySelector('.close')!;
    close.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    close.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0 }));
  }

  function type(view: EditorView, text: string): void {
    const at = view.state.doc.length;
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' });
  }

  it('shows typing in either view in the other and in doc.text', () => {
    const { a, panel2 } = twoViews();

    type(editorOf(a.id), 'one');
    type(editorOf(panel2), ' two');

    expect(editorOf(a.id).state.doc.toString()).toBe('# a.md\none two');
    expect(editorOf(panel2).state.doc.toString()).toBe('# a.md\none two');
    expect(a.text).toBe('# a.md\none two');
  });

  it("the tab X on a later view closes only that view, with no prompt though the doc is unsaved", async () => {
    const { a, panel2 } = twoViews();
    type(editorOf(panel2), 'edit');

    pressClose(panel2);

    await vi.waitFor(() => expect(ws.panelIdsInOrder()).toEqual([a.id]));
    expect(docs.has(a.id)).toBe(true);
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('the tab X on the first view closes only it; the other view keeps the text and the full history', async () => {
    const { a, panel2 } = twoViews();
    type(editorOf(a.id), 'one');
    type(editorOf(a.id), '\n\ntwo');

    pressClose(a.id);

    await vi.waitFor(() => expect(ws.panelIdsInOrder()).toEqual([panel2]));
    expect(messageDialog).not.toHaveBeenCalled();
    const left = editorOf(panel2);
    expect(left.state.doc.toString()).toBe('# a.md\none\n\ntwo');
    const undoKey = () => runScopeHandlers(left, new KeyboardEvent('keydown', { key: 'z', keyCode: 90, ctrlKey: true }), 'editor');
    undoKey();
    undoKey();
    expect([left.state.doc.toString(), a.text]).toEqual(['# a.md\n', '# a.md\n']);
  });

  it('Backspace on the first view\'s tab closes only that view', async () => {
    const { a, panel2 } = twoViews();

    tabOf(a.id)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(ws.panelIdsInOrder()).toEqual([panel2]));
    expect(docs.has(a.id)).toBe(true);
  });

  it('closeView on the last view runs the unsaved-changes prompt (spec item 12)', async () => {
    const { a, panel2 } = twoViews();
    type(editorOf(a.id), 'edit');
    expect(await ws.closeView(panel2)).toBe(true);
    messageDialog.mockResolvedValue('Cancel');

    expect(await ws.closeView(a.id)).toBe(false);

    expect(messageDialog).toHaveBeenCalledTimes(1);
    expect(ws.panelIdsInOrder()).toEqual([a.id]);
    messageDialog.mockResolvedValue("Don't Save");
    expect(await ws.closeView(a.id)).toBe(true);
    expect(ws.panelIdsInOrder()).toEqual([]);
    expect(docs.has(a.id)).toBe(false);
  });

  it("Close All on a group closes its views but not a doc whose other view stays open, with no prompt for it", async () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });
    type(editorOf(a.id), 'edit');

    await ws.closeAll(panel2);

    expect(ws.panelIdsInOrder()).toEqual([a.id]);
    expect(docs.has(a.id)).toBe(true);
    expect(docs.has(c.id)).toBe(false);
    expect(messageDialog).not.toHaveBeenCalled();
    expect(editorOf(a.id).state.doc.toString()).toBe('# a.md\nedit');
  });

  it("Close Others from another doc's tab closes a later view only, keeping its doc", async () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });

    await ws.closeOthers(c.id);

    expect(ws.panelIdsInOrder()).toEqual([a.id, c.id]);
    expect(docs.has(a.id)).toBe(true);
  });

  it('Close Others from one view closes the other view of its doc in the same group, with no prompt', async () => {
    const { a, panel2 } = twoViews({ sameGroup: true });
    // A group keeps only its shown tab's pane in the page.
    ws.activate(a.id);
    type(editorOf(a.id), 'edit');

    await ws.closeOthers(panel2);

    expect(ws.panelIdsInOrder()).toEqual([panel2]);
    expect(docs.has(a.id)).toBe(true);
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it("forgets a closed view as its doc's last active one, so a later view with its id is not preferred", async () => {
    const c = fileDoc('c.md');
    const { a, panel2 } = twoViews({ right: c });
    ws.activate(c.id);
    const layout = ws.toJSON();
    ws.activate(panel2);
    ws.activate(c.id);
    await ws.closeView(panel2);

    // The same layout again, with c still the shown tab of its group: a~2 is back but never chosen.
    ws.fromJSON(layout);
    flushSync();
    ws.activate(c.id);
    ws.activateDoc(a.id);

    expect(ws.activePanelId()).toBe(a.id);
  });

  it('Close Tabs to the Right closes a later view of a doc shown elsewhere, with no prompt', async () => {
    const c = fileDoc('c.md');
    const { a } = twoViews({ right: c });
    type(editorOf(a.id), 'edit');

    await ws.closeToSide(c.id, 'right');

    expect(ws.panelIdsInOrder()).toEqual([a.id, c.id]);
    expect(docs.has(a.id)).toBe(true);
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('Close Tabs to the Left from one view closes the other view of its doc in the same group, with no prompt', async () => {
    const { a, panel2 } = twoViews({ sameGroup: true });
    ws.activate(a.id);
    type(editorOf(a.id), 'edit');

    await ws.closeToSide(panel2, 'left');

    expect(ws.panelIdsInOrder()).toEqual([panel2]);
    expect(docs.has(a.id)).toBe(true);
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('Close All on a group holding every view of a doc closes the doc, prompting once', async () => {
    const { a } = twoViews({ sameGroup: true });
    ws.activate(a.id);
    type(editorOf(a.id), 'edit');
    messageDialog.mockResolvedValue("Don't Save");

    await ws.closeAll(a.id);

    expect(ws.panelIdsInOrder()).toEqual([]);
    expect(docs.has(a.id)).toBe(false);
    expect(messageDialog).toHaveBeenCalledTimes(1);
  });
});

describe('tab names (spec item 1)', () => {
  const tabNamed = (name: string) => within(host).getByRole('tab', { name });
  const dockview = () => (ws as unknown as { api: DockviewApi }).api;

  it('names a pinned tab with unsaved edits by its state, and updates the name on save', async () => {
    const a = fileDoc('notes.md');
    ws.openDoc(a);
    ws.setPinned(a.id, true);
    a.text = 'edited';
    await tick();

    expect(tabNamed('notes.md, pinned, unsaved changes')).toBe(host.querySelector('.dv-tab'));

    a.savedText = a.text;
    await tick();
    expect(tabNamed('notes.md, pinned')).toBeTruthy();
  });

  it('adds the badge each tab shows', async () => {
    const [u, d, c] = ['u.md', 'd.md', 'c.md'].map(fileDoc);
    for (const doc of [u, d, c]) ws.openDoc(doc);
    u.external = 'updated';
    d.external = 'deleted';
    c.external = 'conflict';
    await tick();

    expect(tabNamed('u.md, updated')).toBeTruthy();
    expect(tabNamed('d.md, unsaved changes, deleted on disk')).toBeTruthy();
    expect(tabNamed('c.md, changed on disk')).toBeTruthy();
  });

  // Save As sets the title, awaits, then calls refreshTab; dockview then writes the bare title.
  it('keeps the full name after a rename through refreshTab', async () => {
    const a = createDoc({ path: null, raw: '', hash: '', mode: 'split' });
    ws.openDoc(a);
    ws.setPinned(a.id, true);
    await tick();
    a.name = { kind: 'file', file: 'saved.md' };
    await tick();

    ws.refreshTab(a.id);
    await tick();

    expect(tabNamed('saved.md, pinned')).toBeTruthy();
  });

  it('keeps the full name when the tab moves to another group', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    ws.setPinned(b.id, true);
    await tick();

    const panel = dockview().getPanel(b.id)!;
    panel.api.moveTo({ group: panel.group, position: 'right' });
    await tick();

    expect(tabNamed('b.md, pinned')).toBeTruthy();
  });

  it('keeps the full name when the tab moves into a group that is already open (Ruling 198)', async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    ws.openDoc(c, { referenceId: a.id, direction: 'right' });
    ws.setPinned(b.id, true);
    await tick();
    const panel = dockview().getPanel(b.id)!;
    const other = dockview().getPanel(c.id)!.group;
    expect(other).not.toBe(panel.group);

    panel.api.moveTo({ group: other });
    await tick();

    expect(dockview().getPanel(b.id)!.group).toBe(other);
    expect(tabNamed('b.md, pinned')).toBeTruthy();
  });

  it('keeps the full name when pinning moves the tab to the front', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    ws.openDoc(a);
    ws.openDoc(b);
    await tick();

    ws.setPinned(b.id, true);
    await tick();

    expect(ws.docIdsInOrder()).toEqual([b.id, a.id]);
    expect(tabNamed('b.md, pinned')).toBeTruthy();
  });

  // Ruling 168: a move within a group builds a new tab with the bare title, and the doc does not change.
  it('keeps the full name when a tab moves within its group', async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    c.text = 'edited';
    await tick();

    dockview().getPanel(c.id)!.api.moveTo({ index: 0 });
    await tick();

    expect(ws.docIdsInOrder()).toEqual([c.id, a.id, b.id]);
    expect(tabNamed('c.md, unsaved changes')).toBeTruthy();
  });

  it('names again only the tab that moved', async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    for (const doc of [a, b, c]) ws.openDoc(doc);
    a.text = 'edited';
    await tick();
    // The group's own label changes on a move too; count only tab writes.
    const written: (string | undefined)[] = [];
    const note = (records: MutationRecord[]) => {
      for (const { target } of records) {
        if ((target as HTMLElement).matches('.dv-tab')) written.push((target as HTMLElement).dataset.tabPanelId);
      }
    };
    const observer = new MutationObserver(note);
    observer.observe(host, { subtree: true, attributeFilter: ['aria-label'] });
    onTestFinished(() => observer.disconnect());

    dockview().getPanel(c.id)!.api.moveTo({ index: 0 });
    await tick();
    note(observer.takeRecords());

    expect(written).toEqual([c.id]);
    expect(tabNamed('a.md, unsaved changes')).toBeTruthy();
  });

  it('keeps the full name of a pinned tab that unpinning another moves', async () => {
    const [p1, p2] = ['p1.md', 'p2.md'].map(fileDoc);
    ws.openDoc(p1);
    ws.openDoc(p2);
    ws.setPinned(p1.id, true);
    ws.setPinned(p2.id, true);
    p2.text = 'edited';
    await tick();

    ws.setPinned(p1.id, false);
    await tick();

    expect(ws.docIdsInOrder()).toEqual([p2.id, p1.id]);
    expect(tabNamed('p2.md, pinned, unsaved changes')).toBeTruthy();
  });

  it('names the tabs of a restored layout', async () => {
    const a = fileDoc('a.md');
    ws.openDoc(a);
    ws.setPinned(a.id, true);
    const layout = ws.toJSON();

    ws.fromJSON(layout);
    await tick();

    expect(tabNamed('a.md, pinned')).toBeTruthy();
  });

  // Earlier sessions must still load, so dockview keeps storing the bare title.
  it('stores the bare title in the saved layout', async () => {
    const a = fileDoc('notes.md');
    ws.openDoc(a);
    ws.setPinned(a.id, true);
    a.text = 'edited';
    a.name = { kind: 'file', file: 'renamed.md' };
    await tick();
    ws.refreshTab(a.id);
    await tick();

    const panels = (ws.toJSON() as { panels: Record<string, { title?: string }> }).panels;
    expect(panels[a.id].title).toBe('renamed.md');
  });

  // Ruling 150: the overflow list builds a second renderer per row, in a wrapper with no role.
  describe('a tab renderer built by createTab', () => {
    function fakeApi(id: string) {
      const live = new Set<unknown>();
      const event = (listener: unknown) => {
        live.add(listener);
        return { dispose: () => live.delete(listener) };
      };
      return {
        api: { id, onDidTitleChange: event },
        containerApi: { onDidMovePanel: event },
        live,
      };
    }

    function build(docId: string, tabLocation: TabPartInitParameters['tabLocation'], wrapper: HTMLElement) {
      const renderer = (ws as unknown as { createTab(): ITabRenderer }).createTab();
      const { api, containerApi, live } = fakeApi(docId);
      renderer.init({ params: { docId }, api, containerApi, tabLocation } as unknown as TabPartInitParameters);
      wrapper.append(renderer.element);
      document.body.append(wrapper);
      onTestFinished(() => wrapper.remove());
      return { renderer, live };
    }

    it('drops its listeners on dispose', async () => {
      const a = fileDoc('a.md');
      const wrapper = Object.assign(document.createElement('div'), { className: 'dv-tab' });
      wrapper.setAttribute('role', 'tab');
      const { renderer, live } = build(a.id, 'header', wrapper);
      await tick();
      expect(live.size).toBeGreaterThan(0);

      renderer.dispose!();

      expect(live.size).toBe(0);
    });

    it('in the overflow list adds no label and no listeners', async () => {
      const a = fileDoc('a.md');
      a.pinned = true;
      const wrapper = Object.assign(document.createElement('div'), { className: 'dv-tab' });
      const { renderer, live } = build(a.id, 'headerOverflow', wrapper);
      await tick();

      expect(wrapper.hasAttribute('aria-label')).toBe(false);
      expect(live.size).toBe(0);
      renderer.dispose!();
    });
  });
});

describe('the tab overflow button', () => {
  const dockview = () => (ws as unknown as { api: DockviewApi }).api;

  // jsdom has no layout: each tab is 100 px wide, the strip `width` wide and scrolled by `scrollLeft`.
  function fakeStrip(group: DockviewGroupPanel, width: number, scrollLeft = 0): void {
    const strip = group.model.tabsListElement;
    const tabs = () => [...strip.querySelectorAll<HTMLElement>('.dv-tab')];
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: width });
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, get: () => tabs().length * 100 });
    strip.getBoundingClientRect = () => new DOMRect(0, 0, width, 40);
    tabs().forEach((tab, i) => (tab.getBoundingClientRect = () => new DOMRect(i * 100 - scrollLeft, 0, 100, 40)));
  }

  const scroll = (group: DockviewGroupPanel) => group.model.tabsListElement.dispatchEvent(new Event('scroll'));
  const button = (group: DockviewGroupPanel) =>
    group.element.querySelector<HTMLElement>('.dv-tabs-overflow-dropdown-root');

  function openTabs(n: number): DocState[] {
    const opened = Array.from({ length: n }, (_, i) => fileDoc(`${i + 1}.md`));
    for (const doc of opened) ws.openDoc(doc);
    return opened;
  }

  it('shows the number of tabs in the group, and keeps it as the strip scrolls', async () => {
    openTabs(20);
    await tick();
    const group = dockview().groups[0]!;

    // The last tab is in view: 17 of the 20 are not.
    fakeStrip(group, 300, 1700);
    scroll(group);
    await tick();
    expect(button(group)?.textContent).toBe('20');

    // Scrolled left: tabs 10 and 11 in full, 9 and 12 cut off.
    fakeStrip(group, 300, 950);
    scroll(group);
    await tick();
    expect(button(group)?.textContent).toBe('20');
    expect(button(group)?.getAttribute('role')).toBe('button');
    expect(button(group)?.getAttribute('aria-label')).toBe('20 tabs');
  });

  it('counts again as tabs close, and goes once they all fit', async () => {
    const opened = openTabs(5);
    await tick();
    const group = dockview().groups[0]!;
    fakeStrip(group, 300);
    scroll(group);
    await tick();
    expect(button(group)?.textContent).toBe('5');

    await ws.closeDoc(opened[0]!.id);
    await tick();
    expect(button(group)?.textContent).toBe('4');
    expect(button(group)?.getAttribute('aria-label')).toBe('4 tabs');

    await ws.closeDoc(opened[1]!.id);
    await tick();
    expect(button(group)).toBeNull();
  });

  it('counts each group on its own after a tab moves to a new group', async () => {
    const opened = openTabs(6);
    await tick();
    const first = dockview().groups[0]!;
    fakeStrip(first, 300);
    const panel = dockview().getPanel(opened[0]!.id)!;
    panel.api.moveTo({ group: first, position: 'right' });
    await tick();
    const second = dockview().getPanel(opened[0]!.id)!.group;
    expect(second).not.toBe(first);

    fakeStrip(first, 300);
    fakeStrip(second, 50);
    scroll(first);
    scroll(second);
    await tick();
    expect(button(first)?.textContent).toBe('5');
    expect(button(second)?.textContent).toBe('1');
    expect(button(second)?.getAttribute('aria-label')).toBe('1 tab');
  });

  it('lists every tab in the group, with the active one marked', async () => {
    const opened = openTabs(6);
    await tick();
    const group = dockview().groups[0]!;
    fakeStrip(group, 300, 300);
    scroll(group);
    await tick();

    button(group)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const rows = [...host.querySelectorAll<HTMLElement>('.dv-tabs-overflow-container .dv-tab')];
    expect(rows.map((row) => row.querySelector('.lintel-tab')?.getAttribute('data-doc-id'))).toEqual(
      opened.map((doc) => doc.id),
    );
    expect(host.querySelector('.dv-tabs-overflow-container .dv-active-tab .lintel-tab')?.getAttribute('data-doc-id')).toBe(
      opened[5]!.id,
    );
  });

  it('names the button in the UI language', async () => {
    onTestFinished(() => setUiLanguage('en'));
    openTabs(5);
    await tick();
    const group = dockview().groups[0]!;
    fakeStrip(group, 300);
    scroll(group);
    await tick();

    setUiLanguage('de');
    ws.refreshTabs();
    expect(button(group)?.getAttribute('aria-label')).toBe('5 Tabs');
  });
});
