import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { forceParsing } from '@codemirror/language';
import { editorExtensions } from '../editor/setup';
import { setDiagnostics } from '@codemirror/lint';
import { openSearchPanel } from '@codemirror/search';
import { lintExtension, lintSource, openLintCardAtCursor, renderLintCard } from '../lint/lintExtension';
import type { LintIssue } from '../lint/lint';
import { DEFAULT_SETTINGS, settings } from '../settings/settings.svelte';
import { contrastRatio, cssVariables, DEFAULT_PALETTES } from './theme';

let view: EditorView | null = null;
const root = document.documentElement;

// Distinct values, so each computed colour names the token that produced it.
const TOKENS: Record<string, string> = {
  '--bg': '#010101',
  '--text': '#020202',
  '--accent': '#030303',
  '--link': '#040404',
  '--border': '#050505',
  '--chrome': '#060606',
  '--muted': '#070707',
  '--selection': '#080808',
  '--selection-unfocused': '#090909',
  '--search-match': '#0a0a0a',
  '--search-match-current': '#0b0b0b',
  '--preview-code-comment': '#0c0c0c',
  '--active-line': '#0d0d0d',
  '--active-line-tint': 'rgba(13, 13, 13, 0.5)',
  '--lint-warning': '#0e0e0e',
  '--lint-active': '#0f0f0f',
  '--lint-card-shadow': '0px 1px 2px #111111',
  '--spell-error': '#121212',
  '--control-border': '#131313',
  '--editor-bg': 'var(--bg)',
  '--editor-text': 'var(--text)',
};

function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

beforeEach(() => {
  for (const [name, value] of Object.entries(TOKENS)) root.style.setProperty(name, value);
});

afterEach(() => {
  view?.destroy();
  view = null;
  root.removeAttribute('style');
});

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));

function mount(doc: string, extra: Extension = []): EditorView {
  view = new EditorView({
    state: EditorState.create({ doc, extensions: [editorExtensions(() => {}), extra] }),
    parent: document.body,
  });
  return view;
}

/** An element with these classes inside the editor, as CodeMirror's panels and widgets make them. */
function inside(v: EditorView, tag: string, className: string, parent: Element = v.dom): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  parent.append(el);
  return el;
}

function spanWithText(v: EditorView, text: string): HTMLElement {
  const span = [...v.contentDOM.querySelectorAll('span')].find((s) => s.textContent === text);
  if (!span) throw new Error(`no span "${text}"`);
  return span;
}

