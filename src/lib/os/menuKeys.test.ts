import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { menuEntries, menuShortcuts, type MenuShortcut } from './menu';
import { listenMenuKeys, PAIR_MS, parseAccelerator } from './menuKeys';
import type { Platform } from './platform';
import { openSearchPanel, search } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { flatten, handlers, type Entry } from '../../test/menu';
import { createDoc } from '../docs/store.svelte';
import { registerView, setActiveDocSource } from '../editor/views';
import { nextMisspelling } from '../spell/nextMisspelling';
import { nextLintProblem } from '../lint/nextLintProblem';
import { lintExtension, lintSource, setKeyboardCard } from '../lint/lintExtension';
import { formattingKeymap } from '../editor/commands';
import { setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';

vi.mock('../../settings/settingsWindow', () => ({ focusedSettingsWindow: vi.fn(async () => null) }));
vi.mock('../spell/nextMisspelling', () => ({ nextMisspelling: vi.fn(async () => true) }));
vi.mock('../lint/nextLintProblem', () => ({ nextLintProblem: vi.fn(async () => true) }));

// Built apart from the parser, so a key it cannot read fails here.
const KEY_CODES: Record<string, string> = {
  ',': 'Comma',
  '\\': 'Backslash',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  ';': 'Semicolon',
  "'": 'Quote',
  Tab: 'Tab',
  F6: 'F6',
  F7: 'F7',
  F8: 'F8',
  Enter: 'Enter',
};

/** The keydown a US keyboard sends for a menu accelerator off macOS. */
function chordEvent(accelerator: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const tokens = accelerator.split('+');
  const k = tokens.pop() ?? '';
  const mods = new Set(tokens.map((t) => t.toLowerCase()));
  const shiftKey = mods.has('shift');
  let key = k;
  let code = KEY_CODES[k];
  if (/^[a-z]$/i.test(k)) {
    key = shiftKey ? k.toUpperCase() : k.toLowerCase();
    code = `Key${k.toUpperCase()}`;
  } else if (/^[0-9]$/.test(k)) {
    code = `Digit${k}`;
  }
  if (!code) throw new Error(`chordEvent cannot press ${accelerator}`);
  return keydown(key, code, {
    ctrlKey: mods.has('cmdorctrl') || mods.has('ctrl'),
    shiftKey,
    altKey: mods.has('alt'),
    ...init,
  });
}

function keydown(key: string, code: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...init });
}

function listen(shortcuts: MenuShortcut[], platform: Platform) {
  const stop = listenMenuKeys(shortcuts, platform);
  onTestFinished(stop);
  return stop;
}

/** Real shortcuts with each action swapped for a spy, keyed by item id. */
function spiedShortcuts(platform: Platform) {
  const spies = new Map<string, ReturnType<typeof vi.fn>>();
  const shortcuts = menuShortcuts(handlers(), platform).map((s) => {
    const action = vi.fn();
    spies.set(s.id, action);
    return { ...s, action };
  });
  return { shortcuts, spies };
}

function editorElement() {
  const editor = document.createElement('div');
  editor.className = 'cm-editor';
  const content = document.createElement('div');
  content.className = 'cm-content';
  editor.append(content);
  document.body.append(editor);
  onTestFinished(() => editor.remove());
  const saw = vi.fn();
  content.addEventListener('keydown', saw);
  return { content, saw };
}

