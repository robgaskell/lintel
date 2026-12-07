import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { isolateHistory, redo, undo, undoDepth } from '@codemirror/commands';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { Text, Transaction, type Extension } from '@codemirror/state';
import { createDoc, docs, hasUnsavedEdits, type DocState } from '../docs/store.svelte';
import { closeFollower, dispatchToDoc, followDoc, mainStateFor } from './docState';
import { editorExtensions, lockCompartment, lockExempt, lockExtension, runHistoryCommand } from './setup';
import { registerView, setEditorsLocked } from './views';

const open: EditorView[] = [];
const forgets: (() => void)[] = [];

afterEach(() => {
  setEditorsLocked(false);
  for (const forget of forgets.splice(0)) forget();
  for (const view of open.splice(0)) closeFollower(view);
});

function follower(doc: DocState, extra: Extension = []): EditorView {
  const view = followDoc(doc, document.body, [editorExtensions(), extra]);
  open.push(view);
  forgets.push(registerView(`${doc.id}~${open.length}`, doc.id, view));
  return view;
}

function twoViews(text = 'hello world', extraB: Extension = []) {
  const doc = createDoc({ path: null, raw: text, hash: '', mode: 'edit' });
  return { doc, a: follower(doc), b: follower(doc, extraB) };
}

function type(view: EditorView, at: number, text: string): void {
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' });
}

// Straight to the keymaps, as a keydown in the editor reaches them.
function key(view: EditorView, init: KeyboardEventInit): boolean {
  return runScopeHandlers(view, new KeyboardEvent('keydown', init), 'editor');
}

const CTRL_Z = { key: 'z', keyCode: 90, ctrlKey: true };
const CTRL_Y = { key: 'y', keyCode: 89, ctrlKey: true };

const text = (view: EditorView) => view.state.doc.toString();

describe('one document, many views (spec item 11)', () => {
  it('shows typing in either view in the other and in doc.text at once', () => {
    const { doc, a, b } = twoViews();

    type(a, 5, ',');
    expect([text(a), text(b), doc.text]).toEqual(['hello, world', 'hello, world', 'hello, world']);

    type(b, 0, '> ');
    expect([text(a), text(b), doc.text]).toEqual(['> hello, world', '> hello, world', '> hello, world']);
    expect(mainStateFor(doc.id).doc.toString()).toBe('> hello, world');
  });

  it('keeps a selection per view, and an edit in one view scrolls only that view', () => {
    const scrolled: boolean[] = [];
    const { a, b } = twoViews(
      'hello world',
      EditorView.updateListener.of((u) => scrolled.push(...u.transactions.map((tr) => tr.scrollIntoView))),
    );
    a.dispatch({ selection: { anchor: 0 } });
    b.dispatch({ selection: { anchor: 11 } });
    scrolled.length = 0;

    a.dispatch({ changes: { from: 0, insert: 'oh ' }, selection: { anchor: 3 }, scrollIntoView: true });

    expect(a.state.selection.main.head).toBe(3);
    expect(b.state.selection.main.head).toBe(14);
    expect(scrolled).toEqual([false]);
  });

  it('undoes and redoes the one history from either view with the keyboard', () => {
    const { doc, a, b } = twoViews('ab');
    type(a, 2, 'c');
    type(b, 3, 'd');

    // The last edit in the document was b's.
    expect(key(a, CTRL_Z)).toBe(true);
    expect([text(a), text(b), doc.text]).toEqual(['abc', 'abc', 'abc']);
    expect(key(b, CTRL_Z)).toBe(true);
    expect([text(a), text(b), doc.text]).toEqual(['ab', 'ab', 'ab']);
    expect(key(b, CTRL_Y)).toBe(true);
    expect([text(a), text(b)]).toEqual(['abc', 'abc']);
    expect(undoDepth(mainStateFor(doc.id))).toBe(1);
  });

  it('redoes with Ctrl+Shift+Z on Windows, which the page leaves to the editor (v0.2 Ruling 62)', () => {
    const { doc, a, b } = twoViews('ab');
    type(a, 2, 'c');
    expect(key(b, CTRL_Z)).toBe(true);
    expect(key(b, { key: 'Z', keyCode: 90, ctrlKey: true, shiftKey: true })).toBe(true);
    expect([text(a), text(b), doc.text]).toEqual(['abc', 'abc', 'abc']);
  });

  it("puts the acting view's own cursor back on Undo, not another view's (Ruling 31 a)", () => {
    const { a, b } = twoViews('0123456789');
    b.dispatch({ selection: { anchor: 2 } });
    a.dispatch({ selection: { anchor: 8 } });
    type(a, 8, 'X');
    // Away from the edit, so only a restored selection, not a mapped one, lands at 8.
    a.dispatch({ selection: { anchor: 0 } });
    b.dispatch({ selection: { anchor: 1 } });

    runHistoryCommand(a, undo);

    expect(a.state.selection.main.head).toBe(8);
    expect(b.state.selection.main.head).toBe(1);
  });

  it('keeps a fix or command marked isolateHistory as its own undo step (Ruling 31 b)', () => {
    const { doc, a } = twoViews('ab');
    type(a, 2, 'c');
    // Typed just after, so it would join the typing's step without isolateHistory.
    a.dispatch({ changes: { from: 3, insert: '!' }, userEvent: 'input.type', annotations: isolateHistory.of('full') });

    expect(undoDepth(mainStateFor(doc.id))).toBe(2);
  });

  it('applies dispatchToDoc once to every view; only the acting view takes its selection', () => {
    const { doc, a, b } = twoViews('one two');
    b.dispatch({ selection: { anchor: 7 } });

    dispatchToDoc(doc.id, { changes: { from: 0, insert: '# ' }, selection: { anchor: 1 } }, a);

    expect([text(a), text(b), doc.text]).toEqual(['# one two', '# one two', '# one two']);
    expect(a.state.selection.main.head).toBe(1);
    expect(b.state.selection.main.head).toBe(9);
    expect(undoDepth(mainStateFor(doc.id))).toBe(1);
  });

  it('starts a new view of an open doc from its current text and history', () => {
    const { doc, a } = twoViews('ab');
    type(a, 2, 'c');

    const c = follower(doc);
    expect(text(c)).toBe('abc');
    runHistoryCommand(c, undo);
    expect([text(a), text(c)]).toEqual(['ab', 'ab']);
  });
});