// jsdom cascades sheets and resolves var(), so these show which rule wins over
// CodeMirror's own light base theme.
describe('editorTheme (Rulings 92, 130)', () => {
  it('colours markdown marks, links and comments from tokens', () => {
    const v = mount('# Title\n\n[a link](https://x.y)\n\n<!-- note -->\n');
    // Under load the first parse can stop early and leave the marks unstyled (Ruling 344).
    expect(forceParsing(v, v.state.doc.length, 5000)).toBe(true);

    expect(getComputedStyle(spanWithText(v, '#')).color).toBe(rgb(TOKENS['--muted']));
    expect(getComputedStyle(spanWithText(v, 'https://x.y')).color).toBe(rgb(TOKENS['--link']));
    expect(getComputedStyle(spanWithText(v, '<!-- note -->')).color).toBe(rgb(TOKENS['--preview-code-comment']));
  });

  it('styles the search panel, its fields, buttons and close button from tokens', () => {
    const v = mount('text');
    const panels = inside(v, 'div', 'cm-panels cm-panels-top');
    const panel = inside(v, 'div', 'cm-panel cm-search', panels);
    const field = inside(v, 'input', 'cm-textfield', panel);
    const button = inside(v, 'button', 'cm-button', panel);
    const close = inside(v, 'button', '', panel);
    close.setAttribute('name', 'close');

    expect(getComputedStyle(panels).backgroundColor).toBe(rgb(TOKENS['--chrome']));
    expect(getComputedStyle(panels).borderBottomColor).toBe(rgb(TOKENS['--border']));
    expect(getComputedStyle(field).backgroundColor).toBe(rgb(TOKENS['--bg']));
    expect(getComputedStyle(field).borderTopColor).toBe(rgb(TOKENS['--control-border']));
    expect(getComputedStyle(button).borderTopColor).toBe(rgb(TOKENS['--control-border']));
    expect(getComputedStyle(button).backgroundImage).toBe('none');
    expect(getComputedStyle(button).backgroundColor).toBe(rgb(TOKENS['--bg']));
    expect(getComputedStyle(close).color).toBe(rgb(TOKENS['--muted']));
  });

  // Size C (v0.2.2 M1.2): fixed px, not CodeMirror's 70% and 80% of the editor font.
  it('sets the search panel fields, buttons and option labels at 13px, fields and buttons 28px tall', () => {
    settings.fontSize = 21;
    try {
      const v = mount('text');
      openSearchPanel(v);
      const panel = v.dom.querySelector('.cm-panel.cm-search')!;
      const fields = [...panel.querySelectorAll<HTMLElement>('.cm-textfield')];
      const buttons = [...panel.querySelectorAll<HTMLElement>('.cm-button')];
      const labels = [...panel.querySelectorAll<HTMLElement>('label')];
      expect([fields.length, buttons.length, labels.length]).toEqual([2, 5, 3]);

      for (const el of [...fields, ...buttons]) {
        const style = getComputedStyle(el);
        expect([el.getAttribute('name'), style.fontSize, style.height, style.boxSizing])
          .toEqual([el.getAttribute('name'), '13px', '28px', 'border-box']);
      }
      for (const label of labels) expect(getComputedStyle(label).fontSize).toBe('13px');
    } finally {
      settings.fontSize = DEFAULT_SETTINGS.fontSize;
    }
  });

  /** Copies the search base theme's rule for `selector` to the end of the document. */
  function baseRuleLast(selector: string, match: (style: CSSStyleDeclaration) => boolean): () => void {
    const base = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .find((rule) => rule instanceof CSSStyleRule && rule.selectorText.endsWith(` ${selector}`) && match(rule.style));
    expect(base).toBeDefined();
    const late = document.head.appendChild(document.createElement('style'));
    late.textContent = base!.cssText;
    return () => late.remove();
  }

  // The shipped webviews use adoptedStyleSheets, so sheet order is not something to rely on.
  it('keeps the option labels at 13px when the base label rule comes after the theme', () => {
    const v = mount('text');
    openSearchPanel(v);
    const undo = baseRuleLast('.cm-panel.cm-search label', (style) => style.fontSize === '80%');
    try {
      expect(getComputedStyle(v.dom.querySelector('.cm-panel.cm-search label')!).fontSize).toBe('13px');
    } finally {
      undo();
    }
  });

  // The base theme pins CodeMirror's × at the panel's top right, over whatever ends row 1.
  it('keeps room on the right of the search panel for its close button, whatever the sheet order', () => {
    const v = mount('text');
    openSearchPanel(v);
    const panel = v.dom.querySelector('.cm-panel.cm-search')!;
    expect(getComputedStyle(panel).paddingRight).toBe('24px');

    const undo = baseRuleLast('.cm-panel.cm-search', (style) => style.paddingRight === '6px');
    try {
      expect(getComputedStyle(panel).paddingRight).toBe('24px');
    } finally {
      undo();
    }
  });

  // Ruling 88: the × was very small. At the right edge it sits inside the panel's 24px padding.
  it('gives the search close button a 24 by 24 px target at the right edge, whatever the sheet order', () => {
    const v = mount('text');
    openSearchPanel(v);
    const close = v.dom.querySelector<HTMLElement>('.cm-panel.cm-search [name=close]')!;
    const size = () => {
      const style = getComputedStyle(close);
      return [style.minWidth, style.minHeight, style.right];
    };
    expect(size()).toEqual(['24px', '24px', '0px']);

    const undo = baseRuleLast('.cm-panel.cm-search [name=close]', (style) => style.right === '4px');
    try {
      expect(size()).toEqual(['24px', '24px', '0px']);
    } finally {
      undo();
    }
  });

  it('calls the "by word" option "whole word"', () => {
    const v = mount('text');
    openSearchPanel(v);
    const labels = [...v.dom.querySelectorAll('.cm-panel.cm-search label')].map((l) => l.textContent);
    expect(labels).toEqual(['match case', 'regexp', 'whole word']);
  });

  it('styles selection, matches, cursor and tooltips from tokens', () => {
    const v = mount('text');
    const unfocused = inside(v, 'div', 'cm-selectionBackground');
    const match = inside(v, 'span', 'cm-searchMatch', v.contentDOM);
    const current = inside(v, 'span', 'cm-searchMatch cm-searchMatch-selected', v.contentDOM);
    const cursor = inside(v, 'div', 'cm-cursor');
    const tooltip = inside(v, 'div', 'cm-tooltip');

    expect(getComputedStyle(unfocused).backgroundColor).toBe(rgb(TOKENS['--selection-unfocused']));
    expect(getComputedStyle(match).backgroundColor).toBe(rgb(TOKENS['--search-match']));
    expect(getComputedStyle(current).backgroundColor).toBe(rgb(TOKENS['--search-match-current']));
    // Spec item 6: a second cue besides the fill.
    expect(getComputedStyle(current).outlineWidth).toBe('2px');
    expect(getComputedStyle(current).outlineStyle).toBe('solid');
    expect(getComputedStyle(match).outlineStyle).not.toBe('solid');
    expect(getComputedStyle(cursor).borderLeftColor).toBe(rgb(TOKENS['--accent']));
    expect(getComputedStyle(tooltip).backgroundColor).toBe(rgb(TOKENS['--bg']));
    expect(getComputedStyle(tooltip).borderTopColor).toBe(rgb(TOKENS['--border']));
  });

  // Spec item 3: an unfocused pane shows no active line. The gutter stays clear in both.
  // The tint is see-through: the selection is drawn behind the lines.
  it('shows the active line only while the editor has focus', () => {
    const v = mount('text');
    const line = v.contentDOM.querySelector('.cm-activeLine')!;
    const gutter = v.dom.querySelector('.cm-activeLineGutter')!;
    const background = (el: Element) => getComputedStyle(el).backgroundColor;

    expect([background(line), background(gutter)]).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
    v.dom.classList.add('cm-focused');
    expect([background(line), background(gutter)]).toEqual([TOKENS['--active-line-tint'], 'rgba(0, 0, 0, 0)']);
  });

  it('uses the focused selection colour while the editor has focus', () => {
    const v = mount('text');
    v.dom.classList.add('cm-focused');
    const layer = v.dom.querySelector('.cm-selectionLayer')!;
    const selection = inside(v, 'div', 'cm-selectionBackground', layer);

    expect(getComputedStyle(selection).backgroundColor).toBe(rgb(TOKENS['--selection']));
  });

  it('takes the editor font and size from the settings, not from CSS variables (Ruling 170)', () => {
    settings.fontSize = 21;
    settings.editorFont = "'JetBrains Mono', monospace";
    try {
      const v = mount('text');
      root.style.setProperty('--size-edit', '9px');
      expect(getComputedStyle(v.scrollDOM).fontSize).toBe('19px');
      expect(getComputedStyle(v.scrollDOM).fontFamily).toMatch(/^'?JetBrains Mono'?, monospace/);
    } finally {
      settings.fontSize = DEFAULT_SETTINGS.fontSize;
      settings.editorFont = DEFAULT_SETTINGS.editorFont;
    }
  });
});

