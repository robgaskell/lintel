import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { history, historyKeymap, undo, undoDepth } from '@codemirror/commands';
import {
  forceLinting,
  forEachDiagnostic,
  setDiagnostics,
  setDiagnosticsEffect,
  type Diagnostic,
} from '@codemirror/lint';
import { EditorState, StateEffect, Transaction, type Extension, type RangeSet } from '@codemirror/state';
import {
  EditorView,
  activateHover,
  gutterLineClass,
  hasHoverTooltips,
  keymap,
  showTooltip,
  type GutterMarker,
} from '@codemirror/view';
import { disableRule } from './ruleSettings';
import type { LintIssue } from './lint';
import {
  issuesAt,
  lintExtension,
  lintIssuesAt,
  lintSource,
  MAX_LINT_BYTES,
  openLintCardAtCursor,
  relint,
  renderLintCard,
  cardActions,
} from './lintExtension';
import { formattingKeymap } from '../editor/commands';
import { listenTabSwitchKeys } from '../os/menuHandlers';
import { editorExtensions, lockCompartment, lockExtension, runHistoryCommand } from '../editor/setup';
import { closeFollower, followDoc, mainStateFor } from '../editor/docState';
import { createDoc } from '../docs/store.svelte';
import { message } from '@tauri-apps/plugin-dialog';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { pseudoLocalize } from '../i18n/pseudo';

vi.mock('./ruleSettings', () => ({ disableRule: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));
// Spies on forceLinting while keeping what it does.
vi.mock('@codemirror/lint', async (importOriginal) => {
  const real = await importOriginal<typeof import('@codemirror/lint')>();
  return { ...real, forceLinting: vi.fn(real.forceLinting) };
});

const TEXT = '# T\n\n- a\n* b\n';
const CONFIG = { default: true };

let view: EditorView | null = null;

beforeEach(() => vi.mocked(disableRule).mockClear());

afterEach(() => {
  view?.destroy();
  view = null;
  vi.useRealTimers();
});

function editor(doc: string, extensions = lintExtension(() => CONFIG, () => {})): EditorView {
  view = new EditorView({ state: EditorState.create({ doc, extensions: [history(), extensions] }), parent: document.body });
  return view;
}

// Runs the lint source once and puts its diagnostics in the editor, as the linter does.
async function lintNow(v: EditorView, onIssues = vi.fn(), source: string | null = null): Promise<Diagnostic[]> {
  const diagnostics = await lintSource(() => CONFIG, onIssues, () => source)(v);
  v.dispatch(setDiagnostics(v.state, diagnostics));
  return diagnostics;
}

function issue(overrides: Partial<LintIssue> = {}): LintIssue {
  return {
    rule: 'MD004',
    alias: 'ul-style',
    line: 4,
    from: 9,
    to: 10,
    description: 'Unordered list style',
    detail: 'Expected: dash; Actual: asterisk',
    fixable: true,
    raw: {},
    ...overrides,
  };
}

describe('lintSource', () => {
  it('reports no problems while linting is off, and tells the status bar (success criterion)', async () => {
    const onIssues = vi.fn();

    expect(await lintSource(() => null, onIssues)(editor(TEXT))).toEqual([]);
    expect(onIssues).toHaveBeenCalledWith(null);
  });

  it('marks every problem as a warning over its range, and reports the issues (Ruling 272)', async () => {
    const onIssues = vi.fn();
    const diagnostics = await lintSource(() => CONFIG, onIssues)(editor(TEXT));

    expect(diagnostics.length).toBe(3);
    expect(diagnostics.every((d) => d.severity === 'warning')).toBe(true);
    expect(diagnostics).toContainEqual(expect.objectContaining({ from: 9, to: 10 }));
    expect(onIssues.mock.calls[0][0].map((i: LintIssue) => i.rule).sort()).toEqual(['MD004', 'MD032', 'MD032']);
  });

  it('uses the config it is given each time', async () => {
    const diagnostics = await lintSource(() => ({ default: true, 'ul-style': false, MD032: false }), vi.fn())(editor(TEXT));

    expect(diagnostics).toEqual([]);
  });

  it('skips a document over 1,000,000 bytes (Ruling 268)', async () => {
    const onIssues = vi.fn();
    // Two bytes per character, so the size is in bytes, not characters.
    const big = `${'é'.repeat(MAX_LINT_BYTES / 2)}\n`;

    expect(await lintSource(() => CONFIG, onIssues)(editor(big))).toEqual([]);
    expect(onIssues).toHaveBeenCalledWith(null);
  });

  it('lints a document just under the limit', async () => {
    const onIssues = vi.fn();
    const text = `${'a'.repeat(MAX_LINT_BYTES - 10)}\n`;

    await lintSource(() => ({ default: false, MD047: true }), onIssues)(editor(text));

    expect(onIssues).toHaveBeenCalledWith([]);
  });

  it('drops a result for text that changed while it was linted', async () => {
    const onIssues = vi.fn();
    const v = editor(TEXT);
    const pending = lintSource(() => CONFIG, onIssues)(v);
    v.dispatch({ changes: { from: 0, insert: 'x' } });

    expect(await pending).toEqual([]);
    expect(onIssues).not.toHaveBeenCalled();
  });

  it("lints a text once for every view sharing the doc's result, and again once it changes (Ruling 31 e)", async () => {
    const shared = { last: null };
    const [first, second] = [vi.fn(), vi.fn()];
    const other = new EditorView({ state: EditorState.create({ doc: TEXT }), parent: document.body });

    await lintSource(() => CONFIG, first, () => null, shared)(editor(TEXT));
    await lintSource(() => CONFIG, second, () => null, shared)(other);
    expect(second.mock.calls[0][0]).toBe(first.mock.calls[0][0]);

    other.dispatch({ changes: { from: 0, insert: 'x' } });
    await lintSource(() => CONFIG, second, () => null, shared)(other);
    expect(second.mock.calls[1][0]).not.toBe(first.mock.calls[0][0]);
    await lintSource(() => ({ default: false }), second, () => null, shared)(other);
    expect(second.mock.calls[2][0]).toEqual([]);
    other.destroy();
  });

  it('reports a config markdownlint rejects as no lint, not as a crash', async () => {
    const onIssues = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await lintSource(() => ({ default: true, MD043: { headings: 5 } }), onIssues)(editor(TEXT))).toEqual([]);

    expect(onIssues).toHaveBeenCalledWith(null);
    error.mockRestore();
  });
});

