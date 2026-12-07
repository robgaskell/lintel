import { EditorView } from '@codemirror/view';
import { readFocusTarget } from '../layout/DocPane.svelte';
import { openFileButton } from '../ui/EmptyState.svelte';

/** One stop of F6: the box that counts as the area, and what takes focus there. */
interface Area {
  container: Element;
  stop: HTMLElement;
  shownView?: true;
}

/**
 * Moves focus to the next (1) or previous (-1) area of the window: the toolbar, the outline,
 * the active pane's shown view and the status bar, skipping any that are not there.
 * Focus in no area goes to the shown view (Ruling 107).
 */
export function focusArea(direction: 1 | -1, root: HTMLElement, activePanelId: string | null): void {
  const areas = [toolbarArea(root), outlineArea(root), documentArea(root, activePanelId), statusArea(root)].filter(
    (area): area is Area => area !== null && usable(area.stop),
  );
  if (areas.length === 0) return;
  const focused = root.ownerDocument.activeElement;
  const current = areas.findIndex((area) => area.container.contains(focused));
  const target =
    current !== -1
      ? areas[(current + direction + areas.length) % areas.length]
      : // With no shown view, such as a pane not yet mounted, the first area that way.
        (areas.find((area) => area.shownView) ?? (direction === 1 ? areas[0] : areas[areas.length - 1]));
  focusStop(target.stop);
}

// As the app focuses a view (workspace.ts, App's focusActiveView), so no stop scrolls (Ruling 123).
function focusStop(stop: HTMLElement): void {
  const editor = stop.matches('.cm-content') ? EditorView.findFromDOM(stop) : null;
  if (editor) editor.focus();
  else stop.focus({ preventScroll: true });
}

function toolbarArea(root: HTMLElement): Area | null {
  const toolbar = root.querySelector('.window-toolbar');
  const stop = toolbar && firstControl(toolbar);
  return stop ? { container: toolbar, stop } : null;
}

// The edge and the rail count as the outline. The stop is the heading list's one tab stop, the
// current heading, so Enter goes to it; with no headings, Collapse Outline (Ruling 120).
function outlineArea(root: HTMLElement): Area | null {
  const column = root.querySelector('.outline-column');
  const nav = column?.querySelector('nav.outline');
  const rows = nav?.querySelector('.rows');
  const stop = nav ? ((rows && firstControl(rows)) ?? firstControl(nav)) : column?.querySelector<HTMLElement>('button.expand');
  return column && stop ? { container: column, stop } : null;
}

// The pane's whole group counts, so focus on its tab strip, formatting toolbar or find bar
// is in the document (Ruling 107). With no pane, the empty state stands in (Ruling 121).
function documentArea(root: HTMLElement, activePanelId: string | null): Area | null {
  const pane = [...root.querySelectorAll<HTMLElement>('[data-doc-pane]')].find(
    (el) => el.dataset.docPane === activePanelId,
  );
  if (!pane) {
    const openFile = openFileButton(root);
    const empty = openFile?.closest('.empty-state');
    return openFile && empty ? { container: empty, stop: openFile, shownView: true } : null;
  }
  // Read makes the editor inert; in Edit the preview is hidden by CSS alone, so the editor wins.
  const editor = pane.querySelector<HTMLElement>('.cm-content');
  const stop = editor && usable(editor) ? editor : readFocusTarget(pane);
  return stop ? { container: pane.closest('.dv-groupview') ?? pane, stop, shownView: true } : null;
}

// A bar with only text is focused itself, through its tabindex="-1" and name (Ruling 2).
function statusArea(root: HTMLElement): Area | null {
  const bar = root.querySelector<HTMLElement>('.status-bar') ?? root.querySelector<HTMLElement>('.notice-bar');
  return bar ? { container: bar, stop: firstControl(bar) ?? bar } : null;
}

const CONTROLS = 'button, a[href], input, select, textarea, [tabindex]';

function firstControl(area: Element): HTMLElement | null {
  const controls = area.querySelectorAll<HTMLElement>(CONTROLS);
  return [...controls].find((el) => el.tabIndex >= 0 && !el.matches(':disabled') && usable(el)) ?? null;
}

// Reads the inert property, not the attribute: jsdom does not reflect what Svelte sets (Ruling 103).
function usable(el: HTMLElement): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.hidden || node.inert || node.hasAttribute('inert')) return false;
  }
  return true;
}
