import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, type ChangeSpec, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { SpellLang } from '../ipc';
import { parseFrontMatter, splitFrontMatter } from '../render/frontMatter';
import { docLangOf } from './language';

const OPEN_FENCE = /^﻿?---[ \t]*$/;
const CLOSE_FENCE = /^---[ \t]*$/;
// A top-level `lang` key in any case, plain or quoted (Ruling 97).
const LANG_KEY = /^(["']?)lang\1[ \t]*:(?:[ \t]|$)/i;
// Lines that still belong to the value above them: indented, blank, or a top-level list item.
const CONTINUES = /^(?:[ \t]|-(?:[ \t]|$)|$)/;

/**
 * Writes `lang: <code>` into the front matter, adding a block if there is none. Null removes
 * the key, and the block if nothing else is left in it. One Undo step. False, with no change,
 * when the editor is locked or the front matter does not parse.
 */
export function setDocumentLang(view: EditorView, lang: SpellLang | null): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const specs = langChanges(state.doc, lang, state.lineBreak);
  if (specs === null) return false;
  const changes = ChangeSet.of(specs, state.doc.length, state.lineBreak);
  const before = state.doc.toString();
  const after = changes.apply(state.doc).toString();
  if (after === before) return true;
  if (!keepsOtherKeys(before, after, lang)) return false;
  view.dispatch({
    changes,
    // Text typed at the top stays in front of the cursor, not behind a new block.
    selection: state.selection.map(changes, 1),
    userEvent: 'input',
    annotations: isolateHistory.of('full'),
  });
  return true;
}

function langChanges(doc: Text, lang: SpellLang | null, lineBreak: string): ChangeSpec[] | null {
  const line = `lang: ${lang}`;
  const close = closingFence(doc);
  if (close === null) {
    const bom = doc.sliceString(0, 1) === '﻿' ? 1 : 0;
    return lang === null ? [] : [{ from: bom, insert: `---${lineBreak}${line}${lineBreak}---${lineBreak}` }];
  }
  const yaml = close === 2 ? '' : doc.sliceString(doc.line(2).from, doc.line(close - 1).to);
  if (parseFrontMatter(yaml).frontMatterError !== null) return null;

  const entries = langEntries(doc, close);
  // Each entry goes with its line break; a second lang key in another case goes too.
  const remove = entries.map(({ first, last }) => ({ from: doc.line(first).from, to: doc.line(last + 1).from }));
  if (lang !== null) {
    if (entries.length === 0) return [{ from: doc.line(close).from, insert: line + lineBreak }];
    const { first, last } = entries[0];
    return [{ from: doc.line(first).from, to: doc.line(last).to, insert: line }, ...remove.slice(1)];
  }
  if (entries.length === 0) return [];
  const removed = (n: number) => entries.some(({ first, last }) => n >= first && n <= last);
  for (let n = 2; n < close; n++) {
    if (!removed(n) && doc.line(n).text.trim() !== '') return remove;
  }
  // Nothing left but blank lines: the whole block goes, keeping a BOM.
  const from = doc.line(1).text.startsWith('﻿') ? 1 : 0;
  return [{ from, to: close < doc.lines ? doc.line(close + 1).from : doc.length }];
}

// The line number of the block's closing `---`, or null when the document has no block.
function closingFence(doc: Text): number | null {
  if (!OPEN_FENCE.test(doc.line(1).text)) return null;
  for (let n = 2; n <= doc.lines; n++) {
    if (CLOSE_FENCE.test(doc.line(n).text)) return n;
  }
  return null;
}

// Each top-level lang key's first and last line, inside the block that ends at `close`.
function langEntries(doc: Text, close: number): { first: number; last: number }[] {
  const entries: { first: number; last: number }[] = [];
  for (let n = 2; n < close; n++) {
    if (!LANG_KEY.test(doc.line(n).text)) continue;
    let last = n;
    for (let m = n + 1; m < close && CONTINUES.test(doc.line(m).text); m++) {
      // A blank line counts only when more of the value follows it.
      if (doc.line(m).text.trim() !== '') last = m;
    }
    entries.push({ first: n, last });
    n = last;
  }
  return entries;
}

// Line rules can misread YAML, such as a quoted value over several lines; the parse is the check.
function keepsOtherKeys(before: string, after: string, lang: SpellLang | null): boolean {
  if (docLangOf(after) !== lang) return false;
  const was = frontMatterOf(before);
  const now = frontMatterOf(after);
  if (!was || !now) return false;
  try {
    return JSON.stringify(withoutLang(was)) === JSON.stringify(withoutLang(now));
  } catch {
    return false;
  }
}

function frontMatterOf(text: string): Record<string, unknown> | null {
  const { yaml } = splitFrontMatter(text);
  return yaml === null ? {} : parseFrontMatter(yaml).frontMatter;
}

function withoutLang(frontMatter: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(frontMatter).filter(([key]) => key.toLowerCase() !== 'lang'));
}
