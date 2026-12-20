import { readonly, writable } from 'svelte/store';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { setWindowAppearance } from '../ipc';
import { t } from '../i18n/index.svelte';
import {
  DEFAULT_SETTINGS,
  isFontFamily,
  onSettingsChanged,
  type Palette,
  type Settings,
  type ThemeChoice,
} from '../settings/settings.svelte';

export type ResolvedTheme = 'light' | 'dark';

/** One source for the defaults (Ruling 127); deep-frozen in settings. */
export const DEFAULT_PALETTES: Readonly<{ light: Palette; dark: Palette }> = DEFAULT_SETTINGS.palettes;

const SYSTEM_READ_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";
const SYSTEM_EDIT_FONT = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
const MIN_CONTRAST = 4.5;
const MIN_BOUNDARY_CONTRAST = 3;
const SEARCH_AMBER = '#FBBF24';
const SLICE_DARKEST = 0.05;
const SLICE_LIGHTEST = 0.95;
const STORAGE_KEY = 'lintel:theme';

const current = writable<ResolvedTheme>('light');
/** The theme last applied. Previews redraw their diagrams when it changes. */
export const resolvedTheme = readonly(current);

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): ResolvedTheme {
  if (choice === 'system') return systemDark ? 'dark' : 'light';
  return choice;
}

/** WCAG 2 contrast ratio of two #RGB or #RRGGBB colours, from 1 to 21. Throws on other values. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The lint and spelling underline colours, as tokens.css sets them for each theme. */
export const UNDERLINE_COLOURS: Readonly<Record<ResolvedTheme, { lint: string; spell: string }>> = Object.freeze({
  light: Object.freeze({ lint: '#B45309', spell: '#BE123C' }),
  dark: Object.freeze({ lint: '#F0B37E', spell: '#FFB3C1' }),
});

/** A checked colour pair's stable id; its sentence is the catalog's `theme.pair.<id>`. */
export type PairId =
  | 'textOnBackground'
  | 'textOnChrome'
  | 'linkOnBackground'
  | 'textOnCodeBackground'
  | 'accentOnBackground'
  | 'accentOnChrome'
  | 'backgroundOnAccent'
  | 'lintUnderlineOnBackground'
  | 'spellingUnderlineOnBackground';

export interface ContrastProblem {
  pair: PairId;
  /** Rounded down to one decimal, so a failing ratio never equals the one it needs (Ruling 74). */
  ratio: number;
  needed: 3 | 4.5;
}

export interface ContrastPair {
  pair: PairId;
  fore: string;
  back: string;
  needed: 3 | 4.5;
}

interface CheckedPair {
  pair: PairId;
  fore: string;
  back: string;
  needed: 3 | 4.5;
  inputs: readonly (keyof Palette)[];
}

// The pairs a custom palette is checked against (spec item 7); fore and back name theme
// variables. Chrome counts as the background and text it is mixed from, and the underline
// colours are fixed, so only the background feeds them (Rulings 73, 86).
const CHECKED_PAIRS: readonly CheckedPair[] = [
  { pair: 'textOnBackground', fore: '--text', back: '--bg', needed: 4.5, inputs: ['text', 'background'] },
  { pair: 'textOnChrome', fore: '--text', back: '--chrome', needed: 4.5, inputs: ['text', 'background'] },
  { pair: 'linkOnBackground', fore: '--link', back: '--bg', needed: 4.5, inputs: ['link', 'background'] },
  { pair: 'textOnCodeBackground', fore: '--text', back: '--code-bg', needed: 4.5, inputs: ['text', 'codeBackground'] },
  { pair: 'accentOnBackground', fore: '--accent', back: '--bg', needed: 3, inputs: ['accent', 'background'] },
  { pair: 'accentOnChrome', fore: '--accent', back: '--chrome', needed: 3, inputs: ['accent', 'background', 'text'] },
  { pair: 'backgroundOnAccent', fore: '--bg', back: '--accent', needed: 4.5, inputs: ['background', 'accent'] },
  { pair: 'lintUnderlineOnBackground', fore: '--lint-warning', back: '--bg', needed: 3, inputs: ['background'] },
  { pair: 'spellingUnderlineOnBackground', fore: '--spell-error', back: '--bg', needed: 3, inputs: ['background'] },
];