describe('lint surfaces (Rulings 152, 272)', () => {
  // With the linter's own base theme mounted, which hard-codes light colours, and its dark
  // variants switched on, so the tokens must win over both.
  const withLint = [lintExtension(() => null, () => {}), EditorView.darkTheme.of(true)];

  it('underlines a problem with a wavy line in the warning colour, not the base image', () => {
    const v = mount('text', withLint);
    const range = inside(v, 'span', 'cm-lintRange cm-lintRange-warning', v.contentDOM);

    const style = getComputedStyle(range);
    expect(style.backgroundImage).toBe('none');
    expect(style.textDecorationLine).toBe('underline');
    expect(style.textDecorationStyle).toBe('wavy');
    expect(style.textDecorationColor).toBe(rgb(TOKENS['--lint-warning']));
  });

  it('tints the hovered range and marks the line number from tokens', () => {
    const v = mount('text', withLint);
    const active = inside(v, 'span', 'cm-lintRange cm-lintRange-warning cm-lintRange-active', v.contentDOM);
    const gutter = v.dom.querySelector('.cm-gutters')!;
    const line = inside(v, 'div', 'cm-gutterElement cm-activeLineGutter cm-lintLine', gutter);

    expect(getComputedStyle(active).backgroundColor).toBe(rgb(TOKENS['--lint-active']));
    expect(getComputedStyle(line).color).toBe(rgb(TOKENS['--lint-warning']));
    expect(getComputedStyle(line).fontWeight).toBe('700');
  });

  it('styles the hover card, its rule name and both buttons from tokens', () => {
    const v = mount('text', withLint);
    const tooltip = inside(v, 'div', 'cm-tooltip cm-tooltip-hover');
    const issue = { rule: 'MD004', alias: 'ul-style', description: 'm', detail: null, fixable: true } as LintIssue;
    const card = renderLintCard([issue], { fix: () => {}, turnOff: () => {} });
    tooltip.append(card);
    const fix = card.querySelector('.cm-lintCard-fix')!;
    const off = card.querySelector('.cm-lintCard-off')!;

    expect(getComputedStyle(tooltip).boxShadow).toBe('rgb(17, 17, 17) 0px 1px 2px');
    expect(getComputedStyle(card).color).toBe(rgb(TOKENS['--text']));
    expect(getComputedStyle(card.querySelector('.cm-lintCard-rule')!).color).toBe(rgb(TOKENS['--lint-warning']));
    expect(getComputedStyle(fix).backgroundColor).toBe(rgb(TOKENS['--accent']));
    expect(getComputedStyle(fix).color).toBe(rgb(TOKENS['--bg']));
    expect(getComputedStyle(off).backgroundColor).toBe(rgb(TOKENS['--bg']));
    expect(getComputedStyle(off).color).toBe(rgb(TOKENS['--text']));
    expect(getComputedStyle(off).borderTopColor).toBe(rgb(TOKENS['--control-border']));
  });

  it('gives the Option+Enter card the hover card corners and shadow (Ruling 21)', async () => {
    const v = mount('- a\n\n* b\n', withLint);
    const diagnostics = await lintSource(() => ({ default: true }), () => {})(v);
    v.dispatch(setDiagnostics(v.state, diagnostics), { selection: { anchor: 5 } });

    openLintCardAtCursor(v);

    const card = v.dom.querySelector('.cm-tooltip.cm-lintCard')!;
    expect(getComputedStyle(card).borderTopLeftRadius).toBe('8px');
    expect(getComputedStyle(card).boxShadow).toBe('rgb(17, 17, 17) 0px 1px 2px');
  });

  it('rings the Option+Enter card in the accent colour when it holds focus, as with nothing to fix', async () => {
    const v = mount('# T\n\n<b>x</b>\n', withLint);
    const diagnostics = await lintSource(() => ({ default: true }), () => {})(v);
    v.dispatch(setDiagnostics(v.state, diagnostics), { selection: { anchor: 6 } });

    openLintCardAtCursor(v);

    const card = v.dom.querySelector<HTMLElement>('.cm-tooltip.cm-lintCard')!;
    expect(document.activeElement).toBe(card);
    expect(card.matches(':focus-visible')).toBe(true);
    expect(getComputedStyle(card).outlineStyle).toBe('solid');
    expect(getComputedStyle(card).outlineColor).toBe(rgb(TOKENS['--accent']));
  });

  it('marks a problem with no width in the warning colour', () => {
    const v = mount('text', withLint);
    const point = inside(v, 'span', 'cm-lintPoint cm-lintPoint-warning', v.contentDOM);

    expect(getComputedStyle(point, '::after').borderBottomColor).toBe(rgb(TOKENS['--lint-warning']));
  });

  it('adds the lint list height under the last line while the list sets its variable', () => {
    const v = mount('text');
    const bottom = () => getComputedStyle(v.contentDOM).paddingBottom;
    const before = bottom();

    document.documentElement.style.setProperty('--lint-list-space', '240px');
    const open = bottom();
    document.documentElement.style.removeProperty('--lint-list-space');

    expect(open).toBe('258px');
    expect(before).not.toBe(open);
    expect(bottom()).toBe(before);
  });
});

