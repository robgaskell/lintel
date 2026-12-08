import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render, within } from '@testing-library/svelte';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { fixOne, lintText, type LintIssue } from '../lint/lint';
import { cssRule, readSource } from '../../test/source';
import LintList from './LintList.svelte';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { pseudoLocalize } from '../i18n/pseudo';

// markdownlint reports by rule, then line: lines 5, 9, 3, 8, 9. Only MD001 has no fix.
const TEXT = '# Title\n\nTrailing \n\n### Skipped\n\n- one\n- two\n* three\n';
const CONFIG = { default: true };

type Extra = Partial<Record<'onFix' | 'onFixAll' | 'onGoTo' | 'onClose', () => void> & { locked: boolean }>;

function list(issues: LintIssue[], extra: Extra = {}) {
  const props = { issues, onFix: vi.fn(), onFixAll: vi.fn(), onGoTo: vi.fn(), onClose: vi.fn(), ...extra };
  const view = render(LintList, props);
  const rows = () => [...view.container.querySelectorAll<HTMLElement>('.row')];
  const go = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>('.go')!;
  const fix = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>('.fix');
  const field = (name: string) => rows().map((row) => row.querySelector(`.${name}`)?.textContent);
  const panel = () => view.container.querySelector<HTMLElement>('#lint-list')!;
  return { ...view, props, rows, go, fix, field, panel };
}

