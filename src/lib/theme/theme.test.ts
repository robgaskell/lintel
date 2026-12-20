import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { DEFAULT_SETTINGS, type Palette, type Settings } from '../settings/settings.svelte';
import {
  applyTheme,
  contrastRatio,
  controlBorderFor,
  cssVariables,
  DEFAULT_PALETTES,
  followTheme,
  PAIR_INPUTS,
  paletteProblems,
  problemSentence,
  resolvedTheme,
  resolveTheme,
  restoreTheme,
  setsWindowAppearance,
  sliceColours,
  type PairId,
} from './theme';
import { setWindowAppearance } from '../ipc';
import builtAppCss from '../../app.css?inline';

const fake = vi.hoisted(() => ({
  settingsChanged: null as ((s: Settings) => void) | null,
  setTheme: vi.fn(async (_theme: string | null) => {}),
  setBackgroundColor: vi.fn(async (_colour: string) => {}),
}));
vi.mock('../settings/settings.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings/settings.svelte')>()),
  onSettingsChanged: (cb: (s: Settings) => void) => {
    fake.settingsChanged = cb;
    return () => (fake.settingsChanged = null);
  },
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTheme: fake.setTheme }) }));
// The webview window's setter colours the window and its webview; the title bar shows both.
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ setBackgroundColor: fake.setBackgroundColor }),
}));
vi.mock('../ipc', () => ({ setWindowAppearance: vi.fn(async (_theme: string | null) => {}) }));

function settingsWith(patch: Partial<Settings>): Settings {
  return { ...structuredClone(DEFAULT_SETTINGS), ...patch } as Settings;
}

function withPalette(resolved: 'light' | 'dark', palette: Palette): Settings {
  return settingsWith({ theme: resolved, palettes: { ...structuredClone(DEFAULT_SETTINGS.palettes), [resolved]: palette } });
}

const root = document.documentElement;
// Read from disk: vitest hands CSS imports over empty, and the project has no Node types.
const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
};
// The token block is imported by app.css; read here as one sheet.
const appCss = readFileSync('src/lib/theme/tokens.css', 'utf8') + readFileSync('src/app.css', 'utf8').replace(/@import[^;]*;/g, '');
const toolbarSource = readFileSync('src/lib/ui/Toolbar.svelte', 'utf8');
const source = (path: string) => readFileSync(path, 'utf8');
const SEPIA: Palette = { background: '#F4ECD8', text: '#3B3024', accent: '#0F766E', link: '#0F766E', codeBackground: '#EDE4D1' };
const NAVY: Palette = { background: '#0B1B33', text: '#D8E1F0', accent: '#8AB4FF', link: '#8AB4FF', codeBackground: '#132744' };
const BLACK: Palette = { background: '#000000', text: '#E0E0E0', accent: '#8AB4FF', link: '#8AB4FF', codeBackground: '#111111' };

