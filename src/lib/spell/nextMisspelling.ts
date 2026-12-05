import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { openCardAtCursor } from '../editor/issueCard';
import { findNextMisspelling, spellingIsOn, type NextMisspelling } from './spellExtension';
import { spellStrings } from './strings';

let showNotice: (text: string) => void = () => {};

/** Where this window shows why Next Misspelling selected no word. */
export function setSpellNoticeShower(show: (text: string) => void): void {
  showNotice = show;
}

/**
 * Edit > Spelling > Next Misspelling: selects the next misspelt word and opens its card, or
 * shows a notice saying why it could not. True when it selected a word. `shown` says whether
 * the editor is still on screen when the search ends.
 */
export async function nextMisspelling(view: EditorView, shown: () => boolean = () => true): Promise<boolean> {
  // A press while this editor's search runs is dropped, so the selection moves once (Ruling 90).
  if (searching.has(view)) return false;
  searching.add(view);
  const before = view.state;
  let result: NextMisspelling;
  try {
    // From the selection's end, so the next press moves past the word just selected (Ruling 60).
    result = await findNextMisspelling(view, before.selection.main.to);
  } finally {
    searching.delete(view);
  }
  if (movedOn(view, before, shown)) return false;
  if (result.kind !== 'found') {
    showNotice(noticeFor(result, view));
    return false;
  }
  // Select first: the card closes on any change of selection.
  view.dispatch({ selection: { anchor: result.from, head: result.to } });
  openCardAtCursor(view);
  return true;
}

const searching = new WeakSet<EditorView>();

// The user went elsewhere during the search: closed or hid the editor, or moved the
// selection without typing (Ruling 90). An edit alone is fine, as the search maps through it.
function movedOn(view: EditorView, before: EditorState, shown: () => boolean): boolean {
  if (!view.dom.isConnected || !shown()) return true;
  return view.state.doc === before.doc && !view.state.selection.eq(before.selection);
}

function noticeFor(result: Exclude<NextMisspelling, { kind: 'found' }>, view: EditorView): string {
  switch (result.kind) {
    // findNextMisspelling also says none when spelling is off (Ruling 89).
    case 'none':
      return spellingIsOn(view.state) ? spellStrings.noMoreMisspellings : spellStrings.spellingOff;
    case 'busy':
      return spellStrings.searchBusy;
    case 'failed':
      return spellStrings.searchFailed;
    case 'unfinished':
      return spellStrings.searchUnfinished;
  }
}
