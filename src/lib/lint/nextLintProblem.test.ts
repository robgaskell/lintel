import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { lintCaughtUp, lintExtension, lintSource, MAX_LINT_BYTES, relint } from './lintExtension';
import { lintText } from './lint';
import { nextLintProblem, setLintNoticeShower } from './nextLintProblem';
import { lintStrings } from './strings';

vi.mock('./ruleSettings', () => ({ disableRule: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));
// Spies on lintText while keeping what it does, so a test can make it throw.
vi.mock('./lint', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lint')>();
  return { ...real, lintText: vi.fn(real.lintText) };
});

// Only trailing spaces count, so each test places its issues exactly.
const CONFIG = { default: false, MD009: true };
// Trailing spaces on lines 2 and 5.
const TWO = 'a\nb \nc\nd\ne \n';

// 'broken' makes the lint run fail before it gives any result.
let mode: 'on' | 'off' | 'broken' = 'on';
const getConfig = () => {
  if (mode === 'broken') throw new Error('the linter failed');
  return mode === 'off' ? null : CONFIG;
};

afterEach(() => {
  mode = 'on';
  vi.useRealTimers();
});

function unlinted(doc: string, line: number): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: lintExtension(getConfig, () => {}) }),
    parent: document.body,
  });
  onTestFinished(() => view.destroy());
  view.dispatch({ selection: { anchor: view.state.doc.line(line).from } });
  return view;
}

async function linted(doc: string, line: number): Promise<EditorView> {
  const view = unlinted(doc, line);
  view.dispatch(setDiagnostics(view.state, await lintSource(getConfig, () => {})(view)));
  return view;
}

