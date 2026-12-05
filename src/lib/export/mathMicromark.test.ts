import type { Nodes, Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { splitFrontMatter } from '../render/frontMatter';
import { MATH_CASES } from '../render/mathCases';
import { remarkLintelMath } from './mathMicromark';

// The parse Word export runs, front matter split off first as docx.ts does.
function parse(markdown: string): Root {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkLintelMath);
  return processor.runSync(processor.parse(splitFrontMatter(markdown).body)) as Root;
}

type Formula = { source: string; display: boolean };

const AUTOLINK = 'the preview\'s linkify and GFM\'s autolink literals take different text (Rulings 44, 53)';
const HEADER = 'GFM reads a `$$` line above `|-|` as a table header; markdown-it needs a pipe in it (Ruling 52)';

// MATH_CASES rows where Word knowingly differs from the preview, with what Word finds instead.
const DIFFERENCES: { input: string; reason: string; formulas: Formula[]; text: string }[] = [
  { input: 'see www.a.com/$x$ now', reason: AUTOLINK, formulas: [], text: 'see www.a.com/$x$ now' },
  { input: 'a http://$x$ b', reason: AUTOLINK, formulas: [{ source: 'x', display: false }], text: 'a http://[[M]] b' },
  {
    input: '| a | b |\n| - | - |\n| $a \\\\| b$ | y |',
    reason: 'GFM ends the cell at `\\|`, so the formula is split (Ruling 53, parked)',
    formulas: [],
    text: 'a b $a \\ b$ y',
  },
  // Never display maths: that would swallow the rest of the document.
  { input: 'Let\n$$\n|-|\n\nAfter $y$.', reason: HEADER, formulas: [{ source: 'y', display: false }], text: 'Let $$ After [[M]].' },
  { input: '- a\n  $$\n  |-|\n  x\n  $$', reason: HEADER, formulas: [], text: 'a $$ x $$' },
  { input: '> a\n> $$\n> |-|\n> x', reason: HEADER, formulas: [], text: 'a $$ x' },
  {
    input: '[a]: u\n$$\nx\n$$',
    reason: 'micromark reads the definition and the `$$` lines as one paragraph (Ruling 56, parked)',
    formulas: [{ source: '\nx\n', display: false }],
    text: '[[M]]',
  },
  { input: '[a]: u\n$$\n  |-|', reason: `${HEADER}; the equation is lost (Ruling 57, parked)`, formulas: [], text: '$$' },
];

// Other parents hold blocks or cells, so a space goes between their children.
const INLINE_PARENTS = new Set(['paragraph', 'heading', 'tableCell', 'emphasis', 'strong', 'delete', 'link', 'linkReference']);

function textOf(node: Nodes, found: Formula[]): string {
  if (node.type === 'math' || node.type === 'inlineMath') {
    found.push({ source: node.value, display: node.type === 'math' });
    return '[[M]]';
  }
  if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') return node.value;
  if (node.type === 'break') return ' ';
  if (!('children' in node)) return '';
  return node.children.map((child) => textOf(child, found)).join(INLINE_PARENTS.has(node.type) ? '' : ' ');
}

function read(markdown: string): { formulas: Formula[]; text: string } {
  const formulas: Formula[] = [];
  const text = textOf(parse(markdown), formulas).replace(/[ \t\r\n]+/g, ' ').trim();
  return { formulas, text };
}

describe('Word maths: the shared case table', () => {
  const differs = new Set(DIFFERENCES.map((d) => d.input));

  it.each(MATH_CASES.filter((c) => !differs.has(c.input)))('finds the formulas in $input', ({ input, formulas, text }) => {
    expect(read(input)).toEqual({ formulas, text });
  });

  it.each(DIFFERENCES)('differs from the preview on $input: $reason', ({ input, formulas, text }) => {
    expect(MATH_CASES.some((c) => c.input === input)).toBe(true);
    expect(read(input)).toEqual({ formulas, text });
  });
});

describe('Word maths: the tree', () => {
  it('keeps the strong text between two prices', () => {
    const [paragraph] = parse('Tickets $5 for **adults**, $3 for children').children;
    expect(paragraph?.type === 'paragraph' && paragraph.children.map((n) => n.type)).toEqual(['text', 'strong', 'text']);
  });

  it('keeps a code span after a price', () => {
    const [paragraph] = parse('Price $5 or `$x`').children;
    expect(paragraph?.type === 'paragraph' && paragraph.children.at(-1)).toMatchObject({ type: 'inlineCode', value: '$x' });
  });

  it('keeps a line of three dollars as a paragraph', () => {
    expect(parse('$$$ to be won!').children.map((n) => n.type)).toEqual(['paragraph']);
  });

  it('turns math fences into display formulas, and leaves other fences as code', () => {
    const tree = parse('```math\nx\n```\n\n~~~MATH extra\ny\n~~~\n\n```mathematics\nz\n```\n\n```js\nw\n```\n');
    expect(tree.children.map((n) => [n.type, 'value' in n ? n.value : ''])).toEqual([
      ['math', 'x'],
      ['math', 'y'],
      ['code', 'z'],
      ['code', 'w'],
    ]);
  });
});