describe('resolveTheme', () => {
  it('follows the OS only for system', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('contrastRatio', () => {
  it('measures WCAG contrast either way round', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
    expect(contrastRatio('#2563EB', '#FFFFFF')).toBeCloseTo(5.17, 2);
  });

  it('reads #RGB as well as #RRGGBB, in either case (Ruling 152)', () => {
    expect(contrastRatio('#fff', '#000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#25e', '#2255EE')).toBeCloseTo(1, 5);
  });

  it('throws on anything that is not #RGB or #RRGGBB', () => {
    for (const bad of ['red', '#12345', '#GGGGGG', 'rgb(0,0,0)', '', '#1234567']) {
      expect(() => contrastRatio(bad, '#FFFFFF'), bad).toThrow(/#RGB or #RRGGBB/);
    }
  });

  it('keeps text and link at 4.5:1 or better on each default background', () => {
    for (const palette of [DEFAULT_PALETTES.light, DEFAULT_PALETTES.dark]) {
      expect(contrastRatio(palette.text, palette.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(palette.link, palette.background)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('paletteProblems (spec item 7)', () => {
  const names = (p: Partial<Palette>, theme: 'light' | 'dark' = 'light') =>
    paletteProblems({ ...DEFAULT_PALETTES[theme], ...p }, theme).map((problem) => problem.pair);

  it('guard: finds no problem in either default palette', () => {
    expect(paletteProblems(DEFAULT_PALETTES.light, 'light')).toEqual([]);
    expect(paletteProblems(DEFAULT_PALETTES.dark, 'dark')).toEqual([]);
  });

  it('reports a weak accent on white with its ratio rounded to one decimal and the 3:1 it needs', () => {
    const problems = paletteProblems({ ...DEFAULT_PALETTES.light, accent: '#BBBBBB' }, 'light');

    expect(problems.find((p) => p.pair === 'accentOnBackground')).toEqual({
      pair: 'accentOnBackground',
      ratio: 1.9,
      needed: 3,
    });
  });

  // Each case changes one or two colours; the list is exactly the pairs that fall short.
  it('reports each of the nine pairs when it fails, and not when it passes', () => {
    expect(names({ text: '#999999' })).toEqual(['textOnBackground', 'textOnChrome', 'textOnCodeBackground']);
    // 4.54:1 on white, under 4.5:1 on the chrome.
    expect(names({ text: '#767676' })).toEqual(['textOnChrome', 'textOnCodeBackground']);
    expect(names({ link: '#BBBBBB' })).toEqual(['linkOnBackground']);
    expect(names({ codeBackground: '#333333' })).toEqual(['textOnCodeBackground']);
    expect(names({ accent: '#BBBBBB' })).toEqual(['accentOnBackground', 'accentOnChrome', 'backgroundOnAccent']);
    // 3.07:1 on white, 2.84:1 on the chrome.
    expect(names({ accent: '#939393' })).toEqual(['accentOnChrome', 'backgroundOnAccent']);
    expect(names({ accent: '#888888' })).toEqual(['backgroundOnAccent']);
    const black = { text: '#000000', accent: '#000000', link: '#000000' };
    expect(names({ ...black, background: '#C0C0C0', codeBackground: '#C0C0C0' })).toEqual(['lintUnderlineOnBackground']);
    const white = { text: '#FFFFFF', accent: '#FFFFFF', link: '#FFFFFF' };
    expect(names({ ...white, background: '#202020', codeBackground: '#202020' })).toEqual(['spellingUnderlineOnBackground']);
  });

  it("checks the underlines against each theme's own underline colours", () => {
    // Light theme underlines are dark, dark theme ones light, so a pale background suits only one.
    const black = { text: '#000000', accent: '#000000', link: '#000000', background: '#D8D8D8', codeBackground: '#D8D8D8' };
    expect(names(black, 'light')).toEqual([]);
    expect(names(black, 'dark')).toEqual(['lintUnderlineOnBackground', 'spellingUnderlineOnBackground']);
  });

  // Ruling 74: rounding to nearest would make a failing ratio equal the one it needs.
  it('rounds the ratio down, so 2.96 shows as 2.9 and 4.46 as 4.4', () => {
    const accent = paletteProblems({ ...DEFAULT_PALETTES.light, accent: '#969696' }, 'light');
    expect(contrastRatio('#969696', '#FFFFFF')).toBeCloseTo(2.96, 2);
    expect(accent[0]).toEqual({ pair: 'accentOnBackground', ratio: 2.9, needed: 3 });

    const text = paletteProblems({ ...DEFAULT_PALETTES.light, text: '#188580' }, 'light');
    expect(contrastRatio('#188580', '#FFFFFF')).toBeCloseTo(4.46, 2);
    expect(text[0]).toEqual({ pair: 'textOnBackground', ratio: 4.4, needed: 4.5 });
  });

  // Ruling 87: plain sentences, no ratios.
  it('writes each of the nine pairs as its own plain sentence', () => {
    const sentence = (pair: PairId) => problemSentence({ pair, ratio: 1, needed: 4.5 });
    expect(sentence('textOnBackground')).toBe('Text is hard to read on the page.');
    expect(sentence('textOnChrome')).toBe('Text is hard to read on the toolbar and status bar.');
    expect(sentence('linkOnBackground')).toBe('Links are hard to read on the page.');
    expect(sentence('textOnCodeBackground')).toBe('Code is hard to read on its background.');
    expect(sentence('accentOnBackground')).toBe('The accent colour is too faint on the page.');
    expect(sentence('accentOnChrome')).toBe('The accent colour is too faint on the toolbar and status bar.');
    expect(sentence('backgroundOnAccent')).toBe('Text on accent-coloured buttons is hard to read.');
    expect(sentence('lintUnderlineOnBackground')).toBe('Lint underlines are hard to see on the page.');
    expect(sentence('spellingUnderlineOnBackground')).toBe('Spelling underlines are hard to see on the page.');
  });

  it('gives every checked pair a sentence with no ratio and a full stop', () => {
    for (const pair of Object.keys(PAIR_INPUTS) as PairId[]) {
      const text = problemSentence({ pair, ratio: 2.1, needed: 3 });
      expect(text, pair).toMatch(/^[A-Z].*\.$/);
      expect(text, pair).not.toMatch(/to 1|needs|2\.1/);
    }
  });

  // Ruling 73: chrome counts as the background it is shaded from; underline colours are fixed.
  it('names the palette fields that feed each pair', () => {
    expect(PAIR_INPUTS).toEqual({
      'textOnBackground': ['text', 'background'],
      'textOnChrome': ['text', 'background'],
      'linkOnBackground': ['link', 'background'],
      'textOnCodeBackground': ['text', 'codeBackground'],
      'accentOnBackground': ['accent', 'background'],
      // chromeFor mixes text into light and very dark backgrounds (Ruling 86).
      'accentOnChrome': ['accent', 'background', 'text'],
      'backgroundOnAccent': ['background', 'accent'],
      'lintUnderlineOnBackground': ['background'],
      'spellingUnderlineOnBackground': ['background'],
    });
  });
});

describe('DEFAULT_PALETTES', () => {
  it('is the settings defaults, not a copy (Ruling 127)', () => {
    expect(DEFAULT_PALETTES).toBe(DEFAULT_SETTINGS.palettes);
  });

  it('cannot be changed by a caller (Ruling 152)', () => {
    expect(() => ((DEFAULT_PALETTES.dark as Palette).background = '#000000')).toThrow(TypeError);
  });
});

describe('cssVariables', () => {
  it('maps fontSize 18 to 18px reading and 16px editor text', () => {
    const vars = cssVariables(settingsWith({ fontSize: 18 }), 'light');
    expect(vars['--size-read']).toBe('18px');
    expect(vars['--size-edit']).toBe('16px');
  });

  it('takes the five palette colours from the resolved theme', () => {
    const vars = cssVariables(settingsWith({}), 'dark');
    expect(vars['--bg']).toBe('#181817');
    expect(vars['--text']).toBe('#ECECEA');
    expect(vars['--accent']).toBe('#8AB4FF');
    expect(vars['--link']).toBe('#8AB4FF');
    expect(vars['--code-bg']).toBe('#1F1F1E');
  });

  it('derives chrome, border, active line and muted from the palette (Rulings 129, 148, 149)', () => {
    expect(cssVariables(settingsWith({}), 'light')).toMatchObject({
      '--chrome': '#F6F6F6', // 4% toward text
      '--border': '#E0E0E0', // 14% toward text
      '--active-line': '#F4F7FE', // 5% toward accent
      '--muted': '#70706F', // 64% of text: the first mix at 4.5:1 on every surface
    });
    expect(cssVariables(settingsWith({}), 'dark')).toMatchObject({
      '--chrome': '#151514', // 12% toward black
      '--border': '#363635',
      '--active-line': '#21242A', // 8% toward accent
      '--muted': '#8A8A89', // the active line needs more than 50%
    });
  });

  // The selection is drawn behind the lines, so a solid tint would hide it on the cursor line.
  it('makes the active line a see-through tint that looks like --active-line on the background', () => {
    for (const [palette, resolved] of [
      [DEFAULT_PALETTES.light, 'light'],
      [DEFAULT_PALETTES.dark, 'dark'],
      [SEPIA, 'light'],
      [NAVY, 'dark'],
    ] as const) {
      const vars = cssVariables(withPalette(resolved, palette), resolved);
      const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(vars['--active-line-tint']);
      expect(m, vars['--active-line-tint']).not.toBeNull();
      const alpha = Number(m![4]);
      expect(alpha).toBeLessThan(1);
      const bg = [1, 3, 5].map((i) => parseInt(vars['--bg'].slice(i, i + 2), 16));
      const seen = [1, 3, 5].map((i) => parseInt(vars['--active-line'].slice(i, i + 2), 16));
      bg.forEach((b, i) => expect(Math.abs(b + (Number(m![i + 1]) - b) * alpha - seen[i]), palette.background).toBeLessThanOrEqual(1));
    }
  });

  it('keeps default dark markdown marks on the cursor line at 4.5:1 (Ruling 149)', () => {
    const vars = cssVariables(settingsWith({}), 'dark');
    expect(contrastRatio(vars['--muted'], vars['--active-line'])).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps muted at 4.5:1 on chrome, background and active line when the palette allows it', () => {
    const cases: [Palette, 'light' | 'dark'][] = [
      [DEFAULT_PALETTES.light, 'light'],
      [DEFAULT_PALETTES.dark, 'dark'],
      [SEPIA, 'light'],
      [NAVY, 'dark'],
      [BLACK, 'dark'],
    ];
    for (const [palette, resolved] of cases) {
      const vars = cssVariables(withPalette(resolved, palette), resolved);
      for (const surface of ['--chrome', '--bg', '--active-line']) {
        expect(contrastRatio(vars['--muted'], vars[surface]), `${palette.background} ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  // Palettes where one surface alone decides muted, so dropping it from the check shows.
  it('checks muted against the background itself (Ruling 155)', () => {
    const bgBound: Palette = { background: '#151515', text: '#8A8A8A', accent: '#000000', link: '#8A8A8A', codeBackground: '#151515' };
    const vars = cssVariables(withPalette('dark', bgBound), 'dark');
    expect(vars['--muted']).toBe('#7F7F7F');
    expect(contrastRatio(vars['--muted'], vars['--bg'])).toBeGreaterThanOrEqual(4.5);
  });

  it('checks muted against the chrome itself (Ruling 155)', () => {
    const chromeBound: Palette = { background: '#000000', text: '#787878', accent: '#FF0000', link: '#787878', codeBackground: '#000000' };
    const vars = cssVariables(withPalette('light', chromeBound), 'light');
    expect(vars['--muted']).toBe('#777777');
    expect(contrastRatio(vars['--muted'], vars['--chrome'])).toBeGreaterThanOrEqual(4.5);
  });

  it('uses the text colour itself, the most it can do, when no mix reaches 4.5:1', () => {
    // Text on this background is only 3.45:1, so nothing lighter can reach 4.5:1 either.
    const faint: Palette = { ...SEPIA, background: '#FFFFFF', text: '#8A8A8A' };
    const vars = cssVariables(withPalette('light', faint), 'light');

    expect(vars['--muted']).toBe('#8A8A8A');
    expect(contrastRatio(vars['--muted'], vars['--bg'])).toBeLessThan(4.5);
  });

  it('derives the chrome-family surfaces from a custom palette, not fixed greys (Ruling 148)', () => {
    const sepia = cssVariables(withPalette('light', SEPIA), 'light');
    const plain = cssVariables(settingsWith({}), 'light');
    for (const key of ['--chrome', '--border', '--active-line', '--accent-tint', '--inset', '--selection', '--search-match']) {
      expect(sepia[key], key).not.toBe(plain[key]);
    }
    // Text on the accent-tinted rows and toggles stays readable.
    expect(contrastRatio(sepia['--text'], sepia['--accent-tint'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(plain['--muted-strong'], plain['--inset'])).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps dark chrome visibly apart from a near-black background (Ruling 152)', () => {
    const vars = cssVariables(withPalette('dark', BLACK), 'dark');
    expect(vars['--chrome']).not.toBe('#000000');
    expect(contrastRatio(vars['--chrome'], vars['--bg'])).toBeGreaterThan(1.05);
  });

  it('puts the system font stack after a chosen font and alone for an empty one', () => {
    const system = cssVariables(settingsWith({}), 'light');
    expect(system['--font-read']).toBe("-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif");
    expect(system['--font-edit']).toBe("ui-monospace, 'SF Mono', Menlo, Consolas, monospace");

    const custom = cssVariables(settingsWith({ readingFont: 'Georgia, serif', editorFont: "'JetBrains Mono'" }), 'light');
    expect(custom['--font-read']).toBe(`Georgia, serif, ${system['--font-read']}`);
    expect(custom['--font-edit']).toBe(`'JetBrains Mono', ${system['--font-edit']}`);
  });

  it('uses the system stack for a font value that is not a font-family list (Ruling 152)', () => {
    const vars = cssVariables(settingsWith({ editorFont: 'Menlo; color: red' }), 'light');
    expect(vars['--font-edit']).toBe("ui-monospace, 'SF Mono', Menlo, Consolas, monospace");
  });

  // Spec item 6 and Ruling 59: the faintest mix at 3:1 on background and chrome.
  it('derives the control border from the palette, at 3:1 on background and chrome', () => {
    expect(cssVariables(settingsWith({}), 'light')['--control-border']).toBe('#8D8D8C'); // 51%
    expect(cssVariables(settingsWith({}), 'dark')['--control-border']).toBe('#666665'); // 37%, below 50
    for (const [palette, resolved] of [[SEPIA, 'light'], [NAVY, 'dark'], [BLACK, 'dark']] as const) {
      const vars = cssVariables(withPalette(resolved, palette), resolved);
      for (const surface of ['--bg', '--chrome']) {
        expect(contrastRatio(vars['--control-border'], vars[surface]), `${palette.background} ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('finds the faintest control border that reaches 3:1 on every surface given', () => {
    // 41% of black on white is #969696, 2.96:1; 42% is #949494, 3.03:1.
    expect(controlBorderFor('#FFFFFF', '#000000', ['#FFFFFF'])).toBe('#949494');
    // A darker second surface needs a stronger mix.
    expect(contrastRatio(controlBorderFor('#FFFFFF', '#000000', ['#FFFFFF', '#E0E0E0']), '#E0E0E0')).toBeGreaterThanOrEqual(3);
    expect(controlBorderFor('#FFFFFF', '#000000', ['#FFFFFF', '#E0E0E0'])).not.toBe('#949494');
  });

  it('uses the text colour for the control border when no mix reaches 3:1 (Ruling 59)', () => {
    // #999999 on white is 2.85:1.
    expect(controlBorderFor('#FFFFFF', '#999999', ['#FFFFFF'])).toBe('#999999');
  });

  it('includes the twelve keys of the plan', () => {
    const keys = Object.keys(cssVariables(settingsWith({}), 'light'));
    for (const key of ['--bg', '--text', '--accent', '--link', '--code-bg', '--chrome', '--border', '--muted', '--font-read', '--font-edit', '--size-read', '--size-edit']) {
      expect(keys).toContain(key);
    }
  });
});

describe('sliceColours (WCAG 1.4.11)', () => {
  const custom: Palette[] = [
    DEFAULT_PALETTES.light,
    DEFAULT_PALETTES.dark,
    { background: '#FDF6E3', text: '#073642', accent: '#B58900', link: '#268BD2', codeBackground: '#EEE8D5' },
    { background: '#30302E', text: '#F8F8F2', accent: '#FFB86C', link: '#8BE9FD', codeBackground: '#232321' },
    { background: '#FFFFFF', text: '#000000', accent: '#777777', link: '#0000EE', codeBackground: '#F4F4F4' },
    // White and black have no hue and sit at the ends of the lightness range.
    ...(['#FFFFFF', '#000000'] as const).flatMap((accent) => [
      { ...DEFAULT_PALETTES.light, accent },
      { ...DEFAULT_PALETTES.dark, accent },
    ]),
  ];

  it.each(custom)('gives twelve different colours at 4.5:1 on the background %#', (p) => {
    const { slices } = sliceColours(p);
    expect(slices).toHaveLength(12);
    expect(new Set(slices).size).toBe(12);
    for (const slice of slices) {
      expect(slice).toMatch(/^#[0-9A-F]{6}$/);
      expect(contrastRatio(slice, p.background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  // Greys from black to white, and #767676. On mid-greys only near-black or near-white reads at
  // 4.5:1, and those have no hue, so the slices drop to 3:1 and the labels go black or white.
  const greys = [...Array.from({ length: 16 }, (_, i) => i * 0x11), 0x76].map(
    (v) => `#${v.toString(16).padStart(2, '0').repeat(3).toUpperCase()}`,
  );
  const pages = greys.flatMap((background) =>
    ['#2563EB', '#FFB86C', '#777777', '#FFFFFF', '#000000'].map((accent) => ({
      ...DEFAULT_PALETTES.light,
      background,
      accent,
    })),
  );
  it.each(pages)('on $background with accent $accent, twelve colours at 3:1, each labelled at 4.5:1', (p) => {
    const { slices, label } = sliceColours(p);
    expect(new Set(slices).size).toBe(12);
    for (const slice of slices) {
      expect(contrastRatio(slice, p.background)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(label, slice)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('starts from the accent when it already reads at 4.5:1', () => {
    expect(sliceColours(DEFAULT_PALETTES.dark).slices[0]).toBe(DEFAULT_PALETTES.dark.accent);
  });
});

// The fixed tokens app.css may still define: syntax colours and a shadow (Ruling 148).
const FIXED = ['--preview-code-keyword', '--preview-code-string', '--preview-code-title', '--preview-code-comment', '--editor-code', '--lint-warning', '--spell-error', '--mode-selected-shadow', '--lint-card-shadow'];

function blocks(css: string): { selector: string; media: string | null; decls: Record<string, string> }[] {
  const out: { selector: string; media: string | null; decls: Record<string, string> }[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = /(@media[^{]+)\{\s*([^{}]+)\{([^{}]*)\}\s*\}|([^{}@]+)\{([^{}]*)\}/g;
  for (const m of clean.matchAll(rule)) {
    const [media, selector, body] = m[1] ? [m[1].trim(), m[2], m[3]] : [null, m[4], m[5]];
    const decls: Record<string, string> = {};
    for (const decl of body.split(';')) {
      const at = decl.indexOf(':');
      if (at > 0) decls[decl.slice(0, at).trim()] = decl.slice(at + 1).trim();
    }
    out.push({ selector: selector.trim(), media, decls });
  }
  return out;
}

describe('scroll containers (Ruling 154)', () => {
  it('carry the resolved color-scheme, so their scrollbars match the theme', () => {
    expect(cssVariables(settingsWith({}), 'dark')['--scheme']).toBe('dark');
    expect(cssVariables(settingsWith({}), 'light')['--scheme']).toBe('light');
    const rules: [string, RegExp][] = [
      ['src/lib/render/article.css', /\.article \{[^}]*color-scheme: var\(--scheme\)/],
      ['src/lib/ui/Outline.svelte', /\.outline \{[^}]*color-scheme: var\(--scheme\)/],
      ['src/settings/SettingsApp.svelte', /\n  nav \{[^}]*color-scheme: var\(--scheme\)/],
      ['src/settings/SettingsApp.svelte', /\n  main \{[^}]*color-scheme: var\(--scheme\)/],
      ['src/App.svelte', /\.dv-tabs-container\) \{[^}]*color-scheme: var\(--scheme\)/],
      ['src/lib/theme/editorTheme.ts', /'\.cm-scroller': \{[^}]*colorScheme: 'var\(--scheme\)'/],
    ];
    for (const [file, rule] of rules) expect(source(file), `${file} ${rule}`).toMatch(rule);
  });
});

describe('app.css', () => {
  const all = blocks(appCss);
  const fallback = (media: string | null) =>
    all.find((b) => b.selector === ':root:not([data-theme])' && b.media === media)!.decls;

  it('has first-launch fallbacks equal to the default light and dark variables (Ruling 150)', () => {
    const vars = (resolved: 'light' | 'dark') =>
      Object.entries(cssVariables(settingsWith({}), resolved)).map(([k, v]) => [k, v.toLowerCase()]);
    const lower = (decls: Record<string, string>) =>
      Object.fromEntries(Object.entries(decls).filter(([k]) => k.startsWith('--')).map(([k, v]) => [k, v.toLowerCase()]));

    expect(lower(fallback(null))).toEqual(Object.fromEntries(vars('light')));
    expect(lower(fallback('@media (prefers-color-scheme: dark)'))).toEqual(Object.fromEntries(vars('dark')));
  });

  it('uses prefers-color-scheme only for the first-launch fallback (Ruling 131)', () => {
    for (const b of all.filter((b) => b.media !== null)) {
      expect(b.selector).toBe(':root:not([data-theme])');
    }
  });

  it('keeps fixed colours only for syntax and shadows; every other token is a variable (Ruling 148)', () => {
    for (const b of all.filter((b) => b.selector.startsWith(':root') && !b.selector.includes(':not('))) {
      for (const [name, value] of Object.entries(b.decls)) {
        if (!name.startsWith('--') || FIXED.includes(name)) continue;
        expect(value, `${b.selector} ${name}`).toMatch(/^var\(--[a-z-]+\)$/);
      }
    }
  });

  it('brings in the token block, as the app sheet the build ships (Ruling 322)', () => {
    expect(builtAppCss).toContain('--editor-bg: var(--bg);');
    expect(builtAppCss).toContain("--preview-code-keyword: #1d4ed8;");
  });

  it('puts the tab strip, sidebar, toolbar and status bar on the chrome tone', () => {
    const tokens = all.find((b) => b.selector.split(',')[0] === ':root')!.decls;
    expect(tokens['--tab-strip']).toBe('var(--chrome)');
    expect(tokens['--sidebar-bg']).toBe('var(--chrome)');
    expect(tokens['--sidebar-active']).toBe('var(--accent-tint)');
    expect(tokens['--sidebar-switch-bg']).toBe('var(--inset)');
    expect(tokens['--sidebar-switch-on']).toBe('var(--accent-tint)');
    expect(tokens['--sidebar-row-hover']).toBe('var(--toolbar-hover)');
    expect(tokens['--sidebar-error']).toBe('var(--spell-error)');
    expect(tokens['--mode-selected-bg']).toBe('var(--accent-tint)');
    expect(tokens['--toolbar-border']).toBe('var(--border)');
    expect(toolbarSource).toMatch(/\.toolbar \{[^}]*background: var\(--chrome\)/);
  });
});

// A stand-in for the webview's prefers-color-scheme query.
let osDark = false;
const osListeners = new Set<() => void>();
function setOsDark(dark: boolean) {
  osDark = dark;
  for (const listener of osListeners) listener();
}

beforeEach(() => {
  osDark = false;
  osListeners.clear();
  localStorage.clear();
  fake.setTheme.mockClear();
  fake.setBackgroundColor.mockClear();
  vi.mocked(setWindowAppearance).mockClear();
  setsWindowAppearance(true);
  vi.spyOn(window, 'matchMedia').mockImplementation(
    () =>
      ({
        get matches() {
          return osDark;
        },
        addEventListener: (_: string, fn: () => void) => osListeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => osListeners.delete(fn),
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  root.removeAttribute('style');
  delete root.dataset.theme;
});

describe('applyTheme', () => {
  it('sets the variables, data-theme, color-scheme and resolvedTheme', () => {
    applyTheme(settingsWith({ theme: 'dark' }));

    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    expect(root.style.getPropertyValue('--bg')).toBe('#181817');
    expect(root.style.getPropertyValue('--muted')).toBe('#8A8A89');
    expect(get(resolvedTheme)).toBe('dark');

    applyTheme(settingsWith({ theme: 'light' }));
    expect(root.dataset.theme).toBe('light');
    expect(root.style.getPropertyValue('--bg')).toBe('#FFFFFF');
    expect(get(resolvedTheme)).toBe('light');
  });

  it('reads the OS for system', () => {
    osDark = true;
    applyTheme(settingsWith({ theme: 'system' }));
    expect(root.dataset.theme).toBe('dark');
  });

  it('enlarges reading and editor text together when fontSize changes (Ruling 134)', () => {
    applyTheme(settingsWith({ fontSize: 16 }));
    applyTheme(settingsWith({ fontSize: 20 }));

    expect(root.style.getPropertyValue('--size-read')).toBe('20px');
    expect(root.style.getPropertyValue('--size-edit')).toBe('18px');
  });

  it('sets the window theme for a forced choice and clears it for system (Ruling 151)', () => {
    applyTheme(settingsWith({ theme: 'dark' }));
    expect(fake.setTheme).toHaveBeenLastCalledWith('dark');
    applyTheme(settingsWith({ theme: 'light' }));
    expect(fake.setTheme).toHaveBeenLastCalledWith('light');
    applyTheme(settingsWith({ theme: 'system' }));
    expect(fake.setTheme).toHaveBeenLastCalledWith(null);
  });

  it('passes the exact value for Light, Dark and System, to setTheme and to each window (Ruling 195)', () => {
    for (const [theme, value] of [['light', 'light'], ['dark', 'dark'], ['system', null]] as const) {
      fake.setTheme.mockClear();
      vi.mocked(setWindowAppearance).mockClear();
      applyTheme(settingsWith({ theme }));
      expect(fake.setTheme.mock.calls, theme).toEqual([[value]]);
      expect(vi.mocked(setWindowAppearance).mock.calls, theme).toEqual([[value]]);
    }
  });

  it("paints the window's own background, which the macOS title bar shows, from the resolved palette (Ruling 202)", () => {
    applyTheme(settingsWith({ theme: 'light' }));
    applyTheme(settingsWith({ theme: 'dark' }));
    osDark = true;
    applyTheme(settingsWith({ theme: 'system' }));
    applyTheme(withPalette('dark', NAVY));
    // System under a light OS is light (Ruling 214).
    osDark = false;
    applyTheme(settingsWith({ theme: 'system' }));

    expect(fake.setBackgroundColor.mock.calls).toEqual([
      [DEFAULT_PALETTES.light.background],
      [DEFAULT_PALETTES.dark.background],
      [DEFAULT_PALETTES.dark.background],
      ['#0B1B33'],
      [DEFAULT_PALETTES.light.background],
    ]);
  });

  it('leaves window appearance to the document windows in the Settings window (Rulings 160, 195)', () => {
    setsWindowAppearance(false);

    applyTheme(settingsWith({ theme: 'light' }), false);
    restoreTheme();

    expect(fake.setTheme).toHaveBeenCalledWith('light');
    expect(setWindowAppearance).not.toHaveBeenCalled();
  });

  it('sets the window theme on every application, even when the choice is unchanged (Ruling 194)', () => {
    applyTheme(settingsWith({ theme: 'dark' }));
    fake.setTheme.mockClear();

    applyTheme(settingsWith({ theme: 'dark', fontSize: 20 }));
    applyTheme(settingsWith({ theme: 'system' }));
    applyTheme(settingsWith({ theme: 'system', fontSize: 18 }));

    expect(fake.setTheme.mock.calls).toEqual([['dark'], [null], [null]]);
  });
});

describe('followTheme for the Settings window (Ruling 158)', () => {
  it('applies what the getter gives on a settings change, not the raw change', () => {
    const own = settingsWith({ theme: 'light' });
    const stop = followTheme(() => own, { remember: false });

    fake.settingsChanged!(withPalette('light', { ...DEFAULT_PALETTES.light, background: '#000000' }));

    expect(root.style.getPropertyValue('--bg')).toBe(DEFAULT_PALETTES.light.background);
    stop();
  });

  it('leaves the saved theme alone, so the main window still restores its own palette', () => {
    applyTheme(withPalette('dark', NAVY));
    const saved = localStorage.getItem('lintel:theme');

    const stop = followTheme(() => settingsWith({ theme: 'light' }), { remember: false });
    fake.settingsChanged!(settingsWith({ theme: 'light' }));

    expect(localStorage.getItem('lintel:theme')).toBe(saved);
    stop();
  });

  it('restores the saved theme with the default palette when asked', () => {
    applyTheme(withPalette('dark', NAVY));
    root.removeAttribute('style');

    fake.setBackgroundColor.mockClear();

    restoreTheme({ defaultPalettes: true });

    expect(root.dataset.theme).toBe('dark');
    expect(root.style.getPropertyValue('--bg')).toBe(DEFAULT_PALETTES.dark.background);
    // The Settings window's title bar too, not the custom navy (Ruling 214).
    expect(fake.setBackgroundColor.mock.calls).toEqual([[DEFAULT_PALETTES.dark.background]]);
    expect(root.style.getPropertyValue('--text')).toBe(DEFAULT_PALETTES.dark.text);
  });
});

describe('restoreTheme (Ruling 150)', () => {
  it('puts back the theme the last applyTheme left, before any settings load', () => {
    applyTheme(withPalette('dark', NAVY));
    root.removeAttribute('style');
    delete root.dataset.theme;
    fake.setTheme.mockClear();
    // Cleared, so only restoreTheme's own call can pass (Ruling 214).
    fake.setBackgroundColor.mockClear();

    restoreTheme();

    expect(fake.setTheme).toHaveBeenCalledWith('dark');
    expect(fake.setBackgroundColor.mock.calls).toEqual([['#0B1B33']]);
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    expect(root.style.getPropertyValue('--bg')).toBe('#0B1B33');
    expect(get(resolvedTheme)).toBe('dark');
  });

  it('does nothing on the very first launch or with a damaged record', () => {
    restoreTheme();
    expect(root.dataset.theme).toBeUndefined();

    for (const junk of ['not json', 'null', '{"theme":"dark","choice":"dark"}']) {
      localStorage.setItem('lintel:theme', junk);
      restoreTheme();
      expect(root.dataset.theme, junk).toBeUndefined();
      expect(root.getAttribute('style'), junk).toBeNull();
    }
  });

  // A good record with one field changed; every value is checked by its kind (Ruling 155).
  function saved(change: { theme?: unknown; choice?: unknown; vars?: Record<string, unknown> }): string {
    const vars = { ...cssVariables(settingsWith({ theme: 'dark' }), 'dark'), ...change.vars };
    return JSON.stringify({ theme: change.theme ?? 'dark', choice: change.choice ?? 'dark', vars });
  }

  it('restores a record that passes every check', () => {
    localStorage.setItem('lintel:theme', saved({}));
    restoreTheme();
    expect(root.dataset.theme).toBe('dark');
  });

  // Ruling 60: 0.2.4 saved every key but --control-border.
  it('restores a 0.2.4 record, which has no control border, and derives one', () => {
    const vars: Record<string, string> = { ...cssVariables(withPalette('dark', NAVY), 'dark') };
    const border = vars['--control-border'];
    delete vars['--control-border'];
    localStorage.setItem('lintel:theme', JSON.stringify({ theme: 'dark', choice: 'dark', vars }));

    restoreTheme();

    expect(root.dataset.theme).toBe('dark');
    expect(root.style.getPropertyValue('--bg')).toBe('#0B1B33');
    expect(border).toMatch(/^#[0-9A-F]{6}$/);
    expect(root.style.getPropertyValue('--control-border')).toBe(border);
  });

  // 0.4.0 and earlier saved no see-through active-line tint.
  it('restores a 0.4.0 record, which has no active-line tint, and derives one', () => {
    const vars: Record<string, string> = { ...cssVariables(withPalette('dark', NAVY), 'dark') };
    const tint = vars['--active-line-tint'];
    delete vars['--active-line-tint'];
    localStorage.setItem('lintel:theme', JSON.stringify({ theme: 'dark', choice: 'dark', vars }));

    restoreTheme();

    expect(root.dataset.theme).toBe('dark');
    expect(tint).toMatch(/^rgba\(/);
    expect(root.style.getPropertyValue('--active-line-tint')).toBe(tint);
  });

  it('refuses an active-line tint that is not an rgba() colour', () => {
    localStorage.setItem('lintel:theme', saved({ vars: { '--active-line-tint': 'red; color: red' } }));
    restoreTheme();
    expect(root.dataset.theme).toBeUndefined();
  });

  it('refuses a 0.2.4 record with a key it never had, or missing a second key (Ruling 60)', () => {
    const old = (change: Record<string, string | undefined>) => {
      const vars: Record<string, string | undefined> = { ...cssVariables(settingsWith({}), 'dark'), ...change };
      delete vars['--control-border'];
      return JSON.stringify({ theme: 'dark', choice: 'dark', vars });
    };
    for (const [why, record] of [
      ['junk key', old({ '--junk': '#FFFFFF' })],
      ['missing --bg', old({ '--bg': undefined })],
      ['missing --hover', old({ '--hover': undefined })],
      // Same key count as a good record, so only the per-key check refuses it (Ruling 79).
      ['junk key in place of --bg', old({ '--junk': '#FFFFFF', '--bg': undefined })],
    ]) {
      localStorage.setItem('lintel:theme', record);
      restoreTheme();
      expect(root.dataset.theme, why).toBeUndefined();
      expect(root.getAttribute('style'), why).toBeNull();
    }
  });

  it('refuses a record with any value of the wrong kind', () => {
    const bad: [string, Parameters<typeof saved>[0]][] = [
      ['theme', { theme: 'blue' }],
      ['choice', { choice: 'blue' }],
      ['unknown key', { vars: { color: '#FFFFFF' } }],
      ['missing key', { vars: { '--bg': undefined } }],
      ['control border not a colour', { vars: { '--control-border': 'red' } }],
      ['colour name', { vars: { '--bg': 'red' } }],
      ['url in a colour', { vars: { '--bg': 'url(https://example.com/x)' } }],
      ['brace {', { vars: { '--chrome': '#FFF{' } }],
      ['brace }', { vars: { '--chrome': '}#FFF' } }],
      ['angle <', { vars: { '--accent': '<#FFF' } }],
      ['angle >', { vars: { '--accent': '#FFF>' } }],
      ['semicolon', { vars: { '--text': '#FFF; color: red' } }],
      ['not a number', { vars: { '--muted': 42 } }],
      ['hover', { vars: { '--hover': 'rgba(0, 0, 0, 0.1); x' } }],
      ['hover image', { vars: { '--hover': 'url(x)' } }],
      ['font', { vars: { '--font-read': 'Georgia; x' } }],
      ['font url', { vars: { '--font-edit': 'url(x)' } }],
      ['size unit', { vars: { '--size-read': '16em' } }],
      ['size too big', { vars: { '--size-read': '99px' } }],
      ['size fraction', { vars: { '--size-edit': '14.5px' } }],
      ['editor size too small', { vars: { '--size-edit': '9px' } }],
    ];
    for (const [why, change] of bad) {
      localStorage.setItem('lintel:theme', saved(change));
      restoreTheme();
      expect(root.dataset.theme, why).toBeUndefined();
      expect(root.getAttribute('style'), why).toBeNull();
    }
  });
});

describe('followTheme in a second window (Ruling 194)', () => {
  it('sets its own window theme on each settings change, though it was created with that theme', () => {
    // A window opened with a forced theme: its page restores that same choice first.
    applyTheme(settingsWith({ theme: 'dark' }));
    restoreTheme();
    let current = settingsWith({ theme: 'dark' });
    const stop = followTheme(() => current, { remember: false });
    fake.setTheme.mockClear();
    fake.setBackgroundColor.mockClear();

    // Another window turns the theme to dark, then to light.
    fake.settingsChanged!(current);
    current = settingsWith({ theme: 'light' });
    fake.settingsChanged!(current);

    expect(fake.setTheme.mock.calls).toEqual([['dark'], ['light']]);
    expect(fake.setBackgroundColor.mock.calls).toEqual([
      [DEFAULT_PALETTES.dark.background],
      [DEFAULT_PALETTES.light.background],
    ]);
    stop();
  });
});

describe('followTheme', () => {
  it('applies now, then on an OS appearance change and on a settings change', () => {
    let current = settingsWith({ theme: 'system' });
    const stop = followTheme(() => current);
    expect(root.dataset.theme).toBe('light');

    setOsDark(true);
    expect(root.dataset.theme).toBe('dark');
    expect(get(resolvedTheme)).toBe('dark');

    // As onSettingsChanged does, the settings are updated before the callback.
    current = settingsWith({ theme: 'light', fontSize: 22 });
    fake.settingsChanged!(current);
    expect(root.dataset.theme).toBe('light');
    expect(root.style.getPropertyValue('--size-read')).toBe('22px');

    stop();
    expect(osListeners.size).toBe(0);
    expect(fake.settingsChanged).toBeNull();
  });
});
