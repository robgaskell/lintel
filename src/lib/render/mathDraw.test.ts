import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSource } from '../../test/source';
import { renderMarkdown } from './markdown';
import { renderMathIn } from './mathDraw';

function preview(src: string): HTMLElement {
  const box = document.createElement('div');
  box.innerHTML = renderMarkdown(src).html;
  return box;
}

let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => {
  consoleSpies = (['error', 'warn', 'log'] as const).map((name) => vi.spyOn(console, name));
});
afterEach(() => {
  for (const spy of consoleSpies) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
});

describe('renderMathIn: formulas', () => {
  it('draws inline and display placeholders with KaTeX, MathML included', () => {
    const box = preview('Area $\\pi r^2$ here.\n\n$$\nx^2\n$$\n');

    expect(renderMathIn(box)).toBe(2);

    const inline = box.querySelector('.math-inline')!;
    expect(inline.querySelector(':scope > .katex > .katex-mathml')).not.toBeNull();
    expect(inline.querySelector('.katex-display')).toBeNull();
    const display = box.querySelector<HTMLElement>('.math-display')!;
    expect(display.querySelector(':scope > .katex-display > .katex > .katex-mathml')).not.toBeNull();
    expect(display.dataset.sourceLine).toBe('3');
    expect(box.textContent).toContain('Area');
  });

  it('draws `$$…$$` inside a line in display style, in its own span', () => {
    const box = preview('Sum $$\\sum_i x_i$$ here.\n');

    expect(renderMathIn(box)).toBe(1);

    const span = box.querySelector('p > .math-inline.math-display-style')!;
    expect(span.querySelector(':scope > .katex-display > .katex')).not.toBeNull();
  });

  it('draws only placeholders not drawn yet', () => {
    const box = preview('$a$ and $b$\n');
    expect(renderMathIn(box)).toBe(2);
    const drawn = box.innerHTML;

    expect(renderMathIn(box)).toBe(0);
    expect(box.innerHTML).toBe(drawn);
  });
});

describe('renderMathIn: errors', () => {
  it('puts a display formula KaTeX cannot parse in an error box with its message and source', () => {
    const box = preview('Before\n\n$$\n\\frac{1}{\n$$\n\nAfter $y$\n');

    expect(renderMathIn(box)).toBe(2);

    expect(box.querySelector('.math-display')).toBeNull();
    const error = box.querySelector<HTMLElement>('div.math-error')!;
    expect(error.dataset.sourceLine).toBe('3');
    expect(error.querySelector('strong')!.textContent).toMatch(/^KaTeX parse error: /);
    expect(error.querySelector('pre')!.textContent).toBe('\\frac{1}{');
    expect(error.querySelector('.katex')).toBeNull();
    // The rest of the document still draws.
    expect(box.querySelector('.math-inline .katex')).not.toBeNull();
  });

  it('shows an inline formula KaTeX cannot parse as its source, with the message as a tooltip', () => {
    const box = preview('Half $\\frac{1}{$ done, and $$\\frac{2}{$$ too.\n');

    expect(renderMathIn(box)).toBe(2);

    const errors = [...box.querySelectorAll<HTMLElement>('span.math-inline-error')];
    expect(errors.map((e) => e.textContent)).toEqual(['$\\frac{1}{$', '$$\\frac{2}{$$']);
    expect(errors[0].title).toMatch(/^KaTeX parse error: /);
    expect(box.querySelector('.math-inline, .katex')).toBeNull();
  });

  it('stops a macro that never ends expanding (maxExpand)', () => {
    const box = preview('$$\n\\def\\a{\\a\\a}\\a\n$$\n');

    renderMathIn(box);

    expect(box.querySelector('.math-error strong')!.textContent).toMatch(/Too many expansions/);
  });
});

describe('renderMathIn: safety', () => {
  it.each([
    ['\\href{https://example.com}{x}', '\\href'],
    ['\\url{https://example.com}', '\\url'],
    ['\\includegraphics{a.png}', '\\includegraphics'],
    ['\\htmlStyle{color:red; position:fixed}{x}', '\\htmlStyle'],
  ])('draws %s as red command text, not a link, image or styled HTML (Ruling 18)', (formula, command) => {
    const box = preview(`$${formula}$\n`);

    renderMathIn(box);

    const html = box.querySelector('.math-inline .katex-html')!;
    expect(html.querySelector('a, img')).toBeNull();
    expect(html.outerHTML).not.toMatch(/href=|src=/);
    expect(html.outerHTML).not.toMatch(/color:\s*red|position:\s*fixed/);
    const red = [...html.querySelectorAll<HTMLElement>('[style]')].find((el) => el.textContent === command);
    expect(red?.style.color).toBe('rgb(204, 0, 0)');
  });

  it('caps sizes at maxSize', () => {
    const box = preview('$\\rule{1000em}{1000em}$\n');

    renderMathIn(box);

    const html = box.querySelector('.math-inline .katex-html')!.outerHTML;
    expect(html).not.toMatch(/1000em/);
    expect(html).toMatch(/border-right-width:\s*10em/);
  });
});

