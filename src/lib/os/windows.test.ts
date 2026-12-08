import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PhysicalPosition, PhysicalSize } from '@tauri-apps/api/dpi';
import { emit, emitTo, listen } from '@tauri-apps/api/event';
import { message } from '@tauri-apps/plugin-dialog';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { takeStartCursor, trackCursor } from '../docs/cursor.svelte';
import { docIdOfPanel, registerView, viewPanelId } from '../editor/views';
import {
  createDoc,
  docs,
  handoffsSettled,
  isDirty,
  removeDoc,
  saveDoc,
  untitledCounter,
  type DocState,
} from '../docs/store.svelte';
import {
  cancelHandoff,
  claimPath,
  completeHandoff,
  readTextFile,
  releasePath,
  transferPath,
  windowAt,
  writeTextFile,
} from '../ipc';
import { isMac } from './platform';
import { unknownWindowOptions } from '../../test/tauriWindowConfig';
import { DEFAULT_SETTINGS, settings } from '../settings/settings.svelte';
import { applyTheme } from '../theme/theme';
import { largeFileNotices, openPaths, setWorkspace } from './open';
import { ignoredWordsOf, ignoreWordInDoc } from '../spell/spellState.svelte';
import { Workspace } from '../layout/workspace';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { en } from '../i18n/en';
import { pseudoLocalize } from '../i18n/pseudo';
import {
  ADOPT_DOC,
  createAppWindow,
  DOC_ADOPTED,
  docWindowLabels,
  listenForAdoption,
  DOC_REFUSED,
  listenForDragOut,
  listenForReveal,
  openDocInNewWindow,
  openDocInWindow,
  refuseAdoptions,
  REVEAL_ANSWER,
  REVEAL_DOC,
  setRestoring,
  whenAdopted,
  WINDOW_READY,
  type AdoptDocEvent,
} from './windows';

type Listener = { event: string; handler: (e: { payload: unknown }) => void; options?: unknown };

const fake = vi.hoisted(() => ({
  listeners: [] as Listener[],
  created: [] as {
    label: string;
    options: Record<string, unknown>;
    destroy: ReturnType<typeof vi.fn>;
    setPosition: ReturnType<typeof vi.fn>;
  }[],
  // What the new window does: announce itself ready, and confirm it took the doc.
  announce: true,
  acknowledge: true,
  frame: true,
  cursor: vi.fn(),
  monitors: vi.fn(),
  focused: [] as string[],
  win: {
    label: 'main',
    isMinimized: vi.fn(async () => true),
    unminimize: vi.fn(async () => {}),
    show: vi.fn(async () => {}),
    setFocus: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    scaleFactor: vi.fn(async () => 2),
    innerSize: vi.fn(),
    outerSize: vi.fn(),
    outerPosition: vi.fn(),
    currentMonitor: vi.fn(),
  },
}));

function deliver(event: string, payload: unknown, label?: string): void {
  for (const l of [...fake.listeners]) {
    const target = (l.options as { target?: { label: string } } | undefined)?.target;
    if (l.event === event && (!target || label === undefined || target.label === label)) {
      l.handler({ payload: JSON.parse(JSON.stringify(payload)) });
    }
  }
}

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (event: string, handler: Listener['handler'], options?: unknown) => {
    const listener = { event, handler, options };
    fake.listeners.push(listener);
    return () => fake.listeners.splice(fake.listeners.indexOf(listener), 1);
  }),
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(),
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: Object.assign(vi.fn(function (this: Record<string, unknown>, label: string, options: Record<string, unknown>) {
    const destroy = vi.fn(async () => {});
    const setPosition = vi.fn(async () => {});
    fake.created.push({ label, options, destroy, setPosition });
    this.label = label;
    this.destroy = destroy;
    this.setPosition = setPosition;
    this.once = async (event: string, cb: () => void) => {
      if (event !== 'tauri://created') return;
      setTimeout(() => {
        cb();
        // The new page mounts and announces itself.
        if (fake.announce) setTimeout(() => deliver(WINDOW_READY, { label }), 0);
      }, 0);
    };
  }), {
    getByLabel: async (label: string) => ({ label, setFocus: async () => void fake.focused.push(label) }),
  }),
  getCurrentWebviewWindow: () => ({ setBackgroundColor: async () => {} }),
  getAllWebviewWindows: async () => [{ label: 'main' }, { label: 'settings' }, { label: 'w-1' }],
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => fake.win,
  currentMonitor: () => fake.win.currentMonitor(),
  cursorPosition: () => fake.cursor(),
  availableMonitors: () => fake.monitors(),
}));
vi.mock('./platform', async (original) => ({
  ...(await original<typeof import('./platform')>()),
  isMac: vi.fn(() => true),
}));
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
  setWindowAppearance: vi.fn(async () => {}),
  windowAt: vi.fn(async () => null),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), save: vi.fn() }));
vi.mock('./recent', () => ({ recordRecent: vi.fn() }));

const workspace = { openDoc: vi.fn(), activateDoc: vi.fn(), closeDoc: vi.fn(async () => true) };

function fileDoc(text = '# a\n'): DocState {
  return createDoc({ path: '/notes/a.md', raw: text, hash: 'h0', mode: 'split' });
}

function adoptEvent(): AdoptDocEvent {
  const call = vi.mocked(emitTo).mock.calls.find(([, event]) => event === ADOPT_DOC);
  if (!call) throw new Error('no adopt-doc event sent');
  return call[2] as AdoptDocEvent;
}

