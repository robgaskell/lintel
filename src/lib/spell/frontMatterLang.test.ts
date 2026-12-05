import { afterEach, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { createDoc, docs } from '../docs/store.svelte';
import { saveStateOf } from '../docs/stats';
import { closeFollower, followDoc } from '../editor/docState';
import { editorExtensions, lockExtension, runHistoryCommand } from '../editor/setup';
import type { SpellLang } from '../ipc';
import { setDocumentLang } from './frontMatterLang';
import { docLangOf } from './language';

const views: EditorView[] = [];
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
});

function editor(doc: string, locked = false): EditorView {
  const view = new EditorView({ state: EditorState.create({ doc, extensions: [history(), lockExtension(locked)] }) });
  views.push(view);
  return view;
}

/** The text after setting `lang`, or null when the call refused. */
function after(doc: string, lang: SpellLang | null): string | null {
  const view = editor(doc);
  if (!setDocumentLang(view, lang)) return null;
  return view.state.doc.toString();
}

// [before, lang, after]: each edit spec item 7 names.
const CASES: [string, SpellLang | null, string][] = [
  ['', 'en-US', '---\nlang: en-US\n---\n'],
  ['Hello\n', 'en-US', '---\nlang: en-US\n---\nHello\n'],
  ['---\nlang: en-GB\n---\ntext', 'en-US', '---\nlang: en-US\n---\ntext'],
  ['---\nlang: "en-GB"\n---\ntext', 'en-US', '---\nlang: en-US\n---\ntext'],
  ["---\nlang: 'en-gb'\n---\ntext", 'en-US', '---\nlang: en-US\n---\ntext'],
  ['---\nLANG: en-GB\n---\ntext', 'en-US', '---\nlang: en-US\n---\ntext'],
  ['---\nLang: de\n---\ntext', 'en-GB', '---\nlang: en-GB\n---\ntext'],
  ['---\ntitle: Notes\nlang: en-GB\ntags: [a, b]\n---\ntext', 'en-US', '---\ntitle: Notes\nlang: en-US\ntags: [a, b]\n---\ntext'],
  ['---\ntitle: Notes\ntags: [a, b]\n---\ntext', 'en-US', '---\ntitle: Notes\ntags: [a, b]\nlang: en-US\n---\ntext'],
  ['---\n---\ntext', 'en-GB', '---\nlang: en-GB\n---\ntext'],
  ['---\nmeta:\n  lang: fr\n---\n', 'en-US', '---\nmeta:\n  lang: fr\nlang: en-US\n---\n'],
  ['---\nlang:\n  - en-GB\n  - fr\ntitle: x\n---\n', 'en-US', '---\nlang: en-US\ntitle: x\n---\n'],
  ['---\n"lang": en-GB\n---\n', 'en-US', '---\nlang: en-US\n---\n'],
  ['---\ntitle: Notes\nlang: en-GB\n---\ntext', null, '---\ntitle: Notes\n---\ntext'],
  ['---\nlang: en-GB\n---\ntext', null, 'text'],
  ['---\nLang: en-GB\n---', null, ''],
  ['---\nlang: en-GB\n\n---\ntext', null, 'text'],
  ['---\n# kept\nlang: en-GB\n---\ntext', null, '---\n# kept\n---\ntext'],
  ['---\nLang: fr\nlang: en-GB\ntitle: x\n---\n', null, '---\ntitle: x\n---\n'],
  ['text', null, 'text'],
  ['﻿Hello', 'en-US', '﻿---\nlang: en-US\n---\nHello'],
  ['﻿---\nlang: en-GB\n---\nx', 'en-US', '﻿---\nlang: en-US\n---\nx'],
  ['﻿---\nlang: en-GB\n---\nx', null, '﻿x'],
];

describe('setDocumentLang (spec item 7)', () => {
  it.each(CASES)('edits %j to %s', (before, lang, expected) => {
    expect(after(before, lang)).toBe(expected);
  });

  it('reads back with docLangOf the language just written, in every case', () => {
    for (const [before, lang] of CASES) {
      for (const choice of [lang, lang === 'en-GB' ? 'en-US' : 'en-GB', null] as const) {
        const text = after(before, choice);
        expect(text, `${JSON.stringify(before)} ${choice}`).not.toBeNull();
        expect(docLangOf(text!), `${JSON.stringify(before)} ${choice}`).toBe(choice);
      }
    }
  });

  it('keeps the other keys as they were', () => {
    const before = '---\ntitle: "A: B"\nlang: en-GB\nmeta:\n  owner: rob\n---\nbody';

    expect(after(before, 'en-US')).toBe('---\ntitle: "A: B"\nlang: en-US\nmeta:\n  owner: rob\n---\nbody');
  });

  it('leaves front matter that does not parse alone, and returns false', () => {
    for (const before of ['---\ntitle: [oops\n---\nbody', '---\n- a\n- b\n---\nbody', '---\nlang: a\nlang: b\n---\n']) {
      const view = editor(before);
      expect(setDocumentLang(view, 'en-US'), before).toBe(false);
      expect(view.state.doc.toString(), before).toBe(before);
    }
    expect(after('---\ntitle: [ok]\n---\nbody', 'en-US')).toBe('---\ntitle: [ok]\nlang: en-US\n---\nbody');
  });

  it('refuses in a locked editor, changing nothing', () => {
    const view = editor('text', true);

    expect(setDocumentLang(view, 'en-US')).toBe(false);
    expect(view.state.doc.toString()).toBe('text');
    expect(after('text', 'en-US')).toBe('---\nlang: en-US\n---\ntext');
  });

  it('makes no change when the document already says it', () => {
    const view = editor('---\nlang: en-US\n---\n');

    expect(setDocumentLang(view, 'en-US')).toBe(true);
    expect(undo(view)).toBe(false);
  });

  it('is one Undo step, apart from the typing before it', () => {
    const view = editor('---\ntitle: x\n---\nab');
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'c' }, userEvent: 'input.type' });

    setDocumentLang(view, 'en-GB');
    expect(view.state.doc.toString()).toBe('---\ntitle: x\nlang: en-GB\n---\nabc');
    undo(view);
    expect(view.state.doc.toString()).toBe('---\ntitle: x\n---\nabc');
  });

  it('keeps the cursor on the text it was in', () => {
    const view = editor('Hello');
    view.dispatch({ selection: { anchor: 0 } });

    setDocumentLang(view, 'en-US');
    expect(view.state.selection.main.head).toBe('---\nlang: en-US\n---\n'.length);
    expect(view.state.sliceDoc(view.state.selection.main.head)).toBe('Hello');
  });

  it('marks an open document changed, and one Undo takes it back to saved', () => {
    const doc = createDoc({ path: '/a.md', raw: 'Hello', hash: 'h', mode: 'edit' });
    const view = followDoc(doc, document.body, editorExtensions());
    try {
      expect(setDocumentLang(view, 'en-GB')).toBe(true);
      expect(doc.text).toBe('---\nlang: en-GB\n---\nHello');
      expect(saveStateOf(doc)).toBe('unsaved');

      runHistoryCommand(view, undo);
      expect([doc.text, saveStateOf(doc)]).toEqual(['Hello', 'saved']);
    } finally {
      closeFollower(view);
      docs.delete(doc.id);
    }
  });
});
