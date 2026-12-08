import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { message } from '@tauri-apps/plugin-dialog';
import type { DocState } from '../docs/store.svelte';
import { createDoc } from '../docs/store.svelte';
import { handleFileChanged } from '../docs/reload';
import { fetchRemoteImage, readImageAsDataUri, readTextFile } from '../ipc';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { currentPlatform } from '../os/platform';
import { DEFAULT_SETTINGS, settings, type Settings } from '../settings/settings.svelte';
import { applyTheme } from '../theme/theme';
import { renderMarkdown } from '../render/markdown';
import Preview from '../ui/Preview.svelte';
import { fakePreviewLayout, fakeScrollWidths } from '../../test/layout';
import { readSource } from '../../test/source';
import { shownParts } from '../../test/visibleText';
import { dropStalePrintRoot, listenBrowserPrint, printDoc, renderFrozen } from './print';

vi.mock('../ipc', () => ({
  readImageAsDataUri: vi.fn(),
  fetchRemoteImage: vi.fn(),
  readTextFile: vi.fn(),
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
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ setBackgroundColor: async () => {} }),
}));
// Real mermaid cannot lay out under jsdom.
const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));
let mermaidTheme: string | undefined;

const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 20));

// What the page held when print was called.
let printed: { root: HTMLElement | null; html: string; connected: boolean }[] = [];
const print = vi.fn(() => {
  const root = document.querySelector<HTMLElement>('.print-root');
  printed.push({ root, html: root?.innerHTML ?? '', connected: root?.isConnected ?? false });
});

let docCount = 0;
function doc(text: string, path: string | null = '/notes/doc.md'): DocState {
  docCount += 1;
  return { id: `doc-${docCount}`, path, title: 'doc.md', text } as DocState;
}

function withTheme(theme: Settings['theme']): Settings {
  return { ...structuredClone(DEFAULT_SETTINGS), theme } as Settings;
}

beforeEach(() => {
  vi.clearAllMocks();
  printed = [];
  window.print = print;
  settings.remoteImages = 'ask';
  vi.mocked(readImageAsDataUri).mockImplementation((path) => later(`data:image/png;base64,${btoa(path)}`));
  vi.mocked(fetchRemoteImage).mockImplementation((url) => later(`data:image/png;base64,${btoa(url)}`));
  mermaid.initialize.mockImplementation((config: { theme?: string }) => (mermaidTheme = config.theme));
  mermaid.render.mockImplementation(async (id: string, src: string) =>
    later({ svg: `<svg id="${id}" xmlns="http://www.w3.org/2000/svg"><text>${mermaidTheme}:${src.trim()}</text></svg>` }),
  );
});

// The print sheet has closed: the user pressed a key (Ruling 311).
function endPrint() {
  window.dispatchEvent(new KeyboardEvent('keydown'));
}

afterEach(() => {
  endPrint();
  dropStalePrintRoot(undefined);
  applyTheme(withTheme('light'));
});

