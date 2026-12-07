import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Palette, type Settings } from '../settings/settings.svelte';
import { contrastRatio, cssVariables, UNDERLINE_COLOURS, type ResolvedTheme } from './theme';
import { readSource } from '../../test/source';

// Windows checks out CRLF.
const source = (path: string) => readSource(path).replace(/\r\n/g, '\n');

interface Pair {
  pair: string;
  fore: string;
  back: string;
  needed: 3 | 4.5;
}

// The audit's contrast table (spec item 6), for one default palette through cssVariables.
function auditPairs(resolved: ResolvedTheme): Pair[] {
  const v = cssVariables(DEFAULT_SETTINGS as Settings, resolved);
  const underline = UNDERLINE_COLOURS[resolved];
  return [
    { pair: 'Text on background', fore: v['--text'], back: v['--bg'], needed: 4.5 },
    { pair: 'Text on chrome', fore: v['--text'], back: v['--chrome'], needed: 4.5 },
    { pair: 'Muted text on background', fore: v['--muted'], back: v['--bg'], needed: 4.5 },
    { pair: 'Muted text on chrome', fore: v['--muted'], back: v['--chrome'], needed: 4.5 },
    { pair: 'Link on background', fore: v['--link'], back: v['--bg'], needed: 4.5 },
    { pair: 'Text on code background', fore: v['--text'], back: v['--code-bg'], needed: 4.5 },
    { pair: 'Accent on background', fore: v['--accent'], back: v['--bg'], needed: 3 },
    { pair: 'Accent on chrome', fore: v['--accent'], back: v['--chrome'], needed: 3 },
    { pair: 'Control border on background', fore: v['--control-border'], back: v['--bg'], needed: 3 },
    { pair: 'Control border on chrome', fore: v['--control-border'], back: v['--chrome'], needed: 3 },
    { pair: 'Lint underline on background', fore: underline.lint, back: v['--bg'], needed: 3 },
    { pair: 'Spelling underline on background', fore: underline.spell, back: v['--bg'], needed: 3 },
    // The Outline button's pressed border is --control-border, drawn on the toolbar's chrome.
    { pair: 'Pressed button border on chrome', fore: v['--control-border'], back: v['--chrome'], needed: 3 },
  ];
}

// The declarations of every rule whose selector list holds `selector`, comments removed.
function ruleFor(css: string, selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].split(',').some((s) => s.trim() === selector))
    .map((m) => m[2])
    .join('');
}

// `:global(x)` read as `x`, so a selector and its states compare as plain CSS.
const unwrap = (selector: string) => selector.replace(/:global\(((?:[^()]|\([^()]*\))*)\)/g, '$1').trim();

// The declarations of every rule for `selector` or its :hover, :focus or :active forms.
function stateRules(css: string, selector: string): string[] {
  const plain = unwrap(selector);
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) =>
      m[1].split(',').some((s) => {
        const each = unwrap(s);
        return each === plain || [':hover', ':focus', ':active'].some((state) => each.startsWith(plain + state));
      }),
    )
    .map((m) => m[2]);
}

function styleOf(path: string): string {
  const text = source(path);
  return path.endsWith('.svelte') ? (text.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '') : text;
}

describe('default palettes against the audit table (spec item 6)', () => {
  for (const resolved of ['light', 'dark'] as const) {
    it(`meets every threshold in ${resolved}`, () => {
      const pairs = auditPairs(resolved);
      expect(pairs.length).toBeGreaterThan(0);
      const short = pairs
        .map((p) => ({ ...p, ratio: contrastRatio(p.fore, p.back) }))
        .filter((p) => p.ratio < p.needed)
        .map((p) => `${p.pair}: ${p.ratio.toFixed(2)} to 1, needs ${p.needed} to 1`);
      expect(short).toEqual([]);
    });
  }

  it('takes the underline colours from tokens.css', () => {
    const tokens = source('src/lib/theme/tokens.css');
    const colour = (rule: string, name: string) =>
      new RegExp(`${name}: (#[0-9a-fA-F]{6});`).exec(ruleFor(tokens, rule))?.[1]?.toUpperCase();
    const upper = (c: { lint: string; spell: string }) => ({ lint: c.lint.toUpperCase(), spell: c.spell.toUpperCase() });

    expect(upper(UNDERLINE_COLOURS.light)).toEqual({
      lint: colour('.print-root', '--lint-warning'),
      spell: colour('.print-root', '--spell-error'),
    });
    expect(upper(UNDERLINE_COLOURS.dark)).toEqual({
      lint: colour(":root[data-theme='dark']", '--lint-warning'),
      spell: colour(":root[data-theme='dark']", '--spell-error'),
    });
  });
});