describe('closing a view (spec item 12)', () => {
  it('keeps the text and the full history in the other view, the first view included', () => {
    const { doc, a, b } = twoViews('ab');
    type(a, 2, 'c');
    type(a, 0, '#');

    closeFollower(a);
    open.splice(open.indexOf(a), 1);

    expect(text(b)).toBe('#abc');
    expect(runHistoryCommand(b, undo)).toBe(true);
    expect(runHistoryCommand(b, undo)).toBe(true);
    expect([text(b), doc.text]).toEqual(['ab', 'ab']);
    expect(runHistoryCommand(b, redo)).toBe(true);
    expect(text(b)).toBe('abc');
  });

  it('drops the main state with the last view of a doc that has left', () => {
    const { doc, a } = twoViews('ab');
    type(a, 2, 'c');
    docs.delete(doc.id);
    for (const view of open.splice(0)) closeFollower(view);

    expect(() => mainStateFor(doc.id)).toThrow(/not open/);
  });

  it('keeps the main state and its history when the last view closes while the doc stays open', () => {
    const doc = createDoc({ path: null, raw: 'ab', hash: '', mode: 'edit' });
    const a = follower(doc);
    type(a, 2, 'c');
    closeFollower(open.splice(open.indexOf(a), 1)[0]);

    const again = follower(doc);
    expect(text(again)).toBe('abc');
    expect(runHistoryCommand(again, undo)).toBe(true);
    expect([text(again), doc.text]).toEqual(['ab', 'ab']);
  });

  it('starts a returning view from doc.text when it changed while no view was open', () => {
    const doc = createDoc({ path: null, raw: 'ab', hash: '', mode: 'edit' });
    closeFollower(open.splice(open.indexOf(follower(doc)), 1)[0]);
    doc.text = 'other';

    expect(text(follower(doc))).toBe('other');
    expect(mainStateFor(doc.id).doc.toString()).toBe('other');
  });
});