/** The palette fields that feed each checked pair, by pair name. */
export const PAIR_INPUTS: Readonly<Record<string, readonly (keyof Palette)[]>> = Object.freeze(
  Object.fromEntries(CHECKED_PAIRS.map(({ pair, inputs }) => [pair, inputs])),
);

/** The checked pairs' colours for palette `p` in `theme`. The contrast audit uses the same table. */
export function contrastPairs(p: Palette, theme: ResolvedTheme): ContrastPair[] {
  const settings = { ...DEFAULT_SETTINGS, palettes: { ...DEFAULT_SETTINGS.palettes, [theme]: p } } as Settings;
  const underline = UNDERLINE_COLOURS[theme];
  const colours: Record<string, string> = {
    ...cssVariables(settings, theme),
    '--lint-warning': underline.lint,
    '--spell-error': underline.spell,
  };
  return CHECKED_PAIRS.map(({ pair, fore, back, needed }) => ({ pair, fore: colours[fore], back: colours[back], needed }));
}

/** The plain sentence for a problem, without the ratio (Ruling 87). */
export function problemSentence(problem: ContrastProblem): string {
  return t(`theme.pair.${problem.pair}`);
}

/** The checked pairs that fall short in palette `p`. Saving is still allowed (spec item 7). */
export function paletteProblems(p: Palette, theme: ResolvedTheme): ContrastProblem[] {
  return contrastPairs(p, theme)
    .map(({ pair, fore, back, needed }) => ({ pair, ratio: contrastRatio(fore, back), needed }))
    .filter(({ ratio, needed }) => ratio < needed)
    .map((problem) => ({ ...problem, ratio: Math.floor(problem.ratio * 10) / 10 }));
}

/**
 * The theme variables for the palette of `resolved`: the plan's twelve keys plus the
 * surfaces derived from them (Rulings 129, 148, 149). Every colour is #RRGGBB except `--hover`;
 * `--scheme` is the resolved theme, for scroll containers' color-scheme.
 */
export function cssVariables(s: Settings, resolved: ResolvedTheme): Record<string, string> {
  const p = s.palettes[resolved];
  const dark = resolved === 'dark';
  const chrome = chromeFor(p, dark);
  const activeLine = mix(p.background, p.accent, activeLineAmount(dark));
  const muted = mutedFor(p.background, p.text, [chrome, p.background, activeLine]);
  const controlBorder = controlBorderFor(p.background, p.text, [p.background, chrome]);
  return {
    '--bg': p.background,
    '--text': p.text,
    '--accent': p.accent,
    '--link': p.link,
    '--code-bg': p.codeBackground,
    '--chrome': chrome,
    '--border': mix(p.background, p.text, 0.14),
    '--muted': muted,
    '--control-border': controlBorder,
    '--font-read': fontStack(s.readingFont, SYSTEM_READ_FONT),
    '--font-edit': editorFont(s).family,
    '--size-read': `${s.fontSize}px`,
    '--size-edit': editorFont(s).size,
    '--active-line': activeLine,
    // The editor paints this see-through version, so the selection behind it shows.
    [ACTIVE_LINE_TINT]: rgba(p.accent, activeLineAmount(dark)),
    '--muted-strong': mix(muted, p.text, 0.5),
    '--inset': mix(chrome, p.text, 0.06),
    '--accent-tint': accentTint(chrome, p, dark ? 0.2 : 0.12),
    '--hover': rgba(p.text, dark ? 0.08 : 0.06),
    '--selection': mix(p.background, p.accent, dark ? 0.3 : 0.2),
    '--selection-unfocused': mix(p.background, p.text, 0.1),
    '--search-match': mix(p.background, SEARCH_AMBER, dark ? 0.3 : 0.55),
    '--search-match-current': mix(p.background, SEARCH_AMBER, dark ? 0.45 : 0.9),
    '--scheme': resolved,
  };
}

