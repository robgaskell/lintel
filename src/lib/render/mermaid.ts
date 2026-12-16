import DOMPurify from 'dompurify';
import type { Mermaid } from 'mermaid';
import { t, uiLanguage } from '../i18n/index.svelte';
import { settings } from '../settings/settings.svelte';
import { sliceColours } from '../theme/theme';

export type DiagramTheme = 'light' | 'dark';

type Outcome = { svg: string } | { error: string };

// Word gets a PNG, and HTML labels (foreignObject) can taint or blank the canvas (Ruling 316).
type Labels = 'html' | 'svg';

/**
 * Replaces each `pre.mermaid-src` in `container` with its diagram, or with an error box.
 * Known diagrams go in before this returns, so a re-render never flashes (Ruling 100).
 * A diagram drawn in another theme or language, or a pie in another palette, is drawn again.
 * Each call makes the last call's renders here stale (Ruling 115). Resolves to how many it placed.
 */
export async function renderMermaidIn(container: HTMLElement, theme: DiagramTheme): Promise<number> {
  const key = lookKey(theme);
  const generation = (generations.get(container) ?? 0) + 1;
  generations.set(container, generation);
  const request: Request = { container, generation };

  const blocks: { el: HTMLElement; source: string; look: Look }[] = [];
  let diagrams = 0;
  for (const el of container.querySelectorAll<HTMLElement>('pre.mermaid-src')) {
    const source = el.textContent ?? '';
    blocks.push({ el, source, look: lookOf(source, theme, key) });
    diagrams += 1;
  }
  for (const el of container.querySelectorAll<HTMLElement>('.mermaid-diagram, .mermaid-error')) {
    const drawn = drawnFrom.get(el);
    if (!drawn) continue;
    diagrams += 1;
    const look = lookOf(drawn.source, theme, key);
    if (drawn.look !== look.key || drawn.language !== uiLanguage.tag) blocks.push({ el, source: drawn.source, look });
  }
  capacity = Math.max(MIN_CACHED, diagrams + 16);
  const placed = await Promise.all(blocks.map(({ el, source, look }) => place(el, source, look, request)));
  return placed.filter(Boolean).length;
}

/**
 * The diagram as sanitised SVG markup. Rejects with mermaid's message.
 * `htmlLabels: false` draws labels as SVG text, for Word; the preview's renders are kept apart.
 */
export async function renderMermaidToSvg(
  source: string,
  theme: DiagramTheme,
  options: { htmlLabels?: boolean } = {},
): Promise<string> {
  const labels: Labels = options.htmlLabels === false ? 'svg' : 'html';
  const outcome = await outcomeFor(source, lookOf(source, theme, lookKey(theme)), labels, null);
  if (outcome === null) throw new Error('The diagram render was cancelled.'); // not reached: no container
  if ('error' in outcome) throw new Error(outcome.error);
  return outcome.svg;
}

/** The theme and the palette colours pie slices come from. A pie drawn under another key is drawn again. */
export function lookKey(theme: DiagramTheme): string {
  const { background, text, accent } = settings.palettes[theme];
  return `${theme}:${background}:${text}:${accent}`;
}

// Only a pie takes palette colours, so other diagrams keep their key, and their cache, when it
// changes. A pie's colours are read with its key, not when it renders: the palette can change
// while it waits, and the render is cached under the key.
type Look = { theme: DiagramTheme; key: string; pieVariables: Record<string, string> | null };

function lookOf(source: string, theme: DiagramTheme, key: string): Look {
  if (!isPie(source)) return { theme, key: theme, pieVariables: null };
  return { theme, key, pieVariables: pieColours(theme, key) };
}

// Mermaid's own test, after the front matter, directives and comments it strips first.
function isPie(source: string): boolean {
  const body = source
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---[^\n]*\n?/, '')
    .replace(/%%\{[\s\S]*?\}%%/g, '')
    .replace(/^\s*%%[^\n]*$/gm, '');
  return /^\s*pie/.test(body);
}

let pieVariables: { key: string; variables: Record<string, string> } | null = null;

// `key` must be lookKey(theme) as it is now. Opacity 1: mermaid's 0.7 would pull each slice
// back toward the page.
function pieColours(theme: DiagramTheme, key: string): Record<string, string> {
  if (pieVariables?.key !== key) {
    const p = settings.palettes[theme];
    const { slices, label } = sliceColours(p);
    pieVariables = {
      key,
      variables: {
        ...Object.fromEntries(slices.map((colour, i) => [`pie${i + 1}`, colour])),
        pieOpacity: '1',
        pieSectionTextColor: label,
        pieStrokeColor: p.background,
        pieOuterStrokeColor: p.background,
        pieTitleTextColor: p.text,
        pieLegendTextColor: p.text,
      },
    };
  }
  return pieVariables.variables;
}

