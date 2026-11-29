import { rangeOf, type Match } from './findText';

/** Shows a find bar's matches on the page, the current one styled apart. */
export interface FindPaint {
  /**
   * Replaces the matches shown; none is current until `select`. Find `matches` after clear():
   * the <mark> fallback replaces the text nodes that matches found before it point at.
   */
  show(matches: Match[]): void;
  /** Makes match `index` the current one; -1 for none. */
  select(index: number): void;
  currentRange(): Range | null;
  clear(): void;
}

/** Uses the CSS Custom Highlight API where the webview has it, else <mark> elements. */
export function createFindPaint(root: HTMLElement): FindPaint {
  return hasHighlightApi() ? new HighlightPaint(root) : new MarkPaint();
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

// One range per piece, not one over the whole match: WebKit painted a range over inline
// formatting unevenly (v0.2.1 Ruling 17).
class HighlightPaint implements FindPaint {
  private matches: Match[] = [];
  private pieces: Range[][] = [];
  private current = -1;

  constructor(private root: HTMLElement) {}

  show(matches: Match[]): void {
    this.clear();
    this.matches = matches;
    this.pieces = matches.map((match) => match.map((piece) => rangeOf([piece])));
    const { all } = sharedHighlights();
    for (const ranges of this.pieces) for (const range of ranges) all.add(range);
  }

  select(index: number): void {
    const { all, current } = sharedHighlights();
    const moved = [...(this.pieces[this.current] ?? []), ...(this.pieces[index] ?? [])];
    for (const range of this.pieces[this.current] ?? []) {
      current.delete(range);
      all.add(range);
    }
    this.current = index;
    for (const range of this.pieces[index] ?? []) {
      all.delete(range);
      current.add(range);
    }
    if (moved.length > 0) repaint(this.root);
  }

  currentRange(): Range | null {
    const match = this.matches[this.current];
    return match ? rangeOf(match) : null;
  }

  clear(): void {
    if (this.pieces.length === 0) return;
    const { all, current } = sharedHighlights();
    for (const ranges of this.pieces) {
      for (const range of ranges) {
        all.delete(range);
        current.delete(range);
      }
    }
    this.matches = [];
    this.pieces = [];
    this.current = -1;
    repaint(this.root);
  }
}

const repainting = new WeakMap<HTMLElement, number>();

// WebKit repaints only the text when a range leaves a highlight, so the part the highlight
// drew in the gap between lines stayed on screen (v0.2.1 Ruling 25). A frame at an opacity
// just under 1 repaints all of `el`.
function repaint(el: HTMLElement): void {
  const run = (repainting.get(el) ?? 0) + 1;
  repainting.set(el, run);
  el.style.opacity = '0.999';
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (repainting.get(el) !== run) return;
      el.style.removeProperty('opacity');
      if (el.getAttribute('style') === '') el.removeAttribute('style');
    }),
  );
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
