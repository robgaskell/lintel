import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../render/markdown';
import { MATH_CASES } from '../render/mathCases';
import { editorExtensions } from './setup';

type Formula = { source: string; display: boolean };
type Found = { formulas: Formula[]; mathFences: string[] };

const FENCE = 'math fences stay FencedCode with info math, which spelling skips as code (Ruling 15)';
const AUTOLINK = "the preview's linkify and GFM's autolink take different text (Ruling 17)";

// MATH_CASES rows where the editor's tree knowingly differs from the preview, with what it finds instead.
const DIFFERENCES: ({ input: string; reason: string } & Found)[] = [
  { input: 'see www.a.com/$x$ now', reason: AUTOLINK, formulas: [], mathFences: [] },
  { input: 'a http://$x$ b', reason: AUTOLINK, formulas: [{ source: 'x', display: false }], mathFences: [] },
  {
    input: '| a | b |\n| - | - |\n| $a \\\\| b$ | y |',
    reason: 'GFM ends the cell at `\\|` before inline parsing, so the formula is split (Ruling 17)',
    formulas: [],
    mathFences: [],
  },
  { input: '```math\nx\n```', reason: FENCE, formulas: [], mathFences: ['math'] },
  { input: '~~~Math\na\nb\n~~~', reason: FENCE, formulas: [], mathFences: ['Math'] },
  { input: '```math\n  x \n```', reason: FENCE, formulas: [], mathFences: ['math'] },
];

function treeOf(markdown: string) {
  const state = EditorState.create({ doc: markdown, extensions: editorExtensions() });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  if (!tree) throw new Error('parse did not finish');
  return tree;
}

// Sources follow MATH_CASES's rules: quote markers and the opener's indent removed, inline line breaks folded.
function read(markdown: string): Found {
  const tree = treeOf(markdown);
  const chars = markdown.split('');
  tree.iterate({
    enter(node) {
      if (node.name === 'QuoteMark') chars.fill(' ', node.from, node.to);
    },
  });
  const text = chars.join('');
  const found: Found = { formulas: [], mathFences: [] };
  tree.iterate({
    enter(node) {
      if (node.name === 'InlineMath') {
        const run = /^\$+/.exec(text.slice(node.from))![0].length;
        let source = text.slice(node.from + run, node.to - run).replace(/[ \t]*\n[ \t]*/g, '\n');
        // markdown-it unescapes a cell's `\|` before inline parsing.
        for (let up = node.node.parent; up; up = up.parent) if (up.name === 'TableCell') source = source.replaceAll('\\|', '|');
        found.formulas.push({ source, display: false });
        return false;
      }
      if (node.name === 'BlockMath') {
        const lineStart = text.lastIndexOf('\n', node.from - 1) + 1;
        const eol = text.indexOf('\n', node.from);
        const closer = node.node.getChildren('MathMark')[1];
        const body = eol < 0 || eol >= node.to ? '' : text.slice(eol + 1, closer ? closer.from : node.to);
        let source = body.replace(new RegExp(`^ {0,${node.from - lineStart}}`, 'gm'), '');
        if (closer) source = source.replace(/\n?[ \t]*$/, '');
        found.formulas.push({ source, display: true });
        return false;
      }
      if (node.name === 'FencedCode') {
        const info = node.node.getChild('CodeInfo');
        const name = info ? markdown.slice(info.from, info.to) : '';
        if (name.toLowerCase() === 'math') found.mathFences.push(name);
      }
      return undefined;
    },
  });
  return found;
}

describe("the editor's maths syntax: the shared case table", () => {
  const differs = new Set(DIFFERENCES.map((d) => d.input));

  it.each(MATH_CASES.filter((c) => !differs.has(c.input)))('finds the formulas in $input', ({ input, formulas }) => {
    expect(read(input)).toEqual({ formulas, mathFences: [] });
  });

  it.each(DIFFERENCES)('differs from the preview on $input: $reason', ({ input, formulas, mathFences }) => {
    expect(MATH_CASES.some((c) => c.input === input)).toBe(true);
    expect(read(input)).toEqual({ formulas, mathFences });
  });
});

