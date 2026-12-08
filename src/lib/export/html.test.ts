import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { message, save } from '@tauri-apps/plugin-dialog';
import { createDoc, docs, opening, type DocState } from '../docs/store.svelte';
import { claimPath, fetchRemoteImage, readImageAsDataUri, releasePath, writeTextFile } from '../ipc';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { DEFAULT_SETTINGS, settings, type Settings } from '../settings/settings.svelte';
import { applyTheme } from '../theme/theme';
import { renderMarkdown } from '../render/markdown';
import { fakeScrollWidths } from '../../test/layout';
import { readSource } from '../../test/source';
import { shownParts } from '../../test/visibleText';
import { buildStandaloneHtml, exportHtml, inlineFonts, mathCss } from './html';

vi.mock('../ipc', () => ({
  readImageAsDataUri: vi.fn(),
  fetchRemoteImage: vi.fn(),
  writeTextFile: vi.fn(async () => 'hash'),
  normalizePath: vi.fn(async (path: string) => path),
  claimPath: vi.fn(async () => null),
  releasePath: vi.fn(async () => {}),
  setWindowAppearance: vi.fn(async () => {}),
}));
vi.mock('../render/markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../render/markdown')>();
  return { ...actual, renderMarkdown: vi.fn(actual.renderMarkdown) };
});
vi.mock('../settings/settings.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings/settings.svelte')>()),
  updateSettings: vi.fn(async () => {}),
}));
vi.mock('../os/open', () => ({ openPaths: vi.fn() }));
vi.mock('../os/platform', () => ({ currentPlatform: vi.fn(() => 'macos') }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(async () => {}), save: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ setBackgroundColor: async () => {} }),
}));
// Real mermaid cannot lay out under jsdom. Its SVGs carry their own <style>, as real ones do.
const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));
let mermaidTheme: string | undefined;

const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 5));