describe('the update lock and the document state (Ruling 31 c, d)', () => {
  it('refuses typing, Undo, Redo and dispatchToDoc while locked, but takes the file text', () => {
    const { doc, a, b } = twoViews('ab');
    type(a, 2, 'c');
    type(a, 0, '#');
    // Something to undo and something to redo.
    runHistoryCommand(a, undo);
    setEditorsLocked(true);

    type(b, 0, 'X');
    // The binding takes the key either way (preventDefault); the text below shows nothing ran.
    key(a, CTRL_Z);
    expect(runHistoryCommand(b, undo)).toBe(false);
    expect(runHistoryCommand(b, redo)).toBe(false);
    dispatchToDoc(doc.id, { changes: { from: 0, insert: 'Y' } });
    expect([text(a), text(b), doc.text, mainStateFor(doc.id).doc.toString()]).toEqual(['abc', 'abc', 'abc', 'abc']);

    dispatchToDoc(doc.id, { changes: { from: 0, insert: 'disk ' }, annotations: lockExempt.of(true) });
    expect([text(a), text(b), doc.text]).toEqual(['disk abc', 'disk abc', 'disk abc']);
  });
});

describe('an unknown doc id', () => {
  it('has no main state, and dispatchToDoc changes nothing for it', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => mainStateFor('no-such-doc')).toThrow('Document no-such-doc is not open in this window');
    dispatchToDoc('no-such-doc', { changes: { from: 0, insert: 'x' } });

    expect(error).toHaveBeenCalledOnce();
    expect(() => mainStateFor('no-such-doc')).toThrow();
    error.mockRestore();
  });
});

