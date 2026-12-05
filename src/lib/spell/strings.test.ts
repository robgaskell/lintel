import { describe, expect, it } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import ts from 'typescript';
import { mathSyntax } from '../editor/mathSyntax';
import { spellStrings } from './strings';

// Spec item 15. StatusBar.test.ts checks the status bar's picker words; a later step adds
// src/settings/SpellingSection.svelte here.
const SCANNED = {
  ...import.meta.glob<string>(['./*.ts', '!./*.test.ts', '!./strings.ts'], { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob<string>('../editor/issueCard.ts', { query: '?raw', import: 'default', eager: true }),
};

// Syntax node names, such as 'Link', which words.ts compares with.
const { parser } = markdown({ base: markdownLanguage, extensions: mathSyntax }).language;
const NODE_NAMES = new Set((parser as unknown as { nodeSet: { types: readonly { name: string }[] } }).nodeSet.types.map((t) => t.name));

/** The string literals in `source` that read as English, except Error and console text (Ruling 69). */
function inlineEnglish(source: string): string[] {
  const file = ts.createSourceFile('scanned.ts', source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (exempt(node)) return;
    const text = literalText(node);
    if (text !== null && readsAsEnglish(text)) found.push(text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function exempt(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return true;
  if (ts.isNewExpression(node)) return /Error$/.test(node.expression.getText());
  if (ts.isCallExpression(node)) return /^console\.|\.(endsWith|startsWith)$/.test(node.expression.getText());
  return false;
}

function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' x ');
  return null;
}

// Two words (not a list of CSS classes), or one capitalised word such as "Ignore" that is not a syntax node name.
function readsAsEnglish(text: string): boolean {
  if (/(?<![\p{L}-])\p{L}{2,}\s+\p{L}{2,}(?![\p{L}-])/u.test(text)) return true;
  return /^\p{Lu}\p{Ll}+/u.test(text.trim()) && !NODE_NAMES.has(text);
}

describe('spelling strings (spec item 15, Rulings 69 and 70)', () => {
  it('finds an inline English string and lets Error, console and code strings pass', () => {
    const source = [
      "const a = 'Add to Dictionary';",
      'const b = `Replace with ${word}`;',
      "const c = 'Ignore';",
      "throw new Error('The spell checker failed');",
      "console.warn('Spelling is not checked.', err);",
      "el.className = 'cm-lintCard-rule cm-spellCard-rule';",
      "import { x } from '../editor/setup';",
      "const re = /['’]s$/u; // it's a comment",
      "if (node.name === 'Link' || node.name.endsWith('Mark')) skip();",
    ].join('\n');

    expect(inlineEnglish(source)).toEqual(['Add to Dictionary', 'Replace with  x ', 'Ignore']);
  });

  it('scans the spelling modules and the issue card', () => {
    expect(Object.keys(SCANNED)).toEqual(
      expect.arrayContaining(['./spellExtension.ts', './spellState.svelte.ts', '../editor/issueCard.ts']),
    );
    expect(Object.keys(SCANNED)).not.toContain('./strings.ts');
  });

  it('has no inline English string in any scanned file', () => {
    const found = Object.entries(SCANNED).flatMap(([path, source]) => inlineEnglish(source).map((s) => `${path}: ${s}`));

    expect(found).toEqual([]);
  });

  it('builds whole sentences around the word, never fragments for the caller to join', () => {
    expect(spellStrings.menuHeading('teh')).toBe('Spelling: “teh” is not in the dictionary');
    expect(spellStrings.cardMessage('teh')).toBe('“teh” is not in the dictionary.');
    expect(spellStrings.replaceWith('the')).toBe('Replace with “the”');
    for (const value of Object.values(spellStrings)) {
      const text = typeof value === 'function' ? (value as (...args: string[]) => string)('teh') : value;
      expect(text.trim()).toBe(text);
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it('names the card as spelling, and as spelling and lint when both show', () => {
    expect(spellStrings.cardLabel).toMatch(/spelling/i);
    expect(spellStrings.cardLabelWithLint).toMatch(/spelling/i);
    expect(spellStrings.cardLabelWithLint).toMatch(/lint/i);
  });
});
