import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import katex from 'katex';
import { readSource } from '../../test/source';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { pseudoLocalize } from '../i18n/pseudo';
import { visibleText } from '../../test/visibleText';
import { renderMarkdown } from './markdown';
import { renderMathIn } from './mathDraw';

function preview(src: string): HTMLElement {
  const box = document.createElement('div');
  box.innerHTML = renderMarkdown(src).html;
  return box;
}

// KaTeX's parse and layout; each call is one formula laid out afresh.
function spyLayout() {
  return vi.spyOn(katex as unknown as { __renderToDomTree: (s: string, o: object) => unknown }, '__renderToDomTree');
}

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
// Shared CI runners are often 2-3x slower than a laptop (Ruling 86).
const slower = env?.CI ? 3 : 1;

// The spec's item 11 document: 500 inline and 50 display formulas. N makes each differ,
// and `from` keeps one test's formulas out of another's cache.
const SPEC_INLINE = ['x_{N}', 'N^2', '\\alpha_{N}', 'a + b = c_{N}', '\\frac{a}{b_{N}}', '\\sqrt{x_{N}}', 'e^{i\\pi N}', 'f(x_{N})', '\\sum_i a_{N}', '|v_{N}|'];
function specBlock(n: number): string {
  return (
    SPEC_INLINE.map((f) => `then $${f.replaceAll('N', String(n))}$`).join(' ') +
    `\n\n$$\n\\int_0^{${n}} f(x)\\,dx = \\frac{1}{${n}}\n$$\n\n`
  );
}
function specDocument(from = 0): string {
  return Array.from({ length: 50 }, (_, n) => specBlock(from + n)).join('');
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
    expect(errors.map((e) => visibleText(e))).toEqual(['$\\frac{1}{$', '$$\\frac{2}{$$']);
    expect(errors[0].title).toMatch(/^KaTeX parse error: /);
    expect(box.querySelector('.math-inline, .katex')).toBeNull();
  });

  it('puts an inline error\'s message in visually hidden text inside it, not only in its title (spec item 9)', () => {
    const box = preview('Half $\\frac{1}{$ done.\n');

    renderMathIn(box);

    const error = box.querySelector<HTMLElement>('span.math-inline-error')!;
    const hidden = error.querySelectorAll(':scope > .sr-only');
    expect(hidden).toHaveLength(1);
    expect(hidden[0].textContent).toMatch(/^KaTeX parse error: /);
    expect(hidden[0].textContent).toBe(error.title);
  });

  it('stops a formula whose built-in macros expand too often (maxExpand)', () => {
    const box = preview(`$$\n${'\\iff'.repeat(300)}\n$$\n`);

    renderMathIn(box);

    expect(box.querySelector('.math-error strong')!.textContent).toMatch(/Too many expansions/);
  });
});

describe('renderMathIn: what it refuses to draw (Ruling 26)', () => {
  it('draws a formula of 4,000 characters, but not one longer', () => {
    const at = 'y'.repeat(3999) + '1';
    const over = 'y'.repeat(4000) + '2';
    const box = preview(`$${at}$\n\n$$\n${over}\n$$\n\n$${over}$\n`);
    const render = spyLayout();

    expect(renderMathIn(box)).toBe(3);

    expect(render).toHaveBeenCalledTimes(1);
    render.mockRestore();
    expect(box.querySelector('.math-inline .katex')).not.toBeNull();
    const message = 'This formula is too long to draw: 4,001 characters. The limit is 4,000.';
    expect(box.querySelector('.math-error strong')!.textContent).toBe(message);
    expect(box.querySelector('.math-error pre')!.textContent).toBe(over);
    expect(box.querySelector<HTMLElement>('.math-inline-error')!.title).toBe(message);
  });

  it.each([
    '\\def\\a{x}\\a',
    '\\gdef\\a{x}',
    '\\edef\\a{x}',
    '\\xdef\\a{x}',
    '\\let\\a=x',
    '\\futurelet\\a\\b c',
    '\\newcommand{\\a}{x}',
    '\\renewcommand{\\frac}{x}',
    '\\providecommand{\\a}{x}',
    '\\DeclareMathOperator{\\a}{x}',
    '\\global\\def\\a{x}',
    'x \\\\\\def\\a{x}',
  ])('does not run the macro definition in %s', (formula) => {
    const box = preview(`$$\n${formula}\n$$\n`);
    const render = spyLayout();

    renderMathIn(box);

    expect(render).not.toHaveBeenCalled();
    render.mockRestore();
    expect(box.querySelector('.math-error strong')!.textContent).toMatch(/^Lintel does not run macro definitions \(\\[a-zA-Z]+\)\.$/);
  });

  it.each(['\\left( x \\right)', 'a \\\\def', '\\text{def}'])('draws %s, which defines nothing', (formula) => {
    const box = preview(`$$\n${formula}\n$$\n`);

    renderMathIn(box);

    expect(box.querySelector('.math-error')).toBeNull();
    expect(box.querySelector('.katex')).not.toBeNull();
  });

  it('reads \\letter as its own command, not \\let', () => {
    const box = preview('$$\n\\letter\n$$\n');

    renderMathIn(box);

    expect(box.querySelector('.math-error strong')!.textContent).toMatch(/Undefined control sequence: \\letter/);
  });
});

