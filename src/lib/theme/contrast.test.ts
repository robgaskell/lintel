import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Palette, type Settings } from '../settings/settings.svelte';
import {
  contrastPairs,
  contrastRatio,
  cssVariables,
  DEFAULT_PALETTES,
  UNDERLINE_COLOURS,
  type ResolvedTheme,
} from './theme';
import { readSource } from '../../test/source';

// Windows checks out CRLF.
const source = (path: string) => readSource(path).replace(/\r\n/g, '\n');

interface Pair {
  pair: string;
  fore: string;
  back: string;
  needed: 3 | 4.5;
}

// The pairs the palette editor checks (one table, Ruling 78).
const NINE = [
  'textOnBackground',
  'textOnChrome',
  'linkOnBackground',
  'textOnCodeBackground',
  'accentOnBackground',
  'accentOnChrome',
  'backgroundOnAccent',
  'lintUnderlineOnBackground',
  'spellingUnderlineOnBackground',
];

// The audit's contrast table (spec item 6) for one default palette: the editor's nine pairs,
// plus the derived colours a user cannot pick directly.
function auditPairs(resolved: ResolvedTheme): Pair[] {
  const v = cssVariables(DEFAULT_SETTINGS as Settings, resolved);
  return [
    ...contrastPairs(DEFAULT_PALETTES[resolved], resolved),
    { pair: 'Muted text on background', fore: v['--muted'], back: v['--bg'], needed: 4.5 },
    { pair: 'Muted text on chrome', fore: v['--muted'], back: v['--chrome'], needed: 4.5 },
    { pair: 'Control border on background', fore: v['--control-border'], back: v['--bg'], needed: 3 },
    { pair: 'Control border on chrome', fore: v['--control-border'], back: v['--chrome'], needed: 3 },
    // Read from WindowToolbar.svelte, so a change to the pressed border or the bar is checked (Ruling 190).
    { pair: 'Pressed button border on chrome', fore: v[pressed.border], back: v[pressed.bar], needed: 3 },
  ];
}

// The tokens of the Sidebar button's pressed border and of the toolbar it is drawn on.
const pressed = (() => {
  const css = styleOf('src/lib/ui/WindowToolbar.svelte');
  const token = (selector: string, property: string) =>
    new RegExp(`(?:^|[;\\s])${property}:\\s*var\\((--[\\w-]+)\\)`).exec(ruleFor(css, selector))?.[1] ?? 'missing';
  return { border: token("button[aria-pressed='true']", 'border-color'), bar: token('.window-toolbar', 'background') };
})();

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
      expect(pairs.map((p) => p.pair).slice(0, NINE.length)).toEqual(NINE);
      const short = pairs
        .map((p) => ({ ...p, ratio: contrastRatio(p.fore, p.back) }))
        .filter((p) => p.ratio < p.needed)
        .map((p) => `${p.pair}: ${p.ratio.toFixed(2)} to 1, needs ${p.needed} to 1`);
      expect(short).toEqual([]);
    });
  }

  it("reads the pressed Sidebar button's border and bar from WindowToolbar.svelte (Ruling 190)", () => {
    const v = cssVariables(DEFAULT_SETTINGS as Settings, 'light');
    expect(pressed).toEqual({ border: expect.stringMatching(/^--/), bar: expect.stringMatching(/^--/) });
    expect(v[pressed.border]).toMatch(/^#/);
    expect(v[pressed.bar]).toMatch(/^#/);
  });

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

  it('gives the pressed Sidebar button a border and the others a clear one of the same width', () => {
    const css = styleOf('src/lib/ui/WindowToolbar.svelte');
    expect(ruleFor(css, 'button')).toMatch(/border: 1px solid transparent;/);
    expect(ruleFor(css, "button[aria-pressed='true']")).toMatch(/border-color: var\(--control-border\);/);
  });
});

