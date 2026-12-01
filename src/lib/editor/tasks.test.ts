import { afterEach, describe, expect, it, vi } from 'vitest';
import { undo, undoDepth } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { createDoc, hasUnsavedEdits, type DocState } from '../docs/store.svelte';
import { writeTextFile } from '../ipc';
import { closeFollower, followDoc, mainStateFor } from './docState';
import { editorExtensions, runHistoryCommand } from './setup';
import { setEditorsLocked } from './views';
import { toggleTask } from './tasks';

// Spied, so a test can show no save ran. A titled doc watches its file.
vi.mock('../ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipc')>()),
  writeTextFile: vi.fn(async () => 'h'),
  watchPath: vi.fn(async () => {}),
  unwatchPath: vi.fn(async () => {}),
}));

const open: EditorView[] = [];

afterEach(() => {
  setEditorsLocked(false);
  for (const view of open.splice(0)) closeFollower(view);
});

let docCount = 0;

// Titled, so a save would write the file at once rather than ask for a name.
function docWith(text: string, views = 1): { doc: DocState; views: EditorView[] } {
  docCount += 1;
  const doc = createDoc({ path: `/notes/tasks-${docCount}.md`, raw: text, hash: 'h', mode: 'read' });
  const made = Array.from({ length: views }, () => followDoc(doc, document.body, editorExtensions()));
  open.push(...made);
  return { doc, views: made };
}

// As a click on a box rendered from the doc's current text.
function toggle(doc: DocState, offset: number): boolean {
  return toggleTask(doc.id, offset, doc.text);
}

describe('toggleTask (v0.2.2 M1.3)', () => {
  it('turns [ ] into [x] and back', () => {
    const { doc } = docWith('- [ ] a\n');

    expect(toggle(doc, 2)).toBe(true);
    expect(doc.text).toBe('- [x] a\n');
    expect(toggle(doc, 2)).toBe(true);
    expect(doc.text).toBe('- [ ] a\n');
  });

  it('makes each toggle one undo step, marks the doc unsaved, and never saves', async () => {
    const { doc, views } = docWith('- [ ] a\n- [X] b\n');
    views[0].dispatch({ changes: { from: 7, insert: 'h' }, userEvent: 'input.type' });

    // Quick toggles of one box, which history would otherwise merge.
    for (let i = 0; i < 3; i++) toggle(doc, 2);
    toggle(doc, 11);

    expect(doc.text).toBe('- [x] ah\n- [ ] b\n');
    expect(hasUnsavedEdits(doc)).toBe(true);
    expect(undoDepth(mainStateFor(doc.id))).toBe(5);
    runHistoryCommand(views[0], undo);
    expect(doc.text).toBe('- [x] ah\n- [X] b\n');
    runHistoryCommand(views[0], undo);
    expect(doc.text).toBe('- [ ] ah\n- [X] b\n');
    // A save would have written by now.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writeTextFile).not.toHaveBeenCalled();
  });

  it('shows the change in every view of the doc', () => {
    const { doc, views } = docWith('- [ ] a\n', 2);

    toggle(doc, 2);

    expect(views.map((view) => view.state.doc.toString())).toEqual(['- [x] a\n', '- [x] a\n']);
  });

  it('toggles nested, *, +, numbered and quoted items, after front matter', () => {
    const src = '---\nt: 1\n---\n- [ ] a\n  - [ ] b\n\n* [ ] c\n\n+ [ ] d\n\n1. [ ] e\n\n> - [ ] f\n';
    const { doc } = docWith(src);
    const offsets = [...src.matchAll(/\[ \]/g)].map((m) => m.index);

    expect(offsets.map((at) => toggle(doc, at))).toEqual(Array(6).fill(true));
    expect(doc.text).toBe(src.replaceAll('[ ]', '[x]'));
  });

  it('refuses, changing nothing, where the text is not a task marker in a list item', () => {
    const src = '- [ ] a\n\ntext [ ] b\n\n```\n- [ ] code\n```\n\n    - [ ] indented\n\n- [ ]\n';
    const { doc } = docWith(src);
    const offsets = [...src.matchAll(/\[ \]/g)].map((m) => m.index).slice(1);

    expect(offsets).toHaveLength(4);
    for (const at of [...offsets, 0, 3, -1, 1.5, src.length, Number.NaN]) expect(toggle(doc, at)).toBe(false);
    expect(doc.text).toBe(src);
  });

  it('refuses a stale offset once the text has moved', () => {
    const { doc, views } = docWith('- [ ] a\n');
    views[0].dispatch({ changes: { from: 0, insert: 'x' } });

    expect(toggleTask(doc.id, 2, '- [ ] a\n')).toBe(false);
    expect(doc.text).toBe('x- [ ] a\n');
  });

  it("refuses a box whose line moved since its render: Alt+Down swapped two tasks", () => {
    const rendered = '- [ ] buy milk\n- [ ] pay rent\n';
    const { doc } = docWith('- [ ] pay rent\n- [ ] buy milk\n');

    expect(toggleTask(doc.id, 2, rendered)).toBe(false);
    expect(doc.text).toBe('- [ ] pay rent\n- [ ] buy milk\n');
  });

  it("refuses a box from a render before the task's last toggle, as another pane's can be", () => {
    const { doc } = docWith('- [x] a\n');

    expect(toggleTask(doc.id, 2, '- [ ] a\n')).toBe(false);
    expect(doc.text).toBe('- [x] a\n');
  });

  it('toggles a box from an older render when only other lines changed', () => {
    const { doc } = docWith('- [ ] a\n- [ ] b, more\n');

    expect(toggleTask(doc.id, 2, '- [ ] a\n- [ ] b\n')).toBe(true);
    expect(doc.text).toBe('- [x] a\n- [ ] b, more\n');
  });

  it('refuses for an unknown doc and while editors are locked', () => {
    const { doc } = docWith('- [ ] a\n');

    expect(toggleTask('no-such-doc', 2, '- [ ] a\n')).toBe(false);
    setEditorsLocked(true);
    expect(toggle(doc, 2)).toBe(false);
    expect(doc.text).toBe('- [ ] a\n');
  });
});
