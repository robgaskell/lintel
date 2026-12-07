import { describe, expect, it } from 'vitest';
import { findMatches, type Match } from './findText';
import { renderMarkdown } from './markdown';
import { renderMathIn } from './mathDraw';

function root(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

function drawn(src: string): HTMLElement {
  const el = root(renderMarkdown(src).html);
  renderMathIn(el);
  return el;
}

const text = (match: Match) => match.map((p) => p.node.data.slice(p.from, p.to)).join('');

describe('findMatches', () => {
  it('finds "bold text" across the bold in `**bold** text`, as one match over two text nodes', () => {
    const el = root(renderMarkdown('Some **bold** text.\n').html);

    const matches = findMatches(el, 'bold text');

    expect(matches).toHaveLength(1);
    expect(matches[0].map((p) => [p.node.data, p.from, p.to])).toEqual([
      ['bold', 0, 4],
      [' text.', 0, 5],
    ]);
  });

  it('ignores case', () => {
    const el = root('<p>Bold BOLD bold bOLD</p>');

    expect(findMatches(el, 'bold').map(text)).toEqual(['Bold', 'BOLD', 'bold', 'bOLD']);
    expect(findMatches(el, 'BOLD')).toHaveLength(4);
  });

  it('never matches across two blocks', () => {
    expect(findMatches(root('<p>one</p><p>two</p>'), 'one two')).toEqual([]);
    expect(findMatches(root('<p>one</p><p>two</p>'), 'onetwo')).toEqual([]);
    expect(findMatches(root('<h1>one</h1>two'), 'onetwo')).toEqual([]);
    expect(findMatches(root('<table><tr><td>one</td><td>two</td></tr></table>'), 'onetwo')).toEqual([]);
  });

  it('keeps an item before a nested list apart from the text after it', () => {
    const el = root('<ul><li>one<ul><li>two</li></ul>three</li></ul>');

    expect(findMatches(el, 'onethree')).toEqual([]);
    expect(findMatches(el, 'onetwo')).toEqual([]);
    expect(findMatches(el, 'three').map(text)).toEqual(['three']);
  });

  it('does not match across a line break', () => {
    expect(findMatches(root('<p>one<br>two</p>'), 'onetwo')).toEqual([]);
  });

  it('matches a space in the query to a soft line break or a run of spaces in the text', () => {
    const el = root(renderMarkdown('one\ntwo   three\n').html);

    expect(findMatches(el, 'one two').map(text)).toEqual(['one\ntwo']);
    expect(findMatches(el, 'two three').map(text)).toEqual(['two   three']);
  });

  it('reads the query as plain text, not a pattern', () => {
    const el = root('<p>a.b axb (x) a*</p>');

    expect(findMatches(el, 'a.b').map(text)).toEqual(['a.b']);
    expect(findMatches(el, '(x)').map(text)).toEqual(['(x)']);
    expect(findMatches(el, 'a*').map(text)).toEqual(['a*']);
  });

  it('returns matches in document order without overlaps', () => {
    const el = root('<p>aaaa</p><p>xa<em>a</em></p>');

    expect(findMatches(el, 'aa').map((m) => m.map((p) => [p.node.data, p.from, p.to]))).toEqual([
      [['aaaa', 0, 2]],
      [['aaaa', 2, 4]],
      [
        ['xa', 1, 2],
        ['a', 0, 1],
      ],
    ]);
  });

  it('finds nothing for an empty query or one of spaces only', () => {
    const el = root('<ul>\n<li>a</li>\n</ul>\n<table>\n<tr><td>x</td></tr>\n</table>\n<p>x y</p>');

    expect(findMatches(el, '')).toEqual([]);
    expect(findMatches(el, ' ')).toEqual([]);
    expect(findMatches(el, ' \t ')).toEqual([]);
  });

  it('skips diagrams and their source, where a mark would not show', () => {
    const el = root(
      '<pre class="mermaid-src">graph TD; word</pre>' +
        '<div class="mermaid-diagram"><svg><text>word</text></svg></div>' +
        '<p>word</p>',
    );

    expect(findMatches(el, 'word').map((m) => m[0].node.parentElement?.localName)).toEqual(['p']);
  });

  it('skips visually hidden text, which a mark could not show (Ruling 131)', () => {
    const el = root(
      '<p><span class="image-alt" role="img">word<span class="sr-only">word hidden</span></span></p>' +
        '<div class="mermaid-diagram"><span class="sr-only">word</span></div>' +
        '<p>word</p>',
    );

    expect(findMatches(el, 'word').map((m) => m[0].node.data)).toEqual(['word', 'word']);
    expect(findMatches(el, 'hidden')).toEqual([]);
  });

  it('skips the body of a closed <details> but finds its summary, and searches an open one', () => {
    const body = '<summary>word summary</summary>word loose<p>word inside</p>';
    const closed = root(`<details>${body}</details><p>word after</p>`);
    const open = root(`<details open>${body}</details><p>word after</p>`);

    expect(findMatches(closed, 'word').map(text)).toEqual(['word', 'word']);
    expect(findMatches(closed, 'word').map((m) => m[0].node.data)).toEqual(['word summary', 'word after']);
    expect(findMatches(open, 'word').map((m) => m[0].node.data)).toEqual([
      'word summary',
      'word loose',
      'word inside',
      'word after',
    ]);
  });

  describe('formulas', () => {
    const inFormula = (match: Match) => match.some((p) => p.node.parentElement?.closest('.katex'));

    it('finds the text around a drawn formula but nothing inside it', () => {
      const el = drawn('area $A$ is here\n');

      expect(findMatches(el, 'area').map(text)).toEqual(['area']);
      expect(findMatches(el, 'A').length).toBeGreaterThan(0);
      expect(findMatches(el, 'A').filter(inFormula)).toEqual([]);
    });

    it('never matches across a drawn formula, inline or display style', () => {
      for (const src of ['area $A$ is here\n', 'area $$A$$ is here\n']) {
        const el = drawn(src);
        expect(el.querySelector('.katex')).not.toBeNull();

        expect(findMatches(el, 'area aaa is')).toEqual([]);
        expect(findMatches(el, 'area is')).toEqual([]);
        expect(findMatches(el, 'is here').map(text)).toEqual(['is here']);
      }
    });

    it('skips a display formula', () => {
      const el = drawn('area\n\n$$\nA\n$$\n\nis here\n');
      expect(el.querySelector('.math-display .katex')).not.toBeNull();

      expect(findMatches(el, 'A').filter(inFormula)).toEqual([]);
      expect(findMatches(el, 'area').map(text)).toEqual(['area']);
      expect(findMatches(el, 'is here').map(text)).toEqual(['is here']);
    });

    it('skips formulas in a table cell, a list item and a heading, and never matches across them', () => {
      for (const src of [
        '| one $A$ two | x |\n| - | - |\n| y | z |\n',
        '- one $A$ two\n- other\n',
        '# one $A$ two\n',
      ]) {
        const el = drawn(src);
        expect(el.querySelector('.katex')).not.toBeNull();

        expect(findMatches(el, 'one').map(text)).toEqual(['one']);
        expect(findMatches(el, 'two').map(text)).toEqual(['two']);
        expect(findMatches(el, 'A').filter(inFormula)).toEqual([]);
        expect(findMatches(el, 'one aaa two')).toEqual([]);
        expect(findMatches(el, 'one two')).toEqual([]);
      }
    });

    it('finds text inside a display error box, but never across its edge', () => {
      const el = drawn('area\n\n$$\n\\frac{1}{\n$$\n\nis here\n');
      const box = el.querySelector('.math-error');
      expect(box?.querySelector('pre')?.textContent).toContain('frac');

      expect(findMatches(el, 'frac').map((m) => m[0].node.parentElement?.localName)).toEqual(['strong', 'pre']);
      expect(findMatches(el, 'frac').every((m) => box?.contains(m[0].node))).toBe(true);
      expect(findMatches(el, 'area \\frac')).toEqual([]);
      expect(findMatches(el, '{ is')).toEqual([]);
      expect(findMatches(el, 'area').map(text)).toEqual(['area']);
      expect(findMatches(el, 'is here').map(text)).toEqual(['is here']);
    });

    it('finds text inside an inline error box, but never across its edge', () => {
      const el = drawn('area $\\frac{1}{$ is here\n');
      const box = el.querySelector('.math-inline-error');
      expect(box?.textContent).toContain('frac');

      expect(findMatches(el, 'frac').map((m) => m[0].node.parentElement)).toEqual([box]);
      expect(findMatches(el, 'area $')).toEqual([]);
      expect(findMatches(el, '{$ is')).toEqual([]);
      expect(findMatches(el, 'is here').map(text)).toEqual(['is here']);
    });
  });
});
