import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, type ChangeSpec, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { SpellLang } from '../ipc';
import { parseFrontMatter, splitFrontMatter } from '../render/frontMatter';
import { docLangOf } from './language';

const OPEN_FENCE = /^\uFEFF?---[ \t]*$/;
const CLOSE_FENCE = /^---[ \t]*$/;
// A top-level `lang` key in any case, plain or quoted (Ruling 97).
const LANG_KEY = /^(["']?)lang\1[ \t]*:(?=[ \t]|$)/i;
// A line that carries on the value above it: indented, or a list item, which YAML lets sit at column 0.
const CONTINUES = /^(?:[ \t]|-(?:[ \t]|$))/;

/**
 * Writes `lang: <code>` into the front matter, adding a block if there is none. Null removes
 * the key's line, and the block if nothing else is left in it. One Undo step. False, with no
 * change, when the editor is locked or the front matter cannot be edited safely.
 */
export function setDocumentLang(view: EditorView, lang: SpellLang | null): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const specs = langChanges(state.doc, lang, state.lineBreak);
  if (specs === null) return false;
  const changes = ChangeSet.of(specs, state.doc.length, state.lineBreak);
  const before = state.doc.toString();
  const after = changes.apply(state.doc).toString();
  // No edit is due only if the document already says it; `? lang` is a key the lines miss.
  if (after === before) return docLangOf(before) === lang;
  if (!readsAsMeant(before, after, lang)) return false;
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
  const opened = OPEN_FENCE.test(doc.line(1).text);
  const close = opened ? closingFence(doc) : null;
  // Ruling 104: an opening --- with no closing --- (a Pandoc `...` closer, say) is left alone.
  if (opened && close === null) return null;
  if (close === null) {
    const bom = doc.sliceString(0, 1) === '\uFEFF' ? 1 : 0;
    return lang === null ? [] : [{ from: bom, insert: `---${lineBreak}${line}${lineBreak}---${lineBreak}` }];
  }
  const yaml = close === 2 ? '' : doc.sliceString(doc.line(2).from, doc.line(close - 1).to);
  if (parseFrontMatter(yaml).frontMatterError !== null) return null;

  const keys: { n: number; valueEnd: number }[] = [];
  for (let n = 2; n < close; n++) {
    if (!LANG_KEY.test(doc.line(n).text)) continue;
    const valueEnd = langValueEnd(doc, n, close);
    if (valueEnd === null) return null;
    keys.push({ n, valueEnd });
  }
  // Only the key's own line goes; a second lang key in another case goes too.
  const remove = keys.map(({ n }) => ({ from: doc.line(n).from, to: doc.line(n + 1).from }));
  if (lang !== null) {
    if (keys.length === 0) return [{ from: doc.line(close).from, insert: line + lineBreak }];
    // The value's trailing comment stays.
    return [{ from: doc.line(keys[0].n).from, to: keys[0].valueEnd, insert: line }, ...remove.slice(1)];
  }
  if (keys.length === 0) return [];
  for (let n = 2; n < close; n++) {
    if (!keys.some((key) => key.n === n) && doc.line(n).text.trim() !== '') return remove;
  }
  // Nothing left but blank lines: the whole block goes, keeping a BOM.
  const from = doc.line(1).text.startsWith('\uFEFF') ? 1 : 0;
  return [{ from, to: close < doc.lines ? doc.line(close + 1).from : doc.length }];
}

// The line number of the block's closing `---`, or null when there is none.
function closingFence(doc: Text): number | null {
  for (let n = 2; n <= doc.lines; n++) {
    if (CLOSE_FENCE.test(doc.line(n).text)) return n;
  }
  return null;
}

// Where the value on lang line `n` ends, before any comment; null when the value runs past its line.
function langValueEnd(doc: Text, n: number, close: number): number | null {
  const line = doc.line(n);
  const keyEnd = LANG_KEY.exec(line.text)![0].length;
  const rest = line.text.slice(keyEnd);
  const value = rest.trimStart();
  const valueStart = line.from + keyEnd + (rest.length - value.length);
  let length: number | null = null; // null: no value
  if (/^[|>]/.test(value)) return null;
  if (value.startsWith('"') || value.startsWith("'")) {
    length = quotedEnd(value);
    if (length === null) return null;
  } else if (value !== '' && !value.startsWith('#')) length = value.split(/[ \t]#/)[0].trimEnd().length;
  for (let m = n + 1; m < close; m++) {
    const text = doc.line(m).text;
    if (text.trim() === '' || text.trimStart().startsWith('#')) continue;
    if (CONTINUES.test(text)) return null;
    break;
  }
  // An empty value ends at the colon, so the space before a comment stays.
  return length === null ? line.from + keyEnd : valueStart + length;
}

// The length of a quoted value that closes on its line with nothing but a comment after, else null.
function quotedEnd(value: string): number | null {
  const quote = value[0];
  for (let i = 1; i < value.length; i++) {
    if (quote === '"' && value[i] === '\\') {
      i++;
      continue;
    }
    if (value[i] !== quote) continue;
    if (quote === "'" && value[i + 1] === "'") {
      i++;
      continue;
    }
    const after = value.slice(i + 1);
    return after.trim() === '' || /^[ \t]+#/.test(after) ? i + 1 : null;
  }
  return null;
}

// The line rules can misread YAML. Refuses an edit after which docLangOf does not read back
// `lang`, the front matter does not parse, or any other top-level key's value differs.
function readsAsMeant(before: string, after: string, lang: SpellLang | null): boolean {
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