// The forced lint answers in microtasks once markdownlint is loaded.
async function microtasks(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

const cursorLine = (view: EditorView) => view.state.doc.lineAt(view.state.selection.main.head).number;
const card = () => document.querySelector('.cm-lintCard-keyboard');

function noticeSpy() {
  const show = vi.fn();
  setLintNoticeShower(show);
  onTestFinished(() => setLintNoticeShower(() => {}));
  return show;
}

describe('Next Lint Problem (spec item 8)', () => {
  it('moves to the next issue after the cursor and opens its card', async () => {
    const view = await linted(TWO, 3);

    expect(await nextLintProblem(view)).toBe(true);

    expect(cursorLine(view)).toBe(5);
    expect(card()).not.toBeNull();
    expect(card()!.textContent).toContain('MD009');
  });

  it('wraps to the first issue when none is after the cursor', async () => {
    const view = await linted(TWO, 3);
    await nextLintProblem(view);

    expect(await nextLintProblem(view)).toBe(true);

    expect(cursorLine(view)).toBe(2);
    expect(card()).not.toBeNull();
  });

  it('pressed again from inside its card, leaves focus in the new card (Ruling 184)', async () => {
    const view = await linted(TWO, 1);
    view.focus();
    await nextLintProblem(view);
    expect(card()!.contains(document.activeElement)).toBe(true);

    expect(await nextLintProblem(view)).toBe(true);
    await microtasks();

    expect(cursorLine(view)).toBe(5);
    expect(card()!.contains(document.activeElement)).toBe(true);
  });

  it('returns false and says "No more lint problems" when there is none', async () => {
    const show = noticeSpy();
    const view = await linted('a\nb\n', 1);

    expect(await nextLintProblem(view)).toBe(false);

    expect(show).toHaveBeenCalledExactlyOnceWith('No more lint problems');
    expect(lintStrings.noMoreProblems).toBe('No more lint problems');
    expect(cursorLine(view)).toBe(1);
    expect(card()).toBeNull();
  });

  it('waits for the lint of a doc edited since the last one', async () => {
    const view = await linted(TWO, 3);
    // A new issue on line 4, which the shown problems do not have yet.
    view.dispatch({ changes: { from: view.state.doc.line(4).to, insert: ' ' } });

    expect(await nextLintProblem(view)).toBe(true);

    expect(cursorLine(view)).toBe(4);
    expect(card()).not.toBeNull();
  });

  it('stops waiting after 2 s and goes by the problems it has (Ruling 90)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const view = await linted(TWO, 3);
    mode = 'broken';
    view.dispatch({ changes: { from: view.state.doc.line(4).to, insert: ' ' } });
    vi.useFakeTimers();

    let done = false;
    const result = nextLintProblem(view).then((moved) => ((done = true), moved));
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await result).toBe(true);
    expect(cursorLine(view)).toBe(5);
  });

  it('lintCaughtUp resolves on the lint it forces, long before the 2 s cap (Ruling 113)', async () => {
    const view = await linted(TWO, 3);
    vi.useFakeTimers();
    view.dispatch({ changes: { from: 0, insert: 'x' } });

    let done = false;
    void lintCaughtUp(view).then(() => (done = true));
    await microtasks();

    expect(done).toBe(true);
  });

  describe('moves nowhere when the user acts during the wait (Ruling 109)', () => {
    async function waiting(): Promise<{ view: EditorView; result: Promise<boolean> }> {
      const view = await linted(TWO, 3);
      view.dispatch({ changes: { from: view.state.doc.line(4).to, insert: ' ' } });
      view.focus();
      return { view, result: nextLintProblem(view) };
    }

    it('a selection move', async () => {
      const { view, result } = await waiting();
      view.dispatch({ selection: { anchor: 1 } });

      expect(await result).toBe(false);
      expect(view.state.selection.main.head).toBe(1);
      expect(card()).toBeNull();
    });

    it('typing', async () => {
      const { view, result } = await waiting();
      view.dispatch({ changes: { from: 0, insert: 'z' }, userEvent: 'input.type' });

      expect(await result).toBe(false);
      expect(cursorLine(view)).toBe(3);
      expect(card()).toBeNull();
    });

    it('typing after the cursor, which leaves the selection where it was', async () => {
      const { view, result } = await waiting();
      const selection = view.state.selection;
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'f \n' }, userEvent: 'input.type' });
      expect(view.state.selection.eq(selection)).toBe(true);

      expect(await result).toBe(false);
      expect(cursorLine(view)).toBe(3);
      expect(card()).toBeNull();
    });

    it('focus leaving the editor it was pressed in', async () => {
      const { view, result } = await waiting();
      const elsewhere = document.body.appendChild(document.createElement('button'));
      onTestFinished(() => elsewhere.remove());
      elsewhere.focus();

      expect(await result).toBe(false);
      expect(cursorLine(view)).toBe(3);
      expect(document.activeElement).toBe(elsewhere);
    });
  });

  describe('says why it found nothing when the text was not linted (Ruling 110)', () => {
    it('lint off', async () => {
      const show = noticeSpy();
      mode = 'off';
      const view = await linted(TWO, 3);

      expect(await nextLintProblem(view)).toBe(false);
      expect(show).toHaveBeenCalledExactlyOnceWith('Lint is off');
      expect(lintStrings.lintOff).toBe('Lint is off');
    });

    it('lint turned back on: the next lint of the same text counts as linted', async () => {
      const show = noticeSpy();
      mode = 'off';
      const view = await linted(TWO, 3);
      mode = 'on';
      relint(view);

      expect(await nextLintProblem(view)).toBe(true);
      expect(cursorLine(view)).toBe(5);
      expect(show).not.toHaveBeenCalled();
    });

    it('a document too large to lint', async () => {
      const show = noticeSpy();
      const view = await linted('a \n' + 'b'.repeat(MAX_LINT_BYTES), 1);

      expect(await nextLintProblem(view)).toBe(false);
      expect(show).toHaveBeenCalledExactlyOnceWith('This document was not linted');
      expect(lintStrings.notLinted).toBe('This document was not linted');
    });

    it('a lint that failed', async () => {
      const show = noticeSpy();
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      onTestFinished(() => error.mockRestore());
      vi.mocked(lintText).mockImplementationOnce(() => {
        throw new Error('markdownlint failed');
      });
      const view = await linted(TWO, 3);

      expect(await nextLintProblem(view)).toBe(false);
      expect(show).toHaveBeenCalledExactlyOnceWith('This document was not linted');
    });

    it('no result within 2 s', async () => {
      const show = noticeSpy();
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      onTestFinished(() => error.mockRestore());
      mode = 'broken';
      vi.useFakeTimers();
      const view = unlinted(TWO, 3);

      const result = nextLintProblem(view);
      await vi.advanceTimersByTimeAsync(2000);

      expect(await result).toBe(false);
      expect(show).toHaveBeenCalledExactlyOnceWith('Lint has not finished');
      expect(lintStrings.lintUnfinished).toBe('Lint has not finished');
    });
  });

  it('does nothing when the editor is no longer shown after the wait', async () => {
    const show = noticeSpy();
    const view = await linted(TWO, 3);

    expect(await nextLintProblem(view, () => false)).toBe(false);

    expect(cursorLine(view)).toBe(3);
    expect(card()).toBeNull();
    expect(show).not.toHaveBeenCalled();
  });
});