describe('printDoc', () => {
  it('prints a root in the page that holds the rendered doc', async () => {
    await printDoc(doc('---\ntitle: Plan\n---\n# Heading one\n\n## Heading two\n\nText.\n'), { pdfHint: false });

    expect(print).toHaveBeenCalledTimes(1);
    const [{ root, html, connected }] = printed;
    expect(connected).toBe(true);
    expect(root!.querySelector('h1')!.textContent).toBe('Heading one');
    expect(root!.querySelector('h2')!.textContent).toBe('Heading two');
    expect(html).toContain('Front matter');
    expect(html).toContain('Plan');
    expect(message).not.toHaveBeenCalled();
  });

  it('prints task boxes disabled and without source offsets (v0.2.2 M1.3)', async () => {
    await printDoc(doc('- [ ] a\n'), { pdfHint: false });

    const box = printed[0].root!.querySelector('input')!;
    expect([box.disabled, box.hasAttribute('data-task-offset')]).toEqual([true, false]);
  });

  it('draws diagrams and loads images before print is called', async () => {
    const text = '# A\n\n```mermaid\ngraph TD; Print\n```\n\n![Chart](img/c.png)\n';
    await printDoc(doc(text), { pdfHint: false });

    const page = document.createElement('div');
    page.innerHTML = printed[0].html;
    expect(page.querySelector('pre.mermaid-src')).toBeNull();
    expect(page.querySelector('.mermaid-diagram svg')!.textContent).toBe('default:graph TD; Print');
    expect(page.querySelector('img')!.getAttribute('src')).toBe(`data:image/png;base64,${btoa('/notes/img/c.png')}`);
  });

  it('keeps a maths error box on one page, and lets a wide formula print past its box (Rulings 22, 30)', async () => {
    const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
      readFileSync(path: string, encoding: 'utf8'): string;
    };
    const css = readFileSync('src/lib/export/print.css', 'utf8').replace(/\r\n/g, '\n');
    const unbroken = css.match(/\.print-root :is\(([^)]*)\) \{\s*break-inside: avoid !important;/)?.[1] ?? '';
    expect(unbroken.split(',').map((s) => s.trim())).toContain('.math-error');
    const preview = readFileSync('src/lib/ui/Preview.svelte', 'utf8').replace(/\r\n/g, '\n');
    const visible = preview.match(/\.print \.content :global\(:is\(([^)]*)\)\) \{\s*overflow: visible;/)?.[1] ?? '';
    expect(visible.split(',').map((s) => s.trim())).toEqual(expect.arrayContaining(['pre', 'table', '.math-display']));
  });

  it('prints a wide table in full, past the box that scrolls it on screen (Ruling 145)', () => {
    const preview = readSource('src/lib/ui/Preview.svelte').replace(/\r\n/g, '\n');
    const visible = preview.match(/\.print \.content :global\(:is\(([^)]*)\)\) \{\s*overflow: visible;/)?.[1] ?? '';
    expect(visible.split(',').map((s) => s.trim())).toContain('.table-scroll');
  });

  it('prints a diagram fitted to the page, though the screen draws it at full width (Ruling 154)', () => {
    const preview = readSource('src/lib/ui/Preview.svelte').replace(/\r\n/g, '\n');
    const rule = preview.match(/\.print \.content :global\(\.mermaid-diagram > svg\) \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/max-width: 100%;/);
  });

  it('never splits a display formula across pages (Ruling 62)', async () => {
    const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
      readFileSync(path: string, encoding: 'utf8'): string;
    };
    const css = readFileSync('src/lib/export/print.css', 'utf8').replace(/\r\n/g, '\n');
    const unbroken = css.match(/\.print-root :is\(([^)]*)\) \{\s*break-inside: avoid !important;/)?.[1] ?? '';
    expect(unbroken.split(',').map((s) => s.trim())).toContain('.math-display');
  });

  it("prints and exports a formula without the marks find left in the shown one (Ruling 34)", async () => {
    const text = 'Find $E_{frozen}=mc^2$ here.\n';
    const shown = document.createElement('div');
    document.body.append(shown);
    const live = mount(Preview, { target: shown, props: { result: renderMarkdown(text), docId: 'doc-marks', docPath: null } });
    const host = document.createElement('div');
    document.body.append(host);
    try {
      flushSync();
      // What find's <mark> fallback does on a webview without the Highlight API.
      const letter = [...shown.querySelectorAll('.katex-html span')].find((el) => el.textContent === 'E')!;
      letter.innerHTML = '<mark class="lintel-find">E</mark>';

      const html = await renderFrozen(doc(text), host);

      expect(shown.querySelector('.katex mark')).not.toBeNull();
      expect(html).toContain('class="katex"');
      expect(html).not.toContain('<mark');
    } finally {
      void unmount(live);
      shown.remove();
      host.remove();
    }
  });

  it('prints formulas drawn, and renderFrozen holds them drawn (M1.2)', async () => {
    const text = 'Area $\\pi r^2$.\n\n$$\nx^2\n$$\n';
    await printDoc(doc(text), { pdfHint: false });

    const page = document.createElement('div');
    page.innerHTML = printed[0].html;
    expect(page.querySelector('.math-inline > .katex .katex-mathml')).not.toBeNull();
    expect(page.querySelector('.math-display > .katex-display > .katex')).not.toBeNull();

    const host = document.createElement('div');
    document.body.append(host);
    try {
      const html = await renderFrozen(doc(text), host);
      page.innerHTML = html;
      expect(page.querySelectorAll('.katex')).toHaveLength(2);
    } finally {
      host.remove();
    }
  });

  it('uses the light palette on its root while the app is dark', async () => {
    applyTheme(withTheme('dark'));
    await printDoc(doc('# A\n\n```mermaid\ngraph TD; Dark\n```\n'), { pdfHint: false });

    const root = printed[0].root!;
    expect(root.querySelector('.mermaid-diagram svg')!.textContent).toBe('default:graph TD; Dark');
    const light = settings.palettes.light;
    expect(root.style.getPropertyValue('--bg')).toBe(light.background);
    expect(root.style.getPropertyValue('--text')).toBe(light.text);
    expect(root.style.getPropertyValue('--scheme')).toBe('light');
    expect(root.style.colorScheme).toBe('light');
  });

  it('maps the light code colours and preview tokens onto the root, never the dark ones', async () => {
    const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
      readFileSync(path: string, encoding: 'utf8'): string;
    };
    const css = readFileSync('src/lib/theme/tokens.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
      selectors: selector.split(',').map((s) => s.trim()),
      body,
    }));
    const forRoot = rules.filter((r) => r.selectors.includes('.print-root'));
    expect(forRoot).toHaveLength(1);
    expect(forRoot[0].selectors).toContain(':root');
    expect(forRoot[0].body).toMatch(/--preview-text: var\(--text\);/);
    expect(forRoot[0].body).toMatch(/--preview-code-keyword: #1d4ed8;/);
    expect(forRoot[0].body).toMatch(/color-scheme: light;/);
  });

  it('makes every print override win whatever order the stylesheets load in (Ruling 301)', async () => {
    const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
      readFileSync(path: string, encoding: 'utf8'): string;
    };
    const css = readFileSync('src/lib/export/print.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const media = css.indexOf('@media print');
    expect(media).toBeGreaterThan(-1);
    const screen = css.slice(0, media);
    const printed = css.slice(media);
    expect(screen).toMatch(/\.print-root \{\s*display: none;\s*\}/);
    expect(screen).toMatch(/@page \{\s*margin: 18mm 16mm;\s*\}/);
    const decls = [...printed.matchAll(/([a-z-]+):\s*([^;{}]+);/g)].map(([, name, value]) => `${name}: ${value.trim()}`);
    for (const decl of decls) expect(decl, decl).toMatch(/!important$/);
    for (const needed of [
      /html,\s*body \{\s*height: auto !important;\s*overflow: visible !important;\s*background: none !important;/,
      /body > :not\(\.print-root\) \{\s*display: none !important;/,
      /\.print-root \{\s*display: block !important;/,
      /break-inside: avoid !important;/,
    ]) {
      expect(printed).toMatch(needed);
    }
    const preview = readFileSync('src/lib/ui/Preview.svelte', 'utf8');
    expect(preview).toMatch(/\.print \.content :global\(pre\) \{\s*white-space: pre-wrap;/);
  });

  it('prints remote images only when the doc already shows them', async () => {
    await printDoc(doc('![Far](https://example.com/far.png)\n'), { pdfHint: false });
    expect(printed[0].root!.querySelector('img')).toBeNull();
    expect(shownParts(printed[0].root!.querySelector('.image-alt'))).toEqual(['Far', 'Image not available']);
    expect(printed[0].root!.querySelector('.remote-images, button')).toBeNull();
    expect(fetchRemoteImage).not.toHaveBeenCalled();

    settings.remoteImages = 'load';
    await printDoc(doc('![Far](https://example.com/far.png)\n'), { pdfHint: false });
    expect(printed[1].root!.querySelector('img')!.getAttribute('src')).toBe(
      `data:image/png;base64,${btoa('https://example.com/far.png')}`,
    );
  });

  it('keeps the root after print returns, until the next print replaces it (Ruling 294)', async () => {
    await printDoc(doc('# First\n'), { pdfHint: false });
    expect(document.querySelectorAll('.print-root')).toHaveLength(1);
    expect(printed[0].root!.isConnected).toBe(true);

    await printDoc(doc('# Second\n'), { pdfHint: false });
    const roots = document.querySelectorAll('.print-root');
    expect(roots).toHaveLength(1);
    expect(roots[0].querySelector('h1')!.textContent).toBe('Second');
    expect(printed[0].root!.isConnected).toBe(false);
  });

  it('keeps the root while its doc is the active tab with the same text (Ruling 302)', async () => {
    const printedDoc = doc('# Kept\n');
    await printDoc(printedDoc, { pdfHint: false });

    dropStalePrintRoot({ id: printedDoc.id, text: '# Kept\n' });
    expect(document.querySelector('.print-root')).not.toBeNull();
  });

  it('drops the root when its text changes (Ruling 302)', async () => {
    const printedDoc = doc('# Kept\n');
    await printDoc(printedDoc, { pdfHint: false });
    endPrint();

    dropStalePrintRoot({ id: printedDoc.id, text: '# Kept, edited\n' });
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('drops the root when another tab or none is active (Ruling 302)', async () => {
    await printDoc(doc('# Kept\n'), { pdfHint: false });
    endPrint();
    dropStalePrintRoot({ id: 'other', text: '# Kept\n' });
    expect(document.querySelector('.print-root')).toBeNull();

    await printDoc(doc('# Kept\n'), { pdfHint: false });
    endPrint();
    dropStalePrintRoot(undefined);
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('prints "Image not available" for an image it cannot read, never the error or its path (Ruling 133)', async () => {
    vi.mocked(readImageAsDataUri).mockRejectedValue('Could not read /Users/alice/private/b.png: No such file or directory');
    await printDoc(doc('![Plan](b.png)\n'), { pdfHint: false });

    const root = printed[0].root!;
    expect(shownParts(root.querySelector('.image-alt'))).toEqual(['Plan', 'Image not available']);
    expect(root.innerHTML).not.toContain('/Users/alice');
    expect(root.innerHTML).not.toContain('Could not read');
  });

  it('freezes the printed root: allowing remote images later fetches nothing (Ruling 302)', async () => {
    await printDoc(doc('![Far](https://example.com/far.png)\n'), { pdfHint: false });

    settings.remoteImages = 'load';
    flushSync();
    await later(null);
    await later(null);

    expect(fetchRemoteImage).not.toHaveBeenCalled();
    expect(shownParts(document.querySelector('.print-root .image-alt'))).toEqual(['Far', 'Image not available']);
  });

  it('prints only the later of two overlapping prints (Ruling 303)', async () => {
    const first = printDoc(doc('# First\n\n![Chart](img/c.png)\n'), { pdfHint: false });
    const second = printDoc(doc('# Second\n'), { pdfHint: false });
    await Promise.all([first, second]);

    expect(print).toHaveBeenCalledTimes(1);
    expect(printed[0].root!.querySelector('h1')!.textContent).toBe('Second');
    expect(document.querySelectorAll('.print-root')).toHaveLength(1);
  });

  it('rejects when the print call rejects, so the menu shows the error (Ruling 303)', async () => {
    print.mockImplementationOnce(() => Promise.reject(new Error('print is not allowed')) as never);
    await expect(printDoc(doc('# A\n'), { pdfHint: false })).rejects.toThrow('print is not allowed');
    // No print is in progress, so a stale root goes at once.
    dropStalePrintRoot({ id: 'other', text: '' });
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('sets up no resize observer for the print preview (Ruling 304)', async () => {
    const Original = globalThis.ResizeObserver;
    const made = vi.fn();
    globalThis.ResizeObserver = class {
      constructor() {
        made();
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await printDoc(doc('# A\n'), { pdfHint: false });
    } finally {
      globalThis.ResizeObserver = Original;
    }
    expect(made).not.toHaveBeenCalled();
  });

  it('keeps the root through an outside reload during the print, until the next key (Ruling 311)', async () => {
    const reloaded = createDoc({ path: '/notes/reloaded.md', raw: '# Before\n', hash: 'h1', mode: 'read' });
    vi.mocked(readTextFile).mockResolvedValue({ text: '# After\n', hash: 'h2' } as never);
    // What App's effect does whenever the active doc or its text changes.
    const appEffect = () => dropStalePrintRoot({ id: reloaded.id, text: reloaded.text });
    // On macOS print returns before its sheet opens; the reload lands while it is up.
    await printDoc(reloaded, { pdfHint: false });
    await handleFileChanged({ path: '/notes/reloaded.md', hash: 'h2' } as never);
    expect(reloaded.text).toBe('# After\n');
    appEffect();

    const root = document.querySelector('.print-root');
    expect(root?.isConnected).toBe(true);
    expect(root!.querySelector('h1')!.textContent).toBe('Before');

    endPrint();
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('keeps the root when a stale check comes during the print call itself (Ruling 311)', async () => {
    const printedDoc = doc('# Kept\n');
    print.mockImplementationOnce(() => {
      dropStalePrintRoot({ id: 'other', text: '' });
      printed.push({ root: document.querySelector('.print-root'), html: '', connected: true });
    });
    await printDoc(printedDoc, { pdfHint: false });
    expect(document.querySelector('.print-root')).not.toBeNull();
  });

  it.each([
    ['a key', () => window.dispatchEvent(new KeyboardEvent('keydown'))],
    ['a click', () => window.dispatchEvent(new Event('pointerdown'))],
    ['focus', () => window.dispatchEvent(new FocusEvent('focus'))],
  ])('ends the print at %s, then drops a root that went stale meanwhile (Ruling 311)', async (_name, input) => {
    const printedDoc = doc('# Kept\n');
    await printDoc(printedDoc, { pdfHint: false });
    dropStalePrintRoot({ id: printedDoc.id, text: '# Edited\n' });
    expect(document.querySelector('.print-root')).not.toBeNull();

    input();
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('keeps the root at the end of the print when the latest check found it current (Ruling 311)', async () => {
    const printedDoc = doc('# Kept\n');
    await printDoc(printedDoc, { pdfHint: false });
    dropStalePrintRoot({ id: printedDoc.id, text: '# Edited\n' });
    dropStalePrintRoot({ id: printedDoc.id, text: '# Kept\n' });

    endPrint();
    expect(document.querySelector('.print-root')).not.toBeNull();
  });

  it('keeps the hold when an element takes focus; only the window\'s own focus ends it (Ruling 322)', async () => {
    const printedDoc = doc('# Kept\n');
    await printDoc(printedDoc, { pdfHint: false });
    dropStalePrintRoot({ id: printedDoc.id, text: '# Edited\n' });

    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    input.remove();
    expect(document.querySelector('.print-root')).not.toBeNull();

    window.dispatchEvent(new FocusEvent('focus'));
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('ends the hold after 60 s if print never settles (Ruling 322)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const printedDoc = doc('# Kept\n');
      print.mockImplementationOnce(() => new Promise(() => {}) as never);
      void printDoc(printedDoc, { pdfHint: false });
      await vi.waitFor(() => expect(print).toHaveBeenCalled());
      dropStalePrintRoot({ id: printedDoc.id, text: '# Edited\n' });

      vi.advanceTimersByTime(59_000);
      expect(document.querySelector('.print-root')).not.toBeNull();
      vi.advanceTimersByTime(1_000);
      expect(document.querySelector('.print-root')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the hold past 60 s once print has settled; only input ends it then (Ruling 329)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const printedDoc = doc('# Kept\n');
      await printDoc(printedDoc, { pdfHint: false });
      dropStalePrintRoot({ id: printedDoc.id, text: '# Edited\n' });

      vi.advanceTimersByTime(120_000);
      expect(document.querySelector('.print-root')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a never-settling print\'s limit end only that print\'s hold (Ruling 329)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      print.mockImplementationOnce(() => new Promise(() => {}) as never);
      void printDoc(doc('# Stuck\n'), { pdfHint: false });
      await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
      vi.advanceTimersByTime(10_000);

      const printedDoc = doc('# Next\n');
      await printDoc(printedDoc, { pdfHint: false });
      dropStalePrintRoot({ id: printedDoc.id, text: '# Edited\n' });
      // The stuck print's 60 s pass; the next print still holds.
      vi.advanceTimersByTime(55_000);
      expect(document.querySelector('.print-root h1')?.textContent).toBe('Next');
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a new print with no hold left from the last one (Ruling 322)', async () => {
    await printDoc(doc('# First\n'), { pdfHint: false });
    // No input since: the first print still holds. A stale check while the next renders drops it.
    const second = printDoc(doc('# Second\n\n![Chart](img/c.png)\n'), { pdfHint: false });
    await vi.waitFor(() => expect(document.querySelector('.print-root h1')?.textContent).toBe('Second'));
    dropStalePrintRoot({ id: 'other', text: '' });
    await second;

    expect(print).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('leaves no listener behind that could end a later print (Ruling 322)', async () => {
    await printDoc(doc('# First\n'), { pdfHint: false });
    endPrint();
    const printedDoc = doc('# Second\n');
    // An event while the second print call runs belongs to no hold yet.
    print.mockImplementationOnce(() => {
      dropStalePrintRoot({ id: printedDoc.id, text: '# Edited\n' });
      window.dispatchEvent(new Event('pointerdown'));
      window.dispatchEvent(new FocusEvent('focus'));
    });
    await printDoc(printedDoc, { pdfHint: false });
    expect(document.querySelector('.print-root')).not.toBeNull();
  });

  it('drops the root and prints nothing when rendering fails (Ruling 302)', async () => {
    vi.mocked(renderMarkdown).mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    await expect(printDoc(doc('# A\n'), { pdfHint: false })).rejects.toThrow('render failed');
    expect(document.querySelector('.print-root')).toBeNull();
    expect(print).not.toHaveBeenCalled();
  });

  it('waits for the copied images to decode before printing (Ruling 302)', async () => {
    let decoded!: () => void;
    const decode = vi.fn(() => new Promise<void>((resolve) => (decoded = resolve)));
    const original = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = decode;
    try {
      const printing = printDoc(doc('![Chart](img/c.png)\n'), { pdfHint: false });
      await vi.waitFor(() => expect(decode).toHaveBeenCalled());
      await later(null);
      expect(print).not.toHaveBeenCalled();

      decoded();
      await printing;
      expect(print).toHaveBeenCalledTimes(1);
    } finally {
      HTMLImageElement.prototype.decode = original;
    }
  });

  it.each([
    ['macos', 'In the print dialog, choose PDF > Save as PDF.'],
    ['windows', 'In the print dialog, choose Microsoft Print to PDF.'],
    ['linux', 'In the print dialog, choose Print to File, then PDF.'],
  ] as const)('on %s, shows the PDF hint before the dialog (Ruling 295)', async (platform, hint) => {
    vi.mocked(currentPlatform).mockReturnValue(platform);
    await printDoc(doc('# A\n'), { pdfHint: true });

    expect(message).toHaveBeenCalledWith(hint, { title: 'Export as PDF', kind: 'info' });
    expect(vi.mocked(message).mock.invocationCallOrder[0]).toBeLessThan(print.mock.invocationCallOrder[0]);
  });
});

// What Lintel prints and says is in the UI language at print time (Rulings 50, 53).
describe('printDoc in the UI language', () => {
  beforeEach(() => {
    registerLanguage({
      tag: 'de-x-fixture',
      nativeName: 'de-x-fixture',
      messages: {
        'a11y.diagram': 'Schaubild',
        'a11y.imageNotAvailable': 'Bild fehlt',
        'render.math.tooDeep': 'Zu tief.',
        'export.title.pdf': 'Als PDF',
        'export.pdfHint.macos': 'PDF > Als PDF sichern.',
        'export.pdfHint.windows': 'Microsoft Print to PDF wählen.',
        'export.pdfHint.linux': 'In Datei drucken, dann PDF.',
      } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
  });

  it.each([
    ['macos', 'PDF > Als PDF sichern.'],
    ['windows', 'Microsoft Print to PDF wählen.'],
    ['linux', 'In Datei drucken, dann PDF.'],
  ] as const)('on %s, gives the PDF hint in the language in use', async (platform, hint) => {
    vi.mocked(currentPlatform).mockReturnValue(platform);
    setUiLanguage('de-x-fixture');

    await printDoc(doc('# A\n'), { pdfHint: true });

    expect(message).toHaveBeenCalledWith(hint, { title: 'Als PDF', kind: 'info' });
  });

  it("prints an image box's reason, a diagram's name and a formula's error in the language in use", async () => {
    vi.mocked(readImageAsDataUri).mockRejectedValue('No such file');
    const text = `![Plan](b.png)\n\n\`\`\`mermaid\ngraph TD; A-->B\n\`\`\`\n\n$$\n${'{'.repeat(45)}x${'}'.repeat(45)}\n$$\n`;
    await printDoc(doc(text), { pdfHint: false });
    endPrint();
    expect(printed[0]!.root!.querySelector('.math-error strong')!.textContent).toBe('This formula is nested too deeply to draw.');

    setUiLanguage('de-x-fixture');
    await printDoc(doc(text), { pdfHint: false });

    const root = printed[1]!.root!;
    expect(shownParts(root.querySelector('.image-alt'))).toEqual(['Plan', 'Bild fehlt']);
    expect(root.querySelector('.mermaid-diagram')!.getAttribute('aria-label')).toBe('Schaubild');
    expect(root.querySelector('.math-error strong')!.textContent).toBe('Zu tief.');
  });
});

describe('listenBrowserPrint (v0.2.1 Ruling 10)', () => {
  let active: DocState | undefined;
  let shownPreview: HTMLElement | null;
  const browserPrint = () => window.dispatchEvent(new Event('beforeprint'));
  const afterBrowserPrint = () => window.dispatchEvent(new Event('afterprint'));

  beforeEach(() => {
    active = undefined;
    shownPreview = null;
    const stop = listenBrowserPrint(
      () => active,
      () => shownPreview,
    );
    return stop;
  });

  // A Read preview as the screen shows it: diagram drawn, image loaded, find open, banner up.
  async function livePreview(text: string, docId: string) {
    const restoreLayout = fakePreviewLayout();
    const host = document.createElement('div');
    document.body.append(host);
    const preview = mount(Preview, {
      target: host,
      props: { result: renderMarkdown(text, { interactiveTasks: true }), docId, docPath: '/notes/doc.md', reading: true },
    });
    flushSync();
    await vi.waitFor(() => {
      expect(host.querySelector('.mermaid-diagram svg')).not.toBeNull();
      expect(host.querySelector('img')?.getAttribute('src')).toMatch(/^data:/);
    });
    preview.openFind();
    flushSync();
    const field = host.querySelector<HTMLInputElement>('.find-bar input')!;
    field.value = 'Done';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    return {
      host,
      stop: () => {
        void unmount(preview);
        host.remove();
        restoreLayout();
      },
    };
  }

  // v0.2.2 M3.2: before, the root was always a fresh render, with the diagram as source text.
  it('copies the shown preview, with its drawn diagram and loaded image, and nothing the screen adds', async () => {
    const text = '# Shown\n\n- [x] Done task\n\n![pic](pic.png)\n\n![web](https://example.com/a.png)\n\n```mermaid\ngraph TD; A-->B\n```\n';
    const live = await livePreview(text, 'doc-live');
    try {
      expect(live.host.querySelector('.find-bar')).not.toBeNull();
      expect(live.host.querySelector('.remote-images')).not.toBeNull();
      expect(live.host.querySelector('mark.lintel-find')).not.toBeNull();
      vi.mocked(renderMarkdown).mockClear();
      mermaid.render.mockClear();
      active = doc(text);
      shownPreview = live.host.querySelector<HTMLElement>('.preview')!;
      const liveSvgId = live.host.querySelector('.mermaid-diagram svg')!.id;
      browserPrint();

      const root = document.querySelector<HTMLElement>('.print-root')!;
      expect(renderMarkdown).not.toHaveBeenCalled();
      expect(mermaid.render).not.toHaveBeenCalled();
      expect(root.style.colorScheme).toBe('light');
      const copy = root.querySelector<HTMLElement>(':scope > .preview')!;
      expect(copy).not.toBe(shownPreview);
      expect([...copy.classList]).toEqual(expect.arrayContaining(['print', 'reading']));
      // Svelte's scope class is what applies Preview's print rules to the copy.
      const scope = [...shownPreview.classList].filter((name) => name.startsWith('svelte-'));
      expect(scope).toHaveLength(1);
      expect([...copy.classList]).toEqual(expect.arrayContaining(scope));
      expect(copy.querySelector('.page')!.classList).toContain(scope[0]);
      expect(copy.querySelector('h1')!.textContent).toBe('Shown');
      expect(copy.querySelector('pre.mermaid-src')).toBeNull();
      const svg = copy.querySelector('.mermaid-diagram svg')!;
      expect(svg.textContent).toBe('default:graph TD; A-->B');
      // Its id must not repeat the shown diagram's, or url(#id) would point at the hidden one.
      expect(svg.id).not.toBe(live.host.querySelector('.mermaid-diagram svg')!.id);
      expect(copy.querySelector('img')!.getAttribute('src')).toBe(live.host.querySelector('img')!.getAttribute('src'));
      expect(root.querySelector('.find-bar, .remote-images, mark')).toBeNull();
      expect(copy.querySelector('li')!.textContent).toContain('Done task');
      const box = copy.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect([box.disabled, box.checked, box.hasAttribute('data-task-offset')]).toEqual([true, true, false]);

      // The screen keeps its own.
      expect(live.host.querySelector('.mermaid-diagram svg')!.id).toBe(liveSvgId);
      expect(live.host.querySelector('input[data-task-offset]')).not.toBeNull();
      expect(live.host.querySelector('mark.lintel-find')).not.toBeNull();
      expect(live.host.querySelector('.find-bar')).not.toBeNull();
      afterBrowserPrint();
      expect(document.querySelector('.print-root')).toBeNull();
      expect(live.host.querySelector('.preview')).toBe(shownPreview);
    } finally {
      live.stop();
    }
  });

  it('gives the copy its own description ids, so no id repeats and none dangles (Ruling 130)', async () => {
    const text = '![web](https://example.com/a.png)\n\n![pic](pic.png)\n\n```mermaid\ngraph TD\n  accDescr: By month\n  A-->B\n```\n';
    const live = await livePreview(text, 'doc-live-ids');
    try {
      active = doc(text);
      shownPreview = live.host.querySelector<HTMLElement>('.preview')!;
      browserPrint();

      const copy = document.querySelector<HTMLElement>('.print-root > .preview')!;
      const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const [selector, description] of [
        ['.mermaid-diagram', 'By month'],
        // Ruling 133: the printed reason never names a path.
        ['.image-alt', 'Image not available'],
      ]) {
        const box = copy.querySelector(selector)!;
        const target = document.getElementById(box.getAttribute('aria-describedby')!);
        expect(target?.textContent).toBe(description);
        expect(copy.contains(target)).toBe(true);
      }
      expect(shownParts(copy.querySelector('.image-alt'))).toEqual(['web', 'Image not available']);
      // On screen the privacy reason is for screen readers only (Ruling 187); the copy shows its own.
      expect(shownParts(live.host.querySelector('.image-alt'))).toEqual(['web']);
      afterBrowserPrint();
    } finally {
      live.stop();
    }
  });

  it('copies a wide table, code block and diagram without the tab stops the screen gave them (Ruling 144)', async () => {
    const restoreWidths = fakeScrollWidths((el) => el.matches('.table-scroll, pre, .mermaid-diagram'));
    const text = '| a |\n| - |\n\n```js\nx\n```\n\n![pic](pic.png)\n\n```mermaid\ngraph TD\n  accTitle: Sales\n  A-->B\n```\n';
    const live = await livePreview(text, 'doc-live-wide');
    try {
      const shown = live.host.querySelector('.content')!;
      expect(shown.querySelectorAll('[tabindex="0"]')).toHaveLength(3);
      active = doc(text);
      shownPreview = live.host.querySelector<HTMLElement>('.preview')!;
      browserPrint();

      const copy = document.querySelector<HTMLElement>('.print-root .content')!;
      expect(copy.querySelector('.table-scroll > table')).not.toBeNull();
      expect(copy.querySelectorAll('[tabindex], [role="region"], [aria-label="Table"], [aria-label="Code"]')).toHaveLength(0);
      expect(copy.innerHTML).not.toMatch(/data-scroll/);
      const diagram = copy.querySelector('.mermaid-diagram')!;
      expect([diagram.getAttribute('role'), diagram.getAttribute('aria-label')]).toEqual(['img', 'Sales']);
      // The screen keeps its own.
      expect(shown.querySelectorAll('[tabindex="0"]')).toHaveLength(3);
      afterBrowserPrint();
    } finally {
      live.stop();
      restoreWidths();
    }
  });

  it('renders the doc itself when no preview is shown, so a diagram not drawn prints as source', () => {
    active = doc('# Fresh\n\n```mermaid\ngraph TD; Never-->Drawn\n```\n');
    browserPrint();

    const root = document.querySelector('.print-root')!;
    expect(renderMarkdown).toHaveBeenCalledWith(active.text);
    expect(root.querySelector('.preview.print h1')!.textContent).toBe('Fresh');
    expect(root.querySelector('pre.mermaid-src')).not.toBeNull();
  });

  it('prints formulas drawn on both paths: a copy of the shown preview, or a fresh render (M1.2)', () => {
    const text = '# Maths\n\nArea $\\pi r^2$.\n\n$$\nx^2\n$$\n';
    const host = document.createElement('div');
    document.body.append(host);
    const live = mount(Preview, {
      target: host,
      props: { result: renderMarkdown(text), docId: 'doc-maths', docPath: '/notes/doc.md', reading: true },
    });
    try {
      flushSync();
      active = doc(text);
      shownPreview = host.querySelector<HTMLElement>('.preview')!;
      browserPrint();
      const copy = document.querySelector('.print-root > .preview')!;
      expect(copy.querySelectorAll('.katex')).toHaveLength(2);
      afterBrowserPrint();

      shownPreview = null;
      active = doc(text);
      browserPrint();
      const fresh = document.querySelector('.print-root .preview.print')!;
      expect(fresh.querySelectorAll('.katex')).toHaveLength(2);
    } finally {
      void unmount(live);
      host.remove();
    }
  });

  afterEach(() => afterBrowserPrint());

  it('fills the print root with the active doc at once when no Lintel print started', () => {
    active = doc('# Active title\n\nBody.\n');
    browserPrint();

    const roots = document.querySelectorAll('.print-root');
    expect(roots).toHaveLength(1);
    expect(roots[0].querySelector('h1')!.textContent).toBe('Active title');
    expect((roots[0] as HTMLElement).style.colorScheme).toBe('light');
  });

  it('replaces the root of an earlier, different doc, never printing it stale', async () => {
    await printDoc(doc('# Earlier\n'), { pdfHint: false });
    endPrint();
    active = doc('# Now\n');
    browserPrint();

    const roots = document.querySelectorAll('.print-root');
    expect(roots).toHaveLength(1);
    expect(roots[0].querySelector('h1')!.textContent).toBe('Now');
  });

  it("keeps Lintel's own root when it is the active doc as it was printed", async () => {
    const printedDoc = doc('# Same\n');
    await printDoc(printedDoc, { pdfHint: false });
    endPrint();
    const root = document.querySelector('.print-root');
    active = printedDoc;
    browserPrint();

    expect(document.querySelector('.print-root')).toBe(root);
  });

  it('leaves the page without a root when no doc is active', async () => {
    await printDoc(doc('# Earlier\n'), { pdfHint: false });
    endPrint();
    browserPrint();
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('replaces its own earlier fill when afterprint never came', () => {
    active = doc('# First\n');
    browserPrint();
    active = doc('# Second\n');
    browserPrint();

    const roots = document.querySelectorAll('.print-root');
    expect(roots).toHaveLength(1);
    expect(roots[0].querySelector('h1')!.textContent).toBe('Second');
  });

  it('removes what it put in on afterprint', () => {
    active = doc('# Active\n');
    browserPrint();
    afterBrowserPrint();
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('does not overwrite a Lintel print that is still rendering', async () => {
    active = doc('# Other tab\n');
    const own = doc('# Own print\n');
    const running = printDoc(own, { pdfHint: false });
    const root = document.querySelector('.print-root');
    browserPrint();
    expect(document.querySelector('.print-root')).toBe(root);
    await running;

    expect(document.querySelectorAll('.print-root')).toHaveLength(1);
    expect(printed[0].root!.querySelector('h1')!.textContent).toBe('Own print');
    afterBrowserPrint();
    expect(document.querySelector('.print-root')).toBe(root);
  });

  it('does not overwrite a Lintel print whose dialog is open', async () => {
    active = doc('# Other tab\n');
    print.mockImplementationOnce(() => {
      const root = document.querySelector('.print-root');
      browserPrint();
      expect(document.querySelector('.print-root')).toBe(root);
      expect(root!.querySelector('h1')!.textContent).toBe('Own print');
    });
    await printDoc(doc('# Own print\n'), { pdfHint: false });
    expect(print).toHaveBeenCalledOnce();
    afterBrowserPrint();
    expect(document.querySelector('.print-root h1')!.textContent).toBe('Own print');
  });

  it('stops listening when stopped', () => {
    active = doc('# Active\n');
    window.dispatchEvent(new Event('afterprint'));
    const stop = listenBrowserPrint(
      () => active,
      () => null,
    );
    stop();
    // The beforeEach listener is still on; the stopped one must add nothing more.
    browserPrint();
    expect(document.querySelectorAll('.print-root')).toHaveLength(1);
  });
});