// This window: 1000x700 logical inside a 1000x728 frame at 100,50, on a 1440x900 screen.
function placeThisWindow(x = 100, y = 50) {
  fake.win.innerSize.mockResolvedValue(new PhysicalSize(2000, 1400));
  fake.win.outerSize.mockResolvedValue(new PhysicalSize(2000, 1456));
  fake.win.outerPosition.mockResolvedValue(new PhysicalPosition(x * 2, y * 2));
  fake.win.currentMonitor.mockResolvedValue({
    scaleFactor: 2,
    workArea: { position: new PhysicalPosition(0, 50), size: new PhysicalSize(2880, 1700) },
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const WRAPPED = /^⟦[^]*⟧$/u;
function inPseudoLanguage(): void {
  registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
  setUiLanguage('en-XA');
  onTestFinished(() => setUiLanguage('en'));
}

// Rust names this window under the point and gives the point back, as off macOS.
function found(label: string | null): void {
  vi.mocked(windowAt).mockReset();
  vi.mocked(windowAt).mockImplementation(async (x, y) => ({ label, x, y }));
}

function monitor(x: number, y: number, width: number, height: number, scaleFactor: number, menuBar = 0) {
  return {
    name: null,
    scaleFactor,
    position: new PhysicalPosition(x, y),
    size: new PhysicalSize(width, height),
    workArea: { position: new PhysicalPosition(x, y + menuBar), size: new PhysicalSize(width, height - menuBar) },
  };
}

// macOS: a 1440x900 pt Retina screen, menu bar 25 pt, and a 1x 1920x1080 screen to its right.
// tao gives each in its own pixels: points times that screen's scale.
const MAC_SCREENS = [monitor(0, 0, 2880, 1800, 2, 50), monitor(1440, 0, 1920, 1080, 1, 25)];
// Windows: the same screens laid out in physical pixels, with a 40 px task bar on each.
const PC_SCREENS = [
  { ...monitor(0, 0, 2880, 1800, 2), workArea: { position: new PhysicalPosition(0, 0), size: new PhysicalSize(2880, 1720) } },
  { ...monitor(2880, 0, 1920, 1080, 1), workArea: { position: new PhysicalPosition(2880, 0), size: new PhysicalSize(1920, 1040) } },
];

beforeEach(() => {
  docs.clear();
  untitledCounter.n = 0;
  largeFileNotices.clear();
  fake.listeners.length = 0;
  fake.created.length = 0;
  fake.announce = true;
  fake.acknowledge = true;
  fake.win.label = 'main';
  vi.mocked(emit).mockClear();
  vi.mocked(emitTo).mockReset();
  vi.mocked(emitTo).mockImplementation(async (label, event, payload) => {
    const sent = payload as AdoptDocEvent;
    if (event === ADOPT_DOC && fake.acknowledge) {
      setTimeout(() => deliver(DOC_ADOPTED, { label, docId: sent.doc.id }), 0);
    }
  });
  vi.mocked(listen).mockClear();
  vi.mocked(claimPath).mockReset();
  vi.mocked(claimPath).mockResolvedValue(null);
  vi.mocked(releasePath).mockReset();
  vi.mocked(releasePath).mockResolvedValue();
  vi.mocked(transferPath).mockReset();
  vi.mocked(transferPath).mockResolvedValue(7);
  vi.mocked(completeHandoff).mockReset();
  vi.mocked(completeHandoff).mockResolvedValue(true);
  vi.mocked(cancelHandoff).mockReset();
  vi.mocked(cancelHandoff).mockResolvedValue(true);
  vi.mocked(writeTextFile).mockReset();
  vi.mocked(message).mockReset();
  workspace.openDoc.mockReset();
  workspace.activateDoc.mockReset();
  workspace.closeDoc.mockClear();
  for (const fn of Object.values(fake.win)) if (typeof fn === 'function') fn.mockClear();
  placeThisWindow();
  fake.cursor.mockReset();
  fake.monitors.mockReset();
  fake.monitors.mockResolvedValue(MAC_SCREENS);
  fake.focused.length = 0;
  vi.mocked(isMac).mockReturnValue(true);
  found(null);
  refuseAdoptions(false);
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
  setWorkspace(workspace as unknown as Workspace);
});

// A hand-over left running would miss its answer once the next test clears the fake
// listeners, and hold that test's handoffsSettled for STEP_TIMEOUT_MS (Ruling 72).
afterEach(() => handoffsSettled());

describe('createAppWindow', () => {
  it('opens index.html hidden, in the theme and exact background of the app (Ruling 184)', async () => {
    settings.theme = 'dark';
    settings.palettes.dark.background = '#101418';
    applyTheme(settings);

    const win = await createAppWindow('w-1');

    expect(win.label).toBe('w-1');
    expect(fake.created[0]).toMatchObject({
      label: 'w-1',
      options: { url: '/', visible: false, theme: 'dark', backgroundColor: '#101418' },
    });
  });

  it('leaves the theme to the OS when the app follows it', async () => {
    settings.theme = 'system';
    await createAppWindow('w-1');
    expect(fake.created[0].options.theme).toBeUndefined();
  });

  it("opens at this window's size, 28 px right of and below it (Ruling 201)", async () => {
    await createAppWindow('w-1');
    expect(fake.created[0].options).toMatchObject({ x: 128, y: 78, width: 1000, height: 700 });
  });

  it('starts the cascade again at the edge of the screen, so the window stays on it', async () => {
    placeThisWindow(430, 220);
    await createAppWindow('w-1');
    expect(fake.created[0].options).toMatchObject({ x: 0, y: 25, width: 1000, height: 700 });
  });

  // create_webview_window refuses the whole call over one unknown key (Ruling 59).
  it.each([
    ['cascaded from this window', undefined, true, false],
    ['when this window\'s frame cannot be read', undefined, true, true],
    ['at a drop point on macOS', { x: 200, y: 100 }, true, false],
    ['at a drop point off macOS', { x: 3000, y: 1000 }, false, false],
  ])('sends only option keys Tauri accepts when it opens a window %s', async (_name, at, mac, noFrame) => {
    vi.mocked(isMac).mockReturnValue(mac);
    if (!mac) fake.monitors.mockResolvedValue(PC_SCREENS);
    if (noFrame) fake.win.innerSize.mockRejectedValueOnce(new Error('no frame'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await createAppWindow('w-1', at);

    expect(unknownWindowOptions(fake.created[0].options)).toEqual([]);
    logged.mockRestore();
  });

  it("opens at 1200x800 where the OS likes when this window's frame cannot be read", async () => {
    fake.win.innerSize.mockRejectedValueOnce(new Error('no frame'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await createAppWindow('w-1');

    expect(fake.created[0].options).toMatchObject({ width: 1200, height: 800 });
    expect(fake.created[0].options.x).toBeUndefined();
    logged.mockRestore();
  });
});

describe('openDocInNewWindow', () => {
  it('hands a dirty doc over whole: the unsaved buffer and the saved text', async () => {
    const doc = fileDoc('# saved\n');
    doc.text = '# saved\nnot saved yet\n';

    await openDocInNewWindow(doc.id);

    const [label, event] = vi.mocked(emitTo).mock.calls[0];
    expect(label).toMatch(/^w-[0-9a-f-]{36}$/);
    expect(fake.created[0].label).toBe(label);
    expect(event).toBe(ADOPT_DOC);
    const sent = adoptEvent().doc;
    expect(sent.text).toBe('# saved\nnot saved yet\n');
    expect(sent.savedText).toBe('# saved\n');
    expect(sent).toMatchObject({ id: doc.id, path: '/notes/a.md', title: 'a.md', mode: 'split', diskHash: 'h0' });
  });

  it('starts the hand-over in Rust and sends its id with the doc (Ruling 213)', async () => {
    const doc = fileDoc();

    await openDocInNewWindow(doc.id);

    const label = fake.created[0].label;
    expect(transferPath).toHaveBeenCalledWith('/notes/a.md', label);
    expect(adoptEvent().handoff).toBe(7);
    expect(cancelHandoff).not.toHaveBeenCalled();
    expect(vi.mocked(transferPath).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(emitTo).mock.invocationCallOrder[0],
    );
    expect(releasePath).not.toHaveBeenCalled();
  });

  it('removes the doc here without asking, before anything else can run', async () => {
    const doc = fileDoc();
    doc.text = 'dirty';

    await openDocInNewWindow(doc.id);

    expect(docs.has(doc.id)).toBe(false);
    expect(workspace.closeDoc).toHaveBeenCalledWith(doc.id);
    expect(workspace.closeDoc.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(transferPath).mock.invocationCallOrder[0],
    );
    expect(message).not.toHaveBeenCalled();
  });

  it('waits for the new window to say it is ready, ignoring other windows', async () => {
    fake.announce = false;
    const doc = fileDoc();

    const moving = openDocInNewWindow(doc.id);
    await vi.waitFor(() => expect(fake.created).toHaveLength(1));
    deliver(WINDOW_READY, { label: 'w-other' });
    await tick();
    expect(emitTo).not.toHaveBeenCalled();

    deliver(WINDOW_READY, { label: fake.created[0].label });
    await moving;
    expect(emitTo).toHaveBeenCalledOnce();
  });

  it('waits for a save of the doc that is running, and sends what it saved (Ruling 197)', async () => {
    const doc = fileDoc('# saved\n');
    doc.text = '# saving\n';
    let finish: (hash: string) => void = () => {};
    vi.mocked(writeTextFile).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    void saveDoc(doc.id);

    const moving = openDocInNewWindow(doc.id);
    await vi.waitFor(() => expect(fake.created).toHaveLength(1));
    await tick();
    await tick();
    expect(emitTo).not.toHaveBeenCalled();
    expect(docs.has(doc.id)).toBe(true);

    finish('h1');
    await moving;
    expect(adoptEvent().doc).toMatchObject({ text: '# saving\n', savedText: '# saving\n', diskHash: 'h1' });
  });

  it('closes the new window and sends nothing when the tab closed while it started (Ruling 200)', async () => {
    fake.announce = false;
    const doc = fileDoc();

    const moving = openDocInNewWindow(doc.id);
    await vi.waitFor(() => expect(fake.created).toHaveLength(1));
    removeDoc(doc.id);
    deliver(WINDOW_READY, { label: fake.created[0].label });
    await moving;

    expect(emitTo).not.toHaveBeenCalled();
    expect(fake.created[0].destroy).toHaveBeenCalled();
    expect(docs.has(doc.id)).toBe(false);
    expect(workspace.openDoc).not.toHaveBeenCalled();
  });

  it("carries the document's ignored words (Ruling 50)", async () => {
    const doc = fileDoc();
    ignoreWordInDoc(doc.id, 'teh');

    await openDocInNewWindow(doc.id);

    expect(adoptEvent()).toMatchObject({ ignoredWords: ['teh'] });
  });

  it('carries the large-file notice and the cursor (Rulings 186, 201)', async () => {
    const doc = fileDoc();
    largeFileNotices.add(doc.id);

    await openDocInNewWindow(doc.id);

    expect(adoptEvent()).toMatchObject({ largeFileNotice: true, cursor: null });
  });

  it("carries the cursor of the doc's view focused last (M4.1)", async () => {
    const doc = fileDoc();
    const editor = (head: number) => {
      const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: 'ab\ncd\nef' }) });
      view.dispatch({ selection: { anchor: head } });
      return view;
    };
    const second = editor(4);
    const first = editor(1);
    const panel2 = viewPanelId(doc.id, 2);
    const stops = [
      registerView(panel2, doc.id, second),
      trackCursor(panel2, second),
      registerView(doc.id, doc.id, first),
      trackCursor(doc.id, first),
    ];
    second.focus();

    await openDocInNewWindow(doc.id);

    expect(adoptEvent()).toMatchObject({ cursor: { line: 2, col: 2 } });
    stops.forEach((stop) => stop());
    [first, second].forEach((view) => view.destroy());
  });

  it('hands an untitled doc over with no path', async () => {
    const doc = createDoc({ path: null, raw: '', hash: '', mode: 'edit' });
    doc.text = 'draft';

    await openDocInNewWindow(doc.id);

    expect(transferPath).toHaveBeenCalledWith(null, fake.created[0].label);
    expect(adoptEvent().doc.text).toBe('draft');
  });

  it('does not move a doc over 10,000,000 bytes (Ruling 187)', async () => {
    const doc = fileDoc();
    doc.text = 'x'.repeat(10_000_001);

    await openDocInNewWindow(doc.id);

    expect(fake.created).toHaveLength(0);
    expect(docs.has(doc.id)).toBe(true);
  });

  it('brings the doc back, claim and all, and closes the window when the hand-over fails', async () => {
    const doc = fileDoc();
    doc.text = 'dirty';
    vi.mocked(emitTo).mockRejectedValueOnce(new Error('gone'));

    await expect(openDocInNewWindow(doc.id)).rejects.toThrow('gone');

    const back = docs.get(doc.id);
    expect(back).toMatchObject({ text: 'dirty', savedText: '# a\n', path: '/notes/a.md' });
    expect(workspace.openDoc).toHaveBeenCalledWith(back);
    expect(cancelHandoff).toHaveBeenCalledWith(7);
    expect(claimPath).toHaveBeenLastCalledWith('/notes/a.md');
    expect(fake.created[0].destroy).toHaveBeenCalled();
  });

  it('brings the doc back as an unsaved copy with no path when another window has its file now', async () => {
    const doc = fileDoc();
    vi.mocked(emitTo).mockRejectedValueOnce(new Error('gone'));
    vi.mocked(claimPath).mockResolvedValueOnce('w-3');

    await expect(openDocInNewWindow(doc.id)).rejects.toThrow('gone');

    const back = docs.get(doc.id)!;
    expect(back).toMatchObject({ path: null, title: 'a.md (moved back)', text: '# a\n' });
    expect(isDirty(back)).toBe(true);
  });

  it('names the unsaved copy it brings back in the language in use, after a switch too', async () => {
    const doc = fileDoc();
    vi.mocked(emitTo).mockRejectedValueOnce(new Error('gone'));
    vi.mocked(claimPath).mockResolvedValueOnce('w-3');
    await expect(openDocInNewWindow(doc.id)).rejects.toThrow('gone');
    const back = docs.get(doc.id)!;
    expect(back.title).toBe('a.md (moved back)');

    inPseudoLanguage();

    expect(back.title).toMatch(/^⟦a\.md \(moved back\)~+⟧$/u);
  });

  it("sends an untitled doc's name as its number, so the other window names it in its language", async () => {
    const doc = createDoc({ path: null, raw: 'x', hash: '', mode: 'split' });

    await openDocInNewWindow(doc.id);

    expect(adoptEvent().doc.name).toEqual({ kind: 'untitled', n: 1 });
  });

  it('leaves the doc in the new window when it took it just as time ran out (Ruling 213)', async () => {
    vi.useFakeTimers();
    try {
      fake.acknowledge = false;
      vi.mocked(cancelHandoff).mockResolvedValueOnce(false);
      const doc = fileDoc();
      const moving = openDocInNewWindow(doc.id);

      await vi.advanceTimersByTimeAsync(10_100);
      await moving;

      expect(cancelHandoff).toHaveBeenCalledWith(7);
      expect(fake.created[0].destroy).not.toHaveBeenCalled();
      expect(docs.has(doc.id)).toBe(false);
      expect(workspace.openDoc).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the doc out with no await between the snapshot and the removal (Ruling 197)', async () => {
    const doc = fileDoc();
    let stillHereAfterSnapshot: boolean | null = null;
    vi.spyOn(largeFileNotices, 'has').mockImplementationOnce(() => {
      queueMicrotask(() => (stillHereAfterSnapshot = docs.has(doc.id)));
      return false;
    });

    await openDocInNewWindow(doc.id);

    expect(stillHereAfterSnapshot).toBe(false);
  });

  it('keeps the claim of the doc it is handing over when another window asks (Ruling 213)', async () => {
    const doc = fileDoc();
    let decide: (id: number) => void = () => {};
    vi.mocked(transferPath).mockImplementationOnce(() => new Promise((resolve) => (decide = resolve)));
    listenForReveal(workspace);

    const moving = openDocInNewWindow(doc.id);
    await vi.waitFor(() => expect(transferPath).toHaveBeenCalled());
    deliver(REVEAL_DOC, { path: '/notes/a.md' }, 'main');
    await tick();

    expect(releasePath).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(REVEAL_ANSWER, { path: '/notes/a.md', shown: true });
    decide(7);
    await moving;
  });

  it('counts as running from the start, while the new window is still starting (Ruling 216)', async () => {
    fake.announce = false;
    const doc = fileDoc();
    const moving = openDocInNewWindow(doc.id);
    await vi.waitFor(() => expect(fake.created).toHaveLength(1));
    let settled = false;
    const waiting = handoffsSettled().then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);

    deliver(WINDOW_READY, { label: fake.created[0].label });
    await moving;
    await waiting;
    expect(docs.has(doc.id)).toBe(false);
  });

  it('heals a stale claim on the path once the hand-over is over (Ruling 216)', async () => {
    const doc = fileDoc();
    listenForReveal(workspace);
    await openDocInNewWindow(doc.id);

    deliver(REVEAL_DOC, { path: '/notes/a.md' }, 'main');

    await vi.waitFor(() =>
      expect(emit).toHaveBeenCalledWith(REVEAL_ANSWER, { path: '/notes/a.md', shown: false }),
    );
    expect(releasePath).toHaveBeenCalledWith('/notes/a.md');
  });

  it('brings the doc back when Rust cannot be asked whether the new window took it (Ruling 216)', async () => {
    vi.useFakeTimers();
    try {
      fake.acknowledge = false;
      vi.mocked(cancelHandoff).mockRejectedValueOnce(new Error('ipc down'));
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      const doc = fileDoc();
      const moving = openDocInNewWindow(doc.id);
      const failed = expect(moving).rejects.toThrow('The new window did not start.');

      await vi.advanceTimersByTimeAsync(10_100);
      await failed;

      expect(docs.has(doc.id)).toBe(true);
      expect(fake.created[0].destroy).toHaveBeenCalled();
      logged.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets closing and quitting wait until the hand-over has settled (Ruling 213)', async () => {
    fake.acknowledge = false;
    const doc = fileDoc();
    const moving = openDocInNewWindow(doc.id);
    await vi.waitFor(() => expect(emitTo).toHaveBeenCalled());
    let settled = false;
    const waiting = handoffsSettled().then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);

    deliver(DOC_ADOPTED, { label: fake.created[0].label, docId: doc.id });
    await moving;
    await waiting;
    expect(settled).toBe(true);
  });

  it('brings the doc back when the new window never confirms it took it (Ruling 197)', async () => {
    vi.useFakeTimers();
    try {
      fake.acknowledge = false;
      const doc = fileDoc();
      largeFileNotices.add(doc.id);
      const moving = openDocInNewWindow(doc.id);
      const failed = expect(moving).rejects.toThrow('The new window did not start.');

      await vi.advanceTimersByTimeAsync(9_000);
      expect(fake.created[0].destroy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_100);
      await failed;

      expect(fake.created[0].destroy).toHaveBeenCalled();
      expect(docs.has(doc.id)).toBe(true);
      expect(largeFileNotices.has(doc.id)).toBe(true);
      expect(cancelHandoff).toHaveBeenCalledWith(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up and closes the window when it never says it is ready', async () => {
    vi.useFakeTimers();
    try {
      fake.announce = false;
      const doc = fileDoc();
      const moving = openDocInNewWindow(doc.id);
      const failed = expect(moving).rejects.toThrow('The new window did not start.');

      await vi.advanceTimersByTimeAsync(10_000);
      await failed;

      expect(fake.created[0].destroy).toHaveBeenCalled();
      expect(docs.has(doc.id)).toBe(true);
      expect(transferPath).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('openDocInWindow (M5.2)', () => {
  it('hands the doc to an open window without waiting for it to start, and focuses that window', async () => {
    const doc = fileDoc();
    doc.text = 'dirty';

    await openDocInWindow(doc.id, { label: 'w-1' });

    expect(fake.created).toHaveLength(0);
    expect(transferPath).toHaveBeenCalledWith('/notes/a.md', 'w-1');
    expect(adoptEvent()).toMatchObject({ handoff: 7, doc: { id: doc.id, text: 'dirty' } });
    expect(vi.mocked(emitTo).mock.calls[0][0]).toBe('w-1');
    expect(docs.has(doc.id)).toBe(false);
    expect(workspace.closeDoc).toHaveBeenCalledWith(doc.id);
    expect(fake.focused).toEqual(['w-1']);
  });

  it('brings the doc back, claim and all, when the hand-over to an open window fails (Ruling 213)', async () => {
    const doc = fileDoc();
    doc.text = 'dirty';
    vi.mocked(emitTo).mockRejectedValueOnce(new Error('gone'));

    await expect(openDocInWindow(doc.id, { label: 'w-1' })).rejects.toThrow('gone');

    const back = docs.get(doc.id);
    expect(back).toMatchObject({ text: 'dirty', path: '/notes/a.md' });
    expect(workspace.openDoc).toHaveBeenCalledWith(back);
    expect(cancelHandoff).toHaveBeenCalledWith(7);
    expect(claimPath).toHaveBeenLastCalledWith('/notes/a.md');
    expect(fake.focused).toEqual([]);
  });

  it('brings the doc back when the open window never confirms, and closes no window', async () => {
    vi.useFakeTimers();
    try {
      fake.acknowledge = false;
      const doc = fileDoc();
      const moving = openDocInWindow(doc.id, { label: 'w-1' });
      const failed = expect(moving).rejects.toThrow('The other window did not take the document.');

      await vi.advanceTimersByTimeAsync(10_100);
      await failed;

      expect(docs.has(doc.id)).toBe(true);
      expect(cancelHandoff).toHaveBeenCalledWith(7);
      expect(fake.created).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([[{ label: 'w-1' }], [{ at: { x: 200, y: 100 } }]])(
    'does not move a doc over 10,000,000 bytes to %o (Ruling 187)',
    async (target) => {
      const doc = fileDoc();
      doc.text = 'x'.repeat(10_000_001);

      await openDocInWindow(doc.id, target);

      expect(fake.created).toHaveLength(0);
      expect(transferPath).not.toHaveBeenCalled();
      expect(docs.has(doc.id)).toBe(true);
    },
  );

  it("opens a new window at this window's size with its top-left at the drop point", async () => {
    const doc = fileDoc();

    await openDocInWindow(doc.id, { at: { x: 200, y: 100 } });

    expect(fake.created[0].options).toMatchObject({ x: 200, y: 100, width: 1000, height: 700 });
    expect(transferPath).toHaveBeenCalledWith('/notes/a.md', fake.created[0].label);
    expect(docs.has(doc.id)).toBe(false);
  });

  it('moves the new window in so its frame fits the work area of the screen under the point', async () => {
    // The frame is 1000x728 pt; the work area ends at 1440, 900.
    await openDocInWindow(fileDoc().id, { at: { x: 900, y: 600 } });

    expect(fake.created[0].options).toMatchObject({ x: 440, y: 172 });
  });

  it('reads each macOS screen in its own points, so a drop on the 1x screen lands there', async () => {
    await openDocInWindow(fileDoc().id, { at: { x: 2000, y: 500 } });

    expect(fake.created[0].options).toMatchObject({ x: 2000, y: 352 });
  });

  it('moves the window right of a dock on the left and below the menu bar', async () => {
    fake.monitors.mockResolvedValue([
      { ...monitor(0, 0, 2880, 1800, 2), workArea: { position: new PhysicalPosition(160, 50), size: new PhysicalSize(2720, 1750) } },
    ]);

    await openDocInWindow(fileDoc().id, { at: { x: 20, y: 10 } });

    expect(fake.created[0].options).toMatchObject({ x: 80, y: 25 });
  });

  it.each([
    [{ x: 400, y: 300 }, { x: 400, y: 264 }],
    [{ x: 2600, y: 300 }, { x: 880, y: 264 }],
    [{ x: 3000, y: 1000 }, { x: 3000, y: 312 }],
  ])('off macOS, puts a window dropped at %o at physical %o, once it exists and before it shows', async (at, placed) => {
    vi.mocked(isMac).mockReturnValue(false);
    fake.monitors.mockResolvedValue(PC_SCREENS);

    await openDocInWindow(fileDoc().id, { at });

    const made = fake.created[0];
    expect(made.options).toMatchObject({ width: 1000, height: 700, visible: false });
    expect(made.options.x).toBeUndefined();
    expect(made.setPosition).toHaveBeenCalledExactlyOnceWith(new PhysicalPosition(placed.x, placed.y));
  });

  // Ruling 50: tao read a logical 1850,300 on the 100% screen, so the window opened there.
  it.each([
    [{ x: 3700, y: 600 }, { x: 3700, y: 600 }],
    [{ x: 5500, y: 2000 }, { x: 3760, y: 704 }],
  ])('on a 1920 px 100%% screen beside a 4K 200%% one, a drop at %o on the 4K opens there at %o', async (at, placed) => {
    vi.mocked(isMac).mockReturnValue(false);
    fake.monitors.mockResolvedValue([monitor(0, 0, 1920, 1080, 1), monitor(1920, 0, 3840, 2160, 2)]);

    await openDocInWindow(fileDoc().id, { at });

    expect(fake.created[0].setPosition).toHaveBeenCalledExactlyOnceWith(new PhysicalPosition(placed.x, placed.y));
  });

  it.each([
    ['macOS', true],
    ['Windows and Linux', false],
  ])('on %s, places the window at the point as it is when no screen can be read', async (_name, mac) => {
    vi.mocked(isMac).mockReturnValue(mac);
    fake.monitors.mockRejectedValueOnce(new Error('no screens'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await openDocInWindow(fileDoc().id, { at: { x: 3700, y: 600 } });

    const made = fake.created[0];
    if (mac) expect(made.options).toMatchObject({ x: 3700, y: 600 });
    else expect(made.setPosition).toHaveBeenCalledWith(new PhysicalPosition(3700, 600));
    logged.mockRestore();
  });

  it('waits for a save of the doc that is running before it hands the doc to an open window', async () => {
    const doc = fileDoc('# saved\n');
    doc.text = '# saving\n';
    let finish: (hash: string) => void = () => {};
    vi.mocked(writeTextFile).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    void saveDoc(doc.id);

    const moving = openDocInWindow(doc.id, { label: 'w-1' });
    await tick();
    await tick();
    expect(transferPath).not.toHaveBeenCalled();
    expect(docs.has(doc.id)).toBe(true);

    finish('h1');
    await moving;
    expect(adoptEvent().doc).toMatchObject({ text: '# saving\n', savedText: '# saving\n', diskHash: 'h1' });
  });

  it('brings the doc back at once, quietly, when the other window refuses it as it closes (Ruling 50)', async () => {
    vi.mocked(emitTo).mockImplementation(async (label, event, payload) => {
      const sent = payload as AdoptDocEvent;
      if (event === ADOPT_DOC) setTimeout(() => deliver(DOC_REFUSED, { label, docId: sent.doc.id }), 0);
    });
    const doc = fileDoc();
    doc.text = 'dirty';

    await openDocInWindow(doc.id, { label: 'w-1' });

    expect(docs.get(doc.id)).toMatchObject({ text: 'dirty', path: '/notes/a.md' });
    expect(cancelHandoff).toHaveBeenCalledWith(7);
    expect(fake.focused).toEqual([]);
    expect(fake.listeners.filter((l) => l.event === DOC_REFUSED || l.event === DOC_ADOPTED)).toEqual([]);
  });

  it('carries the cursor of the view that was dragged, not the one focused last', async () => {
    const doc = fileDoc();
    const editor = (head: number) => {
      const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: 'ab\ncd\nef' }) });
      view.dispatch({ selection: { anchor: head } });
      return view;
    };
    const second = editor(4);
    const first = editor(1);
    const panel2 = viewPanelId(doc.id, 2);
    const stops = [
      registerView(panel2, doc.id, second),
      trackCursor(panel2, second),
      registerView(doc.id, doc.id, first),
      trackCursor(doc.id, first),
    ];
    first.focus();

    await openDocInWindow(doc.id, { label: 'w-1' }, panel2);

    expect(adoptEvent()).toMatchObject({ cursor: { line: 2, col: 2 } });
    stops.forEach((stop) => stop());
    [first, second].forEach((view) => view.destroy());
  });
});

describe('listenForDragOut (M5.2)', () => {
  let dragOut: (panelId: string, screen: { x: number; y: number }) => void;
  const stop = vi.fn();
  const ws = {
    onDragOutside: vi.fn((cb: typeof dragOut) => {
      dragOut = cb;
      return stop;
    }),
  };

  beforeEach(() => {
    vi.mocked(message).mockResolvedValue(undefined as never);
    expect(listenForDragOut(ws)).toBe(stop);
  });

  it('moves a tab dropped on another Lintel window into it, asking Rust with the screen point in points (macOS)', async () => {
    const doc = fileDoc();
    found('w-1');

    dragOut(doc.id, { x: 1500, y: 300 });

    await vi.waitFor(() => expect(docs.has(doc.id)).toBe(false));
    expect(windowAt).toHaveBeenCalledWith(1500, 300);
    expect(transferPath).toHaveBeenCalledWith('/notes/a.md', 'w-1');
    expect(fake.created).toHaveLength(0);
  });

  it('opens a tab dropped outside every window in a new window at the drop point', async () => {
    const doc = fileDoc();

    dragOut(doc.id, { x: 200, y: 100 });

    await vi.waitFor(() => expect(docs.has(doc.id)).toBe(false));
    expect(fake.created[0].options).toMatchObject({ x: 200, y: 100 });
  });

  it("on macOS, places the new window at the point Rust read from the cursor, not the page's (Ruling 50)", async () => {
    const doc = fileDoc();
    vi.mocked(windowAt).mockResolvedValue({ label: null, x: 300, y: 150 });

    dragOut(doc.id, { x: 200, y: 100 });

    await vi.waitFor(() => expect(docs.has(doc.id)).toBe(false));
    expect(fake.created[0].options).toMatchObject({ x: 300, y: 150 });
  });

  it("does nothing for a drop on this window's own frame", async () => {
    const doc = fileDoc();
    found('main');

    dragOut(doc.id, { x: 300, y: 60 });
    await vi.waitFor(() => expect(windowAt).toHaveBeenCalled());
    await handoffsSettled();

    expect(docs.has(doc.id)).toBe(true);
    expect(transferPath).not.toHaveBeenCalled();
    expect(fake.created).toHaveLength(0);
  });

  it("moves a later view's doc, found from its panel id", async () => {
    const doc = fileDoc();
    found('w-1');

    dragOut(viewPanelId(doc.id, 2), { x: 1500, y: 300 });

    await vi.waitFor(() => expect(workspace.closeDoc).toHaveBeenCalledWith(doc.id));
  });

  it('off macOS, finds the window and the place from the OS cursor, in physical pixels', async () => {
    vi.mocked(isMac).mockReturnValue(false);
    fake.monitors.mockResolvedValue(PC_SCREENS);
    fake.cursor.mockResolvedValue(new PhysicalPosition(3000, 1000));
    const doc = fileDoc();

    dragOut(doc.id, { x: 1500, y: 500 });

    await vi.waitFor(() => expect(docs.has(doc.id)).toBe(false));
    expect(windowAt).toHaveBeenCalledWith(3000, 1000);
    expect(fake.created[0].setPosition).toHaveBeenCalledWith(new PhysicalPosition(3000, 312));
  });

  it('opens the doc as Open in New Window does when the OS gives no cursor position (Wayland, Ruling 42)', async () => {
    vi.mocked(isMac).mockReturnValue(false);
    fake.cursor.mockResolvedValue(new PhysicalPosition(0, 0));
    const doc = fileDoc();

    dragOut(doc.id, { x: 0, y: 0 });

    await vi.waitFor(() => expect(docs.has(doc.id)).toBe(false));
    expect(windowAt).not.toHaveBeenCalled();
    expect(fake.created[0].options).toMatchObject({ x: 128, y: 78 });
  });

  it('says why and keeps the doc when the hand-over fails', async () => {
    const doc = fileDoc();
    found('w-1');
    vi.mocked(emitTo).mockRejectedValueOnce(new Error('gone'));

    dragOut(doc.id, { x: 1500, y: 300 });

    await vi.waitFor(() => expect(message).toHaveBeenCalledWith('Error: gone', { title: 'Lintel', kind: 'error' }));
    expect(docs.has(doc.id)).toBe(true);
  });

  it('leaves a doc over 10,000,000 bytes where it is and says why (Rulings 187, 50)', async () => {
    const doc = fileDoc();
    doc.text = 'x'.repeat(10_000_001);

    dragOut(doc.id, { x: 200, y: 100 });
    await handoffsSettled();

    expect(message).toHaveBeenCalledWith('This document is too large to move to another window.', {
      title: 'Lintel',
      kind: 'info',
    });
    expect(windowAt).not.toHaveBeenCalled();
    expect(fake.created).toHaveLength(0);
    expect(docs.has(doc.id)).toBe(true);
  });

  const pseudo = (english: string) => `⟦${english}${'~'.repeat(Math.ceil(english.length * 0.4))}⟧`;

  it.each([
    ['en', null, 'The new window did not start.'],
    ['en', 'w-1', 'The other window did not take the document.'],
    ['en-XA', null, pseudo('The new window did not start.')],
    ['en-XA', 'w-1', pseudo('The other window did not take the document.')],
  ])('shows just the sentence when the move times out, in %s, to window %s (Ruling 45)', async (tag, label, shown) => {
    if (tag === 'en-XA') inPseudoLanguage();
    vi.useFakeTimers();
    try {
      fake.acknowledge = false;
      const doc = fileDoc();
      found(label);

      dragOut(doc.id, { x: 1500, y: 300 });
      await vi.advanceTimersByTimeAsync(10_100);

      expect(vi.mocked(message).mock.lastCall).toEqual([shown, { title: 'Lintel', kind: 'error' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a doc is too large to move in the language in use', async () => {
    inPseudoLanguage();
    const doc = fileDoc();
    doc.text = 'x'.repeat(10_000_001);

    dragOut(doc.id, { x: 200, y: 100 });
    await handoffsSettled();

    expect(vi.mocked(message).mock.lastCall).toEqual([expect.stringMatching(WRAPPED), { title: 'Lintel', kind: 'info' }]);
  });

  it('counts as a hand-over from the drop, so a close meanwhile waits (Ruling 216)', async () => {
    const doc = fileDoc();
    let answer: (found: { label: string | null; x: number; y: number }) => void = () => {};
    vi.mocked(windowAt).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));

    dragOut(doc.id, { x: 1500, y: 300 });
    let settled = false;
    const waiting = handoffsSettled().then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);

    answer({ label: 'w-1', x: 1500, y: 300 });
    await waiting;
    expect(docs.has(doc.id)).toBe(false);
  });
});

// Before any adoption: a new window that has taken nothing in yet behaves differently.
describe('listenForReveal', () => {
  async function listening() {
    listenForReveal(workspace);
    await vi.waitFor(() => expect(fake.listeners).toHaveLength(2));
  }

  function answers() {
    return vi.mocked(emit).mock.calls.filter(([event]) => event === REVEAL_ANSWER).map(([, p]) => p);
  }

  it('shows the tab for the path and says so, leaving the window where it is (Ruling 229)', async () => {
    const doc = fileDoc();
    await listening();
    expect(listen).toHaveBeenCalledWith(REVEAL_DOC, expect.any(Function), {
      target: { kind: 'WebviewWindow', label: 'main' },
    });

    deliver(REVEAL_DOC, { path: '/notes/a.md' }, 'main');

    expect(workspace.activateDoc).toHaveBeenCalledWith(doc.id);
    await vi.waitFor(() => expect(answers()).toEqual([{ path: '/notes/a.md', shown: true }]));
    expect(fake.win.setFocus).not.toHaveBeenCalled();
    expect(fake.win.unminimize).not.toHaveBeenCalled();
    expect(fake.win.show).not.toHaveBeenCalled();
  });

  it('lets go of a stale claim and says so, so the asking window opens the file (Ruling 199)', async () => {
    fileDoc();
    await listening();

    deliver(REVEAL_DOC, { path: '/notes/other.md' }, 'main');

    await vi.waitFor(() => expect(answers()).toEqual([{ path: '/notes/other.md', shown: false }]));
    expect(releasePath).toHaveBeenCalledWith('/notes/other.md');
    expect(vi.mocked(releasePath).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(emit).mock.invocationCallOrder[0],
    );
    expect(workspace.activateDoc).not.toHaveBeenCalled();
    expect(fake.win.setFocus).not.toHaveBeenCalled();
  });

  it('keeps the claim of a doc it has not taken in yet', async () => {
    fake.win.label = 'w-1';
    await listening();

    deliver(REVEAL_DOC, { path: '/notes/a.md' }, 'w-1');

    await vi.waitFor(() => expect(answers()).toEqual([{ path: '/notes/a.md', shown: true }]));
    expect(releasePath).not.toHaveBeenCalled();
  });

  it('keeps the claim of a file it is still opening (Ruling 213)', async () => {
    await listening();
    let finishRead: (r: { text: string; hash: string }) => void = () => {};
    vi.mocked(readTextFile).mockImplementationOnce(() => new Promise((resolve) => (finishRead = resolve)));

    const opening = openPaths(['/notes/a.md']);
    await vi.waitFor(() => expect(readTextFile).toHaveBeenCalled());
    deliver(REVEAL_DOC, { path: '/notes/a.md' }, 'main');
    await vi.waitFor(() => expect(answers()).toEqual([{ path: '/notes/a.md', shown: true }]));

    expect(releasePath).not.toHaveBeenCalled();
    finishRead({ text: '# a\n', hash: 'h' });
    await opening;
  });

  it('passes an answer on to an open in this window that waits for it (Ruling 199)', async () => {
    await listening();
    vi.mocked(readTextFile).mockResolvedValue({ text: '# a\n', hash: 'h' });
    vi.mocked(claimPath).mockResolvedValueOnce('w-1');

    const opening = openPaths(['/notes/a.md']);
    await vi.waitFor(() => expect(claimPath).toHaveBeenCalledOnce());
    deliver(REVEAL_ANSWER, { path: '/notes/a.md', shown: false });
    await opening;

    expect(claimPath).toHaveBeenCalledTimes(2);
    expect(workspace.openDoc).toHaveBeenCalledOnce();
  });
});

// Criterion 3 of M4.3 held before Split could make the second view (Ruling 34): a guard.
describe('a doc with two views moving to a new window (M4.3)', () => {
  let host: HTMLElement;
  let ws: Workspace;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    ws = new Workspace(host);
    setWorkspace(ws);
  });

  afterEach(() => {
    ws.dispose();
    host.remove();
  });

  it.each(['first', 'second'])('takes both views out from the %s view, and the new window shows one', async (which) => {
    const a = fileDoc();
    const b = createDoc({ path: '/notes/b.md', raw: '# b\n', hash: 'h0', mode: 'split' });
    ws.openDoc(a);
    ws.openDoc(b);
    const second = ws.split(a.id, 'right')!;
    const from = which === 'first' ? a.id : second;
    ws.activate(from);

    await openDocInNewWindow(docIdOfPanel(from));

    expect(ws.panelIdsInOrder()).toEqual([b.id]);
    expect(docs.has(a.id)).toBe(false);

    // The new window takes the doc in.
    const thereHost = document.createElement('div');
    document.body.append(thereHost);
    const there = new Workspace(thereHost);
    setWorkspace(there);
    listenForAdoption();
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(WINDOW_READY, { label: 'main' }));
    deliver(ADOPT_DOC, adoptEvent(), 'main');

    await vi.waitFor(() => expect(there.panelIdsInOrder()).toEqual([a.id]));
    there.dispose();
    thereHost.remove();
  });
  it('takes both views out when a later view is dragged onto another window, which shows the doc in its active group', async () => {
    const a = fileDoc();
    ws.openDoc(a);
    const second = ws.split(a.id, 'right')!;
    let dragOut: (panelId: string, screen: { x: number; y: number }) => void = () => {};
    vi.spyOn(ws, 'onDragOutside').mockImplementation((cb) => {
      dragOut = cb;
      return () => {};
    });
    listenForDragOut(ws);
    found('w-1');

    dragOut(second, { x: 1500, y: 300 });

    await vi.waitFor(() => expect(docs.has(a.id)).toBe(false));
    expect(ws.panelIdsInOrder()).toEqual([]);
    expect(vi.mocked(emitTo).mock.calls[0][0]).toBe('w-1');

    // The other window has two groups, the right one active, and takes the doc in.
    const thereHost = document.createElement('div');
    document.body.append(thereHost);
    const there = new Workspace(thereHost);
    setWorkspace(there);
    const c = createDoc({ path: '/notes/c.md', raw: '# c\n', hash: 'h0', mode: 'split' });
    there.openDoc(c);
    const right = there.split(c.id, 'right')!;
    there.activate(right);
    fake.win.label = 'w-1';
    listenForAdoption();
    deliver(ADOPT_DOC, adoptEvent(), 'w-1');

    await vi.waitFor(() => expect(there.panelIdsInOrder()).toEqual([c.id, right, a.id]));
    expect(there.groupCount()).toBe(2);
    expect(there.activePanelId()).toBe(a.id);
    there.dispose();
    thereHost.remove();
  });
});

describe('listenForAdoption', () => {
  const handedOver: AdoptDocEvent = {
    doc: {
      id: 'moved-1',
      path: '/notes/a.md',
      name: { kind: 'file', file: 'a.md' },
      title: 'a.md',
      text: 'edited',
      savedText: 'saved',
      lineEnding: '\n',
      diskHash: 'h1',
      pinned: false,
      mode: 'edit',
      external: 'none',
      diskText: null,
      lintConfigPath: null,
    },
    largeFileNotice: true,
    cursor: { line: 12, col: 5 },
    ignoredWords: ['teh'],
    handoff: 7,
  };

  it('listens in this window only, then announces it is ready with its label', async () => {
    listenForAdoption();

    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(WINDOW_READY, { label: 'main' }));
    expect(listen).toHaveBeenCalledWith(ADOPT_DOC, expect.any(Function), {
      target: { kind: 'WebviewWindow', label: 'main' },
    });
    expect(vi.mocked(listen).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(emit).mock.invocationCallOrder[0]);
  });

  it("claims the doc's path, opens the doc as it was, then confirms it took it", async () => {
    listenForAdoption();
    await vi.waitFor(() => expect(emit).toHaveBeenCalled());

    deliver(ADOPT_DOC, handedOver, 'main');

    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(DOC_ADOPTED, { label: 'main', docId: 'moved-1' }));
    expect(completeHandoff).toHaveBeenCalledWith(7);
    expect(vi.mocked(completeHandoff).mock.invocationCallOrder[0]).toBeLessThan(
      workspace.openDoc.mock.invocationCallOrder[0],
    );
    expect(claimPath).toHaveBeenCalledWith('/notes/a.md');
    expect(vi.mocked(claimPath).mock.invocationCallOrder[0]).toBeLessThan(
      workspace.openDoc.mock.invocationCallOrder[0],
    );
    const doc = docs.get('moved-1');
    expect(doc).toMatchObject({ text: 'edited', savedText: 'saved', diskHash: 'h1' });
    expect(workspace.openDoc).toHaveBeenCalledWith(doc);
    expect(workspace.openDoc.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(emit).mock.invocationCallOrder.at(-1)!,
    );
    expect(largeFileNotices.has('moved-1')).toBe(true);
    expect(takeStartCursor('moved-1')).toEqual({ line: 12, col: 5 });
    expect(ignoredWordsOf('moved-1')).toEqual(['teh']);
    await whenAdopted();
  });

  it('refuses a doc at once while the window closes, and tells the opener (Ruling 50)', async () => {
    refuseAdoptions(true);
    listenForAdoption();
    await vi.waitFor(() => expect(emit).toHaveBeenCalled());

    deliver(ADOPT_DOC, handedOver, 'main');

    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(DOC_REFUSED, { label: 'main', docId: 'moved-1' }));
    expect(completeHandoff).not.toHaveBeenCalled();
    expect(workspace.openDoc).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
  });

  it('shows nothing when the opener has taken the doc back (Ruling 213)', async () => {
    vi.mocked(completeHandoff).mockResolvedValueOnce(false);
    listenForAdoption();
    await vi.waitFor(() => expect(emit).toHaveBeenCalled());

    deliver(ADOPT_DOC, handedOver, 'main');
    await vi.waitFor(() => expect(completeHandoff).toHaveBeenCalled());
    await tick();

    expect(docs.size).toBe(0);
    expect(workspace.openDoc).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalledWith(DOC_ADOPTED, expect.anything());
  });

  it('still opens the doc when the claim fails, so the buffer is never lost', async () => {
    vi.mocked(claimPath).mockRejectedValueOnce(new Error('ipc down'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    listenForAdoption();
    await vi.waitFor(() => expect(emit).toHaveBeenCalled());

    deliver(ADOPT_DOC, handedOver, 'main');

    await vi.waitFor(() => expect(docs.has('moved-1')).toBe(true));
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('stops listening when asked', async () => {
    const stop = listenForAdoption();
    await vi.waitFor(() => expect(emit).toHaveBeenCalled());

    stop();
    deliver(ADOPT_DOC, handedOver, 'main');

    expect(fake.listeners).toHaveLength(0);
    expect(docs.size).toBe(0);
  });
});

describe('docWindowLabels', () => {
  it('lists the document windows, never Settings (Ruling 147)', async () => {
    expect(await docWindowLabels()).toEqual(['main', 'w-1']);
  });
});

// Last in the file: a finished restore stays finished for the module.
describe('reveal while the session restores (Ruling 205)', () => {
  function answers() {
    return vi.mocked(emit).mock.calls.filter(([event]) => event === REVEAL_ANSWER).map(([, p]) => p);
  }

  it('keeps the claim and stays hidden, even for a doc it already shows', async () => {
    fake.win.label = 'w-2';
    fileDoc();
    listenForReveal(workspace);
    await vi.waitFor(() => expect(fake.listeners).toHaveLength(2));
    setRestoring(true);

    deliver(REVEAL_DOC, { path: '/notes/a.md' }, 'w-2');
    deliver(REVEAL_DOC, { path: '/notes/other.md' }, 'w-2');

    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers()).toEqual([
      { path: '/notes/a.md', shown: true },
      { path: '/notes/other.md', shown: true },
    ]);
    expect(workspace.activateDoc).not.toHaveBeenCalled();
    expect(fake.win.show).not.toHaveBeenCalled();
    expect(releasePath).not.toHaveBeenCalled();
    setRestoring(false);
  });

  it('once restored, a window that took in no doc lets go of a stale claim', async () => {
    // A fresh module: earlier tests have already adopted docs into this one.
    vi.resetModules();
    const fresh = await import('./windows');
    const { emit: freshEmit } = await import('@tauri-apps/api/event');
    const { releasePath: freshRelease } = await import('../ipc');
    fake.win.label = 'w-2';
    fake.listeners.length = 0;
    fresh.listenForReveal(workspace);
    await vi.waitFor(() => expect(fake.listeners).toHaveLength(2));
    fresh.setRestoring(true);
    fresh.setRestoring(false);

    deliver(REVEAL_DOC, { path: '/notes/other.md' }, 'w-2');

    await vi.waitFor(() => expect(freshRelease).toHaveBeenCalledWith('/notes/other.md'));
    const sent = vi.mocked(freshEmit).mock.calls.filter(([event]) => event === REVEAL_ANSWER);
    expect(sent.map(([, p]) => p)).toEqual([{ path: '/notes/other.md', shown: false }]);
  });
});

describe('listenForAdoption and the file listeners (Ruling 265)', () => {
  it('announces the window only once the other listeners it is given are ready too', async () => {
    let fileListenersReady = () => {};
    listenForAdoption(new Promise((resolve) => (fileListenersReady = resolve)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(emit).not.toHaveBeenCalledWith(WINDOW_READY, expect.anything());

    fileListenersReady();

    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(WINDOW_READY, { label: 'main' }));
  });
});