// The call that asked for a render; null means a caller with no container, never stale.
type Request = { container: HTMLElement; generation: number } | null;

const generations = new WeakMap<HTMLElement, number>();

function isCurrent(request: Request): boolean {
  return request === null || generations.get(request.container) === request.generation;
}

// Which source, look and language each wrapper shows. Raw HTML cannot add entries, so a forged
// `mermaid-diagram` element is never treated as ours.
const drawnFrom = new WeakMap<HTMLElement, { source: string; look: string; language: string }>();

async function place(el: HTMLElement, source: string, look: Look, request: Request): Promise<boolean> {
  let outcome: Outcome | null;
  try {
    outcome = cached(source, look, 'html') ?? (await outcomeFor(source, look, 'html', request));
  } catch (err) {
    outcome = { error: t('render.diagramsNotLoaded', { error: String(err) }) }; // not cached, so the next render retries
  }
  if (outcome === null || !el.isConnected || !isCurrent(request)) return false;
  const fenceLine = el.dataset.sourceLine;
  const wrapper = 'svg' in outcome ? diagramBox(outcome.svg, source) : errorBox(locateError(outcome.error, source, fenceLine));
  if (fenceLine !== undefined) wrapper.dataset.sourceLine = fenceLine;
  drawnFrom.set(wrapper, { source, look: look.key, language: uiLanguage.tag });
  el.replaceWith(wrapper);
  return true;
}

let copies = 0;

// The wrapper, outside the sanitised SVG, is the image a screen reader meets; mermaid's own
// SVG title is hidden with the rest of the drawing.
function diagramBox(svg: string, source: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'mermaid-diagram';
  const { title, description } = accessibleText(source);
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', title || t('a11y.diagram'));
  const template = document.createElement('template');
  template.innerHTML = svg; // already sanitised by renderOne
  const drawing = template.content.querySelector('svg');
  drawing?.setAttribute('aria-hidden', 'true');
  if (drawing) drawAtNaturalWidth(drawing);
  box.append(template.content);
  if (description) {
    const hidden = document.createElement('span');
    hidden.className = 'sr-only';
    hidden.id = 'diagram-description';
    hidden.textContent = description;
    box.append(hidden);
    box.setAttribute('aria-describedby', hidden.id);
  }
  copies += 1;
  suffixIds(box, `-c${copies}`);
  return box;
}

// Mermaid draws at 100% wide, capped at its natural width. The fixed width lets a wide
// diagram scroll instead of shrinking; print and export cap it again (Ruling 154).
function drawAtNaturalWidth(svg: SVGSVGElement) {
  const natural = /^(\d+(?:\.\d+)?)px$/.exec(svg.style.maxWidth)?.[1];
  if (natural === undefined) return;
  svg.setAttribute('width', natural);
  svg.style.removeProperty('max-width');
}

// Read as mermaid reads them: a statement starts a line or follows `;`, the text runs to the
// line's end, `accDescr { … }` may span lines, the last of each wins, and `%%` lines are comments.
const ACC_LINE = /(?:^|;)[ \t]*(?:accTitle\s*:\s*([^\n]*)|accDescr\s*:\s*([^\n]*)|accDescr\s*\{\s*([^}]*)\})/gm;

