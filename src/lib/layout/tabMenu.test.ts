import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { MenuItem } from '@tauri-apps/api/menu';
import { message } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { popupMenu, releasePath } from '../ipc';
import { createDoc, docs, removeDoc, trackHandoff, untitledCounter, type DocState } from '../docs/store.svelte';
import { openDocInNewWindow } from '../os/windows';
import { viewPanelId } from '../editor/views';
import { activeTabState, runTabAction, showTabMenu, tabItemEnabled, tabMenuItems } from './tabMenu';
import { Workspace } from './workspace';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { en } from '../i18n/en';
import { pseudoLocalize } from '../i18n/pseudo';
import type { Translation } from '../i18n/types';

type FakeItem = {
  id?: string;
  item?: string;
  text: string;
  enabled: boolean;
  accelerator?: string;
  action?: (id: string) => void;
};

// One app-wide id -> item map, as Tauri keeps it.
const native = vi.hoisted(() => ({
  items: new Map<string, FakeItem>(),
  menus: [] as { items: FakeItem[]; rid: number; popup: ReturnType<typeof vi.fn> }[],
}));

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: {
    new: vi.fn(async ({ items }: { items: FakeItem[] }) => {
      // Menu.popup must never be called (v0.2 Ruling 56).
      const menu = { items, rid: 40 + native.menus.length, popup: vi.fn(async () => {}) };
      native.menus.push(menu);
      return menu;
    }),
  },
  MenuItem: {
    new: vi.fn(async (opts: FakeItem) => {
      const item: FakeItem & Record<string, unknown> = {
        ...opts,
        enabled: opts.enabled ?? true,
        setText: vi.fn(async (text: string) => void (item.text = text)),
        setEnabled: vi.fn(async (enabled: boolean) => void (item.enabled = enabled)),
      };
      native.items.set(opts.id!, item);
      return item;
    }),
  },
  PredefinedMenuItem: {
    new: vi.fn(async (opts: { item: string }) => ({ item: opts.item, text: '', enabled: true })),
  },
}));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(async () => {}) }));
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
  popupMenu: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'main', setTheme: async () => {} }),
}));
vi.mock('../os/windows', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../os/windows')>()),
  openDocInNewWindow: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), save: vi.fn() }));
vi.mock('../os/platform', () => ({ currentPlatform: () => 'macos', isMac: () => true }));

const messageDialog = vi.mocked(message);
let host: HTMLElement;
let ws: Workspace;

function fileDoc(name: string): DocState {
  return createDoc({ path: `/notes/${name}`, raw: `# ${name}\n`, hash: 'h', mode: 'split' });
}

function untitled(): DocState {
  return createDoc({ path: null, raw: '', hash: '', mode: 'split' });
}

function open(...list: DocState[]): void {
  for (const doc of list) ws.openDoc(doc);
  flushSync();
}

// Chooses an item in the menu that the last right-click showed.
function choose(id: string): void {
  const item = native.items.get(id);
  if (!item?.action) throw new Error(`no tab menu item ${id}`);
  item.action(id);
}

beforeEach(() => {
  docs.clear();
  untitledCounter.n = 0;
  messageDialog.mockReset();
  vi.mocked(writeText).mockClear();
  vi.mocked(revealItemInDir).mockClear();
  vi.mocked(releasePath).mockClear();
  vi.mocked(openDocInNewWindow).mockClear();
  vi.mocked(popupMenu).mockReset().mockImplementation(async () => {});
  host = document.createElement('div');
  document.body.append(host);
  ws = new Workspace(host);
});

afterEach(() => {
  ws.dispose();
  host.remove();
});