describe('relint', () => {
  it('lints at once after a settings change, though the editor is idle (Ruling 268)', async () => {
    vi.useFakeTimers();
    const getConfig = vi.fn(() => CONFIG);
    const v = editor(TEXT, lintExtension(getConfig, () => {}));
    await vi.advanceTimersByTimeAsync(400);
    expect(getConfig).toHaveBeenCalledTimes(1);

    relint(v);

    expect(getConfig).toHaveBeenCalledTimes(2);
  });

  it('waits 400 ms after an edit before linting again', async () => {
    vi.useFakeTimers();
    const getConfig = vi.fn(() => CONFIG);
    const v = editor(TEXT, lintExtension(getConfig, () => {}));
    await vi.advanceTimersByTimeAsync(400);

    v.dispatch({ changes: { from: 0, insert: 'x' } });
    await vi.advanceTimersByTimeAsync(399);
    expect(getConfig).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getConfig).toHaveBeenCalledTimes(2);
  });
});

describe('lintIssuesAt (M2.1, Ruling 68)', () => {
  it('gives the issues at a position from a lint of the text as it is now', async () => {
    const v = editor(TEXT);
    await lintNow(v);

    expect(lintIssuesAt(v, 9).map((i) => i.rule).sort()).toEqual(['MD004', 'MD032']);
    expect(lintIssuesAt(v, 1)).toEqual([]);
  });

  it('gives none, and starts no lint, while the result is older than the text or lint is off', async () => {
    const v = editor(TEXT);
    await lintNow(v);
    v.dispatch({ changes: { from: 0, insert: 'x' } });
    vi.mocked(forceLinting).mockClear();

    expect(lintIssuesAt(v, 10)).toEqual([]);
    expect(lintIssuesAt(editor(TEXT, []), 9)).toEqual([]);
    expect(forceLinting).not.toHaveBeenCalled();
  });
});

