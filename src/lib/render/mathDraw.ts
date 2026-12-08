import katex from 'katex';
import { t } from '../i18n/index.svelte';
import { MAX_FORMULA_LENGTH } from './math';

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

// Drawing cost grows with nesting depth. 40 parse levels fit a 12-level \cfrac (38)
// and 16 nested \sqrt (33) (Rulings 32, 35).
const MAX_DEPTH = 40;

// A macro definition can make a short formula expand into a huge one (Ruling 26).
const DEFINES = new Set([
  'def',
  'gdef',
  'edef',
  'xdef',
  'let',
  'futurelet',
  'global',
  'long',
  'newcommand',
  'renewcommand',
  'providecommand',
  'DeclareMathOperator',
]);

// KaTeX caps only positive sizes at maxSize; a large negative one still moves content (Ruling 27).
const MAX_EM = OPTIONS.maxSize;
// Approximate, from KaTeX's own table: 1em is 10pt at normal size.
const EM_PER_UNIT: Record<string, number> = {
  em: 1,
  ex: 0.431,
  mu: 1 / 18,
  pt: 1 / 10,
  mm: 7227 / 25400,
  cm: 7227 / 2540,
  in: 72.27 / 10,
  bp: 803 / 8000,
  pc: 12 / 10,
  dd: 1238 / 11570,
  cc: 14856 / 11570,
  nd: 685 / 6420,
  nc: 1370 / 1070,
  sp: 1 / 655360,
  px: 803 / 8000,
};

// Laid-out formulas by mode and source, so a re-render does not run KaTeX again (Ruling 29).
// Each is KaTeX's build tree, a template that never goes on the page: every draw builds new
// nodes from it, so find's <mark> fallback on the page cannot reach later draws (Ruling 34).
// Read in document order, so a document with more formulas than this misses every time (Ruling 69).
const CACHED = 2000;
type BuildTree = { toNode(): Node };
// Errors are kept as functions, so each draw words them in the UI language (Ruling 50).
type Drawn = { tree: BuildTree } | { error: () => string };
const cache = new Map<string, Drawn>();

/**
 * Draws each maths placeholder in `container` that is not drawn yet, from its text.
 * A formula Lintel will not draw, or KaTeX cannot parse, becomes an error box (display)
 * or red source (inline). Synchronous, so a patch never shows raw TeX. Returns how many it drew.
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
  const displayStyle = !block && el.classList.contains('math-display-style');
  const key = `${block ? 'block' : displayStyle ? 'style' : 'inline'}\n${source}`;
  const drawn = cache.get(key) ?? drawFresh(source, block || displayStyle);
  cache.delete(key);
  cache.set(key, drawn);
  if (cache.size > CACHED) cache.delete(cache.keys().next().value!);
  if ('error' in drawn) {
    const error = drawn.error();
    el.replaceWith(block ? errorBox(el, error, source) : inlineError(el, error, source));
  } else {
    el.replaceChildren(drawn.tree.toNode());
  }
}

function drawFresh(source: string, displayMode: boolean): Drawn {
  if (source.length > MAX_FORMULA_LENGTH) {
    const count = source.length;
    return { error: () => t('render.math.tooLong', { count, limit: MAX_FORMULA_LENGTH }) };
  }
  const defines = definedMacro(source);
  if (defines) return { error: () => t('render.math.macroDefinition', { name: defines }) };
  const options = { ...OPTIONS, displayMode };
  try {
    const refused = treeRefusal(katexInternals().__parse(source, options));
    if (refused) return { error: refused };
    // What katex.render draws, kept before it becomes nodes; nodes, not markup, skip an HTML parse.
    return { tree: katexInternals().__renderToDomTree(source, options) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { error: () => message };
  }
}

// Exported by katex but untyped. Read through the module object each time, so tests can watch it.
function katexInternals() {
  return katex as unknown as {
    __parse(source: string, options: object): unknown;
    __renderToDomTree(source: string, options: object): BuildTree;
  };
}

// Control words, read as TeX does: `\\def` is a line break, then the text "def".
function definedMacro(source: string): string | null {
  for (const [, name] of source.matchAll(/\\([a-zA-Z@]+|[^a-zA-Z@])/g)) {
    if (DEFINES.has(name)) return name;
  }
  return null;
}

// Every size in the parse tree is a {number, unit} object, whatever command holds it.
// Every parse node has a `type`, and each one counts as a level.
function treeRefusal(tree: unknown): (() => string) | null {
  const stack: [unknown, number][] = [[tree, 0]];
  const seen = new Set<object>();
  while (stack.length > 0) {
    const [value, depth] = stack.pop()!;
    if (typeof value !== 'object' || value === null || seen.has(value)) continue;
    seen.add(value);
    const { number, unit, type } = value as { number?: unknown; unit?: unknown; type?: unknown };
    if (typeof number === 'number' && typeof unit === 'string') {
      if (Math.abs(number * (EM_PER_UNIT[unit] ?? 1)) > MAX_EM) {
        // As the formula wrote it, so never grouped.
        const size = `${number}${unit}`;
        return () => t('render.math.sizeTooLarge', { size, max: MAX_EM });
      }
      continue;
    }
    const level = typeof type === 'string' ? depth + 1 : depth;
    if (level > MAX_DEPTH) return () => t('render.math.tooDeep');
    for (const [name, child] of Object.entries(value)) {
      if (name !== 'loc') stack.push([child, level]);
    }
  }
  return null;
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
  // The title is for the mouse; a screen reader reads this (spec item 9).
  const hidden = document.createElement('span');
  hidden.className = 'sr-only';
  hidden.textContent = message;
  span.append(hidden);
  return span;
}