describe('tabMenuItems', () => {
  it('lists the twelve items in order, ending with Reveal in Finder on macOS', () => {
    expect(tabMenuItems(fileDoc('a.md'), 'macos').map((item) => item.label)).toEqual([
      'Close',
      'Close Others',
      'Close Tabs to the Left',
      'Close Tabs to the Right',
      'Close All',
      'Copy Contents',
      'Copy Path',
      'Split Right',
      'Split Down',
      'Open in New Window',
      'Pin Tab',
      'Reveal in Finder',
    ]);
  });

  it('names the reveal item for each platform', () => {
    const doc = fileDoc('a.md');
    expect(tabMenuItems(doc, 'windows').at(-1)?.label).toBe('Show in Explorer');
    expect(tabMenuItems(doc, 'linux').at(-1)?.label).toBe('Show in Folder');
  });

  it('reads Unpin Tab on a pinned tab', () => {
    const doc = fileDoc('a.md');
    doc.pinned = true;
    expect(tabMenuItems(doc, 'macos').map((item) => item.label)).toContain('Unpin Tab');
    expect(tabMenuItems(doc, 'macos').map((item) => item.label)).not.toContain('Pin Tab');
  });

  it('disables Copy Path and Reveal for an untitled doc', () => {
    const enabled = (doc: DocState) =>
      Object.fromEntries(tabMenuItems(doc, 'macos').map((item) => [item.label, item.enabled]));

    expect(enabled(untitled())).toMatchObject({ 'Copy Path': false, 'Reveal in Finder': false });
    expect(enabled(fileDoc('a.md'))).toMatchObject({ 'Copy Path': true, 'Reveal in Finder': true });
  });

  it('enables every item, Open in New Window included, on a file in a shared group (Ruling 189)', () => {
    const items = tabMenuItems(fileDoc('a.md'), 'macos');
    for (const item of items) expect(item.enabled).toBe(true);
  });

  it('enables Open in New Window for an untitled doc', () => {
    const item = tabMenuItems(untitled(), 'macos').find((i) => i.id === 'tab-new-window');
    expect(item?.enabled).toBe(true);
  });

  it('disables Open in New Window above 10,000,000 bytes, saying why in its label (Rulings 187, 196)', () => {
    const doc = untitled();
    const item = () => tabMenuItems(doc, 'macos').find((i) => i.id === 'tab-new-window');

    doc.text = 'x'.repeat(10_000_000);
    expect(item()).toMatchObject({ enabled: true, label: 'Open in New Window' });

    // Two bytes each in UTF-8, so 5,000,001 of them are just over the limit.
    doc.text = 'é'.repeat(5_000_001);
    expect(item()).toMatchObject({ enabled: false, label: 'Open in New Window (too large)' });
  });

  it('enables Split Right and Split Down on a tab alone in its group (spec item 11)', async () => {
    const a = fileDoc('a.md');
    open(a);

    await showTabMenu(a.id);

    expect(native.items.get(idOf('Split Right'))?.enabled).toBe(true);
    expect(native.items.get(idOf('Split Down'))?.enabled).toBe(true);
    expect(native.items.get(idOf('Close'))?.enabled).toBe(true);
  });
});

describe('the tab menu in en-XA', () => {
  const WRAPPED = /^⟦[^]*⟧$/u;
  beforeEach(() => registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) }));
  afterEach(() => setUiLanguage('en'));

  it.each(['macos', 'windows', 'linux'] as const)('takes every label from the catalog on %s, pinned or too large too', (platform) => {
    setUiLanguage('en-XA');
    const plain = fileDoc('a.md');
    const pinnedLarge = untitled();
    pinnedLarge.pinned = true;
    pinnedLarge.text = 'é'.repeat(5_000_001);

    const labels = [plain, pinnedLarge].flatMap((doc) => tabMenuItems(doc, platform).map((item) => item.label));

    expect(labels).toHaveLength(24);
    expect(labels.filter((label) => !WRAPPED.test(label))).toEqual([]);
  });

  it.each(['macos', 'windows', 'linux'] as const)('takes every label from its own menu.tab keys on %s (Ruling 41)', (platform) => {
    const tabKeys = Object.keys(en).filter((key) => key.startsWith('menu.tab.'));
    registerLanguage({
      tag: 'en-XB',
      nativeName: 'XB',
      messages: Object.fromEntries(tabKeys.map((key) => [key, `<${key}>`])) as Translation,
    });
    setUiLanguage('en-XB');
    const plain = fileDoc('a.md');
    const pinnedLarge = untitled();
    pinnedLarge.pinned = true;
    pinnedLarge.text = 'é'.repeat(5_000_001);

    const labels = [plain, pinnedLarge].flatMap((doc) => tabMenuItems(doc, platform).map((item) => item.label));

    expect(labels.filter((label) => !label.startsWith('<menu.tab.'))).toEqual([]);
  });

  const pseudo = (english: string) => `⟦${english}${'~'.repeat(Math.ceil(english.length * 0.4))}⟧`;

  it.each([
    ['en', 'The new window did not start.'],
    ['en-XA', pseudo('The new window did not start.')],
  ])('shows just the sentence when a move from the menu fails, in %s (Ruling 47)', async (tag, sentence) => {
    setUiLanguage(tag);
    const a = fileDoc('a.md');
    open(a);
    // As windows.ts rejects: the bare sentence, like Rust's errors.
    vi.mocked(openDocInNewWindow).mockRejectedValueOnce(sentence);

    await showTabMenu(a.id);
    choose(idOf(tag === 'en' ? 'Open in New Window' : pseudo('Open in New Window')));

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    expect(messageDialog.mock.calls[0]).toEqual([sentence, { title: 'Lintel', kind: 'error' }]);
  });

  it('relabels the shared menu in the language in use each time it opens', async () => {
    const a = fileDoc('a.md');
    open(a);
    await showTabMenu(a.id);
    const close = idOf('Close');

    setUiLanguage('en-XA');
    await showTabMenu(a.id);

    expect(native.items.get(close)?.text).toBe('⟦Close~~⟧');
  });

  it('says the menu could not open in the language in use', async () => {
    setUiLanguage('en-XA');
    const a = fileDoc('a.md');
    open(a);
    vi.mocked(popupMenu).mockRejectedValueOnce(new Error('popup refused'));

    host
      .querySelector(`.lintel-tab[data-doc-id="${a.id}"]`)!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(messageDialog).toHaveBeenCalled());
    const text = String(messageDialog.mock.calls[0][0]);
    expect(text).toMatch(WRAPPED);
    expect(text).toContain('popup refused');
  });
});