describe('hover card (Ruling 273)', () => {
  it('shows the rule, the message, Fix and Turn off this rule', () => {
    const card = renderLintCard([issue()], { fix: vi.fn(), turnOff: vi.fn() });

    expect(card.querySelector('.cm-lintCard-rule')!.textContent).toBe('MD004 ul-style');
    expect(card.querySelector('.cm-lintCard-message')!.textContent).toBe(
      'Unordered list style [Expected: dash; Actual: asterisk]',
    );
    expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Fix', 'Turn off this rule']);
  });

  it('has no Fix button for an issue markdownlint cannot fix', () => {
    const card = renderLintCard([issue({ fixable: false })], { fix: vi.fn(), turnOff: vi.fn() });

    expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Turn off this rule']);
  });

  it('runs the action for the issue whose button was pressed', () => {
    const first = issue();
    const second = issue({ rule: 'MD032', alias: 'blanks-around-lists' });
    const actions = { fix: vi.fn(), turnOff: vi.fn() };
    const card = renderLintCard([first, second], actions);
    const buttons = card.querySelectorAll('button');

    buttons[0].click();
    buttons[3].click();

    expect(actions.fix).toHaveBeenCalledWith(first);
    expect(actions.turnOff).toHaveBeenCalledWith(second);
  });

  it('treats markdownlint text as text, not markup', () => {
    const card = renderLintCard([issue({ detail: '<img src=x onerror=alert(1)>' })], { fix: vi.fn(), turnOff: vi.fn() });

    expect(card.querySelector('img')).toBeNull();
  });

  it('lists every issue at a position with several', async () => {
    const v = editor(TEXT);
    await lintNow(v);

    const found = issuesAt(v.state, 9, 1);

    expect(found?.issues.map((i) => i.rule).sort()).toEqual(['MD004', 'MD032']);
    expect([found?.from, found?.to]).toEqual([9, 12]);
    expect(issuesAt(v.state, 1, 1)).toBeNull();
  });

  it('Fix corrects the issue in the editor', async () => {
    const v = editor(TEXT);
    await lintNow(v);
    const md004 = issuesAt(v.state, 9, 1)!.issues.find((i) => i.rule === 'MD004')!;

    cardActions(v).fix(md004);

    expect(v.state.doc.toString()).toBe('# T\n\n- a\n- b\n');
  });

  it("Fix in one view of a doc changes the document once; the other view shows it and undoes it (Ruling 31 h)", async () => {
    const doc = createDoc({ path: null, raw: TEXT, hash: '', mode: 'edit' });
    const extensions = lintExtension(() => CONFIG, () => {});
    const one = followDoc(doc, document.body, [editorExtensions(), extensions]);
    const two = followDoc(doc, document.body, [editorExtensions(), extensions]);
    await lintNow(one);
    const md004 = issuesAt(one.state, 9, 1)!.issues.find((i) => i.rule === 'MD004')!;

    cardActions(one).fix(md004);

    expect([one.state.doc.toString(), two.state.doc.toString(), doc.text]).toEqual(Array(3).fill('# T\n\n- a\n- b\n'));
    expect(undoDepth(mainStateFor(doc.id))).toBe(1);
    runHistoryCommand(two, undo);
    expect([one.state.doc.toString(), doc.text]).toEqual([TEXT, TEXT]);
    [one, two].forEach(closeFollower);
  });

  it('opens over a problem and closes on any edit, so it never offers a stale fix', async () => {
    const v = editor(TEXT);
    await lintNow(v);

    activateHover(v, 9, 1);
    expect(hasHoverTooltips(v.state)).toBe(true);
    expect(document.querySelector('.cm-lintCard-rule')?.textContent).toBe('MD004 ul-style');

    v.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(hasHoverTooltips(v.state)).toBe(false);
  });

  it('closes when the problems are linted again', async () => {
    const v = editor(TEXT);
    await lintNow(v);
    activateHover(v, 9, 1);

    v.dispatch(setDiagnostics(v.state, []));

    expect(hasHoverTooltips(v.state)).toBe(false);
  });

  it('says the rule comes from Lintel settings when no config file is in force (Ruling 287)', () => {
    const card = renderLintCard([issue()], { fix: vi.fn(), turnOff: vi.fn() });

    expect(card.querySelector('.cm-lintCard-source')!.textContent).toBe('Rule from Lintel settings');
  });

  it('names the config file that set the rule, and offers no Turn off (Ruling 287)', () => {
    const card = renderLintCard([issue()], { fix: vi.fn(), turnOff: vi.fn() }, '.markdownlint.json');

    expect(card.querySelector('.cm-lintCard-source')!.textContent).toBe('Rule set by .markdownlint.json');
    expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Fix']);
  });

  it('leaves out the empty button row for an unfixable issue from a config file', () => {
    const card = renderLintCard([issue({ fixable: false })], { fix: vi.fn(), turnOff: vi.fn() }, '.markdownlint.yaml');

    expect(card.querySelector('.cm-lintCard-actions')).toBeNull();
    expect(card.querySelector('.cm-lintCard-message')).not.toBeNull();
  });

  it('shows the config source the problems were linted with', async () => {
    const v = editor(TEXT);
    await lintNow(v, vi.fn(), '.markdownlint.json');

    activateHover(v, 9, 1);

    const sources = [...document.querySelectorAll('.cm-lintCard-source')].map((el) => el.textContent);
    expect(sources).toEqual(['Rule set by .markdownlint.json', 'Rule set by .markdownlint.json']);
    expect(document.querySelector('.cm-lintCard-off')).toBeNull();
  });

  it('Turn off this rule writes its alias to the settings', async () => {
    const v = editor(TEXT);

    cardActions(v).turnOff(issue());

    expect(disableRule).toHaveBeenCalledWith('ul-style');
  });
});