// Ruling 35: each of these fails when the line it names is removed.
describe('what Undo puts back, and what one undo step is', () => {
  it("puts the acting view's cursor back where the edit began and scrolls it into view", () => {
    const scrolled: boolean[] = [];
    const { a, b } = twoViews(
      'hello world',
      EditorView.updateListener.of((u) => scrolled.push(...u.transactions.map((tr) => tr.scrollIntoView))),
    );
    b.dispatch({ selection: { anchor: 0 } });
    type(b, 0, 'abc');
    b.dispatch({ selection: { anchor: 14 } });
    scrolled.length = 0;

    expect(key(b, { key: 'z', keyCode: 90, ctrlKey: true })).toBe(true);

    expect(text(b)).toBe('hello world');
    expect(b.state.selection.main.head).toBe(0);
    expect(scrolled).toEqual([true]);
    expect(a.state.selection.main.head).toBe(0);
  });

  it('makes a typing run one step, and a paste or a fix just after it a step of its own', () => {
    const { doc, a } = twoViews('');
    type(a, 0, 'a');
    type(a, 1, 'b');
    a.dispatch({ changes: { from: 2, insert: 'XYZ' }, selection: { anchor: 5 }, userEvent: 'input.paste' });
    a.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input.type', annotations: isolateHistory.of('full') });
    expect(undoDepth(mainStateFor(doc.id))).toBe(3);

    runHistoryCommand(a, undo);
    expect(text(a)).toBe('abXYZ');
    runHistoryCommand(a, undo);
    expect(text(a)).toBe('ab');
    runHistoryCommand(a, undo);
    expect([text(a), doc.text]).toEqual(['', '']);
  });

  it('keeps a change marked addToHistory false out of the undo history', () => {
    const { doc, a, b } = twoViews('ab');
    type(a, 2, 'c');
    a.dispatch({ changes: { from: 0, insert: '#' }, annotations: Transaction.addToHistory.of(false) });

    expect(undoDepth(mainStateFor(doc.id))).toBe(1);
    runHistoryCommand(b, undo);
    expect([text(a), text(b)]).toEqual(['#ab', '#ab']);
  });

  it("records the acting view's cursor for a dispatchToDoc step, not the view moved last", () => {
    const { doc, a, b } = twoViews('one two');
    a.dispatch({ selection: { anchor: 2 } });
    b.dispatch({ selection: { anchor: 6 } });

    dispatchToDoc(doc.id, { changes: { from: 0, insert: '# ' }, annotations: isolateHistory.of('full') }, a);
    a.dispatch({ selection: { anchor: 0 } });
    runHistoryCommand(a, undo);

    expect(a.state.selection.main.head).toBe(2);
  });

  it('runs a native undo or redo event on the document history, not on the view alone', () => {
    const { doc, a, b } = twoViews('ab');
    type(a, 2, 'c');
    const native = (inputType: string) => {
      const event = new Event('beforeinput', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'inputType', { value: inputType });
      b.contentDOM.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(native('historyUndo')).toBe(true);
    expect([text(a), text(b), doc.text]).toEqual(['ab', 'ab', 'ab']);
    expect(native('historyRedo')).toBe(true);
    expect([text(a), text(b), doc.text]).toEqual(['abc', 'abc', 'abc']);
  });
});

describe('the lock reaching the document state in detail (Ruling 35)', () => {
  it("keeps every locked view in step with the file's own text sent through one of them", () => {
    const { doc, a, b } = twoViews('ab');
    setEditorsLocked(true);

    a.dispatch({ changes: { from: 0, insert: 'disk ' }, annotations: lockExempt.of(true) });

    expect([text(a), text(b), doc.text, mainStateFor(doc.id).doc.toString()]).toEqual(Array(4).fill('disk ab'));
  });

  it('takes back from a locked view a change it let past its filter, which the document refuses', () => {
    const { doc, a, b } = twoViews('ab');
    setEditorsLocked(true);

    a.dispatch({ changes: { from: 0, insert: 'X' }, filter: false });

    expect([text(a), text(b), doc.text]).toEqual(['ab', 'ab', 'ab']);
  });

  it('refuses Undo while editors are locked, even in a view the lock has not reached yet', () => {
    const doc = createDoc({ path: null, raw: 'ab', hash: '', mode: 'edit' });
    const unregistered = followDoc(doc, document.body, editorExtensions());
    open.push(unregistered);
    type(unregistered, 2, 'c');
    setEditorsLocked(true);
    expect(unregistered.state.readOnly).toBe(false);

    expect(runHistoryCommand(unregistered, undo)).toBe(false);
    expect(doc.text).toBe('abc');
  });

  it('refuses Undo in a read-only view while editors are not locked', () => {
    const { doc, a } = twoViews('ab');
    type(a, 2, 'c');
    a.dispatch({ effects: lockCompartment.reconfigure(lockExtension(true)) });

    expect(runHistoryCommand(a, undo)).toBe(false);
    expect(doc.text).toBe('abc');
  });
});

describe('the text of a large doc (spec: Large files)', () => {
  it('copies the text out of the editor only when it is read, and once per edit', () => {
    const { doc, a } = twoViews();
    const built = vi.spyOn(Text.prototype, 'toString');
    onTestFinished(() => built.mockRestore());

    type(a, 5, ',');
    type(a, 6, ' there');
    expect(hasUnsavedEdits(doc)).toBe(true);
    expect(built).not.toHaveBeenCalled();

    expect(doc.text).toBe('hello, there world');
    expect(doc.text).toBe('hello, there world');
    expect(built).toHaveBeenCalledTimes(1);
  });

  it('is unsaved after a same-length edit, and clean again when an edit puts the saved text back', () => {
    const { doc, a } = twoViews();

    a.dispatch({ changes: { from: 0, to: 1, insert: 'j' } });
    expect(hasUnsavedEdits(doc)).toBe(true);
    a.dispatch({ changes: { from: 0, to: 1, insert: 'h' } });
    expect(hasUnsavedEdits(doc)).toBe(false);
  });

  it('opens a first view again without copying the text, keeping its history', () => {
    const doc = createDoc({ path: null, raw: 'hello world', hash: '', mode: 'edit' });
    const first = followDoc(doc, document.body, editorExtensions());
    type(first, 11, '!');
    closeFollower(first);
    const built = vi.spyOn(Text.prototype, 'toString');
    onTestFinished(() => built.mockRestore());

    const again = follower(doc);
    expect(built).not.toHaveBeenCalled();
    expect(undoDepth(mainStateFor(doc.id))).toBe(1);
    built.mockRestore();
    expect(text(again)).toBe('hello world!');
  });

  it('hands over the latest text in a copy of the doc', () => {
    const { doc, a } = twoViews();

    type(a, 11, '!');
    expect({ ...doc }.text).toBe('hello world!');
    expect(JSON.parse(JSON.stringify(doc)).text).toBe('hello world!');
  });
});
