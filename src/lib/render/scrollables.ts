import { a11yStrings } from '../a11y/strings';

// Which attributes markScrollables added, so it takes back only its own. A document cannot
// write data- attributes (Ruling 87), so it cannot forge this one.
const ADDED = 'data-scroll-marks';

/**
 * Makes each table, code block, diagram and display formula wider than its box a tab stop, so a
 * keyboard can scroll it. One that fits again loses what this added, once it loses focus.
 */
export function markScrollables(root: HTMLElement): void {
  for (const [el, marks] of scrollables(root)) {
    if (el.scrollWidth > el.clientWidth) mark(el, marks);
    // Taking the tab stop from a focused block would drop focus to the page.
    else if (!el.contains(document.activeElement)) unmark(el);
  }
}

/**
 * Wraps each table not yet in a .table-scroll, such as one the document wrote as HTML,
 * so every table scrolls in its own box. A line number moves to the wrapper, for scroll sync.
 */
export function wrapTables(root: ParentNode): void {
  for (const table of root.querySelectorAll('table')) {
    if (table.parentElement?.classList.contains('table-scroll')) continue;
    const wrapper = table.ownerDocument.createElement('div');
    wrapper.className = 'table-scroll';
    const line = table.getAttribute('data-source-line');
    if (line !== null) {
      wrapper.setAttribute('data-source-line', line);
      table.removeAttribute('data-source-line');
    }
    table.replaceWith(wrapper);
    wrapper.append(table);
  }
}

/** Whether `target` is in a block markScrollables marked. */
export function inMarkedBlock(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${ADDED}]`) !== null;
}

/** Takes every mark out of a copy that is not on screen, such as the print copy. */
export function unmarkScrollables(root: ParentNode): void {
  for (const el of root.querySelectorAll(`[${ADDED}]`)) unmark(el);
}

function scrollables(root: HTMLElement): [Element, Record<string, string>][] {
  const found: [Element, Record<string, string>][] = [];
  // A document can write this class too; around a table it gains nothing it could not write itself.
  for (const el of root.querySelectorAll('.table-scroll')) {
    if (hasChild(el, 'table')) found.push([el, { tabindex: '0', role: 'region', 'aria-label': a11yStrings.table }]);
  }
  // Fenced and indented code only: a diagram's source and an error's detail are not code.
  for (const el of root.querySelectorAll('pre')) {
    if (hasChild(el, 'code')) found.push([el, { tabindex: '0', role: 'region', 'aria-label': a11yStrings.code }]);
  }
  // Already an image with a name and description (M4.1); it needs only the tab stop.
  for (const el of root.querySelectorAll('.mermaid-diagram')) found.push([el, { tabindex: '0' }]);
  // KaTeX's MathML names a formula (Ruling 189).
  for (const el of root.querySelectorAll('.math-display')) found.push([el, { tabindex: '0' }]);
  return found;
}

// Not :has(), which older WebKitGTK builds on Linux lack.
function hasChild(el: Element, name: string): boolean {
  return [...el.children].some((child) => child.localName === name);
}

function mark(el: Element, marks: Record<string, string>) {
  if (el.hasAttribute(ADDED)) return;
  const added = Object.keys(marks).filter((name) => !el.hasAttribute(name));
  for (const name of added) el.setAttribute(name, marks[name]!);
  el.setAttribute(ADDED, added.join(' '));
}

function unmark(el: Element) {
  const added = el.getAttribute(ADDED);
  if (added === null) return;
  for (const name of added.split(' ').filter(Boolean)) el.removeAttribute(name);
  el.removeAttribute(ADDED);
}
