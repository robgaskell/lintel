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
 * shows a notice saying why it could not. True when it selected a word.
 */
export async function nextMisspelling(view: EditorView): Promise<boolean> {
  // From the selection's end, so the next press moves past the word just selected (Ruling 60).
  const result = await findNextMisspelling(view, view.state.selection.main.to);
  if (result.kind !== 'found') {
    showNotice(noticeFor(result, view));
    return false;
  }
  // Select first: the card closes on any change of selection.
  view.dispatch({ selection: { anchor: result.from, head: result.to } });
  openCardAtCursor(view);
  return true;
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
