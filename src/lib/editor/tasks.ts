import { isolateHistory } from '@codemirror/commands';
import { docs } from '../docs/store.svelte';
import { taskMarkerOffsets } from '../render/markdown';
import { dispatchToDoc, mainStateFor } from './docState';
import { editorsLocked } from './setup';

/**
 * Flips the task marker at `offset` between `[ ]` and `[x]` as one undo step. Never saves.
 * False, with nothing changed, unless the doc's current text has a task marker there:
 * the preview's offset can be stale, or forged by raw HTML (v0.2.2 Ruling 6).
 */
export function toggleTask(docId: string, offset: number): boolean {
  if (!docs.has(docId) || editorsLocked()) return false;
  const before = mainStateFor(docId).doc;
  const text = before.toString();
  if (!taskMarkerOffsets(text).includes(offset)) return false;
  dispatchToDoc(docId, {
    changes: { from: offset + 1, to: offset + 2, insert: text[offset + 1] === ' ' ? 'x' : ' ' },
    // Quick toggles of one box would otherwise merge into one step.
    annotations: isolateHistory.of('full'),
  });
  return mainStateFor(docId).doc !== before;
}