describe('renderMathIn: nesting (Ruling 32)', () => {
  // Each parse node is one level: `{x}` is 2 (group, x), `\sqrt{x}` is 3 (root, group, x).
  const braces = (levels: number) => '{'.repeat(levels - 1) + 'x' + '}'.repeat(levels - 1);

  it('draws a formula 40 levels deep, but not one 41 deep', () => {
    const box = preview(`$$\n${braces(40)}\n$$\n\n$$\n${braces(41)}\n$$\n\n$${braces(41)}$\n`);
    const render = spyLayout();

    expect(renderMathIn(box)).toBe(3);

    expect(render).toHaveBeenCalledTimes(1);
    render.mockRestore();
    expect(box.querySelectorAll('.math-display .katex')).toHaveLength(1);
    const message = 'This formula is nested too deeply to draw.';
    expect(box.querySelector('.math-error strong')!.textContent).toBe(message);
    expect(box.querySelector('.math-error pre')!.textContent).toBe(braces(41));
    expect(box.querySelector<HTMLElement>('.math-inline-error')!.title).toBe(message);
  });

  it('refuses a 4,000-character nested \\sqrt at once, which took 1.7 s to draw before the cap', () => {
    const box = preview(`$$\n${'\\sqrt{'.repeat(570)}x${'}'.repeat(570)}\n$$\n`);

    const start = performance.now();
    renderMathIn(box);

    expect(performance.now() - start).toBeLessThan(100 * slower);
    expect(box.querySelector('.math-error strong')!.textContent).toBe('This formula is nested too deeply to draw.');
  });

  it('draws a 12-level \\cfrac continued fraction and 16 nested \\sqrt (Ruling 35)', () => {
    const cfrac = (n: number): string => (n === 0 ? 'a_0' : `a_{${n}}+\\cfrac{1}{${cfrac(n - 1)}}`);
    const roots = '\\sqrt{'.repeat(16) + 'x' + '}'.repeat(16);
    const box = preview(`$$\n${cfrac(12)}\n$$\n\n$$\n${roots}\n$$\n`);

    renderMathIn(box);

    expect(box.querySelector('.math-error strong')?.textContent).toBeUndefined();
    expect(box.querySelectorAll('.math-display > .katex-display')).toHaveLength(2);
  });

  it('refuses the 4,000-character nested \\frac that froze the window', () => {
    const box = preview(`$$\n${'\\frac{'.repeat(399)}x${'}{x}'.repeat(399)}\n$$\n`);

    renderMathIn(box);

    expect(box.querySelector('.math-error strong')!.textContent).toBe('This formula is nested too deeply to draw.');
  });

  it('counts the levels of commands too: 19 nested \\sqrt draw, 20 do not', () => {
    const roots = (n: number) => '\\sqrt{'.repeat(n) + 'x' + '}'.repeat(n);
    const box = preview(`$$\n${roots(19)}\n$$\n\n$$\n${roots(20)}\n$$\n`);

    renderMathIn(box);

    expect(box.querySelectorAll('.katex')).toHaveLength(1);
    expect(box.querySelectorAll('.math-error')).toHaveLength(1);
  });
});