/** The editor's font stack and size, which CodeMirror gets through its font compartment. */
export function editorFont(s: Pick<Settings, 'editorFont' | 'fontSize'>): { family: string; size: string } {
  return { family: fontStack(s.editorFont, SYSTEM_EDIT_FONT), size: `${s.fontSize - 2}px` };
}

/**
 * Sets the variables, `data-theme` and `color-scheme` on <html>, then `resolvedTheme`,
 * and remembers them so the next launch starts in the same theme (Ruling 150), unless
 * `remember` is false.
 */
export function applyTheme(s: Settings, remember = true): void {
  const resolved = resolveTheme(s.theme, systemQuery().matches);
  const vars = cssVariables(s, resolved);
  paint(resolved, vars);
  setWindowTheme(s.theme);
  setWindowBackground(s.palettes[resolved].background);
  if (!remember) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: resolved, choice: s.theme, vars }));
  } catch {
    // Storage can be full or blocked; the next launch then starts from the CSS fallbacks.
  }
}

/**
 * Puts back the theme the last `applyTheme` saved. Call before mounting the app. With
 * `defaultPalettes`, the colours are the default palette of the saved light or dark theme.
 */
export function restoreTheme({ defaultPalettes = false } = {}): void {
  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
  } catch {
    return;
  }
  if (!isSavedTheme(saved)) return;
  const vars = defaultPalettes
    ? cssVariables({ ...DEFAULT_SETTINGS, theme: saved.theme } as Settings, saved.theme)
    : withDerived(saved.vars, saved.theme);
  paint(saved.theme, vars);
  setWindowTheme(saved.choice);
  setWindowBackground(vars['--bg']);
}

/**
 * Applies the theme from `getSettings` now, then again on a settings change in any window
 * and on an OS appearance change. `remember` is passed to `applyTheme`. Returns a stop function.
 */
export function followTheme(
  getSettings: () => Settings,
  { remember = true }: { remember?: boolean } = {},
): () => void {
  const apply = () => applyTheme(getSettings(), remember);
  apply();
  const query = systemQuery();
  query.addEventListener('change', apply);
  // onSettingsChanged updates the settings before calling back, so the getter is current.
  const stopSettings = onSettingsChanged(apply);
  return () => {
    query.removeEventListener('change', apply);
    stopSettings();
  };
}

function paint(resolved: ResolvedTheme, vars: Record<string, string>): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  current.set(resolved);
}

let ownsAppearance = true;

/**
 * Whether this page also sets every window's native appearance (Ruling 195). The Settings
 * window has no app commands (Ruling 160), so the document windows set it for it.
 */
export function setsWindowAppearance(owns: boolean): void {
  ownsAppearance = owns;
}

// Native menus, dialogs and the title bar follow this; null lets them follow the OS (Ruling 151).
// Set on every application, never skipped as unchanged: a window opened with a forced theme
// can disagree with what this page last set (Ruling 194).
function setWindowTheme(choice: ThemeChoice): void {
  const theme = choice === 'system' ? null : choice;
  getCurrentWindow()
    .setTheme(theme)
    .catch((err) => console.error('Could not set the window theme:', err));
  // On macOS setTheme sets the app's appearance only, which left title bars dark (Ruling 195).
  if (!ownsAppearance) return;
  setWindowAppearance(theme).catch((err) => console.error('Could not set the window appearance:', err));
}

// The macOS title bar shows the window's and the webview's background colours, which were
// set only when the window opened; its appearance alone left the bar in the old theme
// (Ruling 202). The webview window's setter sets both.
function setWindowBackground(colour: string): void {
  getCurrentWebviewWindow()
    .setBackgroundColor(colour)
    .catch((err) => console.error('Could not set the window background:', err));
}

