import { isolateHistory } from '@codemirror/commands';
import { docs } from '../docs/store.svelte';
import { taskMarkerOffsets } from '../render/markdown';
import { dispatchToDoc, mainStateFor } from './docState';
import { editorsLocked } from './setup';

/**
 * Flips the task marker at `offset` between `[ ]` and `[x]` as one undo step. Never saves.
 * `renderedText` is the text the clicked box was rendered from. False, with nothing changed,
 * unless the doc still has that box's line, unchanged, at the same place, and it is a task.
 */
export function toggleTask(docId: string, offset: number, renderedText: string): boolean {
  if (!docs.has(docId) || editorsLocked()) return false;
  const before = mainStateFor(docId).doc;
  const text = before.toString();
  // The preview re-renders after a debounce, so a line move can put another task at this offset.
  if (lineAt(text, offset) !== lineAt(renderedText, offset)) return false;
  if (!taskMarkerOffsets(text).includes(offset)) return false;
  dispatchToDoc(docId, {
    changes: { from: offset + 1, to: offset + 2, insert: text[offset + 1] === ' ' ? 'x' : ' ' },
    // Quick toggles of one box would otherwise merge into one step.
    annotations: isolateHistory.of('full'),
  });
  return mainStateFor(docId).doc !== before;
}

// The line around `offset`, with where it starts.
function lineAt(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const end = text.indexOf('\n', offset);
  return `${start}:${text.slice(start, end === -1 ? text.length : end)}`;
}