function doc(text: string, path: string | null = '/notes/doc.md', title = 'doc.md'): DocState {
  return { id: `doc-${Math.random()}`, path, title, text } as DocState;
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

const light = () => buildStandaloneHtml(doc(SAMPLE), { theme: 'light' });

const SAMPLE = [
  '---',
  'title: Plan',
  '---',
  '# Intro',
  '',
  'Text with `code` and [a link](#Intro).',
  '',
  '```js',
  'const a = 1;',
  '```',
  '',
  '| A | B |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '```mermaid',
  'graph TD; A-->B',
  '```',
  '',
  '```mermaid',
  'graph TD; A-->B',
  '```',
  '',
  '![Chart](img/a.png)',
  '',
].join('\n');

beforeEach(() => {
  vi.clearAllMocks();
  docs.clear();
  opening.clear();
  settings.remoteImages = 'ask';
  applyTheme({ ...structuredClone(DEFAULT_SETTINGS), theme: 'light' } as Settings);
  vi.mocked(readImageAsDataUri).mockImplementation((path) => later(`data:image/png;base64,${btoa(path)}`));
  vi.mocked(fetchRemoteImage).mockImplementation((url) => later(`data:image/png;base64,${btoa(url)}`));
  mermaid.initialize.mockImplementation((config: { theme?: string }) => (mermaidTheme = config.theme));
  mermaid.render.mockImplementation(async (id: string, src: string) =>
    later({
      svg:
        `<svg id="${id}" xmlns="http://www.w3.org/2000/svg"><style>#${id} .edge{stroke:red}</style>` +
        `<g class="edge"><text>${mermaidTheme}:${src.trim()}</text></g></svg>`,
    }),
  );
});

describe('buildStandaloneHtml', () => {
  it('is one HTML file with a CSP that loads nothing, and no script', async () => {
    const html = await light();

    expect(html.startsWith('<!doctype html>\n')).toBe(true);
    expect(html).not.toMatch(/<script/i);
    const page = parse(html);
    const csp = page.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(csp?.getAttribute('content')).toBe("default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    // Before the style, so it covers everything after it.
    expect(page.head.firstElementChild?.getAttribute('charset')).toBe('utf-8');
    expect(page.head.children[1]).toBe(csp);
    expect(page.title).toBe('doc');
  });

  it('has one document <style> with the light variables, tokens, highlight and article CSS, plus each diagram\'s own (Ruling 306)', async () => {
    const page = parse(await light());

    expect(page.head.querySelectorAll('style')).toHaveLength(1);
    expect(page.querySelectorAll('style')).toHaveLength(1 + page.querySelectorAll('svg').length);
    const css = page.head.querySelector('style')!.textContent!;
    expect(css).toContain(`--bg: ${settings.palettes.light.background};`);
    expect(css).toContain('--scheme: light;');
    expect(css).toContain('--preview-code-keyword: #1d4ed8;');
    expect(css).toContain('.hljs-keyword');
    expect(css).toMatch(/\.article\.reading \.page \{\s*max-width: 720px;/);
    expect(css).toMatch(/\.article \.front-matter \{/);
    expect(page.documentElement.dataset.theme).toBe('light');
  });

  it('leaves out the app chrome, so the page scrolls (Ruling 306)', async () => {
    const css = parse(await light()).head.querySelector('style')!.textContent!;

    // .sr-only clips only its own 1 px box, which never stops the page scrolling (Ruling 132).
    expect(css.replace(/\.article \.sr-only \{[^}]*\}/, '')).not.toContain('overflow: hidden');
    expect(css).not.toContain('prefers-color-scheme');
    expect(css).not.toContain('.notice');
    expect(css).not.toContain('.preview-frame');
    expect(css).toMatch(/body \{\s*margin: 0;\s*\}/);
  });

  it('is the Read-mode render: front matter, highlighted code, a table, diagrams and the image', async () => {
    const page = parse(await light());

    expect(page.querySelector('.article.reading .page')).not.toBeNull();
    expect(page.querySelector('.front-matter')!.textContent).toContain('Plan');
    expect(page.querySelector('pre code.hljs .hljs-keyword')!.textContent).toBe('const');
    expect(page.querySelector('table td')!.textContent).toBe('1');
    expect(page.querySelector('img')!.getAttribute('src')).toBe(`data:image/png;base64,${btoa('/notes/img/a.png')}`);
    expect(readImageAsDataUri).toHaveBeenCalledWith('/notes/img/a.png');
    const svgs = [...page.querySelectorAll('.mermaid-diagram svg')];
    expect(svgs).toHaveLength(2);
    expect(svgs[0].textContent).toContain('default:graph TD; A-->B');
    // The same diagram twice: its ids, and the style rules keyed on them, stay apart.
    expect(new Set(svgs.map((svg) => svg.id)).size).toBe(2);
    expect(svgs[1].querySelector('style')!.textContent).toContain(`#${svgs[1].id} .edge`);
  });

  it('keeps a diagram\'s name and description, which are the document\'s own text (Ruling 129)', async () => {
    const text = '```mermaid\ngraph TD\n  accTitle: Sales\n  accDescr: By month\n  A-->B\n```\n';
    const page = parse(await buildStandaloneHtml(doc(text), { theme: 'light' }));

    const wrapper = page.querySelector('.mermaid-diagram')!;
    expect([wrapper.getAttribute('role'), wrapper.getAttribute('aria-label')]).toEqual(['img', 'Sales']);
    expect(page.getElementById(wrapper.getAttribute('aria-describedby') ?? '')?.textContent).toBe('By month');
  });

  it('uses the dark palette, tokens and diagrams for the dark theme', async () => {
    const page = parse(await buildStandaloneHtml(doc(SAMPLE), { theme: 'dark' }));

    expect(page.documentElement.dataset.theme).toBe('dark');
    const css = page.head.querySelector('style')!.textContent!;
    expect(css).toContain(`--bg: ${settings.palettes.dark.background};`);
    expect(css).toContain("[data-theme='dark']");
    expect(page.querySelector('.mermaid-diagram svg')!.textContent).toContain('dark:graph TD');
  });

  it('points #fragment links at heading ids and keeps file links as written (Ruling 308)', async () => {
    const text = '# Intro\n\n## Next Part\n\n[a](#Intro) [b](#next-part) [c](#nowhere) [rel](other.md) [ext](https://example.com/)\n';
    const links = [...parse(await buildStandaloneHtml(doc(text), { theme: 'light' })).querySelectorAll('.content a')];

    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '#h-intro',
      '#h-next-part',
      '#nowhere',
      'other.md',
      'https://example.com/',
    ]);
  });

  it('leaves an untitled doc\'s relative images as alt boxes, but embeds absolute ones', async () => {
    const page = parse(await buildStandaloneHtml(doc('![Rel](img/a.png) ![Abs](/abs/d.png)\n', null, 'Untitled-1'), { theme: 'light' }));

    expect(shownParts(page.querySelector('.image-alt'))).toEqual(['Rel', 'Image not available']);
    expect(page.querySelectorAll('img')).toHaveLength(1);
    expect(readImageAsDataUri).toHaveBeenCalledTimes(1);
    expect(readImageAsDataUri).toHaveBeenCalledWith('/abs/d.png');
  });

  it('keeps task boxes disabled and without source offsets (v0.2.2 M1.3)', async () => {
    const box = parse(await buildStandaloneHtml(doc('- [ ] a\n'), { theme: 'light' })).querySelector('input')!;

    expect([box.disabled, box.hasAttribute('data-task-offset')]).toEqual([true, false]);
  });

  it('leaves the lang key out of the front matter card, and shows no card for lang alone (spec item 7)', async () => {
    const both = parse(await buildStandaloneHtml(doc('---\nLang: en-GB\ntitle: Plan\n---\n# Intro\n'), { theme: 'light' }));
    expect([...both.querySelectorAll('.front-matter .fm-key')].map((k) => k.textContent)).toEqual(['title']);

    const two = parse(await buildStandaloneHtml(doc('---\nLang: fr\ntitle: Plan\nlang: en-GB\n---\n# Intro\n'), { theme: 'light' }));
    expect([...two.querySelectorAll('.front-matter .fm-key')].map((k) => k.textContent)).toEqual(['title']);

    const alone = parse(await buildStandaloneHtml(doc('---\nLang: fr\nlang: en-GB\n---\n# Intro\n'), { theme: 'light' }));
    expect(alone.querySelector('.front-matter')).toBeNull();
    expect(alone.querySelector('h1')?.textContent).toBe('Intro');
    const plain = parse(await buildStandaloneHtml(doc('---\nlang: en-GB\n---\n# Intro\n'), { theme: 'light' }));
    expect(plain.querySelector('.front-matter')).toBeNull();
  });

  it('escapes the title', async () => {
    const html = await buildStandaloneHtml(doc('x', '/n/a<b>&.md', 'a<b>&.md'), { theme: 'light' });
    expect(html).toContain('<title>a&lt;b&gt;&amp;</title>');
  });
});

// No diagrams, whose ids count up per process, and no `$` pair, which would be maths.
const NO_MATHS = [
  '---',
  'title: Plain',
  '---',
  '# Costs',
  '',
  'Ten pounds with `code`, **bold**, a [link](#costs) and [the web](https://example.com/).',
  '',
  '```js',
  'const total = 10;',
  '```',
  '',
  '| Item | Price |',
  '|---|---:|',
  '| Tea | 2 |',
  '',
  '- [ ] Book the hall',
  '- [x] Print posters',
  '',
  '> A quote.',
  '',
  '![Chart](img/a.png)',
  '',
].join('\n');

describe('buildStandaloneHtml without maths', () => {
  // Taken at c961dad, byte-equal to main's export (Ruling 58). Windows checks out CRLF.
  it('exports exactly as before maths existed: the same bytes and CSP (Ruling 58)', async () => {
    const lf = (text: string) => text.replace(/\r\n/g, '\n');
    const html = await buildStandaloneHtml(doc(NO_MATHS), { theme: 'light' });

    expect(lf(html)).toBe(lf(readSource('src/lib/export/fixtures/no-maths.html')));
  });
});

describe('buildStandaloneHtml with wide content (spec item 9)', () => {
  it('keeps the table wrapper, which scrolls a wide table, with no tab stops (Ruling 144)', async () => {
    const restoreWidths = fakeScrollWidths((el) => el.matches('.table-scroll, pre, .mermaid-diagram'));
    try {
      const html = await buildStandaloneHtml(doc('| a |\n| - |\n\n```js\nx\n```\n'), { theme: 'light' });
      const content = parse(html).querySelector('.content')!;

      expect(content.querySelector(':scope > .table-scroll > table')).not.toBeNull();
      expect(content.querySelectorAll('[tabindex], [role="region"]')).toHaveLength(0);
      expect(html).not.toMatch(/data-scroll/);
    } finally {
      restoreWidths();
    }
  });
});

describe('buildStandaloneHtml with maths (spec item 9)', () => {
  const MATHS = 'Area $\\pi r^2$.\n\n$$\nx^2\n$$\n';
  const csp = (page: Document) => page.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content');
  const fontUrls = (html: string) => [...html.matchAll(/url\(\s*['"]?([^'")]*)/gi)].map((m) => m[1]);

  it('draws the formulas and carries KaTeX\'s styles, with every font inside the file', async () => {
    const html = await buildStandaloneHtml(doc(MATHS), { theme: 'light' });
    const page = parse(html);

    expect(page.querySelectorAll('.content .katex')).toHaveLength(2);
    expect(page.head.querySelectorAll('style')).toHaveLength(1);
    const css = page.head.querySelector('style')!.textContent!;
    expect(css).toContain('.katex');
    expect(css).toContain('.article .content .math-display');
    const faces = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
    expect(faces).toHaveLength(20);
    for (const face of faces) expect(face).toMatch(/src:\s*url\(data:font\/woff2;base64,[A-Za-z0-9+/]+=*\) format\("woff2"\)\s*[;}]/);
    // Only woff2 data: URLs: no woff, ttf, http, relative, /@fs or /assets one (Ruling 60).
    expect(fontUrls(html)).toHaveLength(20);
    for (const url of fontUrls(html)) expect(url).toMatch(/^data:font\/woff2;base64,/);
    expect(css).not.toMatch(/@import|https?:|\/@fs\/|\/assets\//);
  });

  it('lets its CSP load fonts from inside the file only', async () => {
    const page = parse(await buildStandaloneHtml(doc(MATHS), { theme: 'light' }));
    expect(csp(page)).toBe("default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
  });

  it('inlines 20 different fonts, each real woff2', async () => {
    const urls = fontUrls(await buildStandaloneHtml(doc(MATHS), { theme: 'light' }));

    expect(new Set(urls).size).toBe(20);
    for (const url of urls) expect(atob(url.split(',')[1]).slice(0, 4)).toBe('wOF2');
  });

  it('carries the maths styles, fonts and CSP for a document with inline formulas only (Ruling 63)', async () => {
    const html = await buildStandaloneHtml(doc('Area $\\pi r^2$ and $x$.\n'), { theme: 'light' });
    const page = parse(html);

    expect(page.querySelector('.content .math-display, .content .katex-display')).toBeNull();
    expect(page.querySelectorAll('.content .katex')).toHaveLength(2);
    const css = page.head.querySelector('style')!.textContent!;
    expect(css).toContain('.article .content .math-inline-error {');
    expect(fontUrls(html)).toHaveLength(20);
    for (const url of fontUrls(html)) expect(url).toMatch(/^data:font\/woff2;base64,/);
    expect(csp(page)).toContain('font-src data:');
  });

  it('styles a document whose formulas all fail, though nothing drew (Ruling 59)', async () => {
    const page = parse(await buildStandaloneHtml(doc('$$\n\\frac{1}{\n$$\n\nHalf $\\frac{1}{$ done.\n'), { theme: 'light' }));

    expect(page.querySelector('.content .katex')).toBeNull();
    expect(page.querySelector('.content .math-error')).not.toBeNull();
    expect(page.querySelector('.content .math-inline-error')).not.toBeNull();
    const css = page.head.querySelector('style')!.textContent!;
    expect(css).toContain('.article .content .math-error {');
    expect(css).toContain('.article .content .math-inline-error {');
    expect(csp(page)).toContain('font-src data:');
  });
});

describe('inlineFonts (Ruling 60)', () => {
  const fonts = new Map([
    ['KaTeX_AMS-Regular', 'data:font/woff2;base64,QU1T'],
    ['KaTeX_Main-Bold', 'data:font/woff2;base64,Qk9MRA=='],
    ['KaTeX_Main-BoldItalic', 'data:font/woff2;base64,Qkk='],
    ['KaTeX_Size3-Regular', 'data:font/woff2;base64,U0laRTM='],
  ]);
  const face = (family: string, src: string) => `@font-face{font-family:${family};src:${src}}`;

  it.each([
    ['the build\'s hashed /assets/ names', '/assets/KaTeX_AMS-Regular-BqX_b4-u.woff2', '/assets/KaTeX_AMS-Regular-Dq9a_1Lx.woff', '/assets/KaTeX_AMS-Regular-a1-B2c3D.ttf'],
    ['vitest\'s /@fs/ paths', '/@fs/repo/node_modules/katex/dist/fonts/KaTeX_AMS-Regular.woff2', '/@fs/repo/node_modules/katex/dist/fonts/KaTeX_AMS-Regular.woff', '/@fs/repo/node_modules/katex/dist/fonts/KaTeX_AMS-Regular.ttf'],
    ['KaTeX\'s own relative names, quoted', '"fonts/KaTeX_AMS-Regular.woff2"', "'fonts/KaTeX_AMS-Regular.woff'", 'fonts/KaTeX_AMS-Regular.ttf'],
  ])('keeps only the woff2 data: URL for %s', (_name, woff2, woff, ttf) => {
    const css = face('KaTeX_AMS', `url(${woff2}) format("woff2"),url(${woff}) format("woff"),url(${ttf}) format("truetype")`);
    expect(inlineFonts(css, fonts)).toBe('@font-face{font-family:KaTeX_AMS;src:url(data:font/woff2;base64,QU1T) format("woff2")}');
  });

  it('names a font already inlined by the build from its woff and ttf entries', () => {
    const css = face(
      'KaTeX_Size3',
      'url(data:font/woff2;base64,c2l6ZTM=) format("woff2"),url(/assets/KaTeX_Size3-Regular-CrX1.woff) format("woff"),url(/assets/KaTeX_Size3-Regular-Zz9.ttf) format("truetype")',
    );
    expect(inlineFonts(css, fonts)).toBe('@font-face{font-family:KaTeX_Size3;src:url(data:font/woff2;base64,U0laRTM=) format("woff2")}');
  });

  it('tells Main-Bold from Main-BoldItalic, and leaves other rules alone', () => {
    const css = [
      '.katex{font:normal 1.21em KaTeX_Main}',
      face('KaTeX_Main', 'url(/assets/KaTeX_Main-BoldItalic-x1.woff2) format("woff2")'),
      face('KaTeX_Main', 'url(/assets/KaTeX_Main-Bold-x2.woff2) format("woff2");font-weight:700'),
    ].join('\n');
    expect(inlineFonts(css, fonts)).toBe(
      [
        '.katex{font:normal 1.21em KaTeX_Main}',
        face('KaTeX_Main', 'url(data:font/woff2;base64,Qkk=) format("woff2")'),
        face('KaTeX_Main', 'url(data:font/woff2;base64,Qk9MRA==) format("woff2");font-weight:700'),
      ].join('\n'),
    );
  });

  it('fails rather than leave a font that loads from outside the file', () => {
    expect(() => inlineFonts(face('KaTeX_New', 'url(/assets/KaTeX_New-Regular-x.woff2) format("woff2")'), fonts)).toThrow(
      'No woff2 font for KaTeX_New-Regular-x.woff2',
    );
  });
});

describe('mathCss', () => {
  it('is the whole of math.css, with KaTeX\'s 20 fonts inlined as woff2', async () => {
    const css = await mathCss();

    expect(css).toContain('.katex-display');
    expect(css).toContain('.article .content .math-display-style > .katex-display');
    expect(css.match(/@font-face/g)).toHaveLength(20);
    expect(css.match(/url\(/g)).toHaveLength(20);
    expect(css.match(/url\(data:font\/woff2;base64,/g)).toHaveLength(20);
  });
});

describe('maths CSS loading (Ruling 64)', () => {
  // A build would show it; this keeps the ~347 KB of fonts out of every app start without one.
  it('reaches math.css?inline and the woff2 fonts only through import(), never eagerly', () => {
    const source = readSource('src/lib/export/html.ts').replace(/\r\n/g, '\n');
    const globs = [...source.matchAll(/import\.meta\.glob\b[^(]*\(([^)]*)\)/g)].map((m) => m[1]);

    expect(globs).toHaveLength(1);
    expect(globs[0]).toContain('katex/dist/fonts/*.woff2');
    expect(globs[0]).not.toMatch(/\beager\b/);
    expect(source).not.toMatch(/^import\b[^;]*(math\.css|\.woff2)/m);
    const inlines = [...source.matchAll(/(\S*)['"][^'"\s]*math\.css\?inline['"]/g)].map((m) => m[1]);
    expect(inlines).toEqual(['import(']);
  });
});

describe('buildStandaloneHtml privacy (Ruling 307)', () => {
  beforeEach(() => {
    // Even when the app would load them, the export never fetches remote images.
    settings.remoteImages = 'load';
  });

  // Every attribute that names the remote host may only be a link's href.
  function expectNothingRemote(html: string) {
    const page = parse(html);
    for (const el of page.querySelectorAll('*')) {
      for (const attr of el.attributes) {
        if (!attr.value.includes('x.example')) continue;
        expect(`${el.localName} ${attr.name}`).toBe('a href');
      }
    }
    for (const img of page.querySelectorAll('img')) expect(img.getAttribute('src')).toMatch(/^data:/);
    expect(html).not.toMatch(/@import|url\(\s*['"]?(?!#|data:)[a-z/\\]/i);
    expect(fetchRemoteImage).not.toHaveBeenCalled();
  }

  it('turns remote images into links showing the alt text or the address', async () => {
    const text = '![Far](https://x.example/b.png) ![](//x.example/c.png) [![Badge](https://x.example/d.svg)](https://example.com/)\n';
    const html = await buildStandaloneHtml(doc(text), { theme: 'light' });

    const links = [...parse(html).querySelectorAll('.content a')].map((a) => [a.getAttribute('href'), a.textContent]);
    expect(links).toEqual([
      ['https://x.example/b.png', 'Far'],
      ['https://x.example/c.png', 'https://x.example/c.png'],
      // Inside a link, the image's text joins the link it is in.
      ['https://example.com/', 'Badge'],
    ]);
    expect(parse(html).querySelector('img')).toBeNull();
    expectNothingRemote(html);
  });

  // The pre-flight's probe: what the sanitiser keeps or removes, all loaders of remote content.
  it.each([
    ['img srcset', '<img src="https://x.example/s.png" srcset="https://x.example/s2.png 2x">'],
    ['video src and poster', '<video src="https://x.example/v.mp4" poster="https://x.example/p.png"></video>'],
    ['audio src', '<audio src="https://x.example/a.mp3"></audio>'],
    ['picture source srcset', '<picture><source srcset="https://x.example/p.webp"><img src="q.png"></picture>'],
    ['input type=image', '<input type="image" src="https://x.example/i.png">'],
    ['svg image and use', '<svg><image href="https://x.example/svgimg.png"/><use href="https://x.example/u.svg#a"/></svg>'],
    ['svg xlink:href and feImage', '<svg><image xlink:href="https://x.example/x.png"/><filter id="f"><feImage href="https://x.example/fe.png"/></filter></svg>'],
    [
      'link, meta refresh and base',
      '<link rel="stylesheet" href="https://x.example/s.css"><meta http-equiv="refresh" content="0;url=https://x.example"><base href="https://x.example/">',
    ],
    ['table background', '<table background="https://x.example/bg.png"><tr><td>x</td></tr></table>'],
    ['object, embed and iframe', '<object data="https://x.example/o"></object><embed src="https://x.example/e"><iframe src="https://x.example/f"></iframe>'],
    ['track src and script', '<track src="https://x.example/t.vtt"><script>alert(1)</script><a href="javascript:alert(1)" onclick="x()">j</a>'],
    ['form and svg style @import', '<form action="https://x.example"><input name=a></form><svg><style>@import "https://x.example/x.css";</style></svg>'],
    ['link ping', '<a href="https://example.com/" ping="https://x.example/ping">p</a>'],
  ])('keeps nothing remote from %s', async (_name, markup) => {
    const html = await buildStandaloneHtml(doc(`${markup}\n`), { theme: 'light' });

    expectNothingRemote(html);
    expect(html).not.toMatch(/<(script|iframe|object|embed|base|link|form)\b|\son\w+=|javascript:/i);
  });

  it('never puts a remote-loading attribute into the app page while it renders', async () => {
    const added: Element[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node instanceof Element) added.push(node, ...node.querySelectorAll('*'));
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      await buildStandaloneHtml(doc('<video src="https://x.example/v.mp4" poster="https://x.example/p.png"></video>\n\n![Far](https://x.example/b.png)\n'), { theme: 'light' });
      await later(null);
    } finally {
      observer.disconnect();
    }
    expect(added.length).toBeGreaterThan(0);
    for (const el of added) {
      for (const attr of el.attributes) {
        if (attr.value.includes('x.example')) expect(`${el.localName} ${attr.name}`).toBe('a href');
      }
    }
  });

  // The critic's vectors: SVG paint and effect references the CSP alone was stopping (Ruling 320).
  it.each([
    ['fill', '<svg><rect width="9" height="9" fill="url(https://x.example/fill#p)"/></svg>'],
    ['stroke', '<svg><rect width="9" height="9" stroke="url(&quot;https://x.example/stroke#p&quot;)"/></svg>'],
    ['mask', '<svg><rect width="9" height="9" mask="url(https://x.example/mask#m)"/></svg>'],
    ['clip-path', '<svg><rect width="9" height="9" clip-path="url(//x.example/clip#c)"/></svg>'],
    ['marker-end', '<svg><path d="M0 0L9 9" marker-end="url(https://x.example/marker#m)"/></svg>'],
    ['filter', '<svg><rect width="9" height="9" filter="url(https://x.example/filter#f)"/></svg>'],
    ['mask image-set', '<svg><rect width="9" height="9" mask="image-set(&quot;https://x.example/set&quot; 1x)"/></svg>'],
    // A scheme without // still loads, in any letter case (Ruling 329).
    ['image-set with http:host', '<svg><rect width="9" height="9" mask="image-set(&quot;http:x.example/a&quot; 1x)"/></svg>'],
    ['-webkit-image-set', '<svg><rect width="9" height="9" mask="-webkit-image-set(&quot;http:x.example/b&quot; 1x)"/></svg>'],
    ['upper-case HTTP:', '<svg><rect width="9" height="9" mask="IMAGE-SET(&quot;HTTP:x.example/c&quot; 1x)"/></svg>'],
    ['src()', '<svg><rect width="9" height="9" mask="src(&quot;http:x.example/d&quot;)"/></svg>'],
    ['image-set with //host', '<svg><rect width="9" height="9" mask="image-set(&quot;//x.example/f&quot; 1x)"/></svg>'],
    ['image-set with \\\\host', '<svg><rect width="9" height="9" mask="image-set(&quot;\\\\x.example\\g&quot; 1x)"/></svg>'],
    // URL parsers drop tab, LF and CR, so these still name http: and // (Ruling 331).
    ['image-set with http&Tab;:', '<svg><rect width="9" height="9" mask="image-set(&quot;http&Tab;:x.example/h&quot; 1x)"/></svg>'],
    ['-webkit-image-set with http&NewLine;:', '<svg><rect width="9" height="9" mask="-webkit-image-set(&quot;http&NewLine;:x.example/i&quot; 1x)"/></svg>'],
    ['image-set with /&Tab;/', '<svg><rect width="9" height="9" mask="image-set(&quot;/&Tab;/x.example/j&quot; 1x)"/></svg>'],
    ['relative url()', '<svg><rect width="9" height="9" fill="url(foo.png)"/></svg>'],
    ['data: URI that loads', '<svg><rect width="9" height="9" mask="url(data:image/svg+xml,%3Cimage href=%22http:x.example/e%22/%3E#m)"/></svg>'],
  ])('drops an SVG %s that points off the page', async (_name, markup) => {
    const html = await buildStandaloneHtml(doc(`${markup}\n`), { theme: 'light' });

    expectNothingRemote(html);
    expect(parse(html).querySelector('.content rect, .content path')).not.toBeNull();
  });

  it.each([
    ['a URL', '<blockquote cite="https://x.example/q">q</blockquote>'],
    ['a network path', '<blockquote cite="\\\\x.example\\q">q</blockquote>'],
  ])('drops any other attribute whose value is %s (Ruling 320)', async (_name, markup) => {
    const html = await buildStandaloneHtml(doc(`${markup}\n`), { theme: 'light' });
    expect(parse(html).querySelector('.content blockquote')!.hasAttribute('cite')).toBe(false);
  });

  it('drops a plain value with a tab inside its scheme, even if the sanitiser let it through (Ruling 331)', async () => {
    const actual = vi.mocked(renderMarkdown).getMockImplementation()!;
    vi.mocked(renderMarkdown).mockImplementationOnce((text) => ({
      ...actual(text),
      html: '<p><object data="ht&Tab;tp://x.example/o"></object><q cite="/&#13;/x.example/q">q</q></p>',
    }));
    const page = parse(await buildStandaloneHtml(doc('x\n'), { theme: 'light' }));
    expect(page.querySelector('.content object')!.hasAttribute('data')).toBe(false);
    expect(page.querySelector('.content q')!.hasAttribute('cite')).toBe(false);
  });

  it('drops a plain value with leading control characters before its scheme, as URL parsers skip them (Ruling 334)', async () => {
    const actual = vi.mocked(renderMarkdown).getMockImplementation()!;
    vi.mocked(renderMarkdown).mockImplementationOnce((text) => ({
      ...actual(text),
      html: '<p><object data="&#1;http://x.example/o"></object><q cite=" &#31;//x.example/q">q</q></p>',
    }));
    const page = parse(await buildStandaloneHtml(doc('x\n'), { theme: 'light' }));
    expect(page.querySelector('.content object')!.hasAttribute('data')).toBe(false);
    expect(page.querySelector('.content q')!.hasAttribute('cite')).toBe(false);
  });

  it('keeps aria-describedby text that looks like a scheme and a call (Ruling 334)', async () => {
    const page = parse(await buildStandaloneHtml(doc('<span aria-describedby="Note: see (1)">s</span>\n'), { theme: 'light' }));
    expect(page.querySelector('.content span[aria-describedby]')!.getAttribute('aria-describedby')).toBe('Note: see (1)');
  });

  it('keeps alt, title and aria-* text, which never loads (Ruling 331)', async () => {
    const text = '![Note: see (1)](img/a.png) <abbr title="Note: see (1)">n</abbr> <span aria-label="Note: see (1)">s</span>\n';
    const page = parse(await buildStandaloneHtml(doc(text), { theme: 'light' }));
    expect(page.querySelector('.content img')!.getAttribute('alt')).toBe('Note: see (1)');
    expect(page.querySelector('.content abbr')!.getAttribute('title')).toBe('Note: see (1)');
    expect(page.querySelector('.content span[aria-label]')!.getAttribute('aria-label')).toBe('Note: see (1)');
  });

  it('keeps data: in any letter case (Ruling 331)', async () => {
    const markup = '<svg><rect width="9" height="9" mask="image-set(&quot;DATA:image/png;base64,AAAA&quot; 1x)"/><rect width="9" height="9" fill="url(DATA:image/png;base64,AAAA)"/></svg>';
    const page = parse(await buildStandaloneHtml(doc(`${markup}\n`), { theme: 'light' }));
    expect(page.querySelector('.content rect[mask]')).not.toBeNull();
    expect(page.querySelector('.content rect[fill]')).not.toBeNull();

    const actual = vi.mocked(renderMarkdown).getMockImplementation()!;
    vi.mocked(renderMarkdown).mockImplementationOnce((text) => ({ ...actual(text), html: '<p><q cite="DATA:text/plain,x">q</q></p>' }));
    const plain = parse(await buildStandaloneHtml(doc('x\n'), { theme: 'light' }));
    expect(plain.querySelector('.content q')!.getAttribute('cite')).toBe('DATA:text/plain,x');
  });

  it('keeps SVG references within the page', async () => {
    const markup = '<svg><defs><linearGradient id="h-g"></linearGradient></defs><rect width="9" height="9" fill="url(#h-g)"/></svg>';
    const page = parse(await buildStandaloneHtml(doc(`${markup}\n`), { theme: 'light' }));
    expect(page.querySelector('.content rect')!.getAttribute('fill')).toBe('url(#h-g)');
  });

  it('keeps an in-page <use href="#x"> (the sanitiser drops <use>; this is the strip alone), and a data: image in image-set (Ruling 329)', async () => {
    const actual = vi.mocked(renderMarkdown).getMockImplementation()!;
    vi.mocked(renderMarkdown).mockImplementationOnce((text) => ({
      ...actual(text),
      html:
        '<p><svg><defs><rect id="h-r" width="9" height="9"></rect></defs><use href="#h-r"></use>' +
        '<rect width="9" height="9" mask="image-set(&quot;data:image/png;base64,AAAA&quot; 1x)"></rect></svg></p>',
    }));
    const page = parse(await buildStandaloneHtml(doc('x\n'), { theme: 'light' }));
    expect(page.querySelector('.content use')!.getAttribute('href')).toBe('#h-r');
    expect(page.querySelector('.content rect[mask]')!.getAttribute('mask')).toContain('data:image/png');
  });

  it('drops style attributes and <style> elements even if the sanitiser let them through (Ruling 320)', async () => {
    const actual = vi.mocked(renderMarkdown).getMockImplementation()!;
    vi.mocked(renderMarkdown).mockImplementationOnce((text) => ({
      ...actual(text),
      html: '<p style="color: red">styled</p><style>p { color: red }</style><svg><style>rect { fill: red }</style></svg>',
    }));
    const page = parse(await buildStandaloneHtml(doc('x\n'), { theme: 'light' }));

    expect(page.querySelector('.content p')!.hasAttribute('style')).toBe(false);
    expect(page.querySelectorAll('.content style')).toHaveLength(0);
  });

  it('leaves no local path in the file: alt boxes say only that the image is not available (Ruling 319)', async () => {
    vi.mocked(readImageAsDataUri).mockImplementation(async (path) => {
      throw `Could not read ${path}: No such file or directory`;
    });
    const text = '![Chart](img/a.png) ![](/Users/alice/private/b.png) ![Drive](C:/x.png) ![Far](ftp://x.example/f.png)\n';
    const html = await buildStandaloneHtml(doc(text, '/Users/alice/notes/doc.md'), { theme: 'light' });

    expect(html).not.toContain('/Users/alice');
    expect(html).not.toContain('Could not read');
    const page = parse(html);
    const boxes = [...page.querySelectorAll('.image-alt')];
    // Ruling 133: the reason shows, and in the file it is always this.
    expect(boxes.map((box) => shownParts(box))).toEqual(
      ['Chart', 'Image', 'Drive', 'Far'].map((alt) => [alt, 'Image not available']),
    );
    for (const box of boxes) expect(box.hasAttribute('title')).toBe(false);
    // A parsed page has no window for getByRole, so the description is found by id.
    expect(boxes.map((box) => box.getAttribute('aria-label'))).toEqual(['Chart', 'Image', 'Drive', 'Far']);
    for (const box of boxes) {
      const reason = page.getElementById(box.getAttribute('aria-describedby') ?? '');
      expect(reason?.textContent).toBe('Image not available');
      expect(reason?.matches('.image-alt > .image-alt-reason:not(.sr-only)')).toBe(true);
    }
  });

  it('keeps data: images as they are', async () => {
    const page = parse(await buildStandaloneHtml(doc('![d](data:image/png;base64,AAAA)\n'), { theme: 'light' }));
    expect(page.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AAAA');
  });
});

describe('buildStandaloneHtml links (Ruling 321)', () => {
  it('keeps tel: and ftp: links as text only, as Word does (Ruling 324)', async () => {
    const text = '[call](tel:+441234) [files](ftp://x.example/f) [web](https://example.com/)\n';
    const content = parse(await buildStandaloneHtml(doc(text), { theme: 'light' })).querySelector('.content')!;
    const links = [...content.querySelectorAll('a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['web', 'https://example.com/']]);
    expect(content.textContent).toContain('call files web');
  });

  it('drops network-path and file: hrefs but keeps relative and web links', async () => {
    const text = [
      '[unc](//host/share)',
      '<a href="\\\\host\\share">back</a>',
      '<a href="/\\host/mixed">mixed</a>',
      // markdown-it refuses file: links; raw HTML can still write them.
      '<a href="file://host/share">filehost</a>',
      '<a href="FILE:///Users/alice/x.md">filelocal</a>',
      '[rel](other.md)',
      '[up](../up.md)',
      '[web](https://example.com/)',
    ].join(' ');
    const content = parse(await buildStandaloneHtml(doc(`${text}\n`), { theme: 'light' })).querySelector('.content')!;
    const links = [...content.querySelectorAll('a')];

    expect(content.textContent).toContain('unc back mixed filehost filelocal rel');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['rel', 'other.md'],
      ['up', '../up.md'],
      ['web', 'https://example.com/'],
    ]);
  });
});

describe('buildStandaloneHtml unlinked links (Ruling 345)', () => {
  it('unwraps a link whose href it drops, so it reads as plain text', async () => {
    const text = 'See [**unc**](//host/share), <a href="file:///x.md" title="t">file</a> and [web](https://example.com/).\n';
    const content = parse(await buildStandaloneHtml(doc(text), { theme: 'light' })).querySelector('.content')!;

    expect([...content.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['web']);
    expect(content.querySelector('p')!.innerHTML).toBe(
      'See <strong>unc</strong>, file and <a href="https://example.com/">web</a>.',
    );
  });

  it('keeps a named anchor, which a #link may jump to', async () => {
    const text = '<a name="top" href="//host/x">Top</a> [up](#top)\n';
    const content = parse(await buildStandaloneHtml(doc(text), { theme: 'light' })).querySelector('.content')!;

    expect([...content.querySelectorAll('a')].map((a) => [a.getAttribute('name'), a.getAttribute('href')])).toEqual([
      ['top', null],
      [null, '#top'],
    ]);
  });
});

describe('buildStandaloneHtml file links (Ruling 321)', () => {
  it('drops file: hrefs even if the sanitiser let them through', async () => {
    const actual = vi.mocked(renderMarkdown).getMockImplementation()!;
    vi.mocked(renderMarkdown).mockImplementationOnce((text) => ({
      ...actual(text),
      html: '<p><a href="file://host/share">f</a> <a href=" FILE:///Users/alice/x.md">g</a> <a href="other.md">h</a></p>',
    }));
    const links = [...parse(await buildStandaloneHtml(doc('x\n'), { theme: 'light' })).querySelectorAll('.content a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['other.md']);
  });
});

describe('buildStandaloneHtml page', () => {
  it('gives a heading id only to the heading, not to raw HTML that copies it (Ruling 322)', async () => {
    const text = '<div id="h-intro">fake</div>\n\n<h1 id="h-intro">Intro</h1>\n\n# Intro\n\n[go](#Intro)\n';
    const page = parse(await buildStandaloneHtml(doc(text), { theme: 'light' }));

    const owners = [...page.querySelectorAll('[id="h-intro"]')];
    expect(owners).toHaveLength(1);
    expect(owners[0].getAttribute('data-source-line')).toBe('5');
    expect(page.querySelector('.content a')!.getAttribute('href')).toBe('#h-intro');
  });

  it('renders in a hidden host that it removes afterwards (Ruling 322)', async () => {
    const before = document.body.childElementCount;
    const hosts: { el: HTMLElement; hidden: boolean }[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node instanceof HTMLElement) hosts.push({ el: node, hidden: node.hidden });
      }
    });
    observer.observe(document.body, { childList: true });
    try {
      await buildStandaloneHtml(doc(SAMPLE), { theme: 'light' });
      await later(null);
    } finally {
      observer.disconnect();
    }
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) {
      expect(host.hidden).toBe(true);
      expect(host.el.isConnected).toBe(false);
    }
    expect(document.body.childElementCount).toBe(before);
  });
});

describe('exportHtml', () => {
  beforeEach(() => {
    vi.mocked(save).mockResolvedValue('/out/doc.html');
  });

  it('offers <name>.html next to the doc and writes the light page there (Ruling 305)', async () => {
    applyTheme({ ...structuredClone(DEFAULT_SETTINGS), theme: 'dark' } as Settings);
    await exportHtml(doc('# Title\n'));

    expect(save).toHaveBeenCalledWith({
      defaultPath: '/notes/doc.html',
      filters: [{ name: 'HTML', extensions: ['html', 'htm'] }],
    });
    expect(writeTextFile).toHaveBeenCalledTimes(1);
    const [path, html] = vi.mocked(writeTextFile).mock.calls[0];
    expect(path).toBe('/out/doc.html');
    expect(html).toMatch(/^<!doctype html>/);
    expect(parse(html).documentElement.dataset.theme).toBe('light');
    expect(html).toContain(`--bg: ${settings.palettes.light.background};`);
    expect(message).not.toHaveBeenCalled();
  });

  it.each([
    ['/n/READ.MARKDOWN', 'READ.MARKDOWN', '/n/READ.html'],
    [null, 'Untitled-3', 'Untitled-3.html'],
  ])('strips the Markdown extension from %s for the default name', async (path, title, expected) => {
    vi.mocked(save).mockResolvedValue(null);
    await exportHtml(doc('x', path, title));
    expect(vi.mocked(save).mock.calls[0][0]!.defaultPath).toBe(expected);
  });

  it('writes nothing when the dialog is cancelled', async () => {
    vi.mocked(save).mockResolvedValue(null);
    await exportHtml(doc('x'));
    expect(writeTextFile).not.toHaveBeenCalled();
    expect(claimPath).not.toHaveBeenCalled();
  });

  it('refuses a file open in this window (Ruling 309)', async () => {
    createDoc({ path: '/out/doc.html', raw: 'open', hash: 'h', mode: 'edit' });
    await exportHtml(doc('# Title\n'));

    expect(writeTextFile).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith('That file is open in Lintel. Choose another name.', { title: 'Lintel', kind: 'error' });
  });

  it('refuses a file this window is opening (Ruling 309)', async () => {
    opening.add('/out/doc.html');
    await exportHtml(doc('# Title\n'));
    expect(writeTextFile).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith('That file is open in Lintel. Choose another name.', { title: 'Lintel', kind: 'error' });
  });

  it('refuses a file another window has open, without showing it there (Rulings 309, 322)', async () => {
    vi.mocked(claimPath).mockResolvedValueOnce('w-2');
    await exportHtml(doc('# Title\n'));

    expect(claimPath).toHaveBeenCalledWith('/out/doc.html', { reveal: false });
    expect(writeTextFile).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith('That file is open in Lintel. Choose another name.', { title: 'Lintel', kind: 'error' });
  });

  it('holds the claim while it writes, then releases it', async () => {
    vi.mocked(writeTextFile).mockImplementationOnce(async (path) => {
      expect(opening.has(path)).toBe(true);
      return 'hash';
    });
    await exportHtml(doc('# Title\n'));

    expect(claimPath).toHaveBeenCalledWith('/out/doc.html', { reveal: false });
    expect(releasePath).toHaveBeenCalledWith('/out/doc.html');
    expect(opening.size).toBe(0);
  });

  it('rejects when the write fails, so the menu shows the error, and still releases the claim', async () => {
    vi.mocked(writeTextFile).mockRejectedValueOnce(new Error('This file is read-only.'));
    await expect(exportHtml(doc('# Title\n'))).rejects.toThrow('This file is read-only.');
    expect(releasePath).toHaveBeenCalledWith('/out/doc.html');
    expect(opening.size).toBe(0);
  });

  it('says after writing when an untitled doc\'s relative images were left out (Ruling 308)', async () => {
    await exportHtml(doc('![Rel](img/a.png)\n', null, 'Untitled-1'));

    expect(writeTextFile).toHaveBeenCalledTimes(1);
    expect(message).toHaveBeenCalledWith('Save the document first to embed its local images.', {
      title: 'Export as HTML',
      kind: 'info',
    });
    expect(vi.mocked(writeTextFile).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(message).mock.invocationCallOrder[0]);
  });

  it.each([
    ['an untitled doc without relative images', doc('![Abs](/abs/d.png) ![Far](https://x.example/b.png)\n', null, 'Untitled-1')],
    ['a saved doc with relative images', doc('![Rel](img/a.png)\n')],
  ])('says nothing for %s', async (_name, d) => {
    await exportHtml(d);
    expect(writeTextFile).toHaveBeenCalledTimes(1);
    expect(message).not.toHaveBeenCalled();
  });
});

// What Lintel writes into the page and its dialogs is in the UI language at export time (Rulings 50, 53).
describe('HTML export in the UI language', () => {
  beforeEach(() => {
    registerLanguage({
      tag: 'de-x-fixture',
      nativeName: 'de-x-fixture',
      messages: {
        'a11y.diagram': 'Schaubild',
        'a11y.imageNotAvailable': 'Bild fehlt',
        'render.math.tooLong': 'Zu lang: {count} Zeichen, höchstens {limit}.',
        'export.filterHtml': 'HTML-Seite',
        'export.saveFirstForImages': 'Erst sichern.',
        'export.title.html': 'Als HTML',
      } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
  });

  it("writes an image box's reason, a diagram's name and a formula's error in the language in use", async () => {
    const text = `![Rel](img/a.png)\n\n\`\`\`mermaid\ngraph TD; A-->B\n\`\`\`\n\n$$\n${'x'.repeat(4001)}\n$$\n`;
    const english = parse(await buildStandaloneHtml(doc(text, null, 'Untitled-1'), { theme: 'light' }));
    expect(english.querySelector('.math-error strong')!.textContent).toBe(
      'This formula is too long to draw: 4,001 characters. The limit is 4,000.',
    );

    setUiLanguage('de-x-fixture');
    const page = parse(await buildStandaloneHtml(doc(text, null, 'Untitled-1'), { theme: 'light' }));

    expect(shownParts(page.querySelector('.image-alt'))).toEqual(['Rel', 'Bild fehlt']);
    expect(page.querySelector('.mermaid-diagram')!.getAttribute('aria-label')).toBe('Schaubild');
    expect(page.querySelector('.math-error strong')!.textContent).toBe('Zu lang: 4.001 Zeichen, höchstens 4.000.');
  });

  it('names the file type and says why images were left out in the UI language', async () => {
    setUiLanguage('de-x-fixture');
    vi.mocked(save).mockResolvedValue('/out/doc.html');

    await exportHtml(doc('![Rel](img/a.png)\n', null, 'Untitled-1'));

    expect(vi.mocked(save).mock.calls[0]![0]!.filters).toEqual([{ name: 'HTML-Seite', extensions: ['html', 'htm'] }]);
    expect(message).toHaveBeenCalledWith('Erst sichern.', { title: 'Als HTML', kind: 'info' });
  });
});