describe('keyboard card (Option+Enter, Ruling 21)', () => {
  // One MD004 issue at 10-11, on "* b".
  const ONE = '# T\n\n- a\n\n* b\n';
  const ONE_FIXED = '# T\n\n- a\n\n- b\n';
  // One MD033 issue at 5-8, which markdownlint cannot fix.
  const UNFIXABLE = '# T\n\n<b>x</b>\n';
  const ALT_ENTER = { key: 'Enter', keyCode: 13, altKey: true };

  async function keyboardEditor(
    doc: string,
    cursor: number,
    { source = null as string | null, base = [] as Extension } = {},
  ): Promise<EditorView> {
    const extensions = [base, keymap.of(formattingKeymap), lintExtension(() => CONFIG, () => {})];
    const v = editor(doc, extensions);
    await lintNow(v, vi.fn(), source);
    v.dispatch({ selection: { anchor: cursor } });
    v.focus();
    return v;
  }

  function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  }

  const card = () => document.querySelector<HTMLElement>('.cm-lintCard-keyboard');
  // Lets queued microtasks run, as the card defers some work until an update is over.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const buttons = () => [...card()!.querySelectorAll('button')];

  it('opens the card for the issues at the cursor, with focus on the first Fix, and takes the key', async () => {
    const v = await keyboardEditor(TEXT, 9);

    const event = press(v.contentDOM, ALT_ENTER);

    expect(event.defaultPrevented).toBe(true);
    expect([...card()!.querySelectorAll('.cm-lintCard-rule')].map((r) => r.textContent).sort()).toEqual([
      'MD004 ul-style',
      'MD032 blanks-around-lists',
    ]);
    expect(document.activeElement).toBe(card()!.querySelector('.cm-lintCard-fix'));
    expect(v.state.doc.toString()).toBe(TEXT);
  });

  it('finds the issue with the cursor at either edge of its range, and returns true', async () => {
    for (const cursor of [10, 11]) {
      const v = await keyboardEditor(ONE, cursor);

      expect(openLintCardAtCursor(v)).toBe(true);

      expect(card()!.querySelector('.cm-lintCard-rule')!.textContent).toBe('MD004 ul-style');
      v.destroy();
      view = null;
    }
  });

  it('focuses the card itself when no issue at the cursor is fixable', async () => {
    const v = await keyboardEditor(UNFIXABLE, 6);

    press(v.contentDOM, ALT_ENTER);

    expect(document.activeElement).toBe(card());
    expect(card()!.tabIndex).toBe(-1);
  });

  it('Enter on the focused Fix applies that fix only, closes the card and puts focus back in the editor', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);

    const event = press(document.activeElement!, { key: 'Enter', keyCode: 13 });

    expect(event.defaultPrevented).toBe(true);
    expect(v.state.doc.toString()).toBe(ONE_FIXED);
    expect(card()).toBeNull();
    expect(v.state.selection.main.head).toBe(10);
    expect(document.activeElement).toBe(v.contentDOM);
  });

  it('Enter applies only the fix whose button has focus when several issues are at the cursor', async () => {
    const v = await keyboardEditor(TEXT, 9);
    press(v.contentDOM, ALT_ENTER);
    const rules = [...card()!.querySelectorAll('.cm-lintCard-issue')].map(
      (row) => row.querySelector('.cm-lintCard-rule')!.textContent,
    );
    // Fix, Turn off, Fix, Turn off: the third button is the second issue's Fix.
    press(document.activeElement!, { key: 'Tab', keyCode: 9 });
    press(document.activeElement!, { key: 'Tab', keyCode: 9 });

    press(document.activeElement!, { key: 'Enter', keyCode: 13 });

    const md004Fixed = '# T\n\n- a\n- b\n';
    const md032Fixed = '# T\n\n- a\n\n* b\n';
    expect(v.state.doc.toString()).toBe(rules[1] === 'MD004 ul-style' ? md004Fixed : md032Fixed);
  });

  it('Escape closes the card with no change and puts focus back in the editor', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);

    const event = press(document.activeElement!, { key: 'Escape', keyCode: 27 });

    expect(event.defaultPrevented).toBe(true);
    expect(card()).toBeNull();
    expect(v.state.doc.toString()).toBe(ONE);
    expect(v.state.selection.main.head).toBe(10);
    expect(document.activeElement).toBe(v.contentDOM);
  });

  it('Tab and Shift+Tab move between the card buttons and wrap at both ends', async () => {
    const v = await keyboardEditor(TEXT, 9);
    press(v.contentDOM, ALT_ENTER);
    const all = buttons();
    expect(all.map((b) => b.textContent)).toEqual(['Fix', 'Turn off this rule', 'Fix', 'Turn off this rule']);

    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      expect(press(document.activeElement!, { key: 'Tab', keyCode: 9 }).defaultPrevented).toBe(true);
      seen.push(all.indexOf(document.activeElement as HTMLButtonElement));
    }
    expect(seen).toEqual([1, 2, 3, 0]);

    press(document.activeElement!, { key: 'Tab', keyCode: 9, shiftKey: true });
    expect(document.activeElement).toBe(all[3]);
    press(document.activeElement!, { key: 'Tab', keyCode: 9, shiftKey: true });
    expect(document.activeElement).toBe(all[2]);
  });

  it('Tab from the card itself goes to its first button; with no buttons, focus stays on the card', async () => {
    const v = await keyboardEditor(UNFIXABLE, 6);
    press(v.contentDOM, ALT_ENTER);

    press(card()!, { key: 'Tab', keyCode: 9 });
    expect(document.activeElement).toBe(card()!.querySelector('.cm-lintCard-off'));
    v.destroy();
    view = null;

    const w = await keyboardEditor(UNFIXABLE, 6, { source: '.markdownlint.json' });
    press(w.contentDOM, ALT_ENTER);
    expect(buttons()).toEqual([]);

    expect(press(card()!, { key: 'Tab', keyCode: 9 }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(card());
  });

  it('Enter on Turn off this rule turns the rule off, closes the card and puts focus back in the editor', async () => {
    const v = await keyboardEditor(UNFIXABLE, 6);
    press(v.contentDOM, ALT_ENTER);
    press(card()!, { key: 'Tab', keyCode: 9 });

    press(document.activeElement!, { key: 'Enter', keyCode: 13 });

    expect(disableRule).toHaveBeenCalledWith('no-inline-html');
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(v.contentDOM);
  });

  it('with no issue at the cursor, takes the key and changes nothing, so no newline is typed', async () => {
    const v = await keyboardEditor(TEXT, 1);

    const event = press(v.contentDOM, ALT_ENTER);

    expect(event.defaultPrevented).toBe(true);
    expect(card()).toBeNull();
    expect(v.state.doc.toString()).toBe(TEXT);
    expect(openLintCardAtCursor(v)).toBe(true);
  });

  it('takes the key in an editor with no linting at all', () => {
    const v = editor('- a\n', keymap.of(formattingKeymap));
    v.dispatch({ selection: { anchor: 3 } });

    const event = press(v.contentDOM, ALT_ENTER);

    expect(event.defaultPrevented).toBe(true);
    expect(v.state.doc.toString()).toBe('- a\n');
  });

  it('applies no fix while the editor is locked for an update', async () => {
    const v = await keyboardEditor(ONE, 10, { base: editorExtensions(() => {}) });
    // A card opened before the lock: Enter closes it but the fix is refused.
    press(v.contentDOM, ALT_ENTER);
    expect(document.activeElement).toBe(card()!.querySelector('.cm-lintCard-fix'));
    v.dispatch({ effects: lockCompartment.reconfigure(lockExtension(true)) });

    press(document.activeElement!, { key: 'Enter', keyCode: 13 });
    expect(v.state.doc.toString()).toBe(ONE);
    expect(card()).toBeNull();

    // Locked first: Option+Enter takes the key but opens no lint card, as no Fix could act.
    expect(press(v.contentDOM, ALT_ENTER).defaultPrevented).toBe(true);
    expect(card()).toBeNull();
    expect(v.state.doc.toString()).toBe(ONE);
  });

  it('closes on any edit, on a cursor move and on new lint results, with focus back in the editor', async () => {
    const v = await keyboardEditor(ONE, 10);
    const closers: [string, () => void][] = [
      ['edit', () => v.dispatch({ changes: { from: 0, insert: 'x' } })],
      ['cursor move', () => v.dispatch({ selection: { anchor: 11 } })],
      ['lint results', () => v.dispatch(setDiagnostics(v.state, []))],
    ];
    for (const [name, close] of closers) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: ONE }, selection: { anchor: 10 } });
      await lintNow(v);
      openLintCardAtCursor(v);
      expect(card(), name).not.toBeNull();

      expect(document.activeElement, name).toBe(card()!.querySelector('.cm-lintCard-fix'));

      close();

      expect(card(), name).toBeNull();
      await settle();
      expect(document.activeElement, name).toBe(v.contentDOM);
    }
  });

  it('closes when focus leaves both the card and the editor, not when it moves between them', async () => {
    const v = await keyboardEditor(ONE, 10);
    const outside = document.body.appendChild(document.createElement('button'));
    try {
      press(v.contentDOM, ALT_ENTER);
      v.focus();
      expect(card()).not.toBeNull();
      card()!.querySelector<HTMLElement>('.cm-lintCard-fix')!.focus();
      expect(card()).not.toBeNull();

      outside.focus();

      expect(card()).toBeNull();
    } finally {
      outside.remove();
    }
  });

  it('stays open when the whole window loses focus, as when switching apps', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    try {
      (document.activeElement as HTMLElement).blur();

      expect(card()).not.toBeNull();
    } finally {
      hasFocus.mockRestore();
    }
  });

  it('opening it closes a hover card over the same range', async () => {
    const v = await keyboardEditor(ONE, 10);
    activateHover(v, 10, 1);
    expect(hasHoverTooltips(v.state)).toBe(true);

    press(v.contentDOM, ALT_ENTER);

    expect(hasHoverTooltips(v.state)).toBe(false);
    expect(document.querySelectorAll('.cm-lintCard')).toHaveLength(1);
  });

  it('a hover over the range while the card is open adds no second card', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);
    expect(card()).not.toBeNull();

    activateHover(v, 10, 1);

    expect(hasHoverTooltips(v.state)).toBe(false);
    expect(document.querySelectorAll('.cm-lintCard')).toHaveLength(1);
  });
});

