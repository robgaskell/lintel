import { afterEach, describe, expect, it, vi } from 'vitest';
import { undo, undoDepth } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { createDoc, hasUnsavedEdits, type DocState } from '../docs/store.svelte';
import { writeTextFile } from '../ipc';
import { closeFollower, followDoc, mainStateFor } from './docState';
import { editorExtensions, runHistoryCommand } from './setup';
import { setEditorsLocked } from './views';
import { toggleTask } from './tasks';

// Spied, so a test can show no save ran.
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  writeTextFile: vi.fn(async () => 'h'),
}));

const open: EditorView[] = [];

afterEach(() => {
  setEditorsLocked(false);
  for (const view of open.splice(0)) closeFollower(view);
});

function docWith(text: string, views = 1): { doc: DocState; views: EditorView[] } {
  const doc = createDoc({ path: null, raw: text, hash: '', mode: 'read' });
  const made = Array.from({ length: views }, () => followDoc(doc, document.body, editorExtensions()));
  open.push(...made);
  return { doc, views: made };
}

describe('toggleTask (v0.2.2 M1.3)', () => {
  it('turns [ ] into [x] and back', () => {
    const { doc } = docWith('- [ ] a\n');

    expect(toggleTask(doc.id, 2)).toBe(true);
    expect(doc.text).toBe('- [x] a\n');
    expect(toggleTask(doc.id, 2)).toBe(true);
    expect(doc.text).toBe('- [ ] a\n');
  });

  it('makes each toggle one undo step, marks the doc unsaved, and never saves', () => {
    const { doc, views } = docWith('- [ ] a\n- [X] b\n');
    views[0].dispatch({ changes: { from: 7, insert: 'h' }, userEvent: 'input.type' });

    // Quick toggles of one box, which history would otherwise merge.
    for (let i = 0; i < 3; i++) toggleTask(doc.id, 2);
    toggleTask(doc.id, 11);

    expect(doc.text).toBe('- [x] ah\n- [ ] b\n');
    expect(hasUnsavedEdits(doc)).toBe(true);
    expect(undoDepth(mainStateFor(doc.id))).toBe(5);
    runHistoryCommand(views[0], undo);
    expect(doc.text).toBe('- [x] ah\n- [X] b\n');
    runHistoryCommand(views[0], undo);
    expect(doc.text).toBe('- [ ] ah\n- [X] b\n');
    expect(writeTextFile).not.toHaveBeenCalled();
  });

  it('shows the change in every view of the doc', () => {
    const { doc, views } = docWith('- [ ] a\n', 2);

    toggleTask(doc.id, 2);

    expect(views.map((view) => view.state.doc.toString())).toEqual(['- [x] a\n', '- [x] a\n']);
  });

  it('toggles nested, *, +, numbered and quoted items, after front matter', () => {
    const src = '---\nt: 1\n---\n- [ ] a\n  - [ ] b\n\n* [ ] c\n\n+ [ ] d\n\n1. [ ] e\n\n> - [ ] f\n';
    const { doc } = docWith(src);
    const offsets = [...src.matchAll(/\[ \]/g)].map((m) => m.index);

    expect(offsets.map((at) => toggleTask(doc.id, at))).toEqual(Array(6).fill(true));
    expect(doc.text).toBe(src.replaceAll('[ ]', '[x]'));
  });

  it('refuses, changing nothing, where the text is not a task marker in a list item', () => {
    const src = '- [ ] a\n\ntext [ ] b\n\n```\n- [ ] code\n```\n\n    - [ ] indented\n\n- [ ]\n';
    const { doc } = docWith(src);
    const offsets = [...src.matchAll(/\[ \]/g)].map((m) => m.index).slice(1);

    expect(offsets).toHaveLength(4);
    for (const at of [...offsets, 0, 3, -1, 1.5, src.length, Number.NaN]) expect(toggleTask(doc.id, at)).toBe(false);
    expect(doc.text).toBe(src);
  });

  it('refuses a stale offset once the text has moved', () => {
    const { doc, views } = docWith('- [ ] a\n');
    views[0].dispatch({ changes: { from: 0, insert: 'x' } });

    expect(toggleTask(doc.id, 2)).toBe(false);
    expect(doc.text).toBe('x- [ ] a\n');
  });

  it('refuses for an unknown doc and while editors are locked', () => {
    const { doc } = docWith('- [ ] a\n');

    expect(toggleTask('no-such-doc', 2)).toBe(false);
    setEditorsLocked(true);
    expect(toggleTask(doc.id, 2)).toBe(false);
    expect(doc.text).toBe('- [ ] a\n');
  });
});
