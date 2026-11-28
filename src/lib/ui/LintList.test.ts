import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/svelte';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { fixOne, lintText, type LintIssue } from '../lint/lint';
import LintList from './LintList.svelte';

// markdownlint reports by rule, then line: lines 5, 9, 3, 8, 9. Only MD001 has no fix.
const TEXT = '# Title\n\nTrailing \n\n### Skipped\n\n- one\n- two\n* three\n';
const CONFIG = { default: true };

function list(issues: LintIssue[], handlers: Partial<Record<'onFix' | 'onFixAll' | 'onGoTo' | 'onClose', () => void>> = {}) {
  const props = { issues, onFix: vi.fn(), onFixAll: vi.fn(), onGoTo: vi.fn(), onClose: vi.fn(), ...handlers };
  const view = render(LintList, props);
  const rows = () => [...view.container.querySelectorAll<HTMLElement>('.row')];
  const go = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>('.go')!;
  const fix = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>('.fix');
  const field = (name: string) => rows().map((row) => row.querySelector(`.${name}`)?.textContent);
  const panel = () => view.container.querySelector<HTMLElement>('#lint-list')!;
  return { ...view, props, rows, go, fix, field, panel };
}

describe('LintList (spec item 9a)', () => {
  it('heads the list with the counts and lists rows by line, Fix only on fixable rows', () => {
    const issues = lintText(TEXT, CONFIG);
    const { getByText, rows, field, fix } = list(issues);

    expect(getByText('5 warnings, 4 fixable')).toBeTruthy();
    expect(field('line')).toEqual(['Ln 3', 'Ln 5', 'Ln 8', 'Ln 9', 'Ln 9']);
    expect(field('rule')).toEqual([
      'MD009 no-trailing-spaces',
      'MD001 heading-increment',
      'MD032 blanks-around-lists',
      'MD004 ul-style',
      'MD032 blanks-around-lists',
    ]);
    expect(field('message')[1]).toBe('Heading levels should only increment by one level at a time [Expected: h2; Actual: h3]');
    expect(rows().map((_, i) => fix(i) !== null)).toEqual([true, false, true, true, true]);
    // Sorted on a copy: Fix all hands markdownlint the stored order (Ruling 23).
    expect(issues.map((issue) => issue.line)).toEqual([5, 9, 3, 8, 9]);
  });

  it('says "warning" for one, and has no Fix all when nothing is fixable', () => {
    expect(list(lintText('# T\n\nTrailing \n', CONFIG)).getByText('1 warning, 1 fixable')).toBeTruthy();

    const { getByText, container } = list(lintText('# T\n\n### Skipped\n', CONFIG));
    expect(getByText('1 warning, 0 fixable')).toBeTruthy();
    expect(within(container).queryByRole('button', { name: 'Fix all' })).toBeNull();
  });

  it("calls onFix with the row's issue, and onFixAll from the header", async () => {
    const issues = lintText(TEXT, CONFIG);
    const { props, fix, getByRole } = list(issues);

    await fireEvent.click(fix(0)!);
    expect(props.onFix).toHaveBeenCalledExactlyOnceWith(issues[2]);
    expect(props.onGoTo).not.toHaveBeenCalled();

    await fireEvent.click(getByRole('button', { name: 'Fix all' }));
    expect(props.onFixAll).toHaveBeenCalledOnce();
  });

  it("changes the text when Fix goes to lint.ts's fixOne on a real editor", async () => {
    const editor = new EditorView({ state: EditorState.create({ doc: TEXT }) });
    const { fix } = list(lintText(TEXT, CONFIG), { onFix: ((issue: LintIssue) => fixOne(editor, issue)) as () => void });

    await fireEvent.click(fix(0)!);

    expect(editor.state.doc.toString()).toBe(TEXT.replace('Trailing ', 'Trailing'));
    editor.destroy();
  });

  it('goes to the issue on a click or Enter on its row, but not on Enter on its Fix', async () => {
    const issues = lintText(TEXT, CONFIG);
    const { props, go, fix } = list(issues);

    await fireEvent.click(go(1));
    expect(props.onGoTo).toHaveBeenLastCalledWith(issues[0]);

    await fireEvent.keyDown(go(3), { key: 'Enter' });
    expect(props.onGoTo).toHaveBeenLastCalledWith(issues[1]);
    expect(props.onGoTo).toHaveBeenCalledTimes(2);

    await fireEvent.keyDown(fix(3)!, { key: 'Enter' });
    expect(props.onGoTo).toHaveBeenCalledTimes(2);
  });

  it('focuses the first row on open, and Up and Down move between rows', async () => {
    const { go, fix } = list(lintText(TEXT, CONFIG));
    expect(document.activeElement).toBe(go(0));

    await fireEvent.keyDown(go(0), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(go(1));
    expect(go(1).tabIndex).toBe(0);
    expect(go(0).tabIndex).toBe(-1);

    await fireEvent.keyDown(go(1), { key: 'ArrowDown' });
    await fireEvent.keyDown(go(2), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(go(1));

    await fireEvent.keyDown(fix(2)!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(go(3));

    await fireEvent.keyDown(go(3), { key: 'ArrowDown' });
    await fireEvent.keyDown(go(4), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(go(4));
  });

  it('focuses the panel when it is empty', () => {
    const { panel } = list([]);
    expect(document.activeElement).toBe(panel());
  });

  it('closes on Escape and on a press outside, but not on a press inside or on the status text', async () => {
    const outside = document.body.appendChild(document.createElement('div'));
    const toggle = document.body.appendChild(document.createElement('button'));
    toggle.setAttribute('aria-controls', 'lint-list');
    const { props, go, getByText } = list(lintText(TEXT, CONFIG));

    await fireEvent.pointerDown(go(2));
    await fireEvent.pointerDown(getByText('5 warnings, 4 fixable'));
    await fireEvent.pointerDown(toggle);
    expect(props.onClose).not.toHaveBeenCalled();

    await fireEvent.pointerDown(outside);
    expect(props.onClose).toHaveBeenCalledOnce();

    await fireEvent.keyDown(go(0), { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(2);
    outside.remove();
    toggle.remove();
  });

  it('follows new issues while open, and says "No lint warnings" when there are none', async () => {
    const issues = lintText(TEXT, CONFIG);
    const { field, getByText, rerender } = list(issues);

    await rerender({ issues: issues.filter((issue) => issue.rule !== 'MD032') });
    expect(getByText('3 warnings, 2 fixable')).toBeTruthy();
    expect(field('line')).toEqual(['Ln 3', 'Ln 5', 'Ln 9']);

    await rerender({ issues: [] });
    expect(getByText('No lint warnings')).toBeTruthy();
    expect(field('line')).toEqual([]);
  });

  it('keeps focus in the list when the focused row goes away', async () => {
    const issues = lintText(TEXT, CONFIG);
    const { go, rerender, panel } = list(issues);
    await fireEvent.keyDown(go(0), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(go(1));

    // The MD001 row goes, as after a fix; the row now at its place takes focus.
    await rerender({ issues: issues.filter((issue) => issue.rule !== 'MD001') });
    expect(document.activeElement).toBe(go(1));

    await rerender({ issues: [] });
    expect(document.activeElement).toBe(panel());
  });

  it('shows at most 500 rows, then "and N more"', () => {
    const issues = lintText(`# T\n\n${'a \n'.repeat(510)}`, CONFIG);
    expect(issues.length).toBeGreaterThan(500);
    const { rows, getByText } = list(issues);

    expect(rows()).toHaveLength(500);
    expect(getByText(`and ${issues.length - 500} more`)).toBeTruthy();
    expect(getByText(`${issues.length} warnings, ${issues.length} fixable`)).toBeTruthy();
  });
});
