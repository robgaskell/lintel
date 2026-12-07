import { forEachDiagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import { openCardAtCursor } from '../editor/issueCard';
import { lintCaughtUp, lintStatus } from './lintExtension';
import { lintStrings } from './strings';

let showNotice: (text: string) => void = () => {};

/** Where this window shows why Next Lint Problem moved nowhere. */
export function setLintNoticeShower(show: (text: string) => void): void {
  showNotice = show;
}

/**
 * Edit > Lint > Next Lint Problem: puts the cursor on the first issue that starts after it,
 * wrapping to the first in the document, and opens its card. False, with a notice, when there
 * is none. `shown` says whether the editor is still on screen once the lint has caught up.
 */
export async function nextLintProblem(view: EditorView, shown: () => boolean = () => true): Promise<boolean> {
  const before = { doc: view.state.doc, selection: view.state.selection, focused: view.hasFocus };
  // Problems from older text could send the cursor to a place that is now fine.
  await lintCaughtUp(view);
  if (!view.dom.isConnected || !shown()) return false;
  // The user typed, moved or left the editor while it waited (Ruling 109).
  if (view.state.doc !== before.doc || !view.state.selection.eq(before.selection)) return false;
  if (before.focused && !view.hasFocus) return false;
  const status = lintStatus(view);
  if (status === 'off' || status === 'not-linted') {
    showNotice(status === 'off' ? lintStrings.lintOff : lintStrings.notLinted);
    return false;
  }
  const head = view.state.selection.main.head;
  const found = { first: Infinity, next: Infinity };
  forEachDiagnostic(view.state, (_diagnostic, from) => {
    found.first = Math.min(found.first, from);
    if (from > head) found.next = Math.min(found.next, from);
  });
  const target = Number.isFinite(found.next) ? found.next : found.first;
  if (!Number.isFinite(target)) {
    // Still behind after the wait, so finding none does not mean there are none.
    showNotice(status === 'behind' ? lintStrings.lintUnfinished : lintStrings.noMoreProblems);
    return false;
  }
  view.dispatch({ selection: { anchor: target }, scrollIntoView: true });
  openCardAtCursor(view);
  return true;
}