describe("the editor's maths syntax: containers", () => {
  function blocks(markdown: string): string[] {
    const tree = treeOf(markdown);
    const out: string[] = [];
    tree.iterate({
      enter(node) {
        if (node.name === 'BlockMath' || node.name === 'Paragraph') {
          out.push(`${node.node.parent?.name} > ${node.name} ${JSON.stringify(markdown.slice(node.from, node.to))}`);
          return false;
        }
        return undefined;
      },
    });
    return out;
  }

  it('ends a $$ block with its list item', () => {
    expect(blocks('- $$\n  x\nrest\n\nafter')).toEqual([
      'ListItem > BlockMath "$$\\n  x"',
      'Document > Paragraph "rest"',
      'Document > Paragraph "after"',
    ]);
  });

  it('ends a closed $$ block at its closing line', () => {
    expect(blocks('$$\nx\n$$\nnext')).toEqual(['Document > BlockMath "$$\\nx\\n$$"', 'Document > Paragraph "next"']);
  });

  it('ends a $$ block with its quote', () => {
    expect(blocks('> $$\n> x\nrest\n\nafter')).toEqual([
      'Blockquote > BlockMath "$$\\n> x"',
      'Document > Paragraph "rest"',
      'Document > Paragraph "after"',
    ]);
  });
});

describe("the editor's maths syntax: a `$$` that starts a later line of a paragraph", () => {
  it('closes after a quote marker, as the preview reads it', () => {
    expect(read('> a\n> $$\n> x\n> $$').formulas).toEqual([{ source: '\nx\n', display: false }]);
  });

  it('does not close when indented past its list item', () => {
    expect(read('- a\n  $$\n  x\n    $$').formulas).toEqual([]);
  });

  // markdown-it drops up to the list item's indent from a lazy line, but nothing in a quote.
  it('closes on a lazy line of a list item', () => {
    expect(read('- a $$x\n $$').formulas).toEqual([{ source: 'x\n', display: false }]);
    expect(read('1.  y$$\n   $$').formulas).toEqual([{ source: '\n', display: false }]);
  });

  it('guard: does not close on a lazy line past the item indent, or in a quote', () => {
    expect(read('- a $$x\n   $$').formulas).toEqual([]);
    expect(read('> a $$x\n  $$').formulas).toEqual([]);
  });

  it('does not close on a lazy line that ends a quote around the list', () => {
    expect(read('> - a $$x\n    $$').formulas).toEqual([]);
    expect(read('> -  y\n$$\n     $$').formulas).toEqual([]);
    expect(read('   > -   $$ $    $$\n     $$').formulas).toEqual([]);
  });

  it('guard: closes when only lists end on the lazy line, and not when a quote inside the list does', () => {
    expect(read('> - a $$x\n>  $$').formulas).toEqual([{ source: 'x\n', display: false }]);
    expect(read('- - a $$x\n   $$').formulas).toEqual([{ source: 'x\n', display: false }]);
    expect(read('- > a $$x\n $$').formulas).toEqual([]);
  });

  // When a quote ends, markdown-it drops up to the list item's indent inside the quote, from the line start.
  it('drops up to the item indent inside the quote when a quote ends on the lazy line', () => {
    expect(read('> - a $$x\n  $$').formulas).toEqual([{ source: 'x\n', display: false }]);
    expect(read('> - a $$x\n   $$').formulas).toEqual([]);
    expect(read('- >*   y     * * $$\n   $$').formulas).toEqual([{ source: '\n', display: false }]);
    expect(read('- > - a $$x\n   $$').formulas).toEqual([]);
  });
});

describe("the editor's maths syntax: no markdown inside maths", () => {
  function names(markdown: string): string[] {
    const out: string[] = [];
    treeOf(markdown).iterate({ enter: (node) => void out.push(node.name) });
    return out;
  }

  it('guard: makes no emphasis inside inline maths', () => {
    expect(names('$a*b*c$')).toEqual(['Document', 'Paragraph', 'InlineMath']);
  });

  it('guard: makes no heading, list or rule inside a $$ block', () => {
    expect(names('$$\n# h\n- l\n---\n$$')).toEqual(['Document', 'BlockMath', 'MathMark', 'MathMark']);
  });
});

describe("the editor's maths syntax: lazy lines in nested containers match the preview", () => {
  function previewFormulas(markdown: string): Formula[] {
    const t = document.createElement('template');
    t.innerHTML = renderMarkdown(markdown).html;
    return [...t.content.querySelectorAll('.math-inline, .math-display')].map((el) => ({
      source: el.textContent ?? '',
      display: el.classList.contains('math-display'),
    }));
  }

  it.each([
    '> 10. - a $$x\n          $$',
    '> - - a $$x\n          $$',
    '> 10. - a $$x\n      $$',
    '> - - a $$x\n    $$',
    '>    - >  $$a \n> $$- > ',
  ])('finds what the preview finds in %j', (input) => {
    expect(read(input).formulas).toEqual(previewFormulas(input));
  });
});
