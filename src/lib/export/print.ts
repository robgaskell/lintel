import { flushSync, mount, unmount } from 'svelte';
import { message } from '@tauri-apps/plugin-dialog';
import type { DocState } from '../docs/store.svelte';
import { currentPlatform, type Platform } from '../os/platform';
import { renderMarkdown, type RenderResult } from '../render/markdown';
import { a11yStrings } from '../a11y/strings';
import { freshIds, type DiagramTheme } from '../render/mermaid';
import { unmarkScrollables } from '../render/scrollables';
import { settings } from '../settings/settings.svelte';
import { cssVariables } from '../theme/theme';
import Preview from '../ui/Preview.svelte';
import './print.css';

// Each names the PDF option of that OS's print dialog (Ruling 295).
const PDF_HINTS: Record<Platform, string> = {
  macos: 'In the print dialog, choose PDF > Save as PDF.',
  windows: 'In the print dialog, choose Microsoft Print to PDF.',
  linux: 'In the print dialog, choose Print to File, then PDF.',
};

let shown: { docId: string; text: string; root: HTMLElement } | null = null;
// Set from the print call until the next key, click or window focus after it returns, as
// the sheet blocks those; stale checks meanwhile wait for the end (Rulings 311, 322).
let printing: AbortController | null = null;
// Ends the hold if the print call never settles.
const PRINT_HOLD_LIMIT_MS = 60_000;
let checkAfterPrint: { active: { id: string; text: string } | undefined } | null = null;
// Above 0 while printDoc renders, before its own print call.
let rendering = 0;
// What a print the browser started put in the page.
let fallback: { root: HTMLElement; preview: ReturnType<typeof mount> | null } | null = null;

/**
 * Prints the doc as the preview shows it, in the light palette. The root stays in the page
 * after print returns, since macOS returns before its dialog even opens (Rulings 294, 302).
 */
export async function printDoc(doc: DocState, opts: { pdfHint: boolean }): Promise<void> {
  if (opts.pdfHint) await message(PDF_HINTS[currentPlatform()], { title: 'Export as PDF', kind: 'info' });
  endPrint();
  dropFallback();
  dropPrintRoot();
  const root = newPrintRoot();
  shown = { docId: doc.id, text: doc.text, root };
  rendering += 1;
  try {
    await renderFrozen(doc, root);
  } catch (err) {
    if (shown?.root === root) dropPrintRoot();
    throw err;
  } finally {
    rendering -= 1;
  }
  // Replaced by a later print, or dropped as stale.
  if (shown?.root !== root) return;
  const ended = new AbortController();
  printing = ended;
  const limit = setTimeout(() => printing === ended && endPrint(), PRINT_HOLD_LIMIT_MS);
  try {
    // On macOS Tauri's override returns a promise, which rejects without core:webview:allow-print.
    await (window.print() as unknown);
  } catch (err) {
    endPrint();
    throw err;
  } finally {
    clearTimeout(limit);
  }
  const options = { capture: true, signal: ended.signal };
  window.addEventListener('keydown', () => endPrint(), options);
  window.addEventListener('pointerdown', () => endPrint(), options);
  // An element taking focus, such as the editor, is not the window coming back.
  window.addEventListener('focus', (event) => event.target === event.currentTarget && endPrint(), options);
}

function newPrintRoot(): HTMLElement {
  const root = document.createElement('div');
  root.className = 'print-root';
  for (const [name, value] of Object.entries(cssVariables(settings, 'light'))) root.style.setProperty(name, value);
  root.style.colorScheme = 'light';
  document.body.append(root);
  return root;
}

/**
 * Makes a print the browser starts, such as WebView2's own Ctrl+P, print the active doc.
 * The page cannot wait in beforeprint, so it copies `getPreview()`, the doc's preview as
 * shown, with its diagrams and images; without one it renders the doc at once, without
 * diagrams or images still loading. A print printDoc started is left alone.
 */
