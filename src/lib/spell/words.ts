import { syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';
import { splitFrontMatter } from '../render/frontMatter';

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
  const start = Math.max(doc.lineAt(clamp(from, doc.length)).from, frontMatterEnd(doc));
  const end = Math.min(doc.lineAt(clamp(parsedTo, doc.length)).to, tree.length);
  if (start >= end || from >= parsedTo) return { words: [], parsedTo };

  // Blank skipped nodes and marks so that `_important_` gives "important" (Ruling 27).
  const blanks: Array<[number, number]> = [];
  tree.iterate({
    from: start,
    to: end,
    enter(node) {
      if (SKIPPED.has(node.name) || node.name.endsWith('Mark')) {
        blanks.push([Math.max(node.from, start), Math.min(node.to, end)]);
        return false;
      }
    },
  });
  const text = blankOut(doc.sliceString(start, end), blanks, start);

  const words: Word[] = [];
  for (const [index, word] of splitWords(text)) {
    const wordFrom = start + index;
    const wordTo = wordFrom + word.length;
    if (wordTo <= from || wordFrom >= parsedTo) continue;
    if (text[index - 1] === '@' || text[index + word.length] === '@') continue;
    if (checkable(word)) words.push({ from: wordFrom, to: wordTo, word });
  }
  return { words, parsedTo };
}

/** Where the body starts after a leading front matter block, or 0 if there is none. */
export function frontMatterEnd(doc: Text): number {
  const head = doc.sliceString(0, 4);
  if (!head.startsWith('---') && !head.startsWith('\uFEFF---')) return 0;
  const src = doc.toString();
  const { yaml, body } = splitFrontMatter(src);
  // body is a suffix of src; bodyStartLine would point past the end when nothing follows.
  return yaml === null ? 0 : src.length - body.length;
}

const NOT_A_WORD = /[\d._@]/u;
const LOWER = /\p{Ll}/u;
// iPhone, JavaScript, HTMLParser; not O'Neil, where the apostrophe comes between.
const CAMEL_CASE = /\p{Ll}\p{Lu}|\p{Lu}{2}\p{Ll}/u;

function checkable(word: string): boolean {
  if ([...word].length < 2 || NOT_A_WORD.test(word)) return false;
  // No lower-case letter: ALL-CAPS, or a script without case that no dictionary here covers.
  return LOWER.test(word) && !CAMEL_CASE.test(word);
}

function blankOut(text: string, blanks: Array<[number, number]>, offset: number): string {
  if (blanks.length === 0) return text;
  const chars = text.split('');
  for (const [from, to] of blanks) chars.fill(' ', from - offset, to - offset);
  return chars.join('');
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
