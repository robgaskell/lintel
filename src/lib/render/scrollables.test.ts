import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { within } from '@testing-library/svelte';
import { fakeScrollWidths } from '../../test/layout';
import { cssRule, readSource } from '../../test/source';
import { renderMarkdown } from './markdown';
import { markScrollables, unmarkScrollables } from './scrollables';

const TABLE = '| Item | Price |\n|---|---:|\n| Tea | 2 |\n';
const CODE = '```js\nconst total = 10;\n```\n';

function preview(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

describe('markScrollables (spec item 9)', () => {
  let wide = new Set<Element>();
  let restore: () => void;
  beforeEach(() => {
    wide = new Set();
    restore = fakeScrollWidths((el) => wide.has(el));
  });
  afterEach(() => {
    restore();
    document.body.replaceChildren();
  });

  it('makes a wide table a focusable region named "Table", around the table itself', () => {
    const root = preview(renderMarkdown(TABLE).html);
    const wrapper = root.querySelector<HTMLElement>('.table-scroll')!;
    wide.add(wrapper);

    markScrollables(root);

    const region = within(root).getByRole('region', { name: 'Table' });
    expect(region).toBe(wrapper);
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(within(region).getByRole('table')).toBe(wrapper.firstElementChild);
  });

  it('leaves a narrow table as it is', () => {
    const root = preview(renderMarkdown(TABLE).html);

    markScrollables(root);

    const wrapper = root.querySelector('.table-scroll')!;
    expect(wrapper.getAttributeNames()).toEqual(['class', 'data-source-line']);
  });

  it('makes a wide code block a focusable region named "Code"', () => {
    const root = preview(renderMarkdown(CODE + '\n    indented\n').html);
    const [fenced, indented] = root.querySelectorAll('pre');
    wide.add(fenced!).add(indented!);

    markScrollables(root);

    const regions = within(root).getAllByRole('region', { name: 'Code' });
    expect(regions).toEqual([fenced, indented]);
    for (const pre of regions) expect(pre.getAttribute('tabindex')).toBe('0');
  });

  it("never marks a diagram's source or an error box's detail as code (Ruling 143)", () => {
    const root = preview(
      '<pre class="mermaid-src">graph TD; A-->B</pre>' +
        '<div class="mermaid-error"><strong>Parse error</strong><pre>detail</pre></div>' +
        '<div class="math-error"><strong>Bad formula</strong><pre>detail</pre></div>',
    );
    for (const pre of root.querySelectorAll('pre')) wide.add(pre);

    markScrollables(root);

    expect(root.querySelectorAll('[tabindex], [role]')).toHaveLength(0);
  });

  it('gives a wide diagram only a tab stop, so it stays an image named by its title', () => {
    const root = preview('<div class="mermaid-diagram" role="img" aria-label="Sales"><svg aria-hidden="true"></svg></div>');
    const diagram = root.firstElementChild!;
    wide.add(diagram);

    markScrollables(root);

    expect(within(root).getByRole('img', { name: 'Sales' })).toBe(diagram);
    expect(diagram.getAttribute('tabindex')).toBe('0');
    expect(within(root).queryByRole('region')).toBeNull();
  });

  it('gives a wide display formula only a tab stop, as KaTeX names it (Ruling 189)', () => {
    const root = preview('<div class="math-display"><span class="katex"><math><mi>x</mi></math></span></div>');
    const formula = root.firstElementChild!;
    wide.add(formula);

    markScrollables(root);

    expect(formula.getAttribute('tabindex')).toBe('0');
    expect(formula.hasAttribute('role')).toBe(false);
    expect(formula.hasAttribute('aria-label')).toBe(false);
  });

  it('takes its marks away again when the content no longer overflows', () => {
    const root = preview(
      renderMarkdown(TABLE + '\n' + CODE).html +
        '<div class="mermaid-diagram" role="img" aria-label="Sales"><svg aria-hidden="true"></svg></div>',
    );
    const blocks = [...root.querySelectorAll('.table-scroll, pre, .mermaid-diagram')];
    const before = blocks.map((el) => el.getAttributeNames());
    for (const el of blocks) wide.add(el);
    markScrollables(root);
    expect(root.querySelectorAll('[tabindex="0"]')).toHaveLength(3);

    wide.clear();
    markScrollables(root);

    expect(blocks.map((el) => el.getAttributeNames())).toEqual(before);
    expect(within(root).getByRole('img', { name: 'Sales' })).toBe(blocks[2]);
  });

  it('marks a block once however often it runs, and then takes every mark away (Ruling 158)', () => {
    const root = preview(renderMarkdown(TABLE).html);
    const wrapper = root.querySelector('.table-scroll')!;
    const before = wrapper.getAttributeNames();
    wide.add(wrapper);
    markScrollables(root);
    markScrollables(root);
    expect(wrapper.getAttribute('tabindex')).toBe('0');

    wide.clear();
    markScrollables(root);

    expect(wrapper.getAttributeNames()).toEqual(before);
  });

  it('keeps the marks on a block that has focus, so focus is not lost, until it leaves (Ruling 156)', () => {
    const root = preview(renderMarkdown(TABLE).html);
    const wrapper = root.querySelector<HTMLElement>('.table-scroll')!;
    wide.add(wrapper);
    markScrollables(root);
    wrapper.focus();
    expect(document.activeElement).toBe(wrapper);

    wide.clear();
    markScrollables(root);
    expect([document.activeElement, wrapper.getAttribute('tabindex')]).toEqual([wrapper, '0']);

    wrapper.blur();
    markScrollables(root);
    expect(wrapper.hasAttribute('tabindex')).toBe(false);
    expect(within(root).queryByRole('region')).toBeNull();
  });

  it("keeps what the document wrote itself when it takes its marks away", () => {
    const root = preview('<pre aria-label="Shell" tabindex="-1"><code>ls</code></pre>');
    const pre = root.querySelector('pre')!;
    wide.add(pre);
    markScrollables(root);
    expect(within(root).getByRole('region', { name: 'Shell' })).toBe(pre);
    expect(pre.getAttribute('tabindex')).toBe('-1');

    wide.clear();
    markScrollables(root);

    expect([pre.getAttribute('aria-label'), pre.getAttribute('tabindex'), pre.hasAttribute('role')]).toEqual([
      'Shell',
      '-1',
      false,
    ]);
  });

  it('marks a .table-scroll only when it holds a table, so a forged one gains nothing (Ruling 140)', () => {
    const root = preview(renderMarkdown('<div class="table-scroll">Not a table</div>\n').html);
    const forged = root.querySelector('.table-scroll')!;
    wide.add(forged);

    markScrollables(root);

    expect(forged.getAttributeNames()).toEqual(['class']);
  });

  it('takes every mark out of a copy, which is not on screen (Ruling 144)', () => {
    const root = preview(
      renderMarkdown(TABLE + '\n' + CODE).html +
        '<div class="mermaid-diagram" role="img" aria-label="Sales"><svg aria-hidden="true"></svg></div>',
    );
    for (const el of root.querySelectorAll('.table-scroll, pre, .mermaid-diagram')) wide.add(el);
    markScrollables(root);
    const copy = root.cloneNode(true) as HTMLElement;

    unmarkScrollables(copy);

    expect(copy.querySelectorAll('[tabindex]')).toHaveLength(0);
    expect(within(copy).queryAllByRole('region')).toHaveLength(0);
    expect(copy.querySelector('.mermaid-diagram')!.getAttribute('role')).toBe('img');
    expect(copy.innerHTML).not.toMatch(/data-scroll/);
    expect(root.querySelectorAll('[tabindex="0"]')).toHaveLength(3);
  });
});

describe('article.css for wide content (spec item 9)', () => {
  const css = readSource('src/lib/render/article.css');
  const maths = readSource('src/lib/render/math.css');

  it('keeps a table a table, and scrolls its wrapper sideways', () => {
    const table = cssRule(css, '.article .content table');
    expect(table).toMatch(/border-collapse: collapse;/);
    expect(table).not.toMatch(/display:/);
    expect(table).not.toMatch(/overflow/);
    expect(cssRule(css, '.article .content .table-scroll')).toMatch(/overflow-x: auto;/);
  });

  it('gives the wrapper the gap below, not the table inside it', () => {
    const gap = css.match(/\.article \.content :is\(([^)]*)\) \{\s*margin: 0 0 16px;/)?.[1] ?? '';
    expect(gap.split(',').map((s) => s.trim())).toContain('.table-scroll');
    expect(cssRule(css, '.article .content .table-scroll > table')).toMatch(/margin: 0;/);
  });

  it('draws a focus ring inside each scroll box, where its edge cannot clip it (Ruling 147)', () => {
    const ring = cssRule(css, '.article .content :is(.table-scroll, pre, .mermaid-diagram):focus-visible');
    expect(ring).toMatch(/outline: 2px solid var\(--accent\);/);
    expect(ring).toMatch(/outline-offset: -2px;/);
    // Ruling 189: a wide formula gets the same ring.
    expect(cssRule(maths, '.article .content .math-display:focus-visible')).toBe(ring);
  });

  it('keeps hidden text inside each scroll box, so it cannot widen the preview (Ruling 188)', () => {
    expect(cssRule(css, '.article .sr-only')).toMatch(/position: absolute;/);
    expect(cssRule(css, '.article .content :is(.table-scroll, pre, .mermaid-diagram)')).toMatch(/position: relative;/);
    expect(cssRule(maths, '.article .content .math-display')).toMatch(/position: relative;/);
  });

  it("centres a diagram with auto margins, so a wide one's left edge stays in reach (Ruling 146)", () => {
    const box = cssRule(css, '.article .content .mermaid-diagram');
    expect(box).toMatch(/overflow-x: auto;/);
    expect(box).not.toMatch(/justify-content/);
    expect(cssRule(css, '.article .content .mermaid-diagram > svg')).toMatch(/margin: 0 auto;/);
  });

  it('never shrinks a diagram to fit, so a wide one scrolls (Ruling 154)', () => {
    expect(cssRule(css, '.article .content .mermaid-diagram > svg')).toMatch(/flex: none;/);
  });

  it('fits a diagram to the page in exported HTML, as before (Ruling 154)', () => {
    const page = readSource('src/lib/export/html.css');
    expect(cssRule(page, '.article .content .mermaid-diagram > svg')).toMatch(/max-width: 100%;/);
  });
});
