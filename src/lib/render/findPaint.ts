import { rangeOf, type Match } from './findText';

/** Shows a find bar's matches on the page, the current one styled apart. */
export interface FindPaint {
  /** Replaces the matches shown; none is current until `select`. */
  show(matches: Match[]): void;
  /** Makes match `index` the current one; -1 for none. */
  select(index: number): void;
  currentRange(): Range | null;
  clear(): void;
}

/** Uses the CSS Custom Highlight API where the webview has it, else <mark> elements. */
export function createFindPaint(): FindPaint {
  return hasHighlightApi() ? new HighlightPaint() : new MarkPaint();
}

export const MATCH_HIGHLIGHT = 'lintel-find';
export const CURRENT_HIGHLIGHT = 'lintel-find-current';

function hasHighlightApi(): boolean {
  return typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights !== undefined;
}

// Every bar in the window shares the two named highlights; each adds and removes only its own ranges.
function sharedHighlights(): { all: Highlight; current: Highlight } {
  let all = CSS.highlights.get(MATCH_HIGHLIGHT);
  let current = CSS.highlights.get(CURRENT_HIGHLIGHT);
  if (!all) CSS.highlights.set(MATCH_HIGHLIGHT, (all = new Highlight()));
  if (!current) CSS.highlights.set(CURRENT_HIGHLIGHT, (current = new Highlight()));
  return { all, current };
}

class HighlightPaint implements FindPaint {
  private ranges: Range[] = [];
  private current = -1;

  show(matches: Match[]): void {
    this.clear();
    this.ranges = matches.map(rangeOf);
    const { all } = sharedHighlights();
    for (const range of this.ranges) all.add(range);
  }

  select(index: number): void {
    const { all, current } = sharedHighlights();
    const before = this.ranges[this.current];
    if (before) {
      current.delete(before);
      all.add(before);
    }
    this.current = index;
    const after = this.ranges[index];
    if (after) {
      all.delete(after);
      current.add(after);
    }
  }

  currentRange(): Range | null {
    return this.ranges[this.current] ?? null;
  }

  clear(): void {
    const { all, current } = sharedHighlights();
    for (const range of this.ranges) {
      all.delete(range);
      current.delete(range);
    }
    this.ranges = [];
    this.current = -1;
  }
}

class MarkPaint implements FindPaint {
  // Each wrapped text node, kept whole, and the nodes that stand in for it.
  private wrapped: { original: Text; parts: Node[] }[] = [];
  private marks: HTMLElement[][] = [];
  private current = -1;

  show(matches: Match[]): void {
    this.clear();
    const byNode = new Map<Text, { from: number; to: number; match: number }[]>();
    matches.forEach((match, index) => {
      for (const { node, from, to } of match) {
        const pieces = byNode.get(node) ?? [];
        pieces.push({ from, to, match: index });
        byNode.set(node, pieces);
      }
    });
    this.marks = matches.map(() => []);
    for (const [node, pieces] of byNode) {
      const parts: Node[] = [];
      let at = 0;
      for (const { from, to, match } of pieces) {
        if (from > at) parts.push(document.createTextNode(node.data.slice(at, from)));
        const mark = document.createElement('mark');
        mark.className = MATCH_HIGHLIGHT;
        mark.textContent = node.data.slice(from, to);
        parts.push(mark);
        this.marks[match].push(mark);
        at = to;
      }
      if (at < node.data.length) parts.push(document.createTextNode(node.data.slice(at)));
      node.replaceWith(...parts);
      this.wrapped.push({ original: node, parts });
    }
  }

  select(index: number): void {
    for (const mark of this.marks[this.current] ?? []) mark.classList.remove('current');
    this.current = index;
    for (const mark of this.marks[index] ?? []) mark.classList.add('current');
  }

  currentRange(): Range | null {
    const marks = this.marks[this.current];
    if (!marks?.length) return null;
    const range = document.createRange();
    range.setStartBefore(marks[0]);
    range.setEndAfter(marks[marks.length - 1]);
    return range;
  }

  // The original node goes back in place of its parts, so the DOM is exactly as it was.
  // A re-render may have dropped them already; putting it back into a detached tree is harmless.
  clear(): void {
    for (const { original, parts } of this.wrapped) {
      parts[0].parentNode?.insertBefore(original, parts[0]);
      for (const part of parts) part.parentNode?.removeChild(part);
    }
    this.wrapped = [];
    this.marks = [];
    this.current = -1;
  }
}
