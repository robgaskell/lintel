import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';
import { mathPlugin } from './math';
import { MATH_CASES } from './mathCases';

function dom(html: string): DocumentFragment {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content;
}

function placeholders(src: string): Element[] {
  return [...dom(renderMarkdown(src).html).querySelectorAll('.math-inline, .math-display')];
}

describe('maths: the shared case table', () => {
  it.each(MATH_CASES)('finds the formulas in $input', ({ input, formulas, text }) => {
    const doc = dom(renderMarkdown(input).html);
    const found = [...doc.querySelectorAll('.math-inline, .math-display')].map((el) => {
      const formula = { source: el.textContent, display: el.classList.contains('math-display') };
      el.replaceWith('[[M]]');
      return formula;
    });
    expect(found).toEqual(formulas);
    expect(doc.textContent?.replace(/[ \t\n]+/g, ' ').trim()).toBe(text);
  });
});

describe('maths: placeholders', () => {
  it('works as a plugin on any markdown-it instance', () => {
    const html = new MarkdownIt().use(mathPlugin).render('$x$\n\n$$\ny\n$$\n');
    expect(html).toBe('<p><span class="math-inline">x</span></p>\n<div class="math-display">y</div>\n');
  });

  it('marks $$…$$ inside a line as display style', () => {
    const [double, single] = placeholders('$$a$$ and $b$');
    expect(double?.className).toBe('math-inline math-display-style');
    expect(single?.className).toBe('math-inline');
  });

  it('escapes the source, so it never becomes markup', () => {
    const html = renderMarkdown('$a<b>c$\n\n$$\n<img src=x>\n$$\n').html;
    expect(html).toContain('<span class="math-inline">a&lt;b&gt;c</span>');
    expect(html).toContain('<div class="math-display" data-source-line="3">&lt;img src=x&gt;</div>');
  });

  it('keeps the placeholder classes through the sanitiser but still removes a document style', () => {
    const html = renderMarkdown('<span class="math-inline math-display-style" style="color:red">x</span>\n').html;
    expect(html).toContain('<span class="math-inline math-display-style">x</span>');
    expect(html).not.toContain('style=');
  });

  it('gives top-level display formulas their source line, after front matter too', () => {
    const src = '---\na: 1\n---\nText\n\n$$\nx\n$$\n\n```math\ny\n```\n';
    const lines = [...dom(renderMarkdown(src).html).querySelectorAll('.math-display')].map((el) =>
      el.getAttribute('data-source-line'),
    );
    expect(lines).toEqual(['6', '10']);
  });

  it('keeps a formula\'s source, $ signs included, in an image\'s alt text', () => {
    const img = dom(renderMarkdown('![Area $\\pi r^2$ and $$x$$](i.png)').html).querySelector('img');
    expect(img?.getAttribute('alt')).toBe('Area $\\pi r^2$ and $$x$$');
  });

  it('never opens a block on a $$ line indented 4 spaces, even with indented code turned off', () => {
    const html = new MarkdownIt().disable('code').use(mathPlugin).render('    $$\nx\n    $$\n');
    expect(html).not.toContain('math-display');
  });

  it('gives nested display formulas no source line, like other nested blocks', () => {
    const [inList, inQuote] = placeholders('- $$\n  x\n  $$\n\n> ```math\n> y\n> ```\n');
    expect(inList?.hasAttribute('data-source-line')).toBe(false);
    expect(inQuote?.hasAttribute('data-source-line')).toBe(false);
    expect(inQuote?.textContent).toBe('y');
  });
});