function accessibleText(source: string): { title: string; description: string } {
  let title = '';
  let description = '';
  for (const [, line, descr, block] of source.replace(/^\s*%%(?!\{)[^\n]+\n?/gm, '').matchAll(ACC_LINE)) {
    if (line !== undefined) title = line;
    else description = descr ?? block ?? '';
  }
  return { title: plainText(title), description: plainText(description) };
}

// Mermaid strips tags. DOMPurify keeps only the text, and drops what script and style hold.
function plainText(text: string): string {
  const fragment = DOMPurify.sanitize(text, { ALLOWED_TAGS: [], KEEP_CONTENT: true, RETURN_DOM_FRAGMENT: true });
  return (fragment.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Renames the ids in a copy of a drawn diagram or image box, which sits in the page beside the original. */
export function freshIds(root: ParentNode): void {
  copies += 1;
  suffixIds(root, `-c${copies}`);
}

// A cached SVG can be on the page twice; a shared id would send url(#id) to the other copy (Ruling 114).
// The root's own references are renamed too: a wrapper points at its description (Ruling 130).
function suffixIds(root: ParentNode, suffix: string) {
  const renamed = new Map<string, string>();
  for (const el of root.querySelectorAll('[id]')) {
    renamed.set(el.id, el.id + suffix);
    el.id += suffix;
  }
  if (renamed.size === 0) return;
  const rename = (id: string) => renamed.get(id) ?? id;
  const all = root instanceof Element ? [root, ...root.querySelectorAll('*')] : root.querySelectorAll('*');
  for (const el of all) {
    for (const attr of el.attributes) {
      if (attr.name === 'id') continue;
      let value = attr.value.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g, (_, quote: string, id: string) => {
        return `url(${quote}#${rename(id)}${quote})`;
      });
      if ((attr.name === 'href' || attr.name === 'xlink:href') && value.startsWith('#')) {
        value = `#${rename(value.slice(1))}`;
      } else if (attr.name === 'aria-labelledby' || attr.name === 'aria-describedby') {
        value = value.split(/\s+/).map(rename).join(' ');
      }
      if (value !== attr.value) attr.value = value;
    }
    if (el.localName === 'style' && el.textContent) {
      el.textContent = el.textContent.replace(/#((?:[\w-]|[^\x00-\x7f])+)/g, (_, id: string) => `#${rename(id)}`);
    }
  }
}

// Mermaid numbers lines within the diagram and may report one past its end (Ruling 117).
function locateError(message: string, source: string, fenceLine: string | undefined): string {
  const [first = '', ...rest] = message.split('\n');
  const lines = source.replace(/\n$/, '').split('\n').length;
  const located = first.replace(/\bline (\d+)/, (_, n: string) => {
    const line = Math.min(Number(n), lines);
    const where = fenceLine === undefined ? '' : ` (file line ${Number(fenceLine) + line})`;
    return `line ${line} of the diagram${where}`;
  });
  return [located, ...rest].join('\n');
}

// textContent only: the message quotes the document's source (Ruling 103).
function errorBox(message: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'mermaid-error';
  const [first = '', ...rest] = message.split('\n');
  const title = document.createElement('strong');
  title.textContent = first;
  box.append(title);
  if (rest.length > 0) {
    const detail = document.createElement('pre');
    detail.textContent = rest.join('\n');
    box.append(detail);
  }
  return box;
}

// Least recently used first out; large enough that a document's own diagrams never push
// each other out (Ruling 115).
const MIN_CACHED = 64;
let capacity = MIN_CACHED;
// Word renders keep their own few, so an export never pushes out the preview's (Ruling 327).
const WORD_CACHED = 16;
const caches: Record<Labels, Map<string, { source: string; outcome: Outcome }>> = { html: new Map(), svg: new Map() };

function cached(source: string, look: Look, labels: Labels): Outcome | undefined {
  const cache = caches[labels];
  const key = cacheKey(source, look, labels);
  const entry = cache.get(key);
  if (entry?.source !== source) return undefined;
  cache.delete(key);
  cache.set(key, entry);
  return entry.outcome;
}

function remember(source: string, look: Look, labels: Labels, outcome: Outcome) {
  const cache = caches[labels];
  const key = cacheKey(source, look, labels);
  cache.delete(key);
  cache.set(key, { source, outcome });
  const limit = labels === 'svg' ? WORD_CACHED : capacity;
  for (const oldest of cache.keys()) {
    if (cache.size <= limit) break;
    cache.delete(oldest);
  }
}

function cacheKey(source: string, look: Look, labels: Labels): string {
  return `${look.key}:${labels}:${hash(source)}`;
}

// cyrb53: a fast 53-bit string hash. The entry also keeps its source, so a collision misses.
function hash(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// One job per look, label mode and source; every call that wants it is listed, so it runs while any is current.
type Job = { requests: Request[]; result: Promise<Outcome | null> };
const running = new Map<string, Job>();

/** Resolves null when every call that wanted this render went stale before it started. */
function outcomeFor(source: string, look: Look, labels: Labels, request: Request): Promise<Outcome | null> {
  const known = cached(source, look, labels);
  if (known) return Promise.resolve(known);
  const key = cacheKey(source, look, labels);
  const existing = running.get(key);
  if (existing) {
    existing.requests.push(request);
    return existing.result;
  }
  const job: Job = { requests: [request], result: Promise.resolve(null) };
  const work = queue.then(() => (job.requests.some(isCurrent) ? renderOne(source, look, labels) : null));
  queue = work.then(
    () => {},
    () => {},
  );
  job.result = work
    .then((outcome) => {
      if (outcome) remember(source, look, labels, outcome);
      return outcome;
    })
    .finally(() => running.delete(key));
  running.set(key, job);
  return job.result;
}

const FORBIDDEN_IN_DIAGRAMS = ['img', 'image', 'feimage', 'a', 'script', 'iframe'];
// Mermaid 12.3.0's own list; `secure` replaces it rather than adding to it.
const MERMAID_SECURE_DEFAULTS = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges'];

// One render at a time: mermaid's setup is global, so set it and render as one step.
let queue: Promise<void> = Promise.resolve();
let loaded: Promise<Mermaid> | null = null;
let shownSetup: string | null = null;
let renderCount = 0;

async function renderOne(source: string, look: Look, labels: Labels): Promise<Outcome> {
  const mermaid = await loadMermaid();
  const setup = `${look.key}:${labels}`;
  if (shownSetup !== setup) {
    // initialize starts from mermaid's defaults, so the preview's setup has no htmlLabels key.
    const svgLabels = labels === 'svg' ? { htmlLabels: false } : {};
    mermaid.initialize({
      ...svgLabels,
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: look.theme === 'dark' ? 'dark' : 'default',
      ...(look.pieVariables ? { themeVariables: look.pieVariables } : {}),
      // A 300-edge flowchart blocks the UI for seconds (Ruling 114).
      maxEdges: 200,
      maxTextSize: 20000,
      // Mermaid lays labels out in the live page before we sanitise, so its own pass must
      // drop images too, and a document's init block must not undo that or add CSS with url().
      dompurifyConfig: { FORBID_TAGS: ['style', ...FORBIDDEN_IN_DIAGRAMS] },
      secure: [
        ...MERMAID_SECURE_DEFAULTS,
        ...['dompurifyConfig', 'themeCSS', 'fontFamily', 'altFontFamily'],
        // An init block could turn HTML labels back on through either key.
        ...(labels === 'svg' ? ['htmlLabels', 'flowchart'] : []),
      ],
    });
    shownSetup = setup;
  }
  renderCount += 1;
  const id = `lintel-mermaid-${renderCount}`;
  try {
    const { svg } = await mermaid.render(id, source);
    return { svg: sanitiseSvg(svg) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    // A failed render can leave its scratch node in the body (Ruling 99).
    document.getElementById(`d${id}`)?.remove();
  }
}

function loadMermaid(): Promise<Mermaid> {
  loaded ??= import('mermaid').then(
    (module) => module.default,
    (err: unknown) => {
      loaded = null; // let the next diagram try again
      throw err;
    },
  );
  return loaded;
}

// Separate from the document sanitiser: diagrams need style, classes and ids, which
// documents may not have (Ruling 99).
const purify = DOMPurify(window);

// Repeated until stable, so removing one piece cannot join two others into `@import`.
// Escapes go first, as they could spell `url(` (Ruling 114).
function cleanCss(css: string): string {
  let previous: string;
  do {
    previous = css;
    css = css
      .replace(/\\/g, '')
      .replace(/@import/gi, '')
      .replace(/(?:image-set|src)\s*\(/gi, 'blocked(')
      .replace(/url\s*\(\s*(?!['"]?#)/gi, 'blocked(');
  } while (css !== previous);
  return css;
}

// Presentation attributes such as fill, mask and clip-path take url() too.
function fetchesRemotely(value: string): boolean {
  if (value.includes('\\')) return value.includes('(');
  for (const [, fn = '', target = ''] of value.matchAll(/(url|image-set|src)\s*\(\s*['"]?([^'")]*)/gi)) {
    if (fn.toLowerCase() !== 'url' || !target.startsWith('#')) return true;
  }
  return false;
}

purify.addHook('afterSanitizeElements', (node) => {
  if (node.nodeName.toLowerCase() === 'style' && node.textContent) node.textContent = cleanCss(node.textContent);
});

purify.addHook('afterSanitizeAttributes', (node) => {
  for (const { name, value } of [...node.attributes]) {
    if (name === 'style') node.setAttribute('style', cleanCss(value));
    else if (fetchesRemotely(value)) node.removeAttribute(name);
    else if ((name === 'href' || name === 'xlink:href') && !value.trim().startsWith('#')) node.removeAttribute(name);
  }
});

const SVG_RULES = {
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_TAGS: ['foreignObject'], // flowchart labels are HTML inside foreignObject
  FORBID_TAGS: FORBIDDEN_IN_DIAGRAMS,
};

function sanitiseSvg(svg: string): string {
  if (!purify.isSupported) throw new Error('DOMPurify cannot run here, so diagrams are not drawn.');
  return purify.sanitize(svg, SVG_RULES);
}