describe('keyboard card edge cases (Ruling 24)', () => {
  const ONE = '# T\n\n- a\n\n* b\n';
  const ALT_ENTER = { key: 'Enter', keyCode: 13, altKey: true };
  const ENTER = { key: 'Enter', keyCode: 13 };
  const SPACE = { key: ' ', code: 'Space', keyCode: 32 };

  async function keyboardEditor(doc: string, cursor: number, base: Extension = []): Promise<EditorView> {
    const v = editor(doc, [base, keymap.of(formattingKeymap), lintExtension(() => CONFIG, () => {})]);
    await lintNow(v);
    v.dispatch({ selection: { anchor: cursor } });
    v.focus();
    return v;
  }

  function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  }

  const card = () => document.querySelector<HTMLElement>('.cm-lintCard-keyboard');
  const fixButton = () => card()!.querySelector<HTMLElement>('.cm-lintCard-fix')!;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const diagnosticCount = (v: EditorView) => {
    let n = 0;
    forEachDiagnostic(v.state, () => n++);
    return n;
  };

  it('within the lint delay after an edit, lints now and opens on the fresh result, so Fix applies', async () => {
    const v = await keyboardEditor(ONE, 10);
    // An edit above the issue: the shown problems are now from older text.
    v.dispatch({ changes: { from: 3, insert: 'x' }, selection: { anchor: 11 } });

    expect(press(v.contentDOM, ALT_ENTER).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 2000 });

    expect(document.activeElement).toBe(fixButton());
    press(document.activeElement!, ENTER);
    expect(v.state.doc.toString()).toBe('# Tx\n\n- a\n\n- b\n');
  });

  it('within the lint delay, opens nothing when the fresh result has no issue at the cursor', async () => {
    const v = await keyboardEditor(ONE, 10);
    v.dispatch({ changes: { from: 10, to: 11, insert: '-' }, selection: { anchor: 10 } });
    expect(diagnosticCount(v)).toBe(1);

    press(v.contentDOM, ALT_ENTER);
    expect(card()).toBeNull();
    await vi.waitFor(() => expect(diagnosticCount(v)).toBe(0), { timeout: 2000 });
    await settle();

    expect(card()).toBeNull();
    expect(v.state.doc.toString()).toBe('# T\n\n- a\n\n- b\n');
  });

  it('after a settings change, waits for the new lint before opening', async () => {
    const v = await keyboardEditor(ONE, 10);
    relint(v);

    press(v.contentDOM, ALT_ENTER);
    expect(card()).toBeNull();

    await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 2000 });
  });

  it('an edit while waiting for the lint cancels the card', async () => {
    const v = await keyboardEditor(ONE, 10);
    v.dispatch({ changes: { from: 3, insert: 'x' }, selection: { anchor: 11 } });
    press(v.contentDOM, ALT_ENTER);
    let results = 0;
    v.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => {
          if (u.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect)))) results++;
        }),
      ),
    });

    // The cursor stays on the issue, so only the cancelled wait keeps the card shut.
    v.dispatch({ changes: { from: 0, insert: 'y' }, selection: { anchor: 12 } });
    await vi.waitFor(() => expect(results).toBeGreaterThan(0), { timeout: 2000 });
    await settle();

    expect(issuesAt(v.state, 12, 1)).not.toBeNull();
    expect(card()).toBeNull();
  });

  it('inside the card, Space presses the focused button, as Enter does, and takes the key (Ruling 92)', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);

    expect(press(fixButton(), SPACE).defaultPrevented).toBe(true);

    expect(v.state.doc.toString()).toBe('# T\n\n- a\n\n- b\n');
    expect(card()).toBeNull();
  });

  it('inside the card, Enter or Space with a modifier, held or repeated, are taken and apply nothing', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);
    const keys: [string, KeyboardEventInit][] = [
      ['Option+Enter', ALT_ENTER],
      ['held Option+Enter', { ...ALT_ENTER, repeat: true }],
      ['held Enter', { ...ENTER, repeat: true }],
      ['Shift+Enter', { ...ENTER, shiftKey: true }],
      ['Ctrl+Enter', { ...ENTER, ctrlKey: true }],
      ['Cmd+Enter', { ...ENTER, metaKey: true }],
      ['held Space', { ...SPACE, repeat: true }],
      ['Shift+Space', { ...SPACE, shiftKey: true }],
      ['Ctrl+Space', { ...SPACE, ctrlKey: true }],
      ['Option+Space', { ...SPACE, altKey: true }],
      ['Cmd+Space', { ...SPACE, metaKey: true }],
    ];
    for (const [name, init] of keys) {
      expect(press(fixButton(), init).defaultPrevented, name).toBe(true);
      expect(v.state.doc.toString(), name).toBe(ONE);
      expect(document.activeElement, name).toBe(fixButton());
    }
  });

  it('leaves Ctrl+Tab and other modified keys to the app', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);
    const fix = fixButton();

    expect(press(fix, { key: 'Tab', keyCode: 9, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(fix);
    expect(press(fix, { key: 'Escape', keyCode: 27, metaKey: true }).defaultPrevented).toBe(false);
    expect(card()).not.toBeNull();
  });

  it('scrolls the cursor into view as it opens, and is a labelled dialog', async () => {
    const v = await keyboardEditor(ONE, 10);
    const scrolled: boolean[] = [];
    v.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => u.transactions.forEach((tr) => scrolled.push(tr.scrollIntoView))),
      ),
    });
    scrolled.length = 0;

    press(v.contentDOM, ALT_ENTER);

    expect(scrolled).toEqual([true]);
    expect(card()!.getAttribute('role')).toBe('dialog');
    expect(card()!.getAttribute('aria-label')).toBe('Lint issues at the cursor');
  });

  it('is named in the UI language', async () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    setUiLanguage('en-XA');
    try {
      const v = await keyboardEditor(ONE, 10);

      press(v.contentDOM, ALT_ENTER);

      expect(card()!.getAttribute('aria-label')).toMatch(/^⟦Lint issues at the cursor~+⟧$/u);
    } finally {
      setUiLanguage('en');
    }
  });

  it('closes when focus leaves the editor for somewhere else while the card is open', async () => {
    const v = await keyboardEditor(ONE, 10);
    const outside = document.body.appendChild(document.createElement('button'));
    try {
      press(v.contentDOM, ALT_ENTER);
      v.focus();
      expect(card()).not.toBeNull();

      outside.focus();

      expect(card()).toBeNull();
    } finally {
      outside.remove();
    }
  });

  it('stays open, with focus, through a transaction that changes nothing it depends on', async () => {
    const v = await keyboardEditor(ONE, 10, editorExtensions(() => {}));
    press(v.contentDOM, ALT_ENTER);
    const fix = fixButton();

    v.dispatch({ effects: lockCompartment.reconfigure(lockExtension(true)) });
    v.dispatch({});

    expect(card()).not.toBeNull();
    expect(fixButton()).toBe(fix);
    expect(document.activeElement).toBe(fix);
  });

  it('a card that is gone cannot close the card that replaced it', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);
    const old = card()!;
    v.focus();
    v.dispatch({ selection: { anchor: 11 } });
    press(v.contentDOM, ALT_ENTER);
    expect(card()).not.toBe(old);

    press(old, { key: 'Escape', keyCode: 27 });

    expect(card()).not.toBeNull();
  });

  it('can be added to an editor that already exists, as the app adds linting per document', async () => {
    const v = editor(ONE, keymap.of(formattingKeymap));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      v.dispatch({ effects: StateEffect.appendConfig.of(lintExtension(() => CONFIG, () => {})) });
      await lintNow(v);
      v.dispatch({ selection: { anchor: 10 } });
      press(v.contentDOM, ALT_ENTER);

      expect(errors).not.toHaveBeenCalled();
      expect(card()).not.toBeNull();
    } finally {
      errors.mockRestore();
    }
  });

  describe('while waiting for a fresh lint (Ruling 25)', () => {
    // An edit above the issue makes the shown problems stale; the cursor maps to 11, on "* b".
    // The forced lint lands in microtasks, so a test acts before its next await.
    async function staleEditor(base: Extension = []): Promise<{ v: EditorView; results: () => number }> {
      const v = await keyboardEditor(ONE, 10, base);
      let count = 0;
      v.dispatch({
        effects: StateEffect.appendConfig.of(
          EditorView.updateListener.of((u) => {
            if (u.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect)))) count++;
          }),
        ),
      });
      // Kept out of history, so there is nothing to undo.
      v.dispatch({ changes: { from: 3, insert: 'x' }, annotations: Transaction.addToHistory.of(false) });
      expect(v.state.selection.main.head).toBe(11);
      vi.mocked(forceLinting).mockClear();
      return { v, results: () => count };
    }

    function startWaiting(v: EditorView): void {
      press(v.contentDOM, ALT_ENTER);
      expect(card()).toBeNull();
    }

    async function afterLint(results: () => number): Promise<void> {
      await vi.waitFor(() => expect(results()).toBeGreaterThan(0), { timeout: 2000 });
      await settle();
    }

    it('asks the linter to lint now rather than wait out its delay', async () => {
      const { v, results } = await staleEditor();
      startWaiting(v);

      expect(forceLinting).toHaveBeenCalledWith(v);
      await afterLint(results);
      expect(card()).not.toBeNull();
    });

    it('Escape cancels the open', async () => {
      const { v, results } = await staleEditor();
      startWaiting(v);

      press(v.contentDOM, { key: 'Escape', keyCode: 27 });

      await afterLint(results);
      expect(card()).toBeNull();
      expect(document.activeElement).toBe(v.contentDOM);
    });

    it('focus leaving the editor cancels the open, so the card never takes focus back', async () => {
      const { v, results } = await staleEditor();
      const outside = document.body.appendChild(document.createElement('button'));
      try {
        startWaiting(v);
        outside.focus();

        await afterLint(results);
        expect(card()).toBeNull();
        expect(document.activeElement).toBe(outside);
      } finally {
        outside.remove();
      }
    });

    it('any other key cancels the open; a modifier key alone does not', async () => {
      const first = await staleEditor();
      startWaiting(first.v);
      press(first.v.contentDOM, { key: 'F2', keyCode: 113 });
      await afterLint(first.results);
      expect(card()).toBeNull();
      first.v.destroy();
      view = null;

      const second = await staleEditor();
      startWaiting(second.v);
      for (const key of ['Shift', 'Control', 'Alt', 'Meta']) press(second.v.contentDOM, { key });
      await afterLint(second.results);
      expect(card()).not.toBeNull();
    });

    it('a cursor move alone cancels the open', async () => {
      const { v, results } = await staleEditor();
      startWaiting(v);

      // Still on the issue, so only the cancelled wait keeps the card shut.
      v.dispatch({ selection: { anchor: 12 } });

      await afterLint(results);
      expect(issuesAt(v.state, 12, -1)).not.toBeNull();
      expect(card()).toBeNull();
    });

    it('a key an earlier handler takes still cancels, as undo with nothing to undo (Ruling 27)', async () => {
      const { v, results } = await staleEditor(keymap.of(historyKeymap));
      startWaiting(v);

      // Mod is Ctrl here: jsdom does not report a Mac.
      const undo = press(v.contentDOM, { key: 'z', keyCode: 90, ctrlKey: true });

      expect(undo.defaultPrevented).toBe(true);
      expect(v.state.doc.toString()).toBe('# Tx\n\n- a\n\n* b\n');
      await afterLint(results);
      expect(card()).toBeNull();
    });

    it('focus leaving and coming back while waiting still cancels the open', async () => {
      const { v, results } = await staleEditor();
      const outside = document.body.appendChild(document.createElement('button'));
      try {
        startWaiting(v);
        outside.focus();
        v.focus();

        await afterLint(results);
        expect(card()).toBeNull();
      } finally {
        outside.remove();
      }
    });

    it('opens no card if the window lost focus with no blur before the lint landed', async () => {
      const { v, results } = await staleEditor();
      startWaiting(v);
      const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      try {
        await afterLint(results);
        expect(card()).toBeNull();
      } finally {
        hasFocus.mockRestore();
      }
    });

    it('opens no card in a detached pane, even where the engine still reports it focused', async () => {
      const { v, results } = await staleEditor();
      const pane = v.dom.parentElement!;
      startWaiting(v);
      Object.defineProperty(v, 'hasFocus', { get: () => true, configurable: true });
      pane.removeChild(v.dom);

      await afterLint(results);
      pane.append(v.dom);

      expect(v.state.facet(showTooltip).filter((t) => t !== null)).toEqual([]);
    });

    it('a tab switch while waiting opens no card later, though the window takes the key (Ruling 27)', async () => {
      const { v, results } = await staleEditor();
      const pane = v.dom.parentElement!;
      // As the app's tab switch: the window takes Ctrl+Tab first, and the old tab's pane leaves
      // the page with no blur (jsdom fires none on removal, nor does every engine).
      const stop = listenTabSwitchKeys({ nextTab: () => pane.removeChild(v.dom), previousTab: () => {} }, 'macos');
      try {
        startWaiting(v);
        press(v.contentDOM, { key: 'Tab', keyCode: 9, ctrlKey: true });
        expect(v.dom.isConnected).toBe(false);

        await afterLint(results);
        pane.append(v.dom);

        expect(v.state.facet(showTooltip).filter((t) => t !== null)).toEqual([]);
        expect(v.dom.querySelector('.cm-lintCard-keyboard')).toBeNull();
      } finally {
        stop();
      }
    });
  });

  it('is anchored at the cursor, not at the start of the issue', async () => {
    const v = await keyboardEditor(ONE, 11);

    press(v.contentDOM, ALT_ENTER);

    const tooltips = v.state.facet(showTooltip).filter((t) => t !== null);
    expect(tooltips.map((t) => t!.pos)).toEqual([11]);
  });

  it('is described by the message of each issue it shows', async () => {
    const v = await keyboardEditor(TEXT, 9);

    press(v.contentDOM, ALT_ENTER);

    const ids = card()!.getAttribute('aria-describedby')!.split(' ');
    const messages = [...card()!.querySelectorAll('.cm-lintCard-message')];
    expect(messages).toHaveLength(2);
    expect(ids.map((id) => document.getElementById(id))).toEqual(messages);
    v.destroy();
    view = null;

    // Ids stay unique across cards.
    const w = await keyboardEditor(TEXT, 9);
    press(w.contentDOM, ALT_ENTER);
    expect(card()!.getAttribute('aria-describedby')!.split(' ')).not.toEqual(ids);
  });

  it('survives the editor being destroyed while the card has focus, as when the browser blurs on removal', async () => {
    const v = await keyboardEditor(ONE, 10);
    press(v.contentDOM, ALT_ENTER);
    const fix = fixButton();
    const dom = card()!;
    // Chrome fires focusout when it removes the focused element; jsdom does not.
    dom.remove = function () {
      Element.prototype.remove.call(this);
      fix.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    // Chrome's crash comes from a dispatch inside destroy(), which jsdom survives.
    const dispatch = vi.spyOn(v, 'dispatch');
    try {
      v.destroy();
      view = null;
      await settle();

      expect(dispatch).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      hasFocus.mockRestore();
    }
  });
});

