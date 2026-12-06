import { syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';
import { FENCE, OPEN_FENCE } from '../render/frontMatter';

export type Word = { from: number; to: number; word: string };

// Never prose. InlineCode has no CodeText child, so it is skipped whole (Ruling 25).
const SKIPPED = new Set([
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'InlineMath',
  'BlockMath',
  'URL',
  'Autolink',
  'LinkLabel',
  'HTMLTag',
  'HTMLBlock',
  'Comment',
  'CommentBlock',
  'ProcessingInstruction',
  'ProcessingInstructionBlock',
  'Entity',
  'Escape',
  'Emoji',
]);

/**
 * The prose words in `from`..`to`, up to the end of the parsed tree, which is `parsedTo`.
 * A word the range cuts is returned whole.
 */
export function wordsToCheck(state: EditorState, from: number, to: number): { words: Word[]; parsedTo: number } {
  const doc = state.doc;
  const tree = syntaxTree(state);
  // Past the tree's end a code fence looks like prose (Ruling 28).
  const parsedTo = Math.min(to, tree.length, doc.length);
  const start = Math.max(doc.lineAt(clamp(from, doc.length)).from, frontMatterBlock(doc)?.bodyFrom ?? 0);
  const end = Math.min(doc.lineAt(clamp(parsedTo, doc.length)).to, tree.length);
  if (start >= end || from >= parsedTo) return { words: [], parsedTo };

  // Blank skipped nodes and marks so that `_important_` gives "important" (Ruling 27).
  const blanks: Blank[] = [];
  tree.iterate({
    from: start,
    to: end,
    enter(node) {
      // The editor has no footnote syntax: `[^note]` parses as a Link (Ruling 35).
      const footnote = node.name === 'Link' && doc.sliceString(node.from, node.from + 2) === '[^';
      const mark = node.name.endsWith('Mark');
      if (footnote || mark || SKIPPED.has(node.name)) {
        const kind = WORDLIKE.has(node.name) ? WORDLIKE_KIND : mark || JOINS_A_WORD.has(node.name) ? JOINS : 0;
        blanks.push({ from: Math.max(node.from, start) - start, to: Math.min(node.to, end) - start, kind });
        return false;
      }
    },
  });
  const text = blankOut(doc.sliceString(start, end), blanks);
  const joins = new Uint8Array(text.length);
  for (const b of blanks) if (b.kind) joins.fill(b.kind, b.from, b.to);

  const words: Word[] = [];
  for (const [index, word] of splitWords(text)) {
    const wordFrom = start + index;
    const wordTo = wordFrom + word.length;
    if (wordTo <= from || wordFrom >= parsedTo) continue;
    if (text[index - 1] === '@' || text[index + word.length] === '@') continue;
    // `caf&eacute;` or `isn\'t` would give a fragment such as "caf" (Ruling 32).
    if (letterAcross(text, joins, index - 1, -1) || letterAcross(text, joins, index + word.length, 1)) continue;
    if (checkable(word)) words.push({ from: wordFrom, to: wordTo, word });
  }
  return { words, parsedTo };
}

/** A leading front matter block. `close` is the line number of its closing fence. */
export interface FrontMatterBlock {
  close: number;
  yamlFrom: number;
  yamlTo: number;
  bodyFrom: number;
}

/** The front matter block at the top of `doc`, or null if there is none or it never closes. */
export function frontMatterBlock(doc: Text): FrontMatterBlock | null {
  if (!OPEN_FENCE.test(doc.line(1).text)) return null;
  // Walks only to the closing fence, as this runs on every check.
  for (let close = 2; close <= doc.lines; close++) {
    if (!FENCE.test(doc.line(close).text)) continue;
    const yamlFrom = doc.line(2).from;
    return {
      close,
      yamlFrom,
      yamlTo: close === 2 ? yamlFrom : doc.line(close - 1).to,
      bodyFrom: close < doc.lines ? doc.line(close + 1).from : doc.length,
    };
  }
  return null;
}

const NOT_A_WORD = /[\d._@]/u;
const LOWER = /\p{Ll}/u;
// iPhone, JavaScript, HTMLParser; not O'Neil, where the apostrophe comes between.
// THe and TOday are typos, so a run of capitals needs three (Ruling 34).
const CAMEL_CASE = /\p{Ll}\p{Lu}|\p{Lu}{3}\p{Ll}/u;

function checkable(word: string): boolean {
  if ([...word].length < 2 || NOT_A_WORD.test(word)) return false;
  // No lower-case letter: ALL-CAPS, or a script without case that no dictionary here covers.
  return LOWER.test(word) && !CAMEL_CASE.test(word);
}

type Blank = { from: number; to: number; kind: number };

// Blanks that can sit inside a word, unlike code or a URL. An entity may itself be a letter,
// and `$n$th` reads as one word.
const JOINS_A_WORD = new Set(['Escape', 'HTMLTag']);
const WORDLIKE = new Set(['Entity', 'InlineMath']);
const JOINS = 1;
const WORDLIKE_KIND = 2;
const LETTER = /[\p{L}\p{M}\p{N}]/u;

function blankOut(text: string, blanks: Blank[]): string {
  if (blanks.length === 0) return text;
  const chars = text.split('');
  for (const { from, to } of blanks) chars.fill(' ', from, to);
  return chars.join('');
}

// Whether a run of joining blanks starts at `pos` with an entity or maths in it, or a letter past it.
function letterAcross(text: string, joins: Uint8Array, pos: number, step: 1 | -1): boolean {
  let i = pos;
  for (; i >= 0 && i < text.length && joins[i]; i += step) if (joins[i] === WORDLIKE_KIND) return true;
  if (i === pos || i < 0 || i >= text.length) return false;
  const code = step === 1 ? text.codePointAt(i)! : codePointBefore(text, i + 1);
  return LETTER.test(String.fromCodePoint(code));
}

function codePointBefore(text: string, end: number): number {
  const low = text.charCodeAt(end - 1);
  const isLowSurrogate = low >= 0xdc00 && low <= 0xdfff;
  return isLowSurrogate && end >= 2 ? text.codePointAt(end - 2)! : low;
}

let segmenter: Intl.Segmenter | undefined;

// Old WebKitGTK has no Intl.Segmenter: split on letter runs joined by an apostrophe or dot (Ruling 31).
const FALLBACK = /[\p{L}\p{M}\p{N}_]+(?:['’.][\p{L}\p{M}\p{N}_]+)*/gu;

function* splitWords(text: string): Generator<[number, string]> {
  if (typeof Intl.Segmenter !== 'function') {
    for (const match of text.matchAll(FALLBACK)) yield [match.index, match[0]];
    return;
  }
  segmenter ??= new Intl.Segmenter('en', { granularity: 'word' });
  for (const s of segmenter.segment(text)) if (s.isWordLike) yield [s.index, s.segment];
}

function clamp(pos: number, max: number): number {
  return Math.min(Math.max(pos, 0), max);
}