describe('closing a tab while a doc moves to another window (Ruling 217)', () => {
  function pendingHandoff(): () => void {
    let settle: () => void = () => {};
    trackHandoff(new Promise<void>((resolve) => (settle = resolve)));
    return settle;
  }

  it('waits, and asks nothing about the tab once it has moved away', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    open(a, b);
    a.text = 'unsaved';
    const settle = pendingHandoff();

    const closing = ws.closeDoc(a.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(messageDialog).not.toHaveBeenCalled();
    // As the hand-over takes it out.
    removeDoc(a.id, { keepClaim: true });
    void ws.closeDoc(a.id);
    expect(ws.docIdsInOrder()).toEqual([b.id]);
    settle();

    expect(await closing).toBe(true);
    expect(messageDialog).not.toHaveBeenCalled();
  });

  it('Close All waits too, and asks nothing about a tab that moved away', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    open(a, b);
    a.text = 'unsaved';
    const settle = pendingHandoff();

    const closing = ws.closeAll(a.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    removeDoc(a.id, { keepClaim: true });
    void ws.closeDoc(a.id);
    settle();
    await closing;

    expect(messageDialog).not.toHaveBeenCalled();
    expect(ws.docIdsInOrder()).toEqual([]);
  });

  it('asks once about a tab that stayed, once the hand-over has settled', async () => {
    const a = fileDoc('a.md');
    open(a);
    a.text = 'unsaved';
    const settle = pendingHandoff();
    messageDialog.mockResolvedValue("Don't Save");

    const closing = ws.closeDoc(a.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(messageDialog).not.toHaveBeenCalled();
    settle();

    expect(await closing).toBe(true);
    expect(messageDialog).toHaveBeenCalledOnce();
  });
});

describe('Close Others and Close All', () => {
  it('closeOthers leaves the target and pinned tabs open', async () => {
    const p = fileDoc('p.md');
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    const c = fileDoc('c.md');
    open(p, a, b, c);
    ws.setPinned(p.id, true);

    await ws.closeOthers(b.id);

    expect(ws.docIdsInOrder()).toEqual([p.id, b.id]);
    expect([...docs.keys()].sort()).toEqual([p.id, b.id].sort());
  });

  it("closeAll closes every unpinned tab once a dirty one gets Don't Save", async () => {
    const p = fileDoc('p.md');
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(p, a, b);
    ws.setPinned(p.id, true);
    b.text = 'unsaved';
    messageDialog.mockResolvedValue("Don't Save");

    await ws.closeAll();

    expect(ws.docIdsInOrder()).toEqual([p.id]);
    expect([...docs.keys()]).toEqual([p.id]);
    expect(messageDialog).toHaveBeenCalledTimes(1);
  });

  it('closeAll closes nothing when the prompt for a dirty tab is cancelled (Ruling 166)', async () => {
    const p = fileDoc('p.md');
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(p, a, b);
    ws.setPinned(p.id, true);
    b.text = 'unsaved';
    messageDialog.mockResolvedValue('Cancel');

    await ws.closeAll();

    expect(ws.docIdsInOrder()).toEqual([p.id, a.id, b.id]);
    expect(docs.size).toBe(3);
  });

  it("closes nothing after Don't Save on one tab and Cancel on the next", async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    open(a, b, c);
    b.text = 'unsaved b';
    c.text = 'unsaved c';
    messageDialog.mockResolvedValueOnce("Don't Save").mockResolvedValueOnce('Cancel');

    await ws.closeAll();

    expect(messageDialog).toHaveBeenCalledTimes(2);
    expect(ws.docIdsInOrder()).toEqual([a.id, b.id, c.id]);
    expect(docs.size).toBe(3);
  });

  it("acts on the target tab's group only (Ruling 172)", async () => {
    const [a1, a2, a3, b1, b2] = ['a1.md', 'a2.md', 'a3.md', 'b1.md', 'b2.md'].map(fileDoc);
    open(a1, a2, a3);
    ws.openDoc(b1, { referenceId: a1.id, direction: 'right' });
    ws.openDoc(b2, { referenceId: b1.id });

    await ws.closeOthers(a2.id);
    expect(ws.docIdsInOrder()).toEqual([a2.id, b1.id, b2.id]);

    await ws.closeAll(b2.id);
    expect(ws.docIdsInOrder()).toEqual([a2.id]);
    expect([...docs.keys()]).toEqual([a2.id]);
  });

  it('closeAll with no target acts on the active group', async () => {
    const [a1, a2, b1] = ['a1.md', 'a2.md', 'b1.md'].map(fileDoc);
    open(a1, a2);
    ws.openDoc(b1, { referenceId: a1.id, direction: 'right' });
    ws.activate(a2.id);

    await ws.closeAll();

    expect(ws.docIdsInOrder()).toEqual([b1.id]);
  });

  it('releases the path of every tab Close Others and Close All close (Ruling 185)', async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    open(a, b, c);

    await ws.closeOthers(a.id);
    expect(vi.mocked(releasePath).mock.calls.map(([path]) => path).sort()).toEqual(['/notes/b.md', '/notes/c.md']);

    await ws.closeAll();
    expect(releasePath).toHaveBeenLastCalledWith('/notes/a.md');
  });

  it('closeOthers asks about a dirty tab before closing any', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    const c = fileDoc('c.md');
    open(a, b, c);
    c.text = 'unsaved';
    messageDialog.mockResolvedValue('Cancel');

    await ws.closeOthers(a.id);

    expect(ws.docIdsInOrder()).toEqual([a.id, b.id, c.id]);
  });
});

