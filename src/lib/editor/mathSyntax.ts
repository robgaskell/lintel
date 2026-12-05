import type { markdown } from '@codemirror/lang-markdown';

// @lezer/markdown is not a direct dependency (Ruling 14), so its types come through lang-markdown.
type MarkdownExtension = NonNullable<NonNullable<Parameters<typeof markdown>[0]>['extensions']>;
export type MarkdownConfig = Exclude<MarkdownExtension, readonly unknown[]>;
type InlineParser = NonNullable<MarkdownConfig['parseInline']>[number];
type BlockParser = NonNullable<MarkdownConfig['parseBlock']>[number];
type BlockContext = Parameters<NonNullable<BlockParser['parse']>>[0];
type Line = Parameters<NonNullable<BlockParser['parse']>>[1];
type InlineContext = Parameters<InlineParser['parse']>[0];
type LeafBlockParser = NonNullable<ReturnType<NonNullable<BlockParser['leaf']>>>;

const DOLLAR = 0x24;

/**
 * `InlineMath` and `BlockMath` nodes, ported from the preview's rules in render/math.ts.
 * Pinned by MATH_CASES; mathSyntax.test.ts lists where the tree differs.
 */
export const mathSyntax: MarkdownConfig = {
  defineNodes: ['InlineMath', { name: 'BlockMath', block: true }, 'MathMark'],
  parseInline: [{ name: 'InlineMath', after: 'Escape', parse: parseInlineMath }],
  parseBlock: [
    // No endLeaf: a `$$` line never interrupts a paragraph, table or lazy line.
    { name: 'BlockMath', before: 'FencedCode', parse: parseBlockMath },
    { name: 'MathLineStarts', before: 'LinkReference', leaf: trackLineStarts },
  ],
};

// Content start of each later paragraph line: markdown-it drops list and quote prefixes, lezer blanks them.
const contentStarts = new Map<number, number>();

const lineStartTracker: LeafBlockParser = {
  nextLine(cx, line) {
    const start = containerEnded(cx, line) ? lazyLineStart(cx, line) : line.basePos;
    contentStarts.set(cx.lineStart, cx.lineStart + start);
    return false;
  },
  finish: () => false,
};

function trackLineStarts(): LeafBlockParser {
  contentStarts.clear();
  return lineStartTracker;
}

function parseInlineMath(cx: InlineContext, next: number, start: number): number {
  if (next !== DOLLAR) return -1;
  const size = runLength(cx, start);
  const close = size <= 2 ? findCloser(cx, start + size, size) : -1;
  // The whole run is text, so a later `$` of it never opens a formula.
  if (close === -1) return start + size;
  return cx.addElement(cx.elt('InlineMath', start, close + size));
}

// Only the next `$` run may close. Any backtick before it cancels the formula, and `\` skips
// the next character, a line end included (math.ts, Rulings 12 and 13).
function findCloser(cx: InlineContext, from: number, size: number): number {
  if (from >= cx.end || isBlank(cx.char(from), size)) return -1;
  for (let i = from; i < cx.end; i++) {
    const ch = cx.char(i);
    if (ch === 0x60) return -1;
    if (ch === 0x5c) {
      i += 1;
    } else if (ch === DOLLAR) {
      const run = runLength(cx, i);
      const after = cx.char(i + run);
      const ok = run === size && !isBlank(charBefore(cx, i), size) && !(after >= 0x30 && after <= 0x39);
      return ok ? i : -1;
    }
  }
  return -1;
}

// A closer that starts its line's content follows the line end, as markdown-it sees it.
function charBefore(cx: InlineContext, at: number): number {
  let i = at - 1;
  while (i > cx.offset && (cx.char(i) === 0x20 || cx.char(i) === 0x09)) i -= 1;
  return cx.char(i) === 0x0a && contentStarts.get(i + 1) === at ? 0x0a : cx.char(at - 1);
}

function runLength(cx: InlineContext, at: number): number {
  let end = at;
  while (end < cx.end && cx.char(end) === DOLLAR) end += 1;
  return end - at;
}

// ASCII only. A line end may touch `$$`, so a `$$` line inside a paragraph pairs (math.ts, Ruling 9).
function isBlank(ch: number, size: number): boolean {
  return ch === 0x20 || ch === 0x09 || (ch === 0x0a && size === 1);
}

function parseBlockMath(cx: BlockContext, line: Line): boolean {
  if (!/^\$\$[ \t]*$/.test(line.text.slice(line.pos))) return false;
  const from = cx.lineStart + line.pos;
  const children = [cx.elt('MathMark', from, from + 2)];
  while (cx.nextLine() && !containerEnded(cx, line)) {
    children.push(...line.markers);
    const rest = line.text.slice(line.pos);
    // Text before a closing `$$` is part of the formula (math.ts, Ruling 10).
    if (line.indent - line.baseIndent < 4 && /\$\$[ \t]*$/.test(rest)) {
      const end = cx.lineStart + line.pos + rest.trimEnd().length;
      children.push(cx.elt('MathMark', end - 2, end));
      cx.nextLine();
      break;
    }
  }
  cx.addElement(cx.elt('BlockMath', from, cx.prevLineEnd(), children));
  return true;
}

function containerEnded(cx: BlockContext, line: Line): boolean {
  return lineDepth(line) < cx.depth;
}

// Where markdown-it starts a lazy line's text: it drops up to the innermost list item's indent
// inside the nearest quote, counted from the line start.
function lazyLineStart(cx: BlockContext, line: Line): number {
  let quoteEnded = false;
  for (let depth = lineDepth(line); depth < cx.depth; depth++) {
    if (cx.parentType(depth).name === 'Blockquote') quoteEnded = true;
  }
  // Only lists ended, so the line is indented less than its item and all its indent goes.
  if (!quoteEnded) return line.pos;
  let indent = 0;
  for (let depth = cx.depth - 1; depth >= 0 && cx.parentType(depth).name !== 'Blockquote'; depth--) {
    if (cx.parentType(depth).name === 'ListItem') indent += itemIndent(cx, depth);
  }
  return Math.max(line.basePos, Math.min(line.findColumn(indent), line.pos));
}

// Trap: Line.depth and the context stack are internal and missing from the types, but they are
// the only way to see that a list item or quote ended on this line, and how far an item indents.
// lezer's own FencedCode and list parsers read them the same way.
function lineDepth(line: Line): number {
  return (line as unknown as { depth: number }).depth;
}

function itemIndent(cx: BlockContext, depth: number): number {
  return (cx as unknown as { stack: { value: number }[] }).stack[depth].value;
}