describe('the control border on custom palettes', () => {
  const samples: [Palette, ResolvedTheme][] = [
    [{ background: '#F4ECD8', text: '#3B3024', accent: '#0F766E', link: '#0F766E', codeBackground: '#EDE4D1' }, 'light'],
    [{ background: '#0B1B33', text: '#D8E1F0', accent: '#8AB4FF', link: '#8AB4FF', codeBackground: '#132744' }, 'dark'],
    [{ background: '#000000', text: '#E0E0E0', accent: '#8AB4FF', link: '#8AB4FF', codeBackground: '#111111' }, 'dark'],
    [{ background: '#808080', text: '#FFFFFF', accent: '#FFFFFF', link: '#FFFFFF', codeBackground: '#808080' }, 'light'],
    [{ background: '#FFFFF0', text: '#000080', accent: '#B00020', link: '#000080', codeBackground: '#F0F0E0' }, 'light'],
  ];

  it('reaches 3:1 on background and chrome', () => {
    for (const [palette, resolved] of samples) {
      const s = { ...structuredClone(DEFAULT_SETTINGS), palettes: { ...structuredClone(DEFAULT_SETTINGS.palettes), [resolved]: palette } } as Settings;
      const v = cssVariables(s, resolved);
      for (const surface of ['--bg', '--chrome']) {
        expect(contrastRatio(v['--control-border'], v[surface]), `${palette.background} ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('controls draw their edge in --control-border (spec item 6)', () => {
  const controls: [string, string][] = [
    ['src/settings/SettingsApp.svelte', '.settings-app :global(.choice)'],
    ['src/settings/SettingsApp.svelte', '.settings-app :global(select)'],
    ['src/settings/SettingsApp.svelte', ".settings-app :global(input[type='number'])"],
    ['src/settings/PaletteEditor.svelte', "input[type='color']"],
    ['src/settings/SpellingSection.svelte', '.remove'],
    ['src/lib/ui/PreviewFind.svelte', '.field'],
    ['src/lib/ui/PreviewFind.svelte', '.button'],
    ['src/lib/ui/StatusBar.svelte', '.lang-list'],
    ['src/app.css', '.banner-button'],
    ['src/lib/ui/RemoteImagesBanner.svelte', '.action'],
  ];

  for (const [path, selector] of controls) {
    it(`${selector} in ${path}`, () => {
      expect(ruleFor(styleOf(path), selector)).toMatch(/border: 1px solid var\(--control-border\);/);
    });

    // :focus also covers :focus-visible.
    it(`${selector} in ${path} keeps that edge on hover, focus and press`, () => {
      const rules = stateRules(styleOf(path), selector);
      expect(rules.length).toBeGreaterThan(0);
      for (const rule of rules) expect(rule).not.toMatch(/var\(--border\)/);
    });
  }

  it('keeps the remote-images buttons 24 px tall', () => {
    expect(ruleFor(styleOf('src/lib/ui/RemoteImagesBanner.svelte'), '.action')).toMatch(/min-height: 24px;/);
  });

  it('leaves no banner its own button line (Ruling 63)', () => {
    expect(source('src/app.css')).not.toMatch(/--banner-button-line/);
    expect(source('src/lib/ui/UpdateBanner.svelte')).not.toMatch(/--banner-button-line/);
  });

  it('gives the pressed Outline button a border and the others a clear one of the same width', () => {
    const css = styleOf('src/lib/ui/WindowToolbar.svelte');
    expect(ruleFor(css, 'button')).toMatch(/border: 1px solid transparent;/);
    expect(ruleFor(css, "button[aria-pressed='true']")).toMatch(/border-color: var\(--control-border\);/);
  });
});

describe('cues that do not rely on colour alone (spec item 6)', () => {
  it('underlines links in the preview, print and export', () => {
    expect(ruleFor(source('src/lib/render/article.css'), '.article .content a')).toMatch(/text-decoration: underline;/);
  });

  it("outlines Read's current <mark> by 2 px", () => {
    expect(ruleFor(styleOf('src/lib/ui/PreviewFind.svelte'), ':global(mark.lintel-find.current)')).toMatch(/outline: 2px solid /);
  });

  // Ruling 64: jsdom has no Highlight API, so the source is checked; a smoke line checks it painted.
  it('underlines the Highlight API current match by 2 px, which cannot take an outline', () => {
    const rule = ruleFor(styleOf('src/lib/ui/PreviewFind.svelte'), ':global(::highlight(lintel-find-current))');
    expect(rule).toMatch(/text-decoration-line: underline;/);
    expect(rule).toMatch(/text-decoration-thickness: 2px;/);
  });
});