// Lintel's own reasons are in the UI language, even for a formula drawn before in another;
// KaTeX's own messages stay as KaTeX gives them (spec non-goal, Ruling 50).
describe('renderMathIn: errors in the UI language', () => {
  const REFUSED = [
    `${'x'.repeat(4001)}`,
    '\\def\\a{b} \\a',
    '\\rule{1000em}{1000em}',
    `${'{'.repeat(45)}x${'}'.repeat(45)}`,
  ];
  const errors = (box: HTMLElement) => [...box.querySelectorAll('.math-error strong')].map((el) => el.textContent);
  const display = (formulas: string[]) => formulas.map((f) => `$$\n${f}\n$$\n`).join('\n');

  beforeEach(() => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    onTestFinished(() => setUiLanguage('en'));
  });

  it("wraps each of Lintel's reasons in en-XA, though each was drawn in English first", () => {
    const english = preview(display(REFUSED));
    renderMathIn(english);
    expect(errors(english).every((text) => !text!.startsWith('⟦'))).toBe(true);

    setUiLanguage('en-XA');
    const box = preview(display(REFUSED) + '\nInline $\\def\\b{c}$.\n');
    renderMathIn(box);

    expect(errors(box)).toHaveLength(4);
    for (const text of errors(box)) expect(text).toMatch(/^⟦.+⟧$/);
    const inline = box.querySelector<HTMLElement>('.math-inline-error')!;
    expect(inline.title).toMatch(/^⟦Lintel does not run macro definitions \(\\def\)\.~+⟧$/);
    expect(inline.querySelector('.sr-only')!.textContent).toBe(inline.title);
  });

  it("leaves KaTeX's own message as KaTeX gives it in en-XA", () => {
    setUiLanguage('en-XA');
    const box = preview('$$\n\\frac{1}{\n$$\n');

    renderMathIn(box);

    expect(errors(box)[0]).toMatch(/^KaTeX parse error: /);
  });

  it('groups the digits of a length the way the UI language does', () => {
    registerLanguage({ tag: 'de-x-fixture', nativeName: 'de-x-fixture', messages: {} });
    setUiLanguage('de-x-fixture');
    const box = preview(display([REFUSED[0]!]));

    renderMathIn(box);

    expect(errors(box)).toEqual(['This formula is too long to draw: 4.001 characters. The limit is 4.000.']);
  });
});

describe('renderMathIn: KaTeX options (Ruling 28)', () => {
  it('passes exactly the agreed options, display mode set per placeholder', () => {
    const box = preview('$q_{opt1}$ and $$q_{opt2}$$\n\n$$\nq_{opt3}\n$$\n');
    const render = spyLayout();
    const parse = vi.spyOn(katex as unknown as { __parse: (s: string, o: object) => unknown }, '__parse');

    renderMathIn(box);

    const options = (displayMode: boolean) => ({
      displayMode,
      trust: false,
      throwOnError: true,
      output: 'htmlAndMathml',
      maxSize: 10,
      maxExpand: 1000,
      strict: 'ignore',
    });
    expect(render.mock.calls.map(([source, opts]) => [source, opts])).toEqual([
      ['q_{opt1}', options(false)],
      ['q_{opt2}', options(true)],
      ['q_{opt3}', options(true)],
    ]);
    expect(parse.mock.calls.map(([, opts]) => opts)).toEqual([options(false), options(true), options(true)]);
    render.mockRestore();
    parse.mockRestore();
  });
});