describe('Close Tabs to the Left and Right', () => {
  it("closes the tabs on that side in the tab's own group only", async () => {
    const [a1, a2, a3, a4, b1, b2] = ['a1.md', 'a2.md', 'a3.md', 'a4.md', 'b1.md', 'b2.md'].map(fileDoc);
    open(a1, a2, a3, a4);
    ws.openDoc(b1, { referenceId: a1.id, direction: 'right' });
    ws.openDoc(b2, { referenceId: b1.id });

    await ws.closeToSide(a3.id, 'left');
    expect(ws.docIdsInOrder()).toEqual([a3.id, a4.id, b1.id, b2.id]);

    await ws.closeToSide(a3.id, 'right');
    expect(ws.docIdsInOrder()).toEqual([a3.id, b1.id, b2.id]);
    expect([...docs.keys()].sort()).toEqual([a3.id, b1.id, b2.id].sort());
  });

  it('leaves pinned tabs open, as Close Others does', async () => {
    const [p, a, b] = ['p.md', 'a.md', 'b.md'].map(fileDoc);
    open(p, a, b);
    ws.setPinned(p.id, true);

    await ws.closeToSide(b.id, 'left');

    expect(ws.docIdsInOrder()).toEqual([p.id, b.id]);
  });

  it("closes the dirty tabs on that side after Don't Save, asking once each", async () => {
    const [a, b, c, d] = ['a.md', 'b.md', 'c.md', 'd.md'].map(fileDoc);
    open(a, b, c, d);
    c.text = 'unsaved c';
    d.text = 'unsaved d';
    messageDialog.mockResolvedValue("Don't Save");

    await ws.closeToSide(b.id, 'right');

    expect(messageDialog).toHaveBeenCalledTimes(2);
    expect(ws.docIdsInOrder()).toEqual([a.id, b.id]);
  });

  it('closes nothing when a prompt is cancelled, as Close Others does', async () => {
    const [a, b, c, d] = ['a.md', 'b.md', 'c.md', 'd.md'].map(fileDoc);
    open(a, b, c, d);
    c.text = 'unsaved c';
    d.text = 'unsaved d';
    messageDialog.mockResolvedValueOnce("Don't Save").mockResolvedValueOnce('Cancel');

    await ws.closeToSide(b.id, 'right');

    expect(messageDialog).toHaveBeenCalledTimes(2);
    expect(ws.docIdsInOrder()).toEqual([a.id, b.id, c.id, d.id]);
    expect(docs.size).toBe(4);
  });

  it('disables each item when no tab is on its side in the group', async () => {
    const [a, b, c, solo] = ['a.md', 'b.md', 'c.md', 'solo.md'].map(fileDoc);
    open(a, b, c);
    ws.openDoc(solo, { referenceId: a.id, direction: 'right' });
    const sides = () =>
      ['Close Tabs to the Left', 'Close Tabs to the Right'].map((label) => native.items.get(idOf(label))?.enabled);

    await showTabMenu(a.id);
    expect(sides()).toEqual([false, true]);
    await showTabMenu(b.id);
    expect(sides()).toEqual([true, true]);
    await showTabMenu(c.id);
    expect(sides()).toEqual([true, false]);
    await showTabMenu(solo.id);
    expect(sides()).toEqual([false, false]);
  });

  it('closes beside the tab right-clicked, not the active one', async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    open(a, b, c);
    ws.activate(a.id);

    await showTabMenu(b.id);
    choose(idOf('Close Tabs to the Right'));
    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([a.id, b.id]));

    await showTabMenu(b.id);
    choose(idOf('Close Tabs to the Left'));
    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([b.id]));
  });
});

