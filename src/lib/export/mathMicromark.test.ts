import type { Nodes, Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { splitFrontMatter } from '../render/frontMatter';
import { MATH_CASES } from '../render/mathCases';
import { remarkLintelMath } from './mathMicromark';

// GFM's www autolink takes the text before any `$` rule runs (Ruling 44).
const WWW_ROW = 'see www.a.com/$x$ now';

// The parse Word export runs, front matter split off first as docx.ts does.
function parse(markdown: string): Root {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkLintelMath);
  return processor.runSync(processor.parse(splitFrontMatter(markdown).body)) as Root;
}

type Formula = { source: string; display: boolean };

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
  it.each(MATH_CASES.filter((c) => c.input !== WWW_ROW))('finds the formulas in $input', ({ input, formulas, text }) => {
    expect(read(input)).toEqual({ formulas, text });
  });

  it('leaves a formula inside a bare www link as link text, the one known difference (Ruling 44)', () => {
    expect(MATH_CASES.some((c) => c.input === WWW_ROW)).toBe(true);
    expect(read(WWW_ROW)).toEqual({ formulas: [], text: 'see www.a.com/$x$ now' });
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