// jsdom cannot match :hover or :focus-visible, so this reads the component's own rule.
function scopedRule(el: Element, className: string, state: string): CSSStyleDeclaration | undefined {
  const scope = [...el.classList].find((name) => name.startsWith('svelte-'));
  const selector = `.${className}.${scope}:${state}`;
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSStyleRule && rule.selectorText.split(',').some((s) => s.trim() === selector)) return rule.style;
    }
  }
  return undefined;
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

  it("shows each row's description in the UI language, as it changes (M2.1)", () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    onTestFinished(() => setUiLanguage('en'));
    const { field } = list(lintText('#T\n', CONFIG).filter((issue) => issue.rule === 'MD018'));
    expect(field('message')).toEqual(['No space after hash on atx style heading']);

    setUiLanguage('en-XA');
    flushSync();

    expect(field('message')).toEqual([expect.stringMatching(/^⟦No space after hash on atx style heading~+⟧$/u)]);
  });

  // An empty fixture `de-x-fixture`, a tag that never ships: English words, German grouping (Ruling 34).
  it('groups the counts in the UI language, but never a line number', () => {
    registerLanguage({ tag: 'de-x-fixture', nativeName: 'de-x-fixture', messages: {} });
    setUiLanguage('de-x-fixture');
    onTestFinished(() => setUiLanguage('en'));
    const [one] = lintText('# T\n\nTrailing \n', CONFIG);
    const issues = Array.from({ length: 1234 }, (_, i) => ({ ...one!, line: 1001 + i }));
    const { getByText, field, fix } = list(issues);

    expect(getByText('1.234 warnings, 1.234 fixable')).toBeTruthy();
    expect(field('line')[0]).toBe('Ln 1001');
    expect(fix(0)!.getAttribute('aria-label')).toBe('Fix MD009 on line 1001');
    expect(getByText('and 734 more')).toBeTruthy();
  });

  // WCAG 2.5.3, matched without case (Ruling 42).
  it.each(['en', 'de'])("names each Fix button with the word it shows, in '%s'", (tag) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const { rows, fix } = list(lintText(TEXT, CONFIG));
    const buttons = rows().flatMap((_, i) => fix(i) ?? []);

    expect(buttons).toHaveLength(4);
    for (const button of buttons) {
      expect(button.getAttribute('aria-label')!.toLowerCase()).toContain(button.textContent!.trim().toLowerCase());
    }
  });

  it('says "warning" for one, and has no Fix all when nothing is fixable', () => {
    expect(list(lintText('# T\n\nTrailing \n', CONFIG)).getByText('1 warning, 1 fixable')).toBeTruthy();

    const { getByText, container } = list(lintText('# T\n\n### Skipped\n', CONFIG));
    expect(getByText('1 warning, 0 fixable')).toBeTruthy();
    expect(within(container).queryByRole('button', { name: 'Fix all' })).toBeNull();
  });

  it("calls onFix with the row's issue, and onFixAll from the header", async () => {
    const issues = lintText(TEXT, CONFIG);
    const { props, fix, getByRole, rerender } = list(issues);

    await fireEvent.click(fix(0)!);
    expect(props.onFix).toHaveBeenCalledExactlyOnceWith(issues[2]);
    expect(props.onGoTo).not.toHaveBeenCalled();

    await rerender({ issues: lintText(TEXT, CONFIG) }); // the next result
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

  it('marks the row last jumped to as current, apart from the tab stop, until new results', async () => {
    const issues = lintText(TEXT, CONFIG);
    const { go, rerender } = list(issues);
    const marked = () => [0, 1, 2, 3, 4].filter((i) => go(i).getAttribute('aria-current') === 'true');
    expect(marked()).toEqual([]);

    await fireEvent.click(go(2));
    expect(marked()).toEqual([2]);

    await fireEvent.keyDown(go(2), { key: 'ArrowDown' });
    expect(go(3).tabIndex).toBe(0);
    expect(marked()).toEqual([2]);

    await fireEvent.keyDown(go(3), { key: 'Enter' });
    expect(marked()).toEqual([3]);

    await rerender({ issues: lintText(TEXT, CONFIG) });
    expect(marked()).toEqual([]);
  });

  it('sets the bottom space for the editor to its own height while open, and clears it on close', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(240);
    const space = () => document.documentElement.style.getPropertyValue('--lint-list-space');
    const { unmount } = list(lintText(TEXT, CONFIG));
    expect(space()).toBe('240px');

    unmount();
    expect(space()).toBe('');
    height.mockRestore();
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

    // App sends a press outside down its old focus path, and Escape back to the status text (Ruling 29).
    await fireEvent.pointerDown(outside);
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onClose).toHaveBeenLastCalledWith('outside');

    await fireEvent.keyDown(go(0), { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(2);
    expect(props.onClose).toHaveBeenLastCalledWith();
    outside.remove();
    toggle.remove();
  });

  it('ends the header with a Close button, after Fix all, that closes the list (v0.2.2 M1.1)', async () => {
    for (const issues of [lintText(TEXT, CONFIG), []]) {
      const { props, panel, unmount } = list(issues);
      const header = panel().querySelector('.header')!;
      const close = within(panel()).getByRole('button', { name: 'Close' });

      expect(header.lastElementChild).toBe(close);
      expect(close.tagName).toBe('BUTTON');
      expect(close.getAttribute('type')).toBe('button');
      expect(close.tabIndex).toBe(0);

      // A browser presses before it clicks: the press must not count as outside.
      await fireEvent.pointerDown(close);
      await fireEvent.click(close);
      expect(props.onClose).toHaveBeenCalledOnce();
      expect(props.onClose).toHaveBeenCalledWith();
      unmount();
    }
  });

  it('gives Close a 24px box with a 16px ×, a hover colour and a focus ring', () => {
    const { panel } = list(lintText(TEXT, CONFIG));
    const close = within(panel()).getByRole('button', { name: 'Close' });

    const style = getComputedStyle(close);
    expect([style.boxSizing, style.width, style.height, style.fontSize]).toEqual(['border-box', '24px', '24px', '16px']);
    expect(scopedRule(close, 'close', 'hover')?.backgroundColor).toBe('var(--toolbar-hover)');
    const ring = scopedRule(close, 'close', 'focus-visible');
    expect([ring?.outline, ring?.outlineOffset]).toEqual(['2px solid var(--accent)', '2px']);
  });

  it('closes on Escape only from inside the list, so an Escape for find or the lint card leaves it (Ruling 26)', async () => {
    const field = document.body.appendChild(document.createElement('input'));
    const { props } = list(lintText(TEXT, CONFIG));
    field.focus();

    await fireEvent.keyDown(field, { key: 'Escape' });

    expect(props.onClose).not.toHaveBeenCalled();
    field.remove();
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

  it("keeps the pressed row's place when the rows rebuild, though a click does not focus it, as in WebKit (Ruling 26)", async () => {
    const text = `# T\n\n${'a \n'.repeat(300)}`;
    const { go, fix, rows, rerender } = list(lintText(text, CONFIG));
    expect(document.activeElement).toBe(go(0));

    // jsdom, like WebKit, does not focus a clicked button.
    await fireEvent.pointerDown(fix(200)!);
    await fireEvent.click(fix(200)!);
    expect(document.activeElement).toBe(go(0));
    await rerender({ issues: lintText(text, CONFIG) });

    expect(rows()[200]!.contains(document.activeElement)).toBe(true);
    expect(go(200).tabIndex).toBe(0);
  });

  it('marks every Fix and Fix all as waiting after a Fix, until the next result (Ruling 26)', async () => {
    const issues = lintText(TEXT, CONFIG);
    const { props, fix, getByRole, rerender } = list(issues);
    const fixAll = () => getByRole('button', { name: 'Fix all' });

    await fireEvent.click(fix(0)!);
    expect(fix(3)!.getAttribute('aria-disabled')).toBe('true');
    expect(fixAll().getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(fix(3)!);
    await fireEvent.click(fixAll());
    expect(props.onFix).toHaveBeenCalledOnce();
    expect(props.onFixAll).not.toHaveBeenCalled();

    await rerender({ issues: lintText(TEXT, CONFIG) });
    expect(fix(3)!.getAttribute('aria-disabled')).toBe('false');
    await fireEvent.click(fixAll());
    expect(props.onFixAll).toHaveBeenCalledOnce();
    await fireEvent.click(fix(3)!);
    expect(props.onFix).toHaveBeenCalledOnce();
  });

  it('marks Fix and Fix all as unavailable while the editors are locked for an update', async () => {
    const { props, fix, getByRole } = list(lintText(TEXT, CONFIG), { locked: true });

    expect(fix(0)!.getAttribute('aria-disabled')).toBe('true');
    expect(getByRole('button', { name: 'Fix all' }).getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(fix(0)!);
    await fireEvent.click(getByRole('button', { name: 'Fix all' }));
    expect(props.onFix).not.toHaveBeenCalled();
    expect(props.onFixAll).not.toHaveBeenCalled();
  });

  it('names each Fix by its rule and line', () => {
    const { fix } = list(lintText(TEXT, CONFIG));
    expect(fix(0)!.getAttribute('aria-label')).toBe('Fix MD009 on line 3');
    expect(fix(3)!.getAttribute('aria-label')).toBe('Fix MD004 on line 9');
  });

  it('does not take focus back once the keyboard has left, as when typing in the editor', async () => {
    const field = document.body.appendChild(document.createElement('input'));
    const { rerender } = list(lintText(TEXT, CONFIG));
    field.focus();

    await rerender({ issues: lintText(TEXT, CONFIG) });

    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it('keeps focus on a row entered by Tab when its Fix goes', async () => {
    const issues = lintText(TEXT, CONFIG);
    const { fix, go, rerender } = list(issues);
    fix(3)!.focus();

    await rerender({ issues: issues.map((issue) => ({ ...issue, fixable: issue.fixable && issue.rule !== 'MD004' })) });

    expect(fix(3)).toBeNull();
    expect(document.activeElement).toBe(go(3));
  });

  it('shows exactly 500 rows with no "more" line', () => {
    const issues = lintText(`# T\n\n${'a \n'.repeat(500)}`, CONFIG);
    expect(issues).toHaveLength(500);
    const { rows, container } = list(issues);

    expect(rows()).toHaveLength(500);
    expect(container.querySelector('.more')).toBeNull();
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

describe('LintList: long messages (M4.5)', () => {
  const css = readSource('src/lib/ui/LintList.svelte');

  it('wraps a message instead of cutting it short, so it needs no tooltip', () => {
    const { rows } = list(lintText(TEXT, CONFIG));

    const message = cssRule(css, '.message');
    expect(message).toMatch(/min-width: 0;/);
    expect(message).toMatch(/overflow-wrap: anywhere;/);
    expect(message).not.toMatch(/white-space: nowrap|text-overflow: ellipsis/);
    expect(rows()[0]!.querySelector('.message')!.hasAttribute('title')).toBe(false);
  });
});
