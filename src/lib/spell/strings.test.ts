import { describe, expect, it } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import ts from 'typescript';
import { parse } from 'svelte/compiler';
import { mathSyntax } from '../editor/mathSyntax';
import { en } from '../i18n/en';
import { t } from '../i18n/index.svelte';

// Spec item 15: spelling text lives only in the catalog, i18n/en.ts, which is not scanned.
// StatusBar.test.ts checks the status bar's picker words.
const SCANNED = {
  ...import.meta.glob<string>(['./*.ts', '!./*.test.ts'], { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob<string>('../editor/issueCard.ts', { query: '?raw', import: 'default', eager: true }),
};
const SCANNED_SVELTE = import.meta.glob<string>('../../settings/SpellingSection.svelte', {
  query: '?raw',
  import: 'default',
  eager: true,
});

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

type SvelteNode = { type: string; [key: string]: unknown };

/**
 * As inlineEnglish, for a component: both script blocks, then the markup's text, attribute
 * values, and string and template literals inside its expressions. Class lists are skipped.
 */
function svelteEnglish(source: string): string[] {
  const ast = parse(source, { modern: true });
  const scripts = [ast.module, ast.instance].map((s) => s?.content as unknown as { start: number; end: number } | undefined);
  const found = scripts.flatMap((s) => (s ? inlineEnglish(source.slice(s.start, s.end)) : []));
  const check = (text: string) => {
    if (readsAsEnglish(text.trim())) found.push(text.trim());
  };
  const visit = (node: SvelteNode): void => {
    if (node.type === 'Attribute' && node.name === 'class') return;
    if (node.type === 'Text') check(node.data as string);
    if (node.type === 'Literal' && typeof node.value === 'string') check(node.value);
    if (node.type === 'TemplateLiteral') {
      const text = (node.quasis as { value: { cooked: string } }[]).map((q) => q.value.cooked).join(' x ');
      if (readsAsEnglish(text)) found.push(text);
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child && typeof child === 'object' && typeof (child as SvelteNode).type === 'string') visit(child as SvelteNode);
      }
    }
  };
  visit(ast.fragment as unknown as SvelteNode);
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

  it('finds inline English in a component and lets code and expressions pass', () => {
    const source = [
      '<script lang="ts">',
      "  const a = 'Saved words';",
      "  const b = t('spell.ignore');",
      '</script>',
      '<label class="switch-row field-label"><input type="checkbox" role="switch" /> Check spelling</label>',
      '<button aria-label="Remove this word" title={b}>{a}</button>',
      '<p class="hint empty">{t(\'spell.ignore\')}</p>',
      '<button aria-label={`Remove ${word}`} onclick={() => remove(word, 0)}>{failed ? \'Could not load\' : a}</button>',
      '<input type="checkbox" value={\'auto\'} />',
      '<style>.hint::after { content: "Not this"; }</style>',
    ].join('\n');

    expect(svelteEnglish(source)).toEqual(['Saved words', 'Check spelling', 'Remove this word', 'Remove  x ', 'Could not load']);
  });

  it('scans a component\'s module script too', () => {
    const source = ['<script module lang="ts">', "  export const labels = ['Spelling words'];", '</script>', '<p>{labels[0]}</p>'].join('\n');

    expect(svelteEnglish(source)).toEqual(['Spelling words']);
  });

  it('scans the Settings section', () => {
    expect(Object.keys(SCANNED_SVELTE)).toEqual(['../../settings/SpellingSection.svelte']);
  });

  it('has no inline English in the Settings section', () => {
    const found = Object.entries(SCANNED_SVELTE).flatMap(([path, source]) => svelteEnglish(source).map((s) => `${path}: ${s}`));

    expect(found).toEqual([]);
  });

  it('scans the spelling modules and the issue card', () => {
    expect(Object.keys(SCANNED)).toEqual(
      expect.arrayContaining(['./spellExtension.ts', './spellState.svelte.ts', './langLabels.ts', '../editor/issueCard.ts']),
    );
  });

  it('has no inline English string in any scanned file', () => {
    const found = Object.entries(SCANNED).flatMap(([path, source]) => inlineEnglish(source).map((s) => `${path}: ${s}`));

    expect(found).toEqual([]);
  });

  it('builds whole sentences around the word, never fragments for the caller to join', () => {
    expect(t('spell.menuHeading', { word: 'teh' })).toBe('Spelling: “teh” is not in the dictionary');
    expect(t('spell.cardMessage', { word: 'teh' })).toBe('“teh” is not in the dictionary.');
    expect(t('spell.replaceWith', { suggestion: 'the' })).toBe('Replace with “the”');
    for (const key of Object.keys(en).filter((k) => k.startsWith('spell.')) as (keyof typeof en)[]) {
      const text = t(key, { word: 'teh', suggestion: 'the', code: 'de' });
      expect(text.trim()).toBe(text);
      expect(text).not.toMatch(/\{\w+\}/);
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it('names the card as spelling, and as spelling and lint when both show', () => {
    expect(t('spell.cardLabel')).toMatch(/spelling/i);
    expect(t('spell.cardLabelWithLint')).toMatch(/spelling/i);
    expect(t('spell.cardLabelWithLint')).toMatch(/lint/i);
  });
});
