import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import StatusBar from './StatusBar.svelte';

type Props = {
  line: number;
  col: number;
  words: number;
  saveState: 'saved' | 'unsaved' | 'untitled';
  lintCount: number | null;
  lintFixable: boolean;
  onFixAll?: () => void;
  onLintList?: () => void;
  lintListOpen?: boolean;
  lintConfigStatus?: { text: string; details: string | null } | null;
  notice: string | null;
  update: 'none' | 'ready';
  onUpdate?: () => void;
  reading?: boolean;
};

function bar(overrides: Partial<Props> = {}) {
  const props: Props = {
    line: 15,
    col: 32,
    words: 64,
    saveState: 'saved',
    lintCount: null,
    lintFixable: false,
    notice: null,
    update: 'none',
    ...overrides,
  };
  const view = render(StatusBar, props);
  return { ...view, text: () => view.container.textContent?.replace(/\s+/g, ' ').trim() };
}

describe('StatusBar', () => {
  it('shows a broken lint config in the lint area, with the error on hover (Ruling 287)', () => {
    const { getByText } = bar({
      lintCount: 2,
      lintConfigStatus: { text: 'Lint config error: .markdownlint.json', details: 'Comma expected on line 3.' },
      notice: 'a.md reloaded from disk',
    });

    const status = getByText('Lint config error: .markdownlint.json');
    expect(status.title).toBe('Comma expected on line 3.');
    expect(status.closest('.group')!.classList.contains('right')).toBe(false);
    expect(getByText('a.md reloaded from disk')).toBeTruthy();
  });

  it('shows no lint config status when there is none', () => {
    const { container } = bar({ lintCount: 0 });

    expect(container.querySelector('.lint-config')).toBeNull();
  });

  it('shows cursor, word count and save state', () => {
    const { getByText, text } = bar();

    expect(getByText('Ln 15, Col 32')).toBeTruthy();
    expect(getByText('64 words')).toBeTruthy();
    expect(getByText('Saved')).toBeTruthy();
    expect(text()).toContain('Ln 15, Col 32 · 64 words · Saved');
    expect(text()).toContain('Markdown · UTF-8');
  });

  it('shows "Unsaved" for a dirty doc and a plain label for an untitled one', () => {
    expect(bar({ saveState: 'unsaved' }).getByText('Unsaved')).toBeTruthy();
    expect(bar({ saveState: 'untitled' }).getByText('Not saved yet')).toBeTruthy();
  });

  it('shows the lint count, and no lint text when the count is null', () => {
    expect(bar({ lintCount: 2 }).getByText('2 lint warnings')).toBeTruthy();
    expect(bar({ lintCount: 1 }).getByText('1 lint warning')).toBeTruthy();

    const { text } = bar({ lintCount: null });
    expect(text()).not.toMatch(/lint/i);
  });

  it('makes the lint count a button that opens the lint list, only when lint results exist (Ruling 23)', async () => {
    const onLintList = vi.fn();
    const { getByRole, rerender } = bar({ lintCount: 2, onLintList });
    const button = getByRole('button', { name: '2 lint warnings' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.hasAttribute('aria-controls')).toBe(false);

    await fireEvent.click(button);
    expect(onLintList).toHaveBeenCalledOnce();

    await rerender({ lintListOpen: true });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe('lint-list');

    await rerender({ lintCount: 0 });
    expect(getByRole('button', { name: '0 lint warnings' })).toBeTruthy();

    const off = bar({ lintCount: null, onLintList });
    expect(off.container.querySelector('button')).toBeNull();
  });

  it('offers Fix all only when lint is fixable and a handler is given', async () => {
    const onFixAll = vi.fn();
    expect(bar({ lintCount: 2, lintFixable: false, onFixAll }).queryByRole('button', { name: 'Fix all' })).toBeNull();

    const { getByRole } = bar({ lintCount: 2, lintFixable: true, onFixAll });
    await fireEvent.click(getByRole('button', { name: 'Fix all' }));
    expect(onFixAll).toHaveBeenCalledOnce();
  });

  it('shows "Update ready: restart" only when an update is ready', async () => {
    expect(bar({ update: 'none' }).queryByText('Update ready: restart')).toBeNull();

    const onUpdate = vi.fn();
    const { getByRole } = bar({ update: 'ready', onUpdate });
    await fireEvent.click(getByRole('button', { name: 'Update ready: restart' }));
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it('shows a notice in place of the file type', () => {
    const { getByText, text } = bar({ notice: 'a.md reloaded from disk' });
    expect(getByText('a.md reloaded from disk')).toBeTruthy();
    expect(text()).not.toContain('UTF-8');
  });

  it('shows words and reading time, without cursor or save state, in Read mode', () => {
    const { text, queryByText } = bar({ reading: true, words: 412 });

    expect(text()).toContain('412 words · 3 min read');
    expect(queryByText('Ln 15, Col 32')).toBeNull();
    expect(queryByText('Saved')).toBeNull();
  });
});

// The tsconfig has no Node types, as in theme.test.ts.
const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
};

describe('StatusBar: nothing overlaps and the update link is never clipped (spec item 4c)', () => {
  // jsdom lays nothing out, so the rules are checked. Measured in Chrome from 480 px up, with
  // long facts, lint warnings, Fix all, a long lint config line and a long notice: no two
  // items overlap, every button takes its own clicks, and the link stays whole.
  const css = readFileSync('src/lib/ui/StatusBar.svelte', 'utf8');
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
    return css.match(new RegExp(`(?:^|[\\s,])${escaped} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';
  };

  it('never shrinks the link', () => {
    expect(rule('.update')).toMatch(/flex: none/);
  });

  it("keeps the notice out of the right group's minimum, which is then the link", () => {
    expect(rule('.notice-text')).toMatch(/[^-]width: 0;/);
    expect(rule('.right')).toMatch(/min-width: auto/);
  });

  it('gives the notice the space left over, cut short with an ellipsis', () => {
    expect(rule('.right')).toMatch(/flex: 1 1 auto/);
    expect(rule('.notice-text')).toMatch(/flex: 1 1 auto/);
    expect(rule('.notice-text')).toMatch(/min-width: 0[^}]*overflow: hidden[^}]*text-overflow: ellipsis/);
  });

  it('lets the left group shrink, so it never reaches under the right group', () => {
    expect(rule('.group')).toMatch(/min-width: 0/);
    expect(rule('.left')).toMatch(/flex: 0 1 auto/);
  });

  it('cuts the facts short with an ellipsis, as a block that can shrink', () => {
    const facts = rule('.facts');
    expect(facts).toMatch(/display: block/);
    expect(facts).toMatch(/min-width: 0/);
    expect(facts).toMatch(/overflow: hidden/);
    expect(facts).toMatch(/text-overflow: ellipsis/);
  });

  it('never shrinks the lint buttons, so each stays whole and clickable', () => {
    expect(css).toMatch(/\.left > button,\s*\.left > \.lint \{[^}]*flex: none/);
  });

  it('gives up the lint config line first', () => {
    expect(rule('.lint-config')).toMatch(/flex: 0 1000 auto/);
    expect(rule('.lint-config')).toMatch(/min-width: 0[^}]*overflow: hidden[^}]*text-overflow: ellipsis/);
  });

  it('marks the groups the rules name', () => {
    const { container } = bar({ lintCount: 2, lintFixable: true, onFixAll: () => {}, onLintList: () => {} });
    const left = container.querySelector('.group.left');
    expect(left?.querySelector('.facts')).toBeTruthy();
    expect([...left!.children].filter((c) => c.tagName === 'BUTTON')).toHaveLength(2);
    expect(container.querySelector('.group.right')).toBeTruthy();
  });

  it('puts the notice and the file type in the cut-short span', () => {
    expect(bar({ notice: 'a.md reloaded from disk' }).getByRole('status').classList).toContain('notice-text');
    expect(bar({}).getByText('Markdown · UTF-8').classList).toContain('notice-text');
  });
});
