import type { MarkdownIt, StateBlock, StateInline } from 'markdown-it';

// Must not import markdown.ts or headings.ts: both import this file (Ruling 7).

/** Where an inline formula sits in its inline source, `$` signs included. A type, not an interface, to fit token.meta. */
export type MathRange = { from: number; to: number };

/**
 * Adds `$…$`, `$$…$$` and `$$` block maths, drawn later from placeholders.
 * The rules are pinned by MATH_CASES in mathCases.ts.
 */
export function mathPlugin(md: MarkdownIt): void {
  md.inline.ruler.after('escape', 'math_inline', mathInline);
  // A `$$` line ends a paragraph, as a code fence does (Ruling 4).
  md.block.ruler.before('fence', 'math_block', mathBlock, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.renderer.rules.math_inline = (tokens, idx) => {
    const token = tokens[idx];
    const cls = token.markup === '$$' ? 'math-inline math-display-style' : 'math-inline';
    return `<span class="${cls}">${md.utils.escapeHtml(token.content)}</span>`;
  };
  md.renderer.rules.math_block = (tokens, idx) => {
    const token = tokens[idx];
    return displayPlaceholder(md, token.content, token.attrGet('data-source-line'));
  };
  // An image's alt text would otherwise drop the formula.
  const asText = md.renderer.renderInlineAsText;
  md.renderer.renderInlineAsText = function (tokens, options, env) {
    return tokens
      .map((t) => (t.type === 'math_inline' ? t.markup + t.content + t.markup : asText.call(this, [t], options, env)))
      .join('');
  };
}

/** A display formula's placeholder. `line` is null for a block inside a list or quote. */
export function displayPlaceholder(md: MarkdownIt, source: string, line: string | number | null): string {
  const lineAttr = line === null ? '' : ` data-source-line="${line}"`;
  return `<div class="math-display"${lineAttr}>${md.utils.escapeHtml(source)}</div>\n`;
}

const DOLLAR = 0x24;

function mathInline(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  if (state.src.charCodeAt(start) !== DOLLAR) return false;
  const size = runLength(state.src, start, state.posMax);
  const close = size <= 2 ? findCloser(state.src, start + size, state.posMax, size) : -1;
  if (close === -1) {
    // The whole run is text, so a later `$` of it never opens a formula.
    if (!silent) state.pending += state.src.slice(start, start + size);
    state.pos += size;
    return true;
  }
  if (!silent) {
    const token = state.push('math_inline', 'span', 0);
    token.markup = '$'.repeat(size);
    token.content = state.src.slice(start + size, close);
    token.meta = { from: start, to: close + size } satisfies MathRange;
  }
  state.pos = close + size;
  return true;
}

// Only the next `$` run on the line may close; a backtick first means a code span wins.
function findCloser(src: string, from: number, max: number, size: number): number {
  if (from >= max || isBlank(src[from])) return -1;
  for (let i = from; i < max; i++) {
    const ch = src[i];
    if (ch === '\n' || ch === '`') return -1;
    if (ch === '\\' && i + 1 < max && src[i + 1] !== '\n') {
      i += 1;
    } else if (ch === '$') {
      const run = runLength(src, i, max);
      const ok = run === size && !isBlank(src[i - 1]) && !/[0-9]/.test(src[i + run] ?? '');
      return ok ? i : -1;
    }
  }
  return -1;
}

function runLength(src: string, at: number, max: number): number {
  let end = at;
  while (end < max && src.charCodeAt(end) === DOLLAR) end += 1;
  return end - at;
}

function isBlank(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n';
}

// Modelled on markdown-it's fence rule, so containers and indents behave the same.
function mathBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4 || !isDollarLine(state, startLine)) return false;
  if (silent) return true;
  let nextLine = startLine;
  let closed = false;
  for (;;) {
    nextLine += 1;
    if (nextLine >= endLine) break;
    const start = state.bMarks[nextLine] + state.tShift[nextLine];
    if (start < state.eMarks[nextLine] && state.sCount[nextLine] < state.blkIndent) break;
    if (state.sCount[nextLine] - state.blkIndent < 4 && isDollarLine(state, nextLine)) {
      closed = true;
      break;
    }
  }
  const indent = state.sCount[startLine];
  state.line = nextLine + (closed ? 1 : 0);
  const token = state.push('math_block', 'div', 0);
  token.block = true;
  token.markup = '$$';
  token.content = state.getLines(startLine + 1, nextLine, indent, false);
  token.map = [startLine, state.line];
  return true;
}

function isDollarLine(state: StateBlock, line: number): boolean {
  const start = state.bMarks[line] + state.tShift[line];
  return /^\$\$[ \t]*$/.test(state.src.slice(start, state.eMarks[line]));
}