function systemQuery(): MediaQueryList {
  return window.matchMedia('(prefers-color-scheme: dark)');
}

interface SavedTheme {
  theme: ResolvedTheme;
  choice: ThemeChoice;
  vars: Record<string, string>;
}

// The saved record is checked value by value against the kind each variable holds, so a
// tampered record can never put anything else on <html> (Ruling 155).
const HOVER = /^rgba\((\d{1,3}), (\d{1,3}), (\d{1,3}), (0|1|0?\.\d+)\)$/;
const PX = /^(\d{1,2})px$/;
// 0.2.4 saved every variable but this one (Ruling 60).
const CONTROL_BORDER = '--control-border';
const ACTIVE_LINE_TINT = '--active-line-tint';

function isSavedValue(name: string, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  switch (name) {
    case '--font-read':
    case '--font-edit':
      return isFontFamily(value);
    case '--size-read':
      return pxIn(value, 12, 24);
    case '--size-edit':
      return pxIn(value, 10, 22);
    case '--scheme':
      return value === 'light' || value === 'dark';
    case '--hover':
    case ACTIVE_LINE_TINT: {
      const m = HOVER.exec(value);
      return m !== null && m.slice(1, 4).every((c) => Number(c) <= 255);
    }
    default:
      return isColour(value);
  }
}

function pxIn(value: string, min: number, max: number): boolean {
  const m = PX.exec(value);
  return m !== null && Number(m[1]) >= min && Number(m[1]) <= max;
}

function isColour(value: string): boolean {
  try {
    channels(value);
    return true;
  } catch {
    return false;
  }
}

function isSavedTheme(value: unknown): value is SavedTheme {
  if (typeof value !== 'object' || value === null) return false;
  const { theme, choice, vars } = value as Partial<Record<keyof SavedTheme, unknown>>;
  if (theme !== 'light' && theme !== 'dark') return false;
  if (choice !== 'light' && choice !== 'dark' && choice !== 'system') return false;
  if (typeof vars !== 'object' || vars === null) return false;
  const saved = vars as Record<string, unknown>;
  const known = Object.keys(cssVariables(DEFAULT_SETTINGS as Settings, theme)).filter(
    (name) => (name !== CONTROL_BORDER && name !== ACTIVE_LINE_TINT) || name in saved,
  );
  return (
    Object.keys(saved).length === known.length &&
    known.every((name) => isSavedValue(name, saved[name]))
  );
}

// 0.2.4 saved no control border, and 0.4.0 no active-line tint. The colours they are
// made from are in every saved record.
function withDerived(vars: Record<string, string>, theme: ResolvedTheme): Record<string, string> {
  const out = { ...vars };
  out[CONTROL_BORDER] ??= controlBorderFor(vars['--bg'], vars['--text'], [vars['--bg'], vars['--chrome']]);
  out[ACTIVE_LINE_TINT] ??= rgba(vars['--accent'], activeLineAmount(theme === 'dark'));
  return out;
}

function activeLineAmount(dark: boolean): number {
  return dark ? 0.08 : 0.05;
}

// Light chrome is a shade toward the text; dark chrome a shade toward black, unless the
// background is too dark for that to show, when it moves toward the text instead.
function chromeFor(p: Palette, dark: boolean): string {
  if (!dark) return mix(p.background, p.text, 0.04);
  const deeper = mix(p.background, '#000000', 0.12);
  return contrastRatio(deeper, p.background) >= 1.02 ? deeper : mix(p.background, p.text, 0.06);
}

// The faintest text-into-background mix from 50% up that reads at 4.5:1 on every surface
// muted text sits on. When even the text colour cannot, muted is the text colour: the
// most contrast the palette has, still below 4.5:1. The palette editor warns about text on
// the background and chrome, but not on the active line.
function mutedFor(background: string, text: string, surfaces: string[]): string {
  for (let percent = 50; percent < 100; percent++) {
    const candidate = mix(background, text, percent / 100);
    if (surfaces.every((surface) => contrastRatio(candidate, surface) >= MIN_CONTRAST)) return candidate;
  }
  return text;
}

