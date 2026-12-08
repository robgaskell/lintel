import { parse, YAMLParseError } from 'yaml';

/** A front matter fence line, without its line break. */
export const FENCE = /^---[ \t]*$/;
/** The opening fence, which may follow a byte order mark. */
export const OPEN_FENCE = /^\uFEFF?---[ \t]*$/;

/**
 * Splits a leading `---` … `---` YAML block from the markdown body.
 * `bodyStartLine` is the 1-based file line where the body starts.
 */
export function splitFrontMatter(src: string): { yaml: string | null; body: string; bodyStartLine: number } {
  const none = { yaml: null, body: src, bodyStartLine: 1 };
  const text = src.startsWith('﻿') ? src.slice(1) : src;
  const lines = text.split('\n');
  if (!FENCE.test(stripCR(lines[0] ?? ''))) return none;

  const close = lines.findIndex((line, i) => i > 0 && FENCE.test(stripCR(line)));
  if (close === -1) return none;

  return {
    yaml: lines.slice(1, close).join('\n').replace(/\r$/, ''),
    body: lines.slice(close + 1).join('\n'),
    bodyStartLine: close + 2,
  };
}

/**
 * Why front matter is not shown: the yaml library's own message, or a kind Lintel puts into
 * words when shown, so it follows the UI language (F10).
 */
export type FrontMatterError = { kind: 'yaml'; message: string } | { kind: 'notMapping' };

/** Parses the YAML from `splitFrontMatter`. Errors are one line, numbered by file line. */
export function parseFrontMatter(yaml: string): {
  frontMatter: Record<string, unknown> | null;
  frontMatterError: FrontMatterError | null;
} {
  let value: unknown;
  try {
    value = parse(yaml);
  } catch (err) {
    return { frontMatter: null, frontMatterError: { kind: 'yaml', message: errorLine(err) } };
  }
  if (value === null || value === undefined) return { frontMatter: {}, frontMatterError: null };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { frontMatter: null, frontMatterError: { kind: 'notMapping' } };
  }
  return { frontMatter: value as Record<string, unknown>, frontMatterError: null };
}

function stripCR(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

// yaml numbers lines from the start of the block; the opening fence is file line 1.
function errorLine(err: unknown): string {
  if (!(err instanceof YAMLParseError)) return String(err);
  const first = err.message.split('\n')[0] ?? '';
  return first.replace(/ at line (\d+), column (\d+):?$/, (_, line: string, col: string) => {
    return ` at line ${Number(line) + 1}, column ${col}`;
  });
}
