import { StateEffect, StateField } from '@codemirror/state';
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
  if (view.state.field(selectionMoves, false) === undefined) {
    view.dispatch({ effects: StateEffect.appendConfig.of(selectionMoves) });
  }
  const movesBefore = view.state.field(selectionMoves);
  let result: NextMisspelling;
  try {
    // From the selection's end, so the next press moves past the word just selected (Ruling 60).
    result = await findNextMisspelling(view, view.state.selection.main.to);
  } finally {
    searching.delete(view);
  }
  // The user went elsewhere during the search: closed or hid the editor, or moved the
  // selection at any point, typing after it or not (Rulings 90, 94).
  if (!view.dom.isConnected || !shown()) return false;
  if (view.state.field(selectionMoves, false) !== movesBefore) return false;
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

// Counts selection moves the user or a command made; typing moves the cursor too, but as
// part of an edit, which the search maps through.
const selectionMoves = StateField.define<number>({
  create: () => 0,
  update: (moves, tr) => (tr.selection && (!tr.docChanged || tr.isUserEvent('select')) ? moves + 1 : moves),
});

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