describe('cues that do not rely on colour alone (spec item 6)', () => {
  it('underlines links in the preview, print and export, but not a jump target such as <a id> (Ruling 192)', () => {
    const article = source('src/lib/render/article.css');
    expect(ruleFor(article, '.article .content a[href]')).toMatch(/text-decoration: underline;/);
    expect(ruleFor(article, '.article .content a')).not.toMatch(/text-decoration: underline;/);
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

describe("an image box's reason (Ruling 133)", () => {
  const article = source('src/lib/render/article.css');
  const token = ruleFor(article, '.article .content .image-alt-reason').match(/(?:^|[;\s])color:\s*var\((--[\w-]+)\)/)?.[1];

  for (const resolved of ['light', 'dark'] as const) {
    it(`reaches 4.5:1 on the page in ${resolved}`, () => {
      expect(token).toBeDefined();
      // The page is --editor-bg, which is --bg.
      expect(ruleFor(article, '.article')).toMatch(/background: var\(--editor-bg\);/);
      expect(source('src/lib/theme/tokens.css')).toMatch(/--editor-bg: var\(--bg\);/);
      const v = cssVariables(DEFAULT_SETTINGS as Settings, resolved);
      expect(contrastRatio(v[token!], v['--bg'])).toBeGreaterThanOrEqual(4.5);
    });
  }
});

// Ruling 11: every sidebar text token meets 4.5:1 on each background it sits on. The tokens are
// read from the components, so what is checked is what is drawn.
describe('the sidebar in each default palette (sidebar spec item 18)', () => {
  const tokens = source('src/lib/theme/tokens.css');
  const sidebarCss = styleOf('src/lib/layout/WindowSidebar.svelte');
  const outlineCss = styleOf('src/lib/ui/Outline.svelte');
  const treeCss = styleOf('src/lib/files/FileTree.svelte');
  const filesCss = styleOf('src/lib/files/FilesPanel.svelte');
  const tokenIn = (css: string, selector: string, property: string) =>
    new RegExp(`(?:^|[;\\s])${property}:\\s*var\\((--[\\w-]+)\\)`).exec(ruleFor(css, selector))?.[1] ??
    `missing ${property} of ${selector}`;

  // The palette's own value, else followed through tokens.css's var() chain for that theme.
  function colour(name: string, resolved: ResolvedTheme, v: Record<string, string>): string {
    if (v[name]) return v[name];
    const rules = [...(resolved === 'dark' ? [ruleFor(tokens, ":root[data-theme='dark']")] : []), ruleFor(tokens, ':root')];
    for (const rule of rules) {
      const value = new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+);`).exec(rule)?.[1]?.trim();
      if (!value) continue;
      const alias = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
      return alias ? colour(alias, resolved, v) : value;
    }
    return `unknown ${name}`;
  }

  const bg = tokenIn(sidebarCss, '.sidebar', 'background');
  const hover = tokenIn(outlineCss, '.row:hover', 'background');
  const active = tokenIn(outlineCss, '.row.active', 'background');
  const switchBg = tokenIn(sidebarCss, '.tabs', 'background');
  const switchOn = tokenIn(sidebarCss, "[role='tab'][aria-selected='true']", 'background');
  const stripOn = tokenIn(sidebarCss, ".strip button[aria-current='true']", 'background');

  function sidebarPairs(): Pair[] {
    const pairs: Pair[] = [];
    const add = (what: string, fore: string, backs: string[], needed: 3 | 4.5) => {
      for (const back of backs) pairs.push({ pair: `${what} (${fore} on ${back})`, fore, back, needed });
    };
    for (const selector of ['.row', '.level-1', '.level-2']) {
      add(`row text ${selector}`, tokenIn(outlineCss, selector, 'color'), [bg], 4.5);
    }
    add('hovered row text', tokenIn(outlineCss, '.row:hover', 'color'), [hover], 4.5);
    add('selected-row text', tokenIn(outlineCss, '.row.active', 'color'), [bg, active], 4.5);
    add('outline header', tokenIn(outlineCss, '.label', 'color'), [bg], 4.5);
    add('outline help', tokenIn(outlineCss, '.empty', 'color'), [bg], 4.5);
    for (const path of ['src/lib/layout/OutlinePanel.svelte', 'src/lib/files/FilesPanel.svelte']) {
      add(`help line in ${path}`, tokenIn(styleOf(path), '.note', 'color'), [bg], 4.5);
    }
    add('mode-tab text', tokenIn(sidebarCss, "[role='tab']", 'color'), [switchBg, switchOn], 4.5);
    add('selected mode-tab text', tokenIn(sidebarCss, "[role='tab'][aria-selected='true']", 'color'), [switchBg, switchOn], 4.5);
    add('inline error text', '--sidebar-error', [bg], 4.5);
    // The Files tree (sidebar spec item 7): rows, their twisties, the cap row, the inline error and the header.
    const treeHover = tokenIn(treeCss, '.row:hover', 'background');
    const treeActive = tokenIn(treeCss, "[role='treeitem']:global([aria-selected='true']) > .row", 'background');
    add('tree row text', tokenIn(treeCss, '.row', 'color'), [bg, treeHover, treeActive], 4.5);
    add('twisty', tokenIn(treeCss, '.twisty', 'color'), [bg, treeHover, treeActive], 3);
    add('folder icon', tokenIn(treeCss, '.icon', 'color'), [bg, treeHover, treeActive], 3);
    add('cap row text', tokenIn(treeCss, '.more', 'color'), [bg], 4.5);
    add('tree inline error text', tokenIn(treeCss, '.error', 'color'), [bg], 4.5);
    add('Try Again text', tokenIn(treeCss, '.error button', 'color'), [tokenIn(treeCss, '.error button', 'background'), tokenIn(treeCss, '.error button:hover', 'background')], 4.5);
    add('Files header', tokenIn(filesCss, '.name', 'color'), [bg], 4.5);
    add('root error text', tokenIn(filesCss, '.error', 'color'), [bg], 4.5);
    add('root Try Again text', tokenIn(filesCss, '.error button', 'color'), [tokenIn(filesCss, '.error button', 'background'), tokenIn(filesCss, '.error button:hover', 'background')], 4.5);
    add('Collapse All icon', tokenIn(filesCss, '.head button', 'color'), [bg, tokenIn(filesCss, '.head button:hover', 'background')], 3);
    add('Open Folder… text', tokenIn(filesCss, '.actions .primary', 'color'), [tokenIn(filesCss, '.actions .primary', 'background')], 4.5);
    add('Close Folder text', tokenIn(filesCss, '.actions button', 'color'), [tokenIn(filesCss, '.actions button', 'background'), tokenIn(filesCss, '.actions button:not(.primary):hover', 'background')], 4.5);
    add('Open Folder… edge', tokenIn(filesCss, '.actions .primary', 'background'), [bg], 3);
    add('focus outline in the tree', '--accent', [treeActive], 3);
    add('focus outline', '--accent', [bg, active, switchOn], 3);
    add('strip icon', tokenIn(sidebarCss, '.strip button', 'color'), [bg], 3);
    add('current strip icon', tokenIn(sidebarCss, ".strip button[aria-current='true']", 'color'), [stripOn], 3);
    // The tint alone is about 1.2:1 on the strip, so a border marks the current mode (Ruling 190).
    add('current strip button border', tokenIn(sidebarCss, ".strip button[aria-current='true']", 'border-color'), [bg], 3);
    return pairs;
  }

  // --hover is a see-through rgba(); it is seen over the sidebar.
  function solid(name: string, resolved: ResolvedTheme, v: Record<string, string>): string {
    const value = colour(name, resolved, v);
    const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
    if (!m) return value;
    const base = colour(bg, resolved, v);
    const alpha = Number(m[4]);
    const mix = (i: number) => {
      const under = parseInt(base.slice(1 + 2 * i, 3 + 2 * i), 16);
      return Math.round(Number(m[i + 1]) * alpha + under * (1 - alpha)).toString(16).padStart(2, '0');
    };
    return `#${mix(0)}${mix(1)}${mix(2)}`;
  }

  function shortfalls(resolved: ResolvedTheme, v: Record<string, string>): string[] {
    return sidebarPairs()
      .map((p) => ({ ...p, ratio: contrastRatio(solid(p.fore, resolved, v), solid(p.back, resolved, v)) }))
      .filter((p) => !(p.ratio >= p.needed))
      .map((p) => `${p.pair}: ${p.ratio.toFixed(2)} to 1, needs ${p.needed} to 1`);
  }

  it("marks the strip's current mode by a border, not by colour alone, in a frame as wide as the others", () => {
    expect(ruleFor(sidebarCss, '.strip button')).toMatch(/border: 1px solid transparent;/);
    expect(tokenIn(sidebarCss, ".strip button[aria-current='true']", 'border-color')).toBe('--control-border');
  });

  it('draws on the sidebar tokens', () => {
    expect([bg, hover, active, switchBg, switchOn, stripOn]).toEqual([
      '--sidebar-bg',
      '--sidebar-row-hover',
      '--sidebar-active',
      '--sidebar-switch-bg',
      '--sidebar-switch-on',
      '--sidebar-switch-on',
    ]);
  });

  for (const resolved of ['light', 'dark'] as const) {
    it(`meets every threshold in ${resolved}`, () => {
      const v = cssVariables(DEFAULT_SETTINGS as Settings, resolved);
      for (const p of sidebarPairs()) {
        expect(solid(p.fore, resolved, v), p.pair).toMatch(/^#[0-9a-fA-F]{6}$/);
        expect(solid(p.back, resolved, v), p.pair).toMatch(/^#[0-9a-fA-F]{6}$/);
      }
      expect(shortfalls(resolved, v)).toEqual([]);
    });
  }

  it('fails a planted low-contrast value', () => {
    const v = cssVariables(DEFAULT_SETTINGS as Settings, 'light');
    expect(shortfalls('light', { ...v, '--muted': v['--chrome'] })).not.toEqual([]);
    expect(shortfalls('dark', { ...cssVariables(DEFAULT_SETTINGS as Settings, 'dark'), '--accent-tint': '#888888' })).not.toEqual([]);
  });
});
