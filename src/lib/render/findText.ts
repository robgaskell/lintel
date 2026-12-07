/** The part of one text node a match covers, from `from` to `to`. */
export interface MatchPiece {
  node: Text;
  from: number;
  to: number;
}

/** One match: its pieces in document order. Inline formatting splits a match into several. */
export type Match = MatchPiece[];

// A match never runs from one of these into another, or into text outside it.
const BLOCKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt', 'figcaption',
  'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol',
  'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

// A <mark> inside SVG would not draw, and a diagram's source is replaced once it draws.
// Visually hidden text would be a match no one can see (Ruling 131).
const SKIPPED = 'svg, script, style, template, .mermaid-src, .sr-only';

// A drawn formula's text is MathML, TeX and glyphs, not what the reader sees as words.
const FORMULA = '.katex';

/**
 * Every match of `query` in the text under `root`, in document order, without overlaps.
 * Case-insensitive plain text; a space in the query matches any run of white space. A query
 * of spaces only finds nothing.
 */
export function findMatches(root: Element, query: string): Match[] {
  // Spaces alone would match the white space between blocks, which shows nothing.
  if (!/\S/u.test(query)) return [];
  const pattern = new RegExp(query.split(/\s+/u).map(escapeRegExp).join('\\s+'), 'giu');
  const matches: Match[] = [];
  for (const run of textRuns(root)) {
    const text = run.map((node) => node.data).join('');
    const pieces = piecer(run);
    for (const found of text.matchAll(pattern)) {
      matches.push(pieces(found.index, found.index + found[0].length));
    }
  }
  return matches;
}

/** The range a match covers, from its first piece to its last. */
export function rangeOf(match: Match): Range {
  const range = document.createRange();
  const first = match[0];
  const last = match[match.length - 1];
  range.setStart(first.node, first.from);
  range.setEnd(last.node, last.to);
  return range;
}

/** Text nodes in document order, cut wherever a block starts or ends, a line breaks or a formula sits. */
function textRuns(root: Element): Text[][] {
  const runs: Text[][] = [];
  let run: Text[] = [];
  let runBlock: Node | null = null;
  const cut = () => {
    if (run.length > 0) runs.push(run);
    run = [];
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      // A rejected element never reaches the loop below, so the cut must happen here.
      if (node instanceof Element && node.matches(FORMULA)) {
        cut();
        return NodeFilter.FILTER_REJECT;
      }
      return (node instanceof Element && node.matches(SKIPPED)) || inClosedDetails(node)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node.localName === 'br') cut();
      continue;
    }
    const block = blockOf(node, root);
    if (block !== runBlock) cut();
    runBlock = block;
    run.push(node as Text);
  }
  cut();
  return runs;
}

// A closed <details> shows only its summary, so a match in the rest could not be shown.
function inClosedDetails(node: Node): boolean {
  const parent = node.parentElement;
  if (parent?.localName !== 'details' || parent.hasAttribute('open')) return false;
  return node !== parent.querySelector(':scope > summary');
}

// An inline formula error stays findable but ends a run, like a drawn formula.
function blockOf(node: Node, root: Element): Node {
  let at = node.parentElement;
  while (at && at !== root && !BLOCKS.has(at.localName) && !at.classList.contains('math-inline-error')) {
    at = at.parentElement;
  }
  return at ?? root;
}

// Matches come in order, so each search starts at the node where the last match began.
function piecer(run: Text[]): (from: number, to: number) => Match {
  let first = 0;
  let firstStart = 0;
  return (from, to) => {
    while (first < run.length - 1 && firstStart + run[first].data.length <= from) {
      firstStart += run[first].data.length;
      first += 1;
    }
    const pieces: Match = [];
    for (let i = first, start = firstStart; i < run.length && start < to; i++) {
      const end = start + run[i].data.length;
      if (end > from && end > start) {
        pieces.push({ node: run[i], from: Math.max(from, start) - start, to: Math.min(to, end) - start });
      }
      start = end;
    }
    return pieces;
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