export function listenBrowserPrint(
  getActive: () => DocState | undefined,
  getPreview: () => HTMLElement | null,
): () => void {
  const onBefore = () => {
    if (rendering > 0 || printing) return;
    const doc = getActive();
    dropFallback();
    if (isShown(doc)) return;
    dropPrintRoot();
    if (!doc) return;
    const root = newPrintRoot();
    const shownPreview = getPreview();
    if (shownPreview) {
      root.append(printCopy(shownPreview));
      fallback = { root, preview: null };
      return;
    }
    const preview = mountPrintPreview(root, doc, renderMarkdown(doc.text), 'light');
    flushSync();
    fallback = { root, preview };
  };
  window.addEventListener('beforeprint', onBefore);
  window.addEventListener('afterprint', dropFallback);
  return () => {
    window.removeEventListener('beforeprint', onBefore);
    window.removeEventListener('afterprint', dropFallback);
    dropFallback();
  };
}

function dropFallback() {
  if (!fallback) return;
  const { root, preview } = fallback;
  fallback = null;
  root.remove();
  if (preview) void unmount(preview);
}

// A static copy of a shown preview, laid out as the print preview is, with nothing the
// screen adds: find marks, live task boxes, tab stops on wide blocks. Its banner and find
// bar sit outside it.
function printCopy(preview: HTMLElement): HTMLElement {
  const copy = preview.cloneNode(true) as HTMLElement;
  copy.classList.add('reading', 'print');
  for (const mark of copy.querySelectorAll('mark.lintel-find')) mark.replaceWith(...mark.childNodes);
  for (const box of copy.querySelectorAll<HTMLInputElement>('input[data-task-offset]')) {
    box.removeAttribute('data-task-offset');
    box.disabled = true;
  }
  // Each points at its hidden description by id, which the copy must not repeat (Ruling 130).
  for (const box of copy.querySelectorAll('.mermaid-diagram, .image-alt')) freshIds(box);
  // The screen's reason can name a local path (Ruling 133). Paper has no banner, so every
  // reason shows (Ruling 187).
  for (const reason of copy.querySelectorAll('.image-alt-reason')) {
    reason.textContent = a11yStrings.imageNotAvailable;
    reason.classList.remove('sr-only');
  }
  unmarkScrollables(copy);
  return copy;
}

/**
 * Renders the doc's preview in print mode into `host`, which must be in the page so Mermaid
 * draws, then leaves only a static copy there: no effects, loaders or fetches. Returns its HTML.
 * `result` replaces the doc's own render; `theme` is the diagrams' theme.
 */
export async function renderFrozen(
  doc: Pick<DocState, 'id' | 'path' | 'text'>,
  host: HTMLElement,
  { result = renderMarkdown(doc.text), theme = 'light' }: { result?: RenderResult; theme?: DiagramTheme } = {},
): Promise<string> {
  const preview = mountPrintPreview(host, doc, result, theme);
  let copy: Node[];
  try {
    flushSync();
    await preview.drawn();
    copy = [...host.childNodes].map((node) => node.cloneNode(true));
  } finally {
    await unmount(preview);
  }
  host.replaceChildren(...copy);
  // A copied image decodes again; printing waits until it can be drawn.
  await Promise.all([...host.querySelectorAll('img')].map((img) => img.decode?.().catch(() => {})));
  return host.innerHTML;
}

function mountPrintPreview(
  host: HTMLElement,
  doc: Pick<DocState, 'id' | 'path'>,
  result: RenderResult,
  theme: DiagramTheme,
) {
  return mount(Preview, {
    target: host,
    props: { result, docId: doc.id, docPath: doc.path, reading: true, print: true, printTheme: theme },
  });
}

/** Drops the print root unless `active`, this window's active doc, is the one printed as it was. */
export function dropStalePrintRoot(active: { id: string; text: string } | undefined): void {
  if (printing) {
    checkAfterPrint = { active };
    return;
  }
  if (shown && !isShown(active)) dropPrintRoot();
}

// Whether the print root holds `doc` as it is now.
function isShown(doc: { id: string; text: string } | undefined): boolean {
  return !!doc && shown?.docId === doc.id && shown.text === doc.text;
}

// Ends the print in progress and runs the stale check it held back.
function endPrint() {
  printing?.abort();
  printing = null;
  const held = checkAfterPrint;
  checkAfterPrint = null;
  if (held) dropStalePrintRoot(held.active);
}

function dropPrintRoot() {
  shown?.root.remove();
  shown = null;
}