let now = Date.UTC(2026, 10, 29);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Leaves any earlier test's unpaired runs well outside the pairing window.
  now += 100 * PAIR_MS;
  vi.setSystemTime(now);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the menu shortcut table (v0.2 Ruling 58)', () => {
  it.each(['windows', 'linux'] as const)('holds every menu item with an accelerator on %s', (platform) => {
    const h = handlers();
    const accelerated = flatten(menuEntries(h, [], platform) as Entry[])
      .filter((e) => e.accelerator)
      .map((e) => [e.id, e.accelerator]);
    expect(accelerated.length).toBeGreaterThanOrEqual(17);
    expect(menuShortcuts(h, platform).map((s) => [s.id, s.accelerator])).toEqual(accelerated);
  });

  it.each(['windows', 'linux'] as const)("runs each item's action, and only it, on its chord on %s", (platform) => {
    const { shortcuts, spies } = spiedShortcuts(platform);
    listen(shortcuts, platform);
    for (const { id, accelerator } of shortcuts) {
      const press = chordEvent(accelerator);
      document.body.dispatchEvent(press);
      expect(press.defaultPrevented, accelerator).toBe(true);
      for (const [other, spy] of spies) {
        expect(spy, `${accelerator} ran ${other}`).toHaveBeenCalledTimes(other === id ? 1 : 0);
      }
      for (const spy of spies.values()) spy.mockClear();
    }
  });

  it.each([
    ['CmdOrCtrl+N', 'newDoc', []],
    ['CmdOrCtrl+O', 'open', []],
    ['CmdOrCtrl+Shift+S', 'saveAs', []],
    ['CmdOrCtrl+,', 'openSettings', []],
    ['CmdOrCtrl+1', 'setMode', ['edit']],
    ['CmdOrCtrl+2', 'setMode', ['split']],
    ['CmdOrCtrl+3', 'setMode', ['read']],
    ['CmdOrCtrl+\\', 'split', ['right']],
    ['Ctrl+Tab', 'nextTab', []],
    ['Ctrl+Shift+Tab', 'previousTab', []],
    ['CmdOrCtrl+S', 'save', []],
    ['CmdOrCtrl+W', 'closeTab', []],
    ['CmdOrCtrl+Q', 'quit', []],
  ] as const)('runs %s as the menu item does', (accelerator, handler, args) => {
    const h = handlers();
    listen(menuShortcuts(h, 'windows'), 'windows');
    document.body.dispatchEvent(chordEvent(accelerator));
    expect(h[handler]).toHaveBeenCalledOnce();
    expect(h[handler]).toHaveBeenCalledWith(...args);
  });

  it('runs Ctrl+P as File > Print and stops the key, so WebView2 does not print as well', () => {
    const h = handlers();
    listen(menuShortcuts(h, 'windows'), 'windows');
    const press = chordEvent('CmdOrCtrl+P');
    document.body.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(h.print).toHaveBeenCalledOnce();
    expect(h.print).toHaveBeenCalledWith();
  });

  it('does nothing on macOS, where the menu accelerators fire', () => {
    const { shortcuts, spies } = spiedShortcuts('macos');
    listen(shortcuts, 'macos');
    for (const { accelerator } of shortcuts) {
      document.body.dispatchEvent(chordEvent(accelerator));
      document.body.dispatchEvent(chordEvent(accelerator, { ctrlKey: false, metaKey: true }));
    }
    for (const spy of spies.values()) expect(spy).not.toHaveBeenCalled();
  });

  it('runs before the editor sees the key, until stopped', () => {
    const h = handlers();
    const stop = listen(menuShortcuts(h, 'windows'), 'windows');
    const { content, saw } = editorElement();
    const one = chordEvent('CmdOrCtrl+1');
    content.dispatchEvent(one);
    expect(h.setMode).toHaveBeenCalledWith('edit');
    expect(one.defaultPrevented).toBe(true);
    expect(saw).not.toHaveBeenCalled();

    stop();
    content.dispatchEvent(chordEvent('CmdOrCtrl+2'));
    expect(h.setMode).toHaveBeenCalledOnce();
    expect(saw).toHaveBeenCalledOnce();
  });
});

