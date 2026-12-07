import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { lintExtension, lintSource } from './lintExtension';
import { nextLintProblem, setLintNoticeShower } from './nextLintProblem';
import { lintStrings } from './strings';

vi.mock('./ruleSettings', () => ({ disableRule: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));

// Only trailing spaces count, so each test places its issues exactly.
const CONFIG = { default: false, MD009: true };
// Trailing spaces on lines 2 and 5.
const TWO = 'a\nb \nc\nd\ne \n';

let broken = false;
const getConfig = () => {
  if (broken) throw new Error('the linter failed');
  return CONFIG;
};

afterEach(() => {
  broken = false;
  vi.useRealTimers();
});

async function linted(doc: string, line: number): Promise<EditorView> {
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: lintExtension(getConfig, () => {}) }),
    parent: document.body,
  });
  onTestFinished(() => view.destroy());
  view.dispatch(setDiagnostics(view.state, await lintSource(getConfig, () => {})(view)));
  view.dispatch({ selection: { anchor: view.state.doc.line(line).from } });
  return view;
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
    broken = true;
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

  it('does nothing when the editor is no longer shown after the wait', async () => {
    const show = noticeSpy();
    const view = await linted(TWO, 3);

    expect(await nextLintProblem(view, () => false)).toBe(false);

    expect(cursorLine(view)).toBe(3);
    expect(card()).toBeNull();
    expect(show).not.toHaveBeenCalled();
  });
});