/**
 * The faintest text-into-background mix that reaches 3:1 on every surface, for control edges
 * (WCAG 1.4.11). When none does, the text colour: the most the palette has (Ruling 59).
 */
export function controlBorderFor(background: string, text: string, surfaces: string[]): string {
  for (let percent = 1; percent < 100; percent++) {
    const candidate = mix(background, text, percent / 100);
    if (surfaces.every((surface) => contrastRatio(candidate, surface) >= MIN_BOUNDARY_CONTRAST)) return candidate;
  }
  return text;
}

// The strongest accent tint up to `most` that keeps text on it at 4.5:1.
function accentTint(surface: string, p: Palette, most: number): string {
  for (let percent = Math.round(most * 100); percent > 0; percent--) {
    const tint = mix(surface, p.accent, percent / 100);
    if (contrastRatio(p.text, tint) >= MIN_CONTRAST) return tint;
  }
  return surface;
}

/**
 * Twelve pie slice colours and a label colour that reads at 4.5:1 on each. The slices take the
 * accent's hue turned 150° at a time, each moved away from the background until it reads at 4.5:1
 * on it, with labels in the background colour. When twelve different colours cannot all reach
 * 4.5:1, they reach 3:1 (WCAG 1.4.11) and the labels are black or white.
 */
export function sliceColours(p: Palette): { slices: string[]; label: string } {
  const [hue, saturation, lightness] = hsl(p.accent);
  // A grey, white or black accent would give twelve greys.
  const s = Math.max(saturation, 0.5);
  const step = contrastRatio('#000000', p.background) > contrastRatio('#FFFFFF', p.background) ? -1 : 1;
  // Off the ends of the range, where every hue is black or white.
  const start = Math.round(Math.min(SLICE_LIGHTEST, Math.max(SLICE_DARKEST, lightness)) * 100);
  const hues = Array.from({ length: 12 }, (_, i) => (hue + i * 150) % 360);
  const reaching = (fits: (colour: string) => boolean) =>
    hues.map((h) => {
      let colour = fromHsl(h, s, start / 100);
      for (let l = start; l >= SLICE_DARKEST * 100 && l <= SLICE_LIGHTEST * 100; l += step) {
        colour = fromHsl(h, s, l / 100);
        if (fits(colour)) break;
      }
      return colour;
    });
  const onPage = (colour: string) => contrastRatio(colour, p.background) >= MIN_CONTRAST;
  const slices = reaching(onPage);
  if (slices.every(onPage) && new Set(slices).size === slices.length) return { slices, label: p.background };
  // The slices move toward black or white, so the other one reads on them.
  const label = step < 0 ? '#FFFFFF' : '#000000';
  return {
    slices: reaching(
      (colour) =>
        contrastRatio(colour, p.background) >= MIN_BOUNDARY_CONTRAST && contrastRatio(colour, label) >= MIN_CONTRAST,
    ),
    label,
  };
}

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = channels(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function fontStack(chosen: string, system: string): string {
  return chosen.trim() !== '' && isFontFamily(chosen) ? `${chosen.trim()}, ${system}` : system;
}

/** `from` moved `amount` (0-1) of the way toward `to`, as #RRGGBB. */
function mix(from: string, to: string, amount: number): string {
  const a = channels(from);
  const b = channels(to);
  return `#${a
    .map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

function rgba(hex: string, alpha: number): string {
  return `rgba(${channels(hex).join(', ')}, ${alpha})`;
}

function channels(hex: string): [number, number, number] {
  const m = /^#(?:([0-9a-f]{6})|([0-9a-f]{3}))$/i.exec(hex);
  if (!m) throw new Error(`Not a #RGB or #RRGGBB colour: ${JSON.stringify(hex)}`);
  const full = m[1] ?? [...m[2]].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

