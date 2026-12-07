import { afterEach, describe, expect, it } from 'vitest';
import { LINT_RULES } from './rules';
import { ruleDescription } from './ruleText';

// Node modules, loaded so the app's type check (no Node types) does not see them.
const fs = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
  writeFileSync(path: string, text: string): void;
  mkdirSync(path: string, options: { recursive: true }): void;
  mkdtempSync(prefix: string): string;
  rmSync(path: string, options: { recursive: true; force: true }): void;
};
const { tmpdir } = (await import(/* @vite-ignore */ 'node:os' as string)) as { tmpdir(): string };
const { spawnSync } = (await import(/* @vite-ignore */ 'node:child_process' as string)) as {
  spawnSync(
    file: string,
    args: string[],
    options: { encoding: 'utf8' },
  ): { status: number | null; stdout: string; stderr: string };
};
const node = (globalThis as unknown as { process: { execPath: string } }).process.execPath;

const RULES = 'src/lib/lint/rules.ts';
const EN_RULES = 'src/lib/i18n/en.rules.ts';

// A Windows checkout may turn LF into CRLF.
const read = (path: string) => fs.readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

function check(...args: string[]) {
  return spawnSync(node, ['scripts/gen-lint-rules.mjs', '--check', ...args], { encoding: 'utf8' });
}

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// A copy of both generated files under a scratch root, with `edit` applied to en.rules.ts.
function scratchRoot(edit: (enRules: string) => string): string {
  const root = fs.mkdtempSync(`${tmpdir()}/lintel-rules-`);
  temps.push(root);
  fs.mkdirSync(`${root}/src/lib/lint`, { recursive: true });
  fs.mkdirSync(`${root}/src/lib/i18n`, { recursive: true });
  fs.writeFileSync(`${root}/${RULES}`, read(RULES));
  fs.writeFileSync(`${root}/${EN_RULES}`, edit(read(EN_RULES)));
  return root;
}

describe('gen-lint-rules.mjs --check (Ruling 269)', () => {
  it('passes on the tree, so neither generated file is stale for the installed markdownlint', () => {
    const run = check();

    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });

  it('fails, naming the rule, when a description in en.rules.ts differs from markdownlint 0.42.2', () => {
    const root = scratchRoot((text) =>
      text.replace('"No space after hash on atx style heading"', '"No space after the hash"'),
    );

    const run = check('--root', root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('MD018');
    expect(run.stderr).not.toContain('MD019');
  });

  it('fails when a rule is missing from en.rules.ts', () => {
    const root = scratchRoot((text) => text.replace(/^ {2}"lint\.rules\.MD001".*\n/m, ''));

    const run = check('--root', root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('MD001');
  });
});

describe('rules.ts', () => {
  it('holds ids and aliases only; descriptions live in the catalog', () => {
    const text = read(RULES);

    expect(text).not.toMatch(/description/i);
    expect(text).not.toContain('No space after hash on atx style heading');
    expect(LINT_RULES).toHaveLength(53);
  });
});

describe('ruleDescription (Ruling 21)', () => {
  it("gives a known rule's catalog description", () => {
    expect(ruleDescription('MD018')).toBe('No space after hash on atx style heading');
  });

  it("falls back to markdownlint's own description for an id the catalog lacks", () => {
    expect(ruleDescription('MD999', 'A rule from a newer markdownlint')).toBe('A rule from a newer markdownlint');
    expect(ruleDescription('toString', 'Inherited keys are not rules')).toBe('Inherited keys are not rules');
  });
});
