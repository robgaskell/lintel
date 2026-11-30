// Tests read source files from disk. The tsconfig has no Node types, so node:fs is typed by hand.
const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
};

/** The text of the file at `path`, from the repo root. */
export function readSource(path: string): string {
  return readFileSync(path, 'utf8');
}

/** The declarations in `css`'s rule for `selector`, or '' when it has none. */
export function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
  return css.match(new RegExp(`(?:^|[\\s,])${escaped} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';
}