describe('renderMathIn: placeholders a document writes itself (Ruling 28)', () => {
  it('draws a raw-HTML placeholder from its text only, under the same rules', () => {
    const box = preview('<span class="math-inline katex"><b>\\href{https://example.com}{x}</b></span>\n');

    expect(box.querySelector('.katex')).toBeNull(); // the sanitiser drops a forged class
    expect(renderMathIn(box)).toBe(1);

    const html = box.querySelector('.math-inline > .katex .katex-html')!;
    expect(html.querySelector('a, b')).toBeNull();
    expect(html.textContent).toContain('\\href');
  });

  it('draws nested placeholders once, as one formula', () => {
    const box = preview('<div class="math-display">a<span class="math-inline">b_{nest}</span></div>\n');

    expect(renderMathIn(box)).toBe(1);

    expect(box.querySelectorAll('.katex')).toHaveLength(1);
    expect(box.querySelector('.math-display .katex-mathml annotation')!.textContent).toBe('ab_{nest}');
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

});

describe('renderMathIn: sizes (Ruling 27)', () => {
  it.each([
    ['\\kern{-1000em} x', '-1000em'],
    ['\\kern-11em x', '-11em'],
    ['\\hskip -200pt x', '-200pt'],
    ['\\mkern-18000mu x', '-18000mu'],
    ['\\hspace{-2in} x', '-2in'],
    ['\\raisebox{-1000em}{x}', '-1000em'],
    ['\\raisebox{11em}{x}', '11em'],
    ['\\rule[-1000em]{1em}{1em}', '-1000em'],
    ['\\rule{-1000em}{1em}', '-1000em'],
    ['\\rule{1000em}{1000em}', '1000em'],
    ['\\begin{aligned}a\\\\[-50em]b\\end{aligned}', '-50em'],
    ['a \\above 20em b', '20em'],
  ])('draws %s as an error: a size of %s is over 10em', (formula, size) => {
    const box = preview(`$$\n${formula}\n$$\n`);

    renderMathIn(box);

    expect(box.querySelector('.katex')).toBeNull();
    expect(box.querySelector('.math-error strong')!.textContent).toBe(
      `This formula uses a size of ${size}, and Lintel draws sizes up to 10em only.`,
    );
  });

  it('reports \\vskip, which KaTeX does not know, as a parse error', () => {
    const box = preview('$$\n\\vskip -1000em x\n$$\n');

    renderMathIn(box);

    expect(box.querySelector('.math-error strong')!.textContent).toMatch(/^KaTeX parse error: Undefined control sequence: \\vskip/);
  });

  it.each(['\\kern{10em} x', '\\kern-10em x', '\\hskip 100pt x', '\\raisebox{0.5ex}{x}', '\\rule{2cm}{1mm}', '\\mkern-180mu x'])(
    'draws %s: every size is within 10em',
    (formula) => {
      const box = preview(`$$\n${formula}\n$$\n`);

      renderMathIn(box);

      expect(box.querySelector('.math-error')).toBeNull();
      expect(box.querySelector('.katex')).not.toBeNull();
    },
  );
});

describe('renderMathIn: cache (Ruling 29)', () => {
  it('never copies what the page did to a drawn formula, such as a find mark (Ruling 34)', () => {
    const first = preview('Leak $m_{leak}=c^2$\n');
    renderMathIn(first);
    // What find's <mark> fallback does on a webview without the Highlight API.
    const text = [...first.querySelectorAll('.katex-html *')].flatMap((el) => [...el.childNodes]).find((n) => n.nodeType === 3)!;
    const mark = document.createElement('mark');
    mark.className = 'lintel-find';
    text.parentNode!.replaceChild(mark, text);
    mark.append(text);

    const second = preview('Again $m_{leak}=c^2$\n');
    renderMathIn(second);

    expect(first.querySelector('.katex mark')).not.toBeNull();
    expect(second.querySelector('.katex')).not.toBeNull();
    expect(second.querySelector('mark')).toBeNull();
  });

  it('draws an unchanged formula again from the cache, not with KaTeX', () => {
    const src = 'Cached $c_{one}$ and $$c_{two}$$ and $c_{bad}{$\n\n$$\nc_{three}\n$$\n';
    const first = preview(src);
    renderMathIn(first);
    const render = spyLayout();

    const second = preview(src);
    expect(renderMathIn(second)).toBe(4);

    expect(render).not.toHaveBeenCalled();
    render.mockRestore();
    expect(second.innerHTML).toBe(first.innerHTML);
    // A copy, never the node already on the page.
    expect(second.querySelector('.katex')).not.toBe(first.querySelector('.katex'));
  });

  it('keys the cache by display mode as well as source', () => {
    const box = preview('$c_{mode}$ and $$c_{mode}$$\n\n$$\nc_{mode}\n$$\n');
    const render = spyLayout();

    renderMathIn(box);

    expect(render).toHaveBeenCalledTimes(3);
    render.mockRestore();
    expect(box.querySelector('.math-display-style .katex-display')).not.toBeNull();
  });

  it('draws the spec\'s 550-formula document again from the cache on the next patch (Ruling 69)', () => {
    const text = specDocument(100);
    renderMathIn(preview(text));
    const render = spyLayout();

    expect(renderMathIn(preview(text))).toBe(550);

    expect(render).not.toHaveBeenCalled();
    render.mockRestore();
  });

  it('keeps the 2,000 most recently drawn formulas', () => {
    const many = (from: number, to: number) =>
      preview(Array.from({ length: to - from }, (_, i) => `$e_{${from + i}}$`).join(' ') + '\n');
    renderMathIn(many(0, 2001));
    const render = spyLayout();

    renderMathIn(many(1, 2001));
    expect(render).not.toHaveBeenCalled();
    renderMathIn(many(0, 1));
    expect(render).toHaveBeenCalledTimes(1);
    render.mockRestore();
  });
});

describe('renderMathIn: cost of the largest formulas left (Ruling 26)', () => {
  // Each shape filled to the 4,000-character limit. Measured in a full run: KaTeX 2-20 ms,
  // drawing under jsdom 17-303 ms; the wide matrix (about 33,000 nodes) is the slowest.
  const fill = (make: (n: number) => string) => {
    let n = 1;
    while (make(n + 1).length <= 4000) n += 1;
    return make(n);
  };
  // The deepest each shape may go: 40 levels (Rulings 32, 35), repeated to fill the limit.
  const deep = (open: string, inner: string, close: string, n: number) => open.repeat(n) + inner + close.repeat(n);
  // The fastest of up to 5 runs. A pause on a shared runner slows one run; a slow layout
  // is slow on every run.
  const fastest = (budget: number, run: () => void) => {
    let best = Infinity;
    for (let i = 0; i < 5 && best >= budget; i++) {
      const start = performance.now();
      run();
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  const shapes: [string, string][] = [
    ['x repeated', 'x'.repeat(4000)],
    ['braces 39 deep, repeated', fill((n) => deep('{', 'x', '}', 39).repeat(n))],
    ['\\sqrt 19 deep, repeated', fill((n) => deep('\\sqrt{', 'x', '}', 19).repeat(n))],
    ['\\frac 19 deep, repeated', fill((n) => deep('\\frac{', 'x', '}{x}', 19).repeat(n))],
    ['x^ 19 deep, repeated', fill((n) => deep('x^{', 'x', '}', 19).repeat(n))],
    ['\\underbrace 13 deep, repeated', fill((n) => deep('\\underbrace{', 'x', '}_{x}', 13).repeat(n))],
    ['a wide matrix', fill((n) => '\\begin{matrix}' + 'x&'.repeat(n) + 'x\\end{matrix}')],
    ['a tall matrix', fill((n) => '\\begin{matrix}' + 'x\\\\'.repeat(n) + 'x\\end{matrix}')],
    ['flat \\frac', fill((n) => '\\frac{a}{b}'.repeat(n))],
  ];

  it.each(shapes)('lays out %s at the limit in KaTeX in under 50 ms, and draws it under jsdom in under 500 ms', (_, formula) => {
    expect(formula.length).toBeLessThanOrEqual(4000);
    expect(formula.length).toBeGreaterThan(3800);
    const box = preview(`$$\n${formula}\n$$\n`);
    const tree = (katex as unknown as { __renderToDomTree(s: string, o: object): unknown }).__renderToDomTree;

    const katexTook = fastest(50 * slower, () => tree(formula, { displayMode: true, maxSize: 10, maxExpand: 1000, strict: 'ignore' }));
    const start = performance.now();
    renderMathIn(box);
    const drawTook = performance.now() - start;

    expect(box.querySelector('.math-error strong')?.textContent).toBeUndefined();
    expect(katexTook).toBeLessThan(50 * slower);
    expect(drawTook).toBeLessThan(500 * slower);
  });
});

describe('renderMathIn: speed', () => {
  it('parses and draws 500 inline and 50 display formulas in under 250 ms', () => {
    const text = specDocument();
    // One block first, so the time is the work and not the parser's, KaTeX's and jsdom's first-call set-up.
    const warm = document.createElement('div');
    warm.innerHTML = renderMarkdown(specBlock(99)).html;
    renderMathIn(warm);

    const start = performance.now();
    const box = document.createElement('div');
    box.innerHTML = renderMarkdown(text).html;
    const drawn = renderMathIn(box);
    const took = performance.now() - start;

    expect(drawn).toBe(550);
    expect(box.querySelectorAll('.katex')).toHaveLength(550);
    // Parse plus draw runs near 750 ms on a busy shared runner; local runs still hold the spec's 250 ms (Ruling 73).
    expect(took).toBeLessThan(env?.CI ? 1250 : 250);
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

  // In article.css, which the preview, print and export all load (Ruling 132).
  it('hides .sr-only text from sight only, so screen readers still read it', () => {
    const hidden = declarations(article, '.article .sr-only');
    expect(Object.fromEntries(hidden)).toEqual({
      position: 'absolute',
      width: '1px',
      height: '1px',
      padding: '0',
      margin: '-1px',
      overflow: 'hidden',
      'clip-path': 'inset(50%)',
      'white-space': 'nowrap',
      border: '0',
      // Ruling 134: a copied selection never carries hidden text.
      '-webkit-user-select': 'none',
      'user-select': 'none',
    });
  });
});