describe('renderMathIn: speed', () => {
  it('draws 500 inline and 50 display formulas in under 250 ms', () => {
    // A mix of short and larger formulas; N makes each one differ, so none is a repeat.
    const inline = ['x_{N}', 'N^2', '\\alpha_{N}', 'a + b = c_{N}', '\\frac{a}{b_{N}}', '\\sqrt{x_{N}}', 'e^{i\\pi N}', 'f(x_{N})', '\\sum_i a_{N}', '|v_{N}|'];
    const block = (n: number) =>
      inline.map((f) => `then $${f.replaceAll('N', String(n))}$`).join(' ') +
      `\n\n$$\n\\int_0^{${n}} f(x)\\,dx = \\frac{1}{${n}}\n$$\n\n`;
    const box = document.createElement('div');
    box.innerHTML = renderMarkdown(Array.from({ length: 50 }, (_, n) => block(n)).join('')).html;
    // One block first, so the time is the drawing and not KaTeX's and jsdom's first-call set-up.
    const warm = document.createElement('div');
    warm.innerHTML = renderMarkdown(block(99)).html;
    renderMathIn(warm);

    const start = performance.now();
    const drawn = renderMathIn(box);
    const took = performance.now() - start;

    expect(drawn).toBe(550);
    expect(box.querySelectorAll('.katex')).toHaveLength(550);
    // Shared CI runners are often 2-3x slower than a laptop (Ruling 86).
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    expect(took).toBeLessThan(env?.CI ? 750 : 250);
  });
});

describe('math.css', () => {
  const strip = (css: string) => css.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const math = strip(readSource('src/lib/render/math.css'));
  const article = strip(readSource('src/lib/render/article.css'));
  type Rule = { selectors: string[]; body: string };
  const rules = (css: string): Rule[] =>
    [...css.replace(/@import[^;]*;/g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
      selectors: selector
        .trim()
        .replace(/:is\(([^)]*)\)/, (_, list: string) => `{${list}}`)
        .split(/,(?![^{]*\})/)
        .flatMap((s) => {
          const inner = s.match(/^(.*)\{([^}]*)\}(.*)$/);
          if (!inner) return [s.trim()];
          return inner[2].split(',').map((part) => `${inner[1]}${part.trim()}${inner[3]}`.trim());
        }),
      body,
    }));
  // Each property's last value across every rule naming `selector`.
  const declarations = (css: string, selector: string) => {
    const out = new Map<string, string>();
    for (const rule of rules(css).filter((r) => r.selectors.includes(selector))) {
      for (const [, name, value] of rule.body.matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) out.set(name, value.trim());
    }
    return out;
  };

  it("imports KaTeX's own CSS as it is (Ruling 21)", () => {
    expect(math).toMatch(/^@import 'katex\/dist\/katex\.min\.css';$/m);
  });

  it('loads KaTeX fonts by paths inside the app, never from the network (Ruling 24)', () => {
    const imported = [...math.matchAll(/@import '([^']+)'/g)].map(([, path]) => path);
    expect(imported).toEqual(['katex/dist/katex.min.css']);
    const katex = readSource(`node_modules/${imported[0]}`);
    const urls = [...katex.matchAll(/url\(([^)]*)\)/g)].map(([, url]) => url);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toMatch(/^fonts\/KaTeX_[\w-]+\.(woff2|woff|ttf)$/);
    expect(math).not.toMatch(/url\(/);
  });

  it('scrolls a wide display formula inside its own box', () => {
    expect(declarations(math, '.article .content .math-display').get('overflow-x')).toBe('auto');
  });

  it("styles the error box exactly as Mermaid's (Ruling 22)", () => {
    const mermaidBox = declarations(article, '.article .content .mermaid-error');
    expect(mermaidBox.size).toBeGreaterThan(0);
    expect(declarations(math, '.article .content .math-error')).toEqual(mermaidBox);
    const mermaidPre = declarations(article, '.article .content .mermaid-error pre');
    expect(mermaidPre.size).toBeGreaterThan(0);
    expect(declarations(math, '.article .content .math-error pre')).toEqual(mermaidPre);
  });

  it('shows inline error source in the theme red', () => {
    expect(declarations(math, '.article .content .math-inline-error').get('color')).toBe('var(--editor-code)');
  });

  it('sets no colour outside the error rules, so formulas take the text colour (Ruling 23)', () => {
    const own = rules(math).filter((r) => !r.selectors.every((s) => /\.math(-inline)?-error\b/.test(s)));
    expect(own.length).toBeGreaterThan(0);
    for (const rule of own) expect(rule.body, rule.selectors.join(', ')).not.toMatch(/(^|[^-])color\s*:/);
  });
});
