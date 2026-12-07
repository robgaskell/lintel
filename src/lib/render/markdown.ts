import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import type { StateCore, Token } from 'markdown-it';
import { parseFrontMatter, splitFrontMatter } from './frontMatter';
import { highlightCode } from './highlight';
import { displayPlaceholder, mathPlugin } from './math';

/** Output of the markdown renderer. */
export interface RenderResult {
  html: string; // sanitised; block elements carry data-source-line (1-based)
  headings: Heading[]; // document order
  frontMatter: Record<string, unknown> | null; // parsed YAML, null if absent or invalid
  frontMatterError: string | null; // YAML parse message when invalid
  bodyStartLine: number; // first source line after front matter, 1-based
}

export interface Heading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string; // plain text of the heading
  id: string; // "h-" + slug, unique in the document (Ruling 64)
  line: number; // source line, 1-based
}

export interface RenderOptions {
  // Read and Split's preview only; export and print keep disabled boxes (v0.2.2 Ruling 11).
  interactiveTasks?: boolean;
}

/** Renders a whole document: front matter, markdown, then DOMPurify. */
export function renderMarkdown(src: string, { interactiveTasks = false }: RenderOptions = {}): RenderResult {
  const { yaml, body, bodyStartLine } = splitFrontMatter(src);
  const { frontMatter, frontMatterError } =
    yaml === null ? { frontMatter: null, frontMatterError: null } : parseFrontMatter(yaml);
  const { html, headings } = renderBody(body, bodyStartLine, interactiveTasks ? src.length - body.length : null);
  // Without DOM support DOMPurify returns its input unchanged.
  if (!purify.isSupported) throw new Error('DOMPurify cannot run here, so markdown is not rendered.');
  const config = interactiveTasks ? SANITIZE_TASKS : SANITIZE;
  return { html: purify.sanitize(html, config), headings, frontMatter, frontMatterError, bodyStartLine };
}

/**
 * The markdown-it step alone. Its HTML is NOT sanitised and must never reach the DOM;
 * it is exported so tests can time markdown-it on its own (Ruling 66).
 */
export function renderBody(
  body: string,
  bodyStartLine: number,
  bodyStart: number | null = null, // the body's offset in the file; when given, task boxes are enabled
): { html: string; headings: Heading[] } {
  const tasks = bodyStart === null ? null : { bodyStart, offsets: [] as number[] };
  const env: RenderEnv = { lineOffset: bodyStartLine - 1, headings: [], slugs: new Map(), tasks };
  const html = md.render(body, env);
  return { html, headings: env.headings };
}

/** The file offset of each task item's `[ ]` or `[x]`, as an interactive render marks them. */
export function taskMarkerOffsets(src: string): number[] {
  const { body, bodyStartLine } = splitFrontMatter(src);
  const tasks = { bodyStart: src.length - body.length, offsets: [] as number[] };
  md.parse(body, { lineOffset: bodyStartLine - 1, headings: [], slugs: new Map(), tasks } satisfies RenderEnv);
  return tasks.offsets;
}

/**
 * GitHub-style slug, unique among the slugs in `seen`, which it updates.
 * A repeat gets the next free numeric suffix: "build-matrix", "build-matrix-1".
 */
export function slugify(text: string, seen: Map<string, number>): string {
  const base =
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-') || 'section';
  let slug = base;
  if (seen.has(base)) {
    let n = seen.get(base) ?? 0;
    do {
      n += 1;
      slug = `${base}-${n}`;
    } while (seen.has(slug));
    seen.set(base, n);
  }
  seen.set(slug, 0);
  return slug;
}

// A type alias, not an interface, so it fits markdown-it's index-signature Env type.
type RenderEnv = {
  lineOffset: number; // body line 1 is file line 1 + lineOffset
  headings: Heading[];
  slugs: Map<string, number>;
  tasks: { bodyStart: number; offsets: number[] } | null;
};

/** Shared with extractHeadings, so both parsers see the same headings. */
export const MARKDOWN_OPTIONS = { html: true, linkify: true, typographer: false } as const;

const md = new MarkdownIt(MARKDOWN_OPTIONS).use(taskLists).use(mathPlugin);

md.core.ruler.push('lintel_blocks', (state: StateCore) => {
  const env = state.env as RenderEnv;
  state.tokens.forEach((token, i) => {
    if (!token.map) return;
    const line = token.map[0] + 1 + env.lineOffset;
    // Raw html_block tokens get the attribute too, but their renderer ignores it (Ruling 65).
    if (token.level === 0 && token.nesting !== -1) token.attrSet('data-source-line', String(line));
    if (token.type === 'heading_open') {
      const text = headingText(state.tokens[i + 1]);
      const id = `h-${slugify(text, env.slugs)}`;
      token.attrSet('id', id);
      env.headings.push({ level: Number(token.tag.slice(1)) as Heading['level'], text, id, line });
    }
  });
});