// Read from disk: vitest hands CSS imports over empty.
const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
};

describe('spelling underline (spec item 14, Ruling 44)', () => {
  const tokens = readFileSync('src/lib/theme/tokens.css', 'utf8');
  const colourIn = (selector: string, name: string): string => {
    const at = tokens.indexOf(`${selector} {`);
    const block = tokens.slice(at, tokens.indexOf('}', at));
    const found = new RegExp(`${name}: (#[0-9a-fA-F]{6});`).exec(block);
    if (at === -1 || !found) throw new Error(`no ${name} in ${selector}`);
    return found[1];
  };
  const THEMES = [
    { name: 'light', selector: '.print-root', background: DEFAULT_PALETTES.light.background },
    { name: 'dark', selector: ":root[data-theme='dark']", background: DEFAULT_PALETTES.dark.background },
  ];

  it('is a wavy line in the spelling colour', () => {
    const v = mount('text');
    const word = inside(v, 'span', 'cm-spellError', v.contentDOM);

    const style = getComputedStyle(word);
    expect(style.textDecorationLine).toBe('underline');
    expect(style.textDecorationStyle).toBe('wavy');
    expect(style.textDecorationColor).toBe(rgb(TOKENS['--spell-error']));
  });

  it("has its own colour in each built-in theme, unlike lint's, at 3:1 or more on the editor background", () => {
    for (const theme of THEMES) {
      const spell = colourIn(theme.selector, '--spell-error');
      expect(spell.toLowerCase(), theme.name).not.toBe(colourIn(theme.selector, '--lint-warning').toLowerCase());
      expect(contrastRatio(spell, theme.background), theme.name).toBeGreaterThanOrEqual(3);
    }
    expect(colourIn(THEMES[0].selector, '--spell-error')).not.toBe(colourIn(THEMES[1].selector, '--spell-error'));
  });

  it('keeps 3:1 on the surfaces a word can sit on: active line, selection and search matches (Ruling 53)', () => {
    const surfaces = ['--active-line', '--selection', '--selection-unfocused', '--search-match', '--search-match-current'];
    for (const theme of THEMES) {
      const spell = colourIn(theme.selector, '--spell-error');
      const vars = cssVariables(DEFAULT_SETTINGS, theme.name as 'light' | 'dark');
      for (const surface of surfaces) {
        expect(contrastRatio(spell, vars[surface]), `${theme.name} ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