describe('showTabMenu', () => {
  it('builds one shared menu with separators and only the bound shortcut hints (Rulings 164, 179)', async () => {
    const a = fileDoc('a.md');
    const b = untitled();
    open(a, b);

    await showTabMenu(a.id);
    await showTabMenu(b.id);

    expect(native.menus).toHaveLength(1);
    const menu = native.menus[0];
    expect(menu.items.map((item) => item.item ?? item.text)).toEqual([
      'Close',
      'Close Others',
      'Close Tabs to the Left',
      'Close Tabs to the Right',
      'Close All',
      'Separator',
      'Copy Contents',
      'Copy Path',
      'Separator',
      'Split Right',
      'Split Down',
      'Open in New Window',
      'Separator',
      'Pin Tab',
      'Reveal in Finder',
    ]);
    const hints = menu.items.filter((item) => item.accelerator).map((item) => item.text);
    expect(hints).toEqual(['Close', 'Split Right']);
    expect(menu.items.find((item) => item.text === 'Close')?.accelerator).toBe('CmdOrCtrl+W');
    expect(menu.items.find((item) => item.text === 'Split Right')?.accelerator).toBe('CmdOrCtrl+\\');
    expect(popupMenu).toHaveBeenLastCalledWith(menu.rid);
    expect(menu.popup).not.toHaveBeenCalled();
  });

  it('updates labels and enabled flags for the doc right-clicked', async () => {
    const a = fileDoc('a.md');
    const b = untitled();
    open(a, b);
    ws.setPinned(a.id, true);

    await showTabMenu(a.id);
    const pin = [...native.items.values()].find((item) => /pin tab/i.test(item.text))!;
    const copyPath = [...native.items.values()].find((item) => item.text === 'Copy Path')!;
    expect(pin.text).toBe('Unpin Tab');
    expect(copyPath.enabled).toBe(true);

    const built = vi.mocked(MenuItem.new).mock.calls.length;
    await showTabMenu(b.id);
    expect(pin.text).toBe('Pin Tab');
    expect(copyPath.enabled).toBe(false);
    expect(vi.mocked(MenuItem.new).mock.calls.length).toBe(built);
    expect(native.menus).toHaveLength(1);
  });

  it('copies the buffer, unsaved edits included, from Copy Contents', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(a, b);
    a.text = '# a.md\nnot saved yet\n';

    await showTabMenu(a.id);
    choose(idOf('Copy Contents'));

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('# a.md\nnot saved yet\n'));
  });

  it('copies the absolute path and reveals the file of the doc right-clicked', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(a, b);

    await showTabMenu(a.id);
    choose(idOf('Copy Path'));
    choose(idOf('Reveal in Finder'));

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('/notes/a.md');
      expect(revealItemInDir).toHaveBeenCalledWith('/notes/a.md');
    });
  });

  it('pins the doc right-clicked, moving it left', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(a, b);

    await showTabMenu(b.id);
    choose(idOf('Pin Tab'));

    await vi.waitFor(() => expect(b.pinned).toBe(true));
    expect(ws.docIdsInOrder()).toEqual([b.id, a.id]);
  });

  it('closes the doc right-clicked, not the active one', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(a, b);

    await showTabMenu(a.id);
    choose(idOf('Close'));

    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([b.id]));
  });

  it("closes the right-clicked tab's group only from Close All", async () => {
    const [a1, b1, b2] = ['a1.md', 'b1.md', 'b2.md'].map(fileDoc);
    open(a1);
    ws.openDoc(b1, { referenceId: a1.id, direction: 'right' });
    ws.openDoc(b2, { referenceId: b1.id });
    ws.activate(a1.id);

    await showTabMenu(b1.id);
    choose(idOf('Close All'));

    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([a1.id]));
  });

  it('keeps the tab right-clicked in its group and adds a view of its doc on the right or below (spec item 11)', async () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(fileDoc);
    open(a, b, c);

    await showTabMenu(a.id);
    choose(idOf('Split Right'));
    await vi.waitFor(() => expect(ws.groupCount()).toBe(2));
    expect(ws.panelIdsInOrder()).toEqual([a.id, b.id, c.id, viewPanelId(a.id, 2)]);

    await showTabMenu(b.id);
    choose(idOf('Split Down'));
    await vi.waitFor(() => expect(ws.groupCount()).toBe(3));
    expect(ws.panelIdsInOrder()).toEqual([a.id, b.id, c.id, viewPanelId(b.id, 2), viewPanelId(a.id, 2)]);
  });

  it("gives each item an id of this window's own (Ruling 188)", async () => {
    const a = fileDoc('a.md');
    open(a);

    await showTabMenu(a.id);

    expect(idOf('Close')).toBe('tab-close@main');
    expect([...native.items.keys()].every((id) => id.endsWith('@main'))).toBe(true);
  });

  it('moves the doc right-clicked to a new window', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    open(a, b);

    await showTabMenu(a.id);
    choose(idOf('Open in New Window'));

    await vi.waitFor(() => expect(openDocInNewWindow).toHaveBeenCalledWith(a.id));
  });

  it('keeps the splits enabled as the tab gains a neighbour and is left alone again', async () => {
    const [a, b] = ['a.md', 'b.md'].map(fileDoc);
    open(a, b);
    const splitsEnabled = () => [idOf('Split Right'), idOf('Split Down')].map((id) => native.items.get(id)?.enabled);

    await showTabMenu(a.id);
    expect(splitsEnabled()).toEqual([true, true]);

    await ws.closeDoc(b.id);
    await showTabMenu(a.id);
    expect(splitsEnabled()).toEqual([true, true]);
  });

  it('enables the splits with no workspace attached to ask, as the other items are', async () => {
    const a = fileDoc('a.md');
    open(a);
    const otherHost = document.createElement('div');
    new Workspace(otherHost).dispose(); // the last one attached, now gone

    await showTabMenu(a.id);

    expect(native.items.get(idOf('Split Right'))?.enabled).toBe(true);
    expect(native.items.get(idOf('Split Down'))?.enabled).toBe(true);
  });

  it('ignores a second right-click until the first menu has closed (Ruling 175)', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(a, b);
    ws.setPinned(a.id, true);
    await showTabMenu(b.id);
    const popup = vi.mocked(popupMenu);
    popup.mockClear();
    let closeMenu: () => void = () => {};
    popup.mockImplementationOnce(() => new Promise<void>((resolve) => (closeMenu = resolve)));

    const first = showTabMenu(a.id);
    await vi.waitFor(() => expect(popup).toHaveBeenCalledOnce());
    await showTabMenu(b.id);
    expect(popup).toHaveBeenCalledOnce();
    expect(native.items.get(idOf('Unpin Tab'))).toBeDefined();
    choose(idOf('Close'));
    closeMenu();
    await first;

    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([b.id]));
    await showTabMenu(b.id);
    expect(popup).toHaveBeenCalledTimes(2);
  });

  it('shows an error when the menu cannot open (Ruling 175)', async () => {
    const a = fileDoc('a.md');
    open(a);
    await showTabMenu(a.id);
    vi.mocked(popupMenu).mockRejectedValueOnce(new Error('popup refused'));

    host
      .querySelector(`.lintel-tab[data-doc-id="${a.id}"]`)!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(String(messageDialog.mock.calls[0]?.[0])).toContain('popup refused'));
    await showTabMenu(a.id);
    expect(popupMenu).toHaveBeenCalled();
  });

  it('shows an error from an action in a dialog', async () => {
    const a = fileDoc('a.md');
    open(a);
    vi.mocked(writeText).mockRejectedValueOnce(new Error('clipboard busy'));

    await showTabMenu(a.id);
    choose(idOf('Copy Contents'));

    await vi.waitFor(() => expect(String(messageDialog.mock.calls[0]?.[0])).toContain('clipboard busy'));
  });
});