// The plugin's checkbox is a plain HTML string, so it is rewritten, not given attributes.
md.core.ruler.push('lintel_tasks', (state: StateCore) => {
  const tasks = (state.env as RenderEnv).tasks;
  if (!tasks) return;
  let lineStarts: number[] | null = null;
  state.tokens.forEach((token, i) => {
    const paragraph = state.tokens[i - 1];
    const box = token.children?.[0];
    if (
      token.type !== 'inline' ||
      state.tokens[i - 2]?.type !== 'list_item_open' ||
      paragraph?.type !== 'paragraph_open' ||
      !paragraph.map ||
      box?.type !== 'html_inline' ||
      !box.content.startsWith('<input class="task-list-item-checkbox"')
    ) {
      return;
    }
    lineStarts ??= startsOfLines(state.src);
    const line = paragraph.map[0];
    const lineStart = lineStarts[line] ?? 0;
    const lead = TASK_LEAD.exec(state.src.slice(lineStart, lineStarts[line + 1] ?? state.src.length));
    if (!lead) return;
    const at = lineStart + lead[0].length - 4;
    const offset = tasks.bodyStart + at;
    tasks.offsets.push(offset);
    const checked = state.src[at + 1] === ' ' ? '' : ' checked=""';
    // Named by its task's text, which screen readers would otherwise not say.
    const name = headingText(token);
    const label = name ? ` aria-label="${md.utils.escapeHtml(name)}"` : '';
    box.content = `<input class="task-list-item-checkbox"${checked}${label} data-task-offset="${offset}" type="checkbox">`;
  });
});

// Quote marks and list markers, then the task marker and its space.
const TASK_LEAD = /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*\[[ xX]\] /;

function startsOfLines(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

// Default fences put attributes on <code>; scroll sync needs the line on <pre> (Ruling 65).
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  if (!token) return '';
  const lang = md.utils.unescapeAll(token.info).trim().split(/\s+/)[0] ?? '';
  const line = token.attrGet('data-source-line');
  const lineAttr = line === null ? '' : ` data-source-line="${line}"`;
  if (lang.toLowerCase() === 'mermaid') {
    return `<pre class="mermaid-src"${lineAttr}>${md.utils.escapeHtml(token.content)}</pre>\n`;
  }
  if (lang.toLowerCase() === 'math') return displayPlaceholder(md, token.content.replace(/\n$/, ''), line);
  const cls = lang ? `hljs language-${md.utils.escapeHtml(lang)}` : 'hljs';
  return `<pre${lineAttr}><code class="${cls}">${highlightCode(token.content, lang)}</code></pre>\n`;
};

// A wide table scrolls inside its wrapper, so it stays a table to screen readers. The wrapper
// takes the line, as scroll sync reads only top-level blocks (Ruling 141).
md.renderer.rules.table_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx];
  if (!token) return '';
  const line = token.attrGet('data-source-line');
  const lineAttr = line === null ? '' : ` data-source-line="${line}"`;
  token.attrs = token.attrs?.filter(([name]) => name !== 'data-source-line') ?? null;
  return `<div class="table-scroll"${lineAttr}>\n${self.renderToken(tokens, idx, options)}`;
};

md.renderer.rules.table_close = (tokens, idx, options, _env, self) =>
  `${self.renderToken(tokens, idx, options)}</div>\n`;

/** The plain text of a heading's parsed inline token. */
export function headingText(inline: Token | undefined): string {
  const parts = (inline?.children ?? []).map((child): string => {
    if (child.type === 'text' || child.type === 'code_inline') return child.content;
    if (child.type === 'math_inline') return child.markup + child.content + child.markup;
    if (child.type === 'softbreak' || child.type === 'hardbreak') return ' ';
    if (child.type === 'image') return headingText(child);
    return '';
  });
  return parts.join('').trim();
}

// A private instance, so the hook below never leaks into other DOMPurify users.
const purify = DOMPurify(window);

// Task-list checkboxes are the only inputs a document may show (Ruling 67).
purify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName !== 'input') return;
  const type = (node as Element).getAttribute('type');
  if (type?.toLowerCase() !== 'checkbox') node.parentNode?.removeChild(node);
});

// A document must not restyle the app or draw fake UI over it (Rulings 67, 85).
// What a document can still forge (h- ids, line numbers, math placeholders, table-scroll) is
// untrusted in later steps.
const RENDERER_CLASS =
  /^(hljs|hljs-[a-z0-9_-]+|language-.+|task-list-item(-checkbox)?|contains-task-list|mermaid-src|table-scroll|math-inline|math-display-style|math-display)$/;
purify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (data.attrName === 'class') {
    data.attrValue = data.attrValue.split(/\s+/).filter((c) => RENDERER_CLASS.test(c)).join(' ');
    data.keepAttr = data.attrValue !== '';
  } else if (data.attrName === 'id') {
    data.keepAttr = data.attrValue.startsWith('h-');
  } else if (data.attrName === 'data-source-line' || data.attrName === 'data-task-offset') {
    data.keepAttr = /^\d+$/.test(data.attrValue);
  }
});

// SANITIZE_DOM stays on; the h- prefix keeps heading ids clear of it (Ruling 64).
const SANITIZE = {
  FORBID_TAGS: [
    'style', 'form', 'button', 'textarea', 'select', 'option', 'dialog', 'iframe', 'object', 'embed',
    // An image map's areas are links that would bypass the preview's click handler (Ruling 97).
    'map', 'area',
  ],
  // `download` would save a file instead of opening the link (Ruling 88).
  FORBID_ATTR: ['style', 'popover', 'download'],
  // Documents may not set data-tauri-drag-region or other data-* (Ruling 87).
  ALLOW_DATA_ATTR: false,
  ADD_ATTR: ['data-source-line'],
};

const SANITIZE_TASKS = { ...SANITIZE, ADD_ATTR: [...SANITIZE.ADD_ATTR, 'data-task-offset'] };
