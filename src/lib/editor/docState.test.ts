import { afterEach, describe, expect, it } from 'vitest';
import { isolateHistory, redo, undo, undoDepth } from '@codemirror/commands';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import { createDoc, docs, type DocState } from '../docs/store.svelte';
import { closeFollower, dispatchToDoc, followDoc, mainStateFor } from './docState';
import { editorExtensions, lockExempt, runHistoryCommand } from './setup';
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

  it("puts the acting view's own cursor back on Undo, not another view's (Ruling 31 a)", () => {
    const { a, b } = twoViews('0123456789');
    b.dispatch({ selection: { anchor: 2 } });
    a.dispatch({ selection: { anchor: 8 } });
    type(a, 8, 'X');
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

    expect(mainStateFor(doc.id).doc.toString()).toBe('');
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
