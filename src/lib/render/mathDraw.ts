import katex from 'katex';

// trust: false draws \href, \url, \includegraphics and \html… as red command text.
// strict: 'ignore' keeps KaTeX's LaTeX-compatibility warnings off the console.
const OPTIONS = {
  trust: false,
  throwOnError: true,
  output: 'htmlAndMathml',
  maxSize: 10,
  maxExpand: 1000,
  strict: 'ignore',
} as const;

/**
 * Draws each maths placeholder in `container` that is not drawn yet, from its text.
 * A formula KaTeX cannot parse becomes an error box (display) or red source (inline).
 * Synchronous, so a patch never shows raw TeX. Returns how many it drew.
 */
export function renderMathIn(container: ParentNode): number {
  let drawn = 0;
  for (const el of container.querySelectorAll<HTMLElement>('.math-inline, .math-display')) {
    // A placeholder inside one drawn just now has left the tree.
    if (!container.contains(el) || el.querySelector('.katex')) continue;
    draw(el);
    drawn += 1;
  }
  return drawn;
}

function draw(el: HTMLElement) {
  const source = el.textContent ?? '';
  const block = el.classList.contains('math-display');
  const displayMode = block || el.classList.contains('math-display-style');
  try {
    // Builds nodes, not markup: no HTML parse, and faster than innerHTML.
    katex.render(source, el, { ...OPTIONS, displayMode });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    el.replaceWith(block ? errorBox(el, message, source) : inlineError(el, message, source));
  }
}

function errorBox(el: HTMLElement, message: string, source: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'math-error';
  if (el.dataset.sourceLine !== undefined) box.dataset.sourceLine = el.dataset.sourceLine;
  const title = document.createElement('strong');
  title.textContent = message;
  const detail = document.createElement('pre');
  detail.textContent = source;
  box.append(title, detail);
  return box;
}

function inlineError(el: HTMLElement, message: string, source: string): HTMLElement {
  const span = document.createElement('span');
  span.className = 'math-inline-error';
  span.title = message;
  const fence = el.classList.contains('math-display-style') ? '$$' : '$';
  span.textContent = fence + source + fence;
  return span;
}