describe('gutter marker', () => {
  function markedLines(state: EditorState): number[] {
    const lines: number[] = [];
    for (const set of state.facet(gutterLineClass) as readonly RangeSet<GutterMarker>[]) {
      set.between(0, state.doc.length, (from, _to, marker) => {
        if (marker.elementClass.includes('cm-lintLine')) lines.push(state.doc.lineAt(from).number);
      });
    }
    return lines;
  }

  it('marks the line number of each line with a problem', async () => {
    const v = editor(TEXT);

    await lintNow(v);

    expect(markedLines(v.state)).toEqual([3, 4]);
  });

  it('moves the marks with edits and clears them with the problems', async () => {
    const v = editor(TEXT);
    await lintNow(v);

    v.dispatch({ changes: { from: 0, insert: '\n' } });
    expect(markedLines(v.state)).toEqual([4, 5]);

    v.dispatch(setDiagnostics(v.state, []));
    expect(markedLines(v.state)).toEqual([]);
  });
});

describe('lint text from the catalog (M2.1, Rulings 20 and 23)', () => {
  beforeEach(() => registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) }));
  afterEach(() => setUiLanguage('en'));

  // markdownlint's own text is set apart, so a card showing it instead of the catalog's fails.
  const md018 = () =>
    issue({ rule: 'MD018', alias: 'no-missing-space-atx', description: 'from markdownlint', detail: null });
  const text = (card: HTMLElement, selector: string) =>
    [...card.querySelectorAll(selector)].map((el) => el.textContent);

  it("shows MD018's catalog description, and markdownlint's detail after a description", () => {
    const card = renderLintCard([md018(), issue()], { fix: vi.fn(), turnOff: vi.fn() });

    expect(text(card, '.cm-lintCard-message')).toEqual([
      'No space after hash on atx style heading',
      'Unordered list style [Expected: dash; Actual: asterisk]',
    ]);
  });

  it('wraps the description, buttons and source line in en-XA', () => {
    setUiLanguage('en-XA');

    const card = renderLintCard([md018()], { fix: vi.fn(), turnOff: vi.fn() });

    expect(text(card, '.cm-lintCard-message')).toEqual([expect.stringMatching(/^⟦No space after hash on atx style heading~+⟧$/u)]);
    expect(text(card, 'button')).toEqual([
      expect.stringMatching(/^⟦Fix~+⟧$/u),
      expect.stringMatching(/^⟦Turn off this rule~+⟧$/u),
    ]);
    expect(text(card, '.cm-lintCard-source')).toEqual([expect.stringMatching(/^⟦Rule from Lintel settings~+⟧$/u)]);
  });

  it("wraps the config file's source line in en-XA, and the detail stays markdownlint's", () => {
    setUiLanguage('en-XA');

    const card = renderLintCard([issue()], { fix: vi.fn(), turnOff: vi.fn() }, '.markdownlint.json');

    expect(text(card, '.cm-lintCard-source')).toEqual([expect.stringMatching(/^⟦Rule set by \.markdownlint\.json~+⟧$/u)]);
    expect(text(card, '.cm-lintCard-message')).toEqual([
      expect.stringMatching(/^⟦⟦Unordered list style~+⟧ \[Expected: dash; Actual: asterisk\]~+⟧$/u),
    ]);
  });

  it("gives CodeMirror's diagnostics the text in the UI language", async () => {
    setUiLanguage('en-XA');
    const v = editor('#T\n');

    const diagnostics = await lintNow(v);

    expect(diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of diagnostics) expect(diagnostic.message).toMatch(/^⟦[^]*⟧$/u);
  });

  it('says in the UI language when a rule could not be turned off', async () => {
    setUiLanguage('en-XA');
    vi.mocked(disableRule).mockRejectedValueOnce(new Error('disk full'));
    vi.mocked(message).mockClear();

    cardActions(editor(TEXT)).turnOff(issue());

    await vi.waitFor(() => expect(message).toHaveBeenCalledOnce());
    expect(vi.mocked(message).mock.calls[0][0]).toMatch(/^⟦Could not turn off MD004: disk full~+⟧$/u);
  });

  it('says so in English as before', async () => {
    vi.mocked(disableRule).mockRejectedValueOnce(new Error('disk full'));
    vi.mocked(message).mockClear();

    cardActions(editor(TEXT)).turnOff(issue());

    await vi.waitFor(() => expect(message).toHaveBeenCalledOnce());
    expect(vi.mocked(message).mock.calls[0]).toEqual([
      'Could not turn off MD004: disk full',
      { title: 'Lintel', kind: 'error' },
    ]);
  });
});