// Built from a restored layout that names a second view, as a relaunch does.
describe('the tab menu on a later view of a doc (M4.1)', () => {
  // a on the left; c, then a's second view, on the right.
  function twoViews() {
    const [a, c, stand] = ['a.md', 'c.md', 'stand-in.md'].map(fileDoc);
    open(a);
    ws.openDoc(c, { referenceId: a.id, direction: 'right' });
    ws.openDoc(stand, { referenceId: c.id });
    const panel2 = viewPanelId(a.id, 2);
    const layout = JSON.parse(JSON.stringify(ws.toJSON()).replaceAll(`"${stand.id}"`, `"${panel2}"`));
    layout.panels[panel2].params.docId = a.id;
    docs.delete(stand.id);
    ws.fromJSON(layout);
    flushSync();
    return { a, c, panel2 };
  }

  it("shows the doc's items, and Close Others keeps that doc's views", async () => {
    const { a, panel2 } = twoViews();

    await showTabMenu(panel2);
    expect(native.items.get(idOf('Pin Tab'))).toBeDefined();
    choose(idOf('Close Others'));

    await vi.waitFor(() => expect(ws.panelIdsInOrder()).toEqual([a.id, panel2]));
  });

  it('Close closes only the view right-clicked and keeps the doc (M4.2)', async () => {
    const { a, c, panel2 } = twoViews();

    await showTabMenu(panel2);
    choose(idOf('Close'));

    await vi.waitFor(() => expect(ws.panelIdsInOrder()).toEqual([a.id, c.id]));
    expect(docs.has(a.id)).toBe(true);
  });

  it('Close on the first view closes only it while the doc has another (M4.2)', async () => {
    const { a, c, panel2 } = twoViews();

    await showTabMenu(a.id);
    choose(idOf('Close'));

    await vi.waitFor(() => expect(ws.panelIdsInOrder()).toEqual([c.id, panel2]));
    expect(docs.has(a.id)).toBe(true);
  });

  it('splits the view right-clicked, adding a third view beside its group', async () => {
    const { a, c, panel2 } = twoViews();
    ws.activate(c.id);

    await showTabMenu(panel2);
    choose(idOf('Split Right'));

    await vi.waitFor(() => expect(ws.groupCount()).toBe(3));
    expect(ws.panelIdsInOrder()).toEqual([a.id, c.id, panel2, viewPanelId(a.id, 3)]);
  });

  it('Split on a view that closed while its menu was open does nothing, with no error (Ruling 40)', async () => {
    const a = fileDoc('a.md');
    open(a);
    const second = ws.split(a.id, 'right')!;

    await showTabMenu(second);
    await ws.closeView(second);
    choose(idOf('Split Right'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(messageDialog).not.toHaveBeenCalled();
    expect(ws.panelIdsInOrder()).toEqual([a.id]);
  });

  it('Open in New Window on a view made by Split moves its doc (M4.3)', async () => {
    const a = fileDoc('a.md');
    open(a);
    const second = ws.split(a.id, 'right')!;

    await showTabMenu(second);
    choose(idOf('Open in New Window'));

    await vi.waitFor(() => expect(openDocInNewWindow).toHaveBeenCalledWith(a.id));
  });
});

describe('right-clicking a tab', () => {
  it('opens the tab menu for that tab instead of the webview menu', async () => {
    const a = fileDoc('a.md');
    const b = fileDoc('b.md');
    open(a, b);
    const name = host.querySelector(`.lintel-tab[data-doc-id="${a.id}"] .name`)!;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 });

    name.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(popupMenu).toHaveBeenCalledWith(native.menus[0].rid));
    expect(native.menus[0].popup).not.toHaveBeenCalled();
    choose(idOf('Close'));
    await vi.waitFor(() => expect(ws.docIdsInOrder()).toEqual([b.id]));
  });

  // The menu would take the release, and WebKit would lose the next click (v0.2 Ruling 61).
  it('opens the menu only once the right button is released', async () => {
    const a = fileDoc('a.md');
    open(a);
    await showTabMenu(a.id);
    vi.mocked(popupMenu).mockClear();
    const tab = host.querySelector(`.lintel-tab[data-doc-id="${a.id}"]`)!;

    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(popupMenu).not.toHaveBeenCalled();
    window.dispatchEvent(new MouseEvent('pointerup', { button: 2, buttons: 0 }));

    await vi.waitFor(() => expect(popupMenu).toHaveBeenCalledOnce());
  });

  it('shows no menu if the window loses focus before the release', async () => {
    const a = fileDoc('a.md');
    open(a);
    await showTabMenu(a.id);
    vi.mocked(popupMenu).mockClear();
    const tab = host.querySelector(`.lintel-tab[data-doc-id="${a.id}"]`)!;

    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2 }));
    window.dispatchEvent(new Event('blur'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    window.dispatchEvent(new MouseEvent('pointerup', { button: 2, buttons: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(popupMenu).not.toHaveBeenCalled();
    await showTabMenu(a.id);
    expect(popupMenu).toHaveBeenCalledOnce();
  });
});

describe('runTabAction, which the Window menu shares (spec item 8)', () => {
  it('runs each Window menu action on the tab and doc given', async () => {
    const [a, b, c, d] = ['a.md', 'b.md', 'c.md', 'd.md'].map(fileDoc);
    open(a, b, c, d);

    await runTabAction('tab-copy-path', ws, b, b.id);
    expect(writeText).toHaveBeenCalledWith('/notes/b.md');
    await runTabAction('tab-reveal', ws, b, b.id);
    expect(revealItemInDir).toHaveBeenCalledWith('/notes/b.md');
    await runTabAction('tab-new-window', ws, b, b.id);
    expect(openDocInNewWindow).toHaveBeenCalledWith(b.id);
    await runTabAction('tab-close-right', ws, b, b.id);
    expect([a, b, c, d].map((doc) => docs.has(doc.id))).toEqual([true, true, false, false]);
    await runTabAction('tab-close-others', ws, b, b.id);
    expect([docs.has(a.id), docs.has(b.id)]).toEqual([false, true]);
    await runTabAction('tab-pin', ws, b, b.id);
    expect(b.pinned).toBe(true);
    const e = fileDoc('e.md');
    open(e);
    await runTabAction('tab-close-all', ws, e, e.id);
    expect([docs.has(b.id), docs.has(e.id)]).toEqual([true, false]); // b is pinned
  });

  it('copies and reveals nothing for an untitled doc', async () => {
    const doc = untitled();
    open(doc);

    await runTabAction('tab-copy-path', ws, doc, doc.id);
    await runTabAction('tab-reveal', ws, doc, doc.id);

    expect(writeText).not.toHaveBeenCalled();
    expect(revealItemInDir).not.toHaveBeenCalled();
  });
});

describe('tabItemEnabled, the rule both menus share (Ruling 82)', () => {
  const facts = { hasPath: true, hasLeft: true, hasRight: true, tooLarge: false };

  it('turns off Copy Path and Reveal without a path, and Open in New Window above the limit', () => {
    expect(tabItemEnabled('tab-copy-path', { ...facts, hasPath: false })).toBe(false);
    expect(tabItemEnabled('tab-reveal', { ...facts, hasPath: false })).toBe(false);
    expect(tabItemEnabled('tab-new-window', { ...facts, tooLarge: true })).toBe(false);
    expect(tabItemEnabled('tab-close-right', { ...facts, hasRight: false })).toBe(false);
    for (const id of ['tab-pin', 'tab-close-others', 'tab-close-all', 'tab-new-window', 'tab-copy-path'] as const) {
      expect(tabItemEnabled(id, facts)).toBe(true);
    }
  });

  it('gives the Window menu the state of the active tab, or none', () => {
    const doc = untitled();
    doc.pinned = true;

    expect(activeTabState(doc, true, false)).toEqual({
      hasTab: true,
      hasPath: false,
      pinned: true,
      hasRight: true,
      tooLarge: false,
    });
    // App works out the size, on a debounce, so typing stays cheap (Ruling 95).
    doc.text = 'é'.repeat(5_000_001);
    expect(activeTabState(doc, false, false)).toMatchObject({ hasRight: false, tooLarge: false });
    expect(activeTabState(doc, false, true)).toMatchObject({ tooLarge: true });
    expect(activeTabState(undefined, true, true)).toMatchObject({ hasTab: false, hasRight: false, tooLarge: false });
  });
});

function idOf(label: string): string {
  const found = [...native.items.values()].find((item) => item.text === label);
  if (!found?.id) throw new Error(`no item labelled ${label}`);
  return found.id;
}