describe('matching a key press to a chord', () => {
  function listenWindows() {
    const h = handlers();
    listen(menuShortcuts(h, 'windows'), 'windows');
    return h;
  }

  it('needs the exact modifiers', () => {
    const h = listenWindows();
    for (const press of [
      keydown('s', 'KeyS'),
      keydown('s', 'KeyS', { ctrlKey: true, altKey: true }),
      keydown('s', 'KeyS', { ctrlKey: true, metaKey: true }),
      keydown('S', 'KeyS', { shiftKey: true }),
      keydown('Tab', 'Tab', { ctrlKey: true, altKey: true }),
    ]) {
      document.body.dispatchEvent(press);
      expect(press.defaultPrevented, `${press.key} ctrl=${press.ctrlKey}`).toBe(false);
    }
    expect(h.save).not.toHaveBeenCalled();
    expect(h.saveAs).not.toHaveBeenCalled();
    expect(h.nextTab).not.toHaveBeenCalled();

    document.body.dispatchEvent(keydown('S', 'KeyS', { ctrlKey: true, shiftKey: true }));
    expect(h.saveAs).toHaveBeenCalledOnce();
    expect(h.save).not.toHaveBeenCalled();
  });

  it.each(['shiftKey', 'altKey', 'metaKey'] as const)('does nothing for Ctrl+1 with %s held too', (mod) => {
    const h = listenWindows();
    const press = keydown('1', 'Digit1', { ctrlKey: true, [mod]: true });
    document.body.dispatchEvent(press);
    expect(h.setMode).not.toHaveBeenCalled();
    expect(press.defaultPrevented).toBe(false);
  });

  it('does nothing without Ctrl, or for a digit no item uses', () => {
    const h = listenWindows();
    document.body.dispatchEvent(keydown('1', 'Digit1'));
    document.body.dispatchEvent(keydown('4', 'Digit4', { ctrlKey: true }));
    expect(h.setMode).not.toHaveBeenCalled();
  });

  it('reads digits by key position, so AZERTY Ctrl+& is Ctrl+1', () => {
    const h = listenWindows();
    document.body.dispatchEvent(keydown('&', 'Digit1', { ctrlKey: true }));
    expect(h.setMode).toHaveBeenCalledWith('edit');
  });

  it('reads punctuation by the character typed, so the UK backslash key splits and Ctrl+# does not', () => {
    const h = listenWindows();
    const hash = keydown('#', 'Backslash', { ctrlKey: true });
    document.body.dispatchEvent(hash);
    expect(h.split).not.toHaveBeenCalled();
    expect(hash.defaultPrevented).toBe(false);

    document.body.dispatchEvent(keydown('\\', 'IntlBackslash', { ctrlKey: true }));
    expect(h.split).toHaveBeenCalledExactlyOnceWith('right');
  });

  it('opens Settings on AZERTY Ctrl+, (the M key), not on Ctrl+; (the comma key)', () => {
    const h = listenWindows();
    const semicolon = keydown(';', 'Comma', { ctrlKey: true });
    document.body.dispatchEvent(semicolon);
    expect(h.openSettings).not.toHaveBeenCalled();
    expect(semicolon.defaultPrevented).toBe(false);

    document.body.dispatchEvent(keydown(',', 'KeyM', { ctrlKey: true }));
    expect(h.openSettings).toHaveBeenCalledOnce();
  });

  it('reads punctuation by key position when the layout types a non-ASCII character there', () => {
    const h = listenWindows();
    document.body.dispatchEvent(keydown('б', 'Comma', { ctrlKey: true }));
    expect(h.openSettings).toHaveBeenCalledOnce();
  });

  it('skips a key pressed while an input method is composing', () => {
    const h = listenWindows();
    const press = keydown('2', 'Digit2', { ctrlKey: true, isComposing: true });
    document.body.dispatchEvent(press);
    expect(h.setMode).not.toHaveBeenCalled();
    expect(press.defaultPrevented).toBe(false);
  });

  it("reads letters by the character typed, so AZERTY's Ctrl+A on the Q key does not quit", () => {
    const h = listenWindows();
    const selectAll = keydown('a', 'KeyQ', { ctrlKey: true });
    document.body.dispatchEvent(selectAll);
    expect(h.quit).not.toHaveBeenCalled();
    expect(selectAll.defaultPrevented).toBe(false);

    document.body.dispatchEvent(keydown('q', 'KeyA', { ctrlKey: true }));
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('reads a letter by key position when the layout types a non-Latin letter', () => {
    const h = listenWindows();
    document.body.dispatchEvent(keydown('ы', 'KeyS', { ctrlKey: true }));
    expect(h.save).toHaveBeenCalledOnce();
    // An ASCII character on that key is what the layout types there, not a letter.
    const bracket = keydown('[', 'KeyF', { ctrlKey: true, altKey: true });
    document.body.dispatchEvent(bracket);
    expect(bracket.defaultPrevented).toBe(false);
  });

  it('leaves AltGr alone, which Windows sends as Ctrl+Alt', () => {
    listenWindows();
    const altGr = keydown('đ', 'KeyF', { ctrlKey: true, altKey: true, modifierAltGraph: true } as KeyboardEventInit);
    document.body.dispatchEvent(altGr);
    expect(altGr.defaultPrevented).toBe(false);
  });

  it('reads function keys by position, and Cmd+; (Ruling 84)', () => {
    const none = { ctrl: false, shift: false, alt: false, meta: false };
    expect(parseAccelerator('F7')).toEqual({ ...none, key: { code: 'F7' } });
    expect(parseAccelerator('CmdOrCtrl+F5')).toEqual({ ...none, ctrl: true, key: { code: 'F5' } });
    expect(parseAccelerator('Shift+f12')).toEqual({ ...none, shift: true, key: { code: 'F12' } });
    expect(parseAccelerator('F24')).toEqual({ ...none, key: { code: 'F24' } });
    expect(parseAccelerator('Cmd+;')).toEqual({ ...none, meta: true, key: { char: ';', code: 'Semicolon' } });
    expect(parseAccelerator('F0')).toBeNull();
    expect(parseAccelerator('F25')).toBeNull();
    expect(parseAccelerator('F07')).toBeNull();
  });

  it('reads Enter by position, for Show Fixes at Cursor (Ruling 91)', () => {
    const none = { ctrl: false, shift: false, alt: false, meta: false };
    expect(parseAccelerator('Alt+Enter')).toEqual({ ...none, alt: true, key: { code: 'Enter' } });
    expect(parseAccelerator('Option+enter')).toEqual({ ...none, alt: true, key: { code: 'Enter' } });
  });

  it.each(['windows', 'linux'] as const)(
    'runs Next Lint Problem once on a real F8 press in the editor on %s, with its native echo too',
    async (platform) => {
      const doc = createDoc({ path: '/f8.md', raw: 'a ', hash: 'h', mode: 'edit' });
      const view = new EditorView({ parent: document.body, doc: 'a ' });
      onTestFinished(() => view.destroy());
      onTestFinished(registerView(doc.id, doc.id, view));
      setActiveDocSource({ activePanelId: () => doc.id });
      onTestFinished(() => setActiveDocSource(null));
      vi.mocked(nextLintProblem).mockClear();
      const h = handlers();
      listen(menuShortcuts(h, platform), platform);
      const echo = flatten(menuEntries(h, [], platform) as Entry[]).find((e) => e.id === 'next-lint-problem')!;

      const press = keydown('F8', 'F8');
      view.contentDOM.dispatchEvent(press);
      echo.action!('next-lint-problem');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(press.defaultPrevented).toBe(true);
      expect(nextLintProblem).toHaveBeenCalledExactlyOnceWith(view, expect.any(Function));
    },
  );

  // A linted editor with a fixable issue under the cursor, counting the cards that open.
  async function showFixesEditor(platform: Platform, text = 'a \n') {
    const config = () => ({ default: false, MD009: true });
    const doc = createDoc({ path: '/ae.md', raw: text, hash: 'h', mode: 'edit' });
    const counts = { opened: 0 };
    const view = new EditorView({
      state: EditorState.create({
        doc: text,
        extensions: [
          keymap.of(formattingKeymap),
          search(),
          lintExtension(config, () => {}),
          EditorView.updateListener.of((u) => {
            for (const tr of u.transactions) {
              counts.opened += tr.effects.filter((e) => e.is(setKeyboardCard) && e.value).length;
            }
          }),
        ],
      }),
      parent: document.body,
    });
    onTestFinished(() => view.destroy());
    view.dispatch(setDiagnostics(view.state, await lintSource(config, () => {})(view)));
    view.dispatch({ selection: { anchor: 1 } });
    onTestFinished(registerView(doc.id, doc.id, view));
    setActiveDocSource({ activePanelId: () => doc.id });
    onTestFinished(() => setActiveDocSource(null));
    const h = handlers();
    listen(menuShortcuts(h, platform), platform);
    const item = flatten(menuEntries(h, [], platform) as Entry[]).find((e) => e.id === 'show-fixes')!;
    const echo = () => item.action!('show-fixes');
    return { view, counts, echo };
  }

  const ALT_ENTER = { key: 'Enter', code: 'Enter', keyCode: 13, altKey: true };
  const pressOn = (target: EventTarget, init: KeyboardEventInit = ALT_ENTER) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it.each([
    ['windows', 'key first'],
    ['linux', 'key first'],
    ['windows', 'echo first'],
  ] as const)(
    'opens the card once for a real Alt+Enter in the editor on %s, with its native echo, %s (Ruling 91)',
    async (platform, order) => {
      const { view, counts, echo } = await showFixesEditor(platform);

      if (order === 'echo first') echo();
      const press = pressOn(view.contentDOM);
      if (order === 'key first') echo();
      await settle();

      expect(press.defaultPrevented).toBe(true);
      expect(counts.opened).toBe(1);
      expect(view.dom.querySelector('.cm-lintCard-keyboard')).not.toBeNull();
    },
  );

  it.each(['windows', 'linux'] as const)(
    'leaves Alt+Enter in the find field to find the next match, and drops its echo, on %s (Ruling 111)',
    async (platform) => {
      const { view, counts, echo } = await showFixesEditor(platform, 'a \nfoo\n');
      openSearchPanel(view);
      const field = view.dom.querySelector<HTMLInputElement>('.cm-search input[name=search]')!;
      field.value = 'foo';
      field.dispatchEvent(new Event('change'));

      pressOn(field);
      echo();
      await settle();

      expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('foo');
      expect(counts.opened).toBe(0);
    },
  );

  it.each(['windows', 'linux'] as const)(
    'drops the echo of Alt+Enter in the find field when the match found has a lint issue, on %s (Ruling 111)',
    async (platform) => {
      // The trailing space after foo is an issue, so an echo that ran would open its card.
      const { view, counts, echo } = await showFixesEditor(platform, 'a \nfoo \n');
      openSearchPanel(view);
      const field = view.dom.querySelector<HTMLInputElement>('.cm-search input[name=search]')!;
      field.value = 'foo';
      field.dispatchEvent(new Event('change'));
      vi.setSystemTime(now + 10 * PAIR_MS);

      pressOn(field);
      echo();
      await settle();

      expect(view.state.selection.main).toMatchObject({ from: 3, to: 6 });
      expect(counts.opened).toBe(0);
    },
  );

  it.each(['windows', 'linux'] as const)(
    'leaves Alt+Enter in an open card to the card, and drops its echo, on %s (Ruling 111)',
    async (platform) => {
      const { view, counts, echo } = await showFixesEditor(platform);
      pressOn(view.contentDOM);
      await settle();
      const fix = view.dom.querySelector<HTMLElement>('.cm-lintCard-fix')!;
      expect(document.activeElement).toBe(fix);

      pressOn(fix);
      echo();
      await settle();

      expect(counts.opened).toBe(1);
      expect(view.dom.querySelector('.cm-lintCard-fix')).toBe(fix);
      expect(document.activeElement).toBe(fix);
      expect(view.state.doc.toString()).toBe('a \n');
    },
  );

  it('runs Show Fixes at Cursor for Alt with the keypad Enter too (Ruling 112)', () => {
    const { shortcuts, spies } = spiedShortcuts('windows');
    listen(shortcuts, 'windows');
    const press = keydown('Enter', 'NumpadEnter', { altKey: true });
    document.body.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(spies.get('show-fixes')).toHaveBeenCalledOnce();
  });

  it.each(['windows', 'linux'] as const)(
    'runs Next Misspelling once on a real F7 press in the editor on %s, with its native echo too',
    async (platform) => {
      const doc = createDoc({ path: '/f7.md', raw: 'teh', hash: 'h', mode: 'edit' });
      const view = new EditorView({ parent: document.body, doc: 'teh' });
      onTestFinished(() => view.destroy());
      onTestFinished(registerView(doc.id, doc.id, view));
      setActiveDocSource({ activePanelId: () => doc.id });
      onTestFinished(() => setActiveDocSource(null));
      vi.mocked(nextMisspelling).mockClear();
      const h = handlers();
      listen(menuShortcuts(h, platform), platform);
      const echo = flatten(menuEntries(h, [], platform) as Entry[]).find((e) => e.id === 'next-misspelling')!;

      const press = keydown('F7', 'F7');
      view.contentDOM.dispatchEvent(press);
      echo.action!('next-misspelling');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(press.defaultPrevented).toBe(true);
      expect(nextMisspelling).toHaveBeenCalledOnce();
      expect(nextMisspelling).toHaveBeenCalledWith(view, expect.any(Function));
    },
  );

  it.each([
    ['windows', 'F6', 'focus-next-area', 'focusNextArea'],
    ['linux', 'F6', 'focus-next-area', 'focusNextArea'],
    ['windows', 'Shift+F6', 'focus-previous-area', 'focusPreviousArea'],
    ['linux', 'Shift+F6', 'focus-previous-area', 'focusPreviousArea'],
  ] as const)(
    'runs %s %s once from the editor, with its native echo too (spec item 8)',
    (platform, accelerator, id, handler) => {
      const h = handlers();
      listen(menuShortcuts(h, platform), platform);
      const echo = flatten(menuEntries(h, [], platform) as Entry[]).find((e) => e.id === id);
      expect(echo?.accelerator).toBe(accelerator);
      const { content, saw } = editorElement();

      const press = chordEvent(accelerator);
      content.dispatchEvent(press);
      echo!.action!(id);

      expect(press.defaultPrevented).toBe(true);
      expect(saw).not.toHaveBeenCalled();
      expect(h[handler]).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['windows', 'show-files', 'showFiles'],
    ['linux', 'show-files', 'showFiles'],
    ['windows', 'show-outline', 'showOutline'],
    ['linux', 'show-outline', 'showOutline'],
  ] as const)('runs %s %s once from the editor, with its native echo too (sidebar spec item 3)', (platform, id, handler) => {
    const h = handlers();
    listen(menuShortcuts(h, platform), platform);
    const echo = flatten(menuEntries(h, [], platform) as Entry[]).find((e) => e.id === id);
    const { content, saw } = editorElement();

    const press = chordEvent(echo!.accelerator!);
    content.dispatchEvent(press);
    echo!.action!(id);

    expect(press.defaultPrevented).toBe(true);
    expect(saw).not.toHaveBeenCalled();
    expect(h[handler]).toHaveBeenCalledOnce();
  });

  it('skips an accelerator it cannot read, and says so', () => {
    expect(parseAccelerator('CmdOrCtrl+Home')).toBeNull();
    expect(parseAccelerator('Hyper+S')).toBeNull();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const odd = vi.fn();
    const save = vi.fn();
    listen(
      [
        { id: 'odd', accelerator: 'CmdOrCtrl+Home', action: odd },
        { id: 'save', accelerator: 'CmdOrCtrl+S', action: save },
      ],
      'windows',
    );
    expect(error).toHaveBeenCalledWith('No key handler for the accelerator CmdOrCtrl+Home');
    document.body.dispatchEvent(keydown('s', 'KeyS', { ctrlKey: true }));
    expect(save).toHaveBeenCalledOnce();
  });
});

describe('Edit items the editor runs itself', () => {
  const editorKeys = [
    ['undo', 'CmdOrCtrl+Z'],
    ['redo', 'Shift+CmdOrCtrl+Z'],
    ['find', 'CmdOrCtrl+F'],
    ['find-replace', 'CmdOrCtrl+Alt+F'],
  ] as const;

  const leftToEditor = editorKeys.slice(0, 3);

  it('leaves Undo, Redo and Find to the editor when it has focus', () => {
    const { shortcuts, spies } = spiedShortcuts('windows');
    listen(shortcuts, 'windows');
    const { content, saw } = editorElement();
    for (const [id, accelerator] of leftToEditor) {
      expect(shortcuts.find((s) => s.id === id)?.accelerator).toBe(accelerator);
      const press = chordEvent(accelerator);
      content.dispatchEvent(press);
      expect(press.defaultPrevented, id).toBe(false);
    }
    expect(saw).toHaveBeenCalledTimes(leftToEditor.length);
    for (const spy of spies.values()) expect(spy).not.toHaveBeenCalled();
  });

  it("leaves them to the editor's find field too, which sits outside the text", () => {
    const { shortcuts, spies } = spiedShortcuts('windows');
    listen(shortcuts, 'windows');
    const view = new EditorView({ extensions: [search()], parent: document.body });
    onTestFinished(() => view.destroy());
    openSearchPanel(view);
    const field = view.dom.querySelector<HTMLInputElement>('.cm-search input[name=search]');
    expect(field).not.toBeNull();
    expect(view.contentDOM.contains(field)).toBe(false);
    for (const [id, accelerator] of leftToEditor) {
      const press = chordEvent(accelerator);
      field!.dispatchEvent(press);
      expect(press.defaultPrevented, id).toBe(false);
    }
    for (const spy of spies.values()) expect(spy).not.toHaveBeenCalled();
  });

  it('runs Find and Replace from the page in the editor too, which opens it once', () => {
    const { shortcuts, spies } = spiedShortcuts('windows');
    listen(shortcuts, 'windows');
    const { content, saw } = editorElement();
    const press = chordEvent('CmdOrCtrl+Alt+F');
    content.dispatchEvent(press);
    expect(spies.get('find-replace')).toHaveBeenCalledOnce();
    expect(press.defaultPrevented).toBe(true);
    expect(saw).not.toHaveBeenCalled();
  });

  it('runs them as the menu does with focus outside the editor', () => {
    const { shortcuts, spies } = spiedShortcuts('windows');
    listen(shortcuts, 'windows');
    for (const [id, accelerator] of editorKeys) {
      document.body.dispatchEvent(chordEvent(accelerator));
      expect(spies.get(id), id).toHaveBeenCalledOnce();
    }
  });
});

describe('one run per key press (v0.2 Ruling 58)', () => {
  // The native accelerator reaches the page as the menu item's action.
  function setup(platform: Platform = 'windows') {
    const h = handlers();
    const entries = flatten(menuEntries(h, [], platform) as Entry[]);
    listen(menuShortcuts(h, platform), platform);
    return {
      h,
      menuFires: (id: string) => entries.find((e) => e.id === id)?.action?.(id),
      keyPress: (accelerator: string) => document.body.dispatchEvent(chordEvent(accelerator)),
    };
  }

  const items = [
    ['save', 'CmdOrCtrl+S', 'save'],
    ['split-right', 'CmdOrCtrl+\\', 'split'],
    ['new', 'CmdOrCtrl+N', 'newDoc'],
  ] as const;

  it.each(items)('runs %s once when the key handler comes first', (id, accelerator, handler) => {
    const { h, menuFires, keyPress } = setup();
    keyPress(accelerator);
    menuFires(id);
    expect(h[handler]).toHaveBeenCalledOnce();
  });

  it.each(items)('runs %s once when the native accelerator comes first', (id, accelerator, handler) => {
    const { h, menuFires, keyPress } = setup();
    menuFires(id);
    keyPress(accelerator);
    expect(h[handler]).toHaveBeenCalledOnce();
  });

  it('pairs runs on Linux too', () => {
    const { h, menuFires, keyPress } = setup('linux');
    menuFires('save');
    keyPress('CmdOrCtrl+S');
    expect(h.save).toHaveBeenCalledOnce();
  });

  it('runs twice for two presses, whichever source sees each', () => {
    const { h, menuFires, keyPress } = setup();
    keyPress('CmdOrCtrl+S');
    keyPress('CmdOrCtrl+S');
    menuFires('save');
    menuFires('save');
    expect(h.save).toHaveBeenCalledTimes(2);

    keyPress('CmdOrCtrl+N');
    menuFires('new');
    menuFires('new');
    keyPress('CmdOrCtrl+N');
    expect(h.newDoc).toHaveBeenCalledTimes(2);
  });

  it('runs each press when only one source sees the keys', () => {
    const { h, menuFires, keyPress } = setup();
    keyPress('CmdOrCtrl+\\');
    keyPress('CmdOrCtrl+\\');
    menuFires('save');
    menuFires('save');
    expect(h.split).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it('pairs only within PAIR_MS, so a later menu click runs', () => {
    const { h, menuFires, keyPress } = setup();
    keyPress('CmdOrCtrl+S');
    vi.setSystemTime(now + PAIR_MS);
    menuFires('save');
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it('cancels at most one run: a key run seen by both, then a menu-only press, runs twice', () => {
    const { h, menuFires, keyPress } = setup();
    keyPress('CmdOrCtrl+S');
    menuFires('save');
    menuFires('save');
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it('pairs within PAIR_MS, which is 1 s', () => {
    expect(PAIR_MS).toBe(1000);
    const { h, menuFires, keyPress } = setup();
    keyPress('CmdOrCtrl+S');
    vi.setSystemTime(now + PAIR_MS - 1);
    menuFires('save');
    expect(h.save).toHaveBeenCalledOnce();
  });

  it('prints once for Ctrl+P seen by both the key handler and the native accelerator, in either order', () => {
    const { h, menuFires, keyPress } = setup();
    keyPress('CmdOrCtrl+P');
    menuFires('print');
    expect(h.print).toHaveBeenCalledOnce();
    vi.setSystemTime(now + 10 * PAIR_MS);
    menuFires('print');
    keyPress('CmdOrCtrl+P');
    expect(h.print).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['print', 'CmdOrCtrl+P'],
    ['open', 'CmdOrCtrl+O'],
    ['save-as', 'CmdOrCtrl+Shift+S'],
    ['settings', 'CmdOrCtrl+,'],
    ['next-misspelling', 'F7'],
    ['next-lint-problem', 'F8'],
    ['show-fixes', 'Alt+Enter'],
    ['focus-next-area', 'F6'],
    ['focus-previous-area', 'Shift+F6'],
    ['show-files', 'CmdOrCtrl+Shift+E'],
    ['show-outline', 'CmdOrCtrl+Shift+O'],
  ] as const)('a held key does not re-run %s, and is still stopped', (id, accelerator) => {
    const h = handlers();
    const table = menuShortcuts(h, 'windows');
    const action = vi.fn();
    listen(table.map((s) => (s.id === id ? { ...s, action } : s)), 'windows');
    document.body.dispatchEvent(chordEvent(accelerator));
    vi.setSystemTime(now + 10 * PAIR_MS);
    const held = chordEvent(accelerator, { repeat: true });
    document.body.dispatchEvent(held);
    expect(action).toHaveBeenCalledOnce();
    expect(held.defaultPrevented).toBe(true);
  });

  it.each([
    ['save', 'CmdOrCtrl+S'],
    ['next-tab', 'Ctrl+Tab'],
  ] as const)('a held key still repeats %s', (id, accelerator) => {
    const table = menuShortcuts(handlers(), 'windows');
    const action = vi.fn();
    listen(table.map((s) => (s.id === id ? { ...s, action } : s)), 'windows');
    document.body.dispatchEvent(chordEvent(accelerator));
    vi.setSystemTime(now + 10 * PAIR_MS);
    document.body.dispatchEvent(chordEvent(accelerator, { repeat: true }));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('pairs runs of the same item only', () => {
    const { h, menuFires, keyPress } = setup();
    keyPress('CmdOrCtrl+S');
    menuFires('save-as');
    expect(h.save).toHaveBeenCalledOnce();
    expect(h.saveAs).toHaveBeenCalledOnce();
  });
});
