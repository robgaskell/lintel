import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFindPaint } from './findPaint';
import { findMatches } from './findText';
import { renderMarkdown } from './markdown';
import { renderMathIn } from './mathDraw';
import { stubHighlightApi } from '../../test/highlight';

function root(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

function drawn(src: string): HTMLElement {
  const el = root(renderMarkdown(src).html);
  renderMathIn(el);
  return el;
}

afterEach(() => document.body.replaceChildren());

describe('find highlights without the Highlight API', () => {
  it('wraps each match in a mark and marks the current one', () => {
    const el = root('<p>one <strong>two</strong> three two</p>');
    const paint = createFindPaint(document.body);

    paint.show(findMatches(el, 'two'));
    paint.select(1);

    expect(el.innerHTML).toBe(
      '<p>one <strong><mark class="lintel-find">two</mark></strong> three <mark class="lintel-find current">two</mark></p>',
    );
  });

  it('wraps a match over two text nodes in two marks, both current', () => {
    const el = root('<p>a <em>bold</em> text</p>');
    const paint = createFindPaint(document.body);

    paint.show(findMatches(el, 'bold text'));
    paint.select(0);

    expect([...el.querySelectorAll('mark.current')].map((m) => m.textContent)).toEqual(['bold', ' text']);
    expect(paint.currentRange()?.toString()).toBe('bold text');
  });

  it('puts back the same text nodes on clear, so the DOM is exactly as before', () => {
    const el = root('<p>one <strong>two</strong> two three</p><p>two</p>');
    const before = el.innerHTML;
    const nodes = textNodes(el);
    const paint = createFindPaint(document.body);

    paint.show(findMatches(el, 'two'));
    paint.select(2);
    paint.clear();
    paint.show(findMatches(el, 'o'));
    expect([...el.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['o', 'o', 'o', 'o']);
    paint.clear();

    expect(el.innerHTML).toBe(before);
    expect(textNodes(el)).toEqual(nodes);
    expect(textNodes(el).every((n, i) => n === nodes[i])).toBe(true);
  });

  it('moves the current mark on select and clears it with -1', () => {
    const el = root('<p>ab ab</p>');
    const paint = createFindPaint(document.body);
    paint.show(findMatches(el, 'ab'));

    paint.select(0);
    paint.select(1);
    expect([...el.querySelectorAll('mark')].map((m) => m.classList.contains('current'))).toEqual([false, true]);
    paint.select(-1);
    expect(el.querySelectorAll('mark.current')).toHaveLength(0);
    expect(paint.currentRange()).toBeNull();
  });

  it('paints matches found again after a clear, over the marks of the last search', () => {
    const el = root('<p>Some text, tea.</p>');
    const paint = createFindPaint(document.body);

    for (const [query, expected] of [
      ['t', ['t', 't', 't']],
      ['te', ['te', 'te']],
      ['tex', ['tex']],
    ] as const) {
      paint.clear();
      paint.show(findMatches(el, query));
      paint.select(0);
      expect([...el.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(expected);
      expect(paint.currentRange()?.toString()).toBe(query);
    }
  });

  it('puts no mark inside a drawn formula and leaves it as drawn', () => {
    const el = drawn('area $A$ is here\n');
    const formula = el.querySelector('.katex')!;
    const before = formula.innerHTML;
    const paint = createFindPaint(document.body);

    paint.show(findMatches(el, 'a'));
    paint.select(0);

    expect([...el.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['a', 'a']);
    expect(formula.innerHTML).toBe(before);
    paint.show(findMatches(el, 'area aaa is'));
    expect(el.querySelectorAll('mark')).toHaveLength(0);
  });
});

describe('find highlights with the Highlight API', () => {
  let api: ReturnType<typeof stubHighlightApi>;
  beforeEach(() => (api = stubHighlightApi()));
  afterEach(() => api.restore());

  it('puts every piece of a match over inline formatting in the current highlight', () => {
    const el = root('<p>a <em>bold</em> text, bold text</p>');
    const paint = createFindPaint(document.body);

    paint.show(findMatches(el, 'bold text'));
    paint.select(0);

    expect(api.texts('lintel-find-current')).toEqual(['bold', ' text']);
    expect(api.texts('lintel-find')).toEqual(['bold text']);
    expect(paint.currentRange()?.toString()).toBe('bold text');
  });

  it('registers the matches and the current one as two highlights and leaves the DOM alone', () => {
    const el = root('<p>one two <em>two</em></p>');
    const before = el.innerHTML;
    const paint = createFindPaint(document.body);

    paint.show(findMatches(el, 'two'));
    paint.select(1);

    expect(el.innerHTML).toBe(before);
    expect(api.texts('lintel-find')).toEqual(['two']);
    expect(api.texts('lintel-find-current')).toEqual(['two']);
    expect(paint.currentRange()?.startContainer.parentElement?.localName).toBe('em');

    paint.select(0);
    expect(api.ranges('lintel-find-current')[0].startContainer.parentElement?.localName).toBe('p');

    paint.clear();
    expect(api.texts('lintel-find')).toEqual([]);
    expect(api.texts('lintel-find-current')).toEqual([]);
  });

  it("keeps another bar's highlights when one bar changes or clears", () => {
    const first = root('<p>apple</p>');
    const second = root('<p>pear</p>');
    const a = createFindPaint(document.body);
    const b = createFindPaint(document.body);

    a.show(findMatches(first, 'apple'));
    b.show(findMatches(second, 'pear'));
    b.select(0);
    expect(api.texts('lintel-find')).toEqual(['apple']);
    expect(api.texts('lintel-find-current')).toEqual(['pear']);

    b.clear();
    expect(api.texts('lintel-find')).toEqual(['apple']);
    expect(api.texts('lintel-find-current')).toEqual([]);
  });

  it('highlights no range inside a drawn formula', () => {
    const el = drawn('area $A$ is here\n');
    const paint = createFindPaint(document.body);

    paint.show(findMatches(el, 'a'));
    paint.select(0);

    expect(api.texts('lintel-find-current')).toEqual(['a']);
    expect(api.texts('lintel-find')).toEqual(['a']);
    expect(api.rangesIn(el.querySelector('.katex')!)).toEqual([]);
    paint.show(findMatches(el, 'area aaa is'));
    expect(api.texts('lintel-find')).toEqual([]);
  });
});

function textNodes(el: Node): Text[] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  while (walker.nextNode()) out.push(walker.currentNode as Text);
  return out;
}
