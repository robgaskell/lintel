<script module lang="ts">
  import { SvelteMap } from 'svelte/reactivity';

  // Keyed by doc id, so the choice outlives a rebuilt preview but not the doc (Ruling 93).
  const remoteChoices = new SvelteMap<string, 'load' | 'keep-blocked'>();
  // Shared by every preview, so two panes never repeat an id.
  let reasonIds = 0;
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { message } from '@tauri-apps/plugin-dialog';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { fetchRemoteImage, readImageAsDataUri } from '../ipc';
  import { ImageLoader, ImageStopped } from '../render/imageLoader';
  import { renderMathIn } from '../render/mathDraw';
  import { renderMermaidIn, type DiagramTheme } from '../render/mermaid';
  import { inMarkedBlock, markScrollables, wrapTables } from '../render/scrollables';
  import { settings, updateSettings } from '../settings/settings.svelte';
  import { resolvedTheme } from '../theme/theme';
  import '../theme/hljs.css';
  import '../render/article.css';
  import '../render/math.css';
  import FrontMatterCard from './FrontMatterCard.svelte';
  import PreviewFind from './PreviewFind.svelte';
  import RemoteImagesBanner from './RemoteImagesBanner.svelte';
  import { openPaths } from '../os/open';
  import {
    classifyHref,
    classifyImageSrc,
    headingIdFor,
    isMarkdownPath,
    resolveTarget,
    webImageUrl,
  } from '../render/links';
  import type { RenderResult } from '../render/markdown';
  import { cleanAnchors, lineToOffset, offsetToLine, type Anchor } from '../render/scrollSync';
  import { t, uiLanguage } from '../i18n/index.svelte';
  import { rejectionText } from '../i18n/uiError';

  let {
    result,
    onLineVisible,
    docId,
    docPath = null,
    reading = false,
    lineCount,
    print = false,
    printTheme = 'light',
    onToggleTask,
    name = t('a11y.preview'),
  }: {
    result: RenderResult;
    onLineVisible?: (line: number) => void;
    docId: string;
    docPath?: string | null; // relative images and links resolve against its folder
    reading?: boolean; // Read mode: 720 px column, larger text
    lineCount?: number; // source lines; lets the last block sync to the end
    print?: boolean; // the print root: no banner or scroll sync (Ruling 293)
    printTheme?: DiagramTheme; // diagrams in print mode: light, but dark for a dark HTML export
    onToggleTask?: (offset: number) => boolean; // true when the doc took the edit
    name?: string; // the region's accessible name
  } = $props();

  // State only because the find bar takes them as props; each is bound once.
  let scroller = $state.raw<HTMLDivElement>()!;
  let page: HTMLDivElement;
  let content = $state.raw<HTMLDivElement>()!;

  // The theme diagrams are drawn in; follows the theme engine (Ruling 128).
  let theme: DiagramTheme = untrack(() => (print ? printTheme : $resolvedTheme));
  // A hidden tab draws its diagrams when it is shown, not while out of sight (Ruling 115).
  let diagramsWaiting = false;
  // What drawn() waits for; images only in print mode.
  let diagramsDrawn: Promise<number> = Promise.resolve(0);
  let imagesLoading: Promise<unknown>[] = [];

  // The line this preview means to show at its top; kept across re-renders (Ruling 83).
  let topLine = 1;
  // scrollTop after the last programmatic scroll; a scroll event elsewhere is the user's.
  let ownTop: number | null = null;
  let anchors: Anchor[] = [];
  let anchorsStale = true;

  let findOpen = $state(false);
  let findQuery = $state('');
  let find = $state<ReturnType<typeof PreviewFind>>();

  // One per doc, so closing the tab drops its images (Ruling 97). Remote images have their
  // own loader with the same limits, and each URL is fetched once per doc (Ruling 137).
  const images = new ImageLoader((path) => readImageAsDataUri(path));
  const remoteImages = new ImageLoader((url) => fetchRemoteImage(url), 50_000_000, 4, { readOnce: true });
  onDestroy(() => {
    images.clear();
    remoteImages.clear();
  });
  let remoteWasAllowed = false;

  let remoteHeldBack = $state(0);
  const remoteChoice = $derived(remoteChoices.get(docId));
  const remoteAllowed = $derived(
    settings.remoteImages === 'load' || (settings.remoteImages === 'ask' && remoteChoice === 'load'),
  );
  const showRemoteBanner = $derived(
    settings.remoteImages === 'ask' && remoteChoice === undefined && remoteHeldBack > 0,
  );

  // Load images asks again for anything that failed or was dropped before.
  function loadRemoteImages() {
    remoteImages.clear();
    remoteChoices.set(docId, 'load');
  }

  function alwaysLoadRemoteImages() {
    loadRemoteImages();
    updateSettings({ remoteImages: 'load' }).catch(showError);
  }

  function keepRemoteImagesBlocked() {
    remoteChoices.set(docId, 'keep-blocked');
  }

  /** Scrolls so `line` (maybe fractional) is at the top. Not reported through onLineVisible. */
  export function scrollToLine(line: number): void {
    topLine = line;
    if (!scroller || scroller.clientHeight === 0) return;
    scroller.scrollTop = lineToOffset(measureAnchors(), line);
    ownTop = scroller.scrollTop;
  }

  export function focus(): void {
    scroller?.focus({ preventScroll: true });
  }

  /** Opens the find bar, or focuses its field again. The print root has none. */
  export function openFind(): void {
    if (find) find.focusField();
    else findOpen = true;
  }

  export function closeFind(): void {
    findOpen = false;
  }

  function closeFindToPreview() {
    closeFind();
    focus();
  }

  // Escape in the preview closes its open bar too, as CodeMirror's does from the editor.
  function onKeydown(event: KeyboardEvent) {
    if (event.key === ' ' && taskBox(event.target)) {
      // Handled here, not left to the browser, so one Space is one click on every platform.
      event.preventDefault();
      if (!event.repeat) (event.target as HTMLInputElement).click();
      return;
    }
    if (!findOpen || event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    closeFindToPreview();
  }

  // Centres the match if it is out of view. A wide code block or table scrolls sideways too.
  function revealMatch(range: Range) {
    const start = range.startContainer;
    for (let el = start instanceof Element ? start : start.parentElement; el && el !== scroller; el = el.parentElement) {
      if (el.scrollWidth <= el.clientWidth) continue;
      const box = el.getBoundingClientRect();
      const r = range.getBoundingClientRect();
      const dx = centreDelta(r.left, r.right, box.left, box.right);
      if (dx !== 0) el.scrollLeft += dx;
    }
    const before = scroller.scrollTop;
    const box = scroller.getBoundingClientRect();
    const r = range.getBoundingClientRect();
    const dy = centreDelta(r.top, r.bottom, box.top, box.bottom);
    if (dy !== 0) scroller.scrollTop += dy;
    // Now, not on the scroll event: a resize before it would scroll back to the old line.
    if (scroller.scrollTop !== before) takeTopLine();
  }

  // How far to scroll to centre [start, end] in [boxStart, boxEnd]; 0 when it is already in view.
  function centreDelta(start: number, end: number, boxStart: number, boxEnd: number): number {
    if (start >= boxStart && end <= boxEnd) return 0;
    return start - boxStart - (boxEnd - boxStart - (end - start)) / 2;
  }

  // Reads the top line from the scroll position, which is no longer one we set.
  function takeTopLine() {
    ownTop = null;
    topLine = offsetToLine(measureAnchors(), scroller.scrollTop);
  }

  /** Settles once the latest render's diagrams are drawn and, in print mode, its images loaded or failed. */
  export async function drawn(): Promise<void> {
    await Promise.allSettled([diagramsDrawn, ...imagesLoading]);
  }

  // Allowing remote images patches again; loaded local images come from the cache. So does a
  // language change, which renames image boxes and scroll regions built at patch time.
  $effect(() => {
    const [next, path, remote] = [result, docPath, remoteAllowed];
    void uiLanguage.tag;
    untrack(() => patch(next, path, remote));
  });

  // Pie slices take their colours from the palette, so a palette change draws again too.
  let palette = untrack(() => paletteKey(theme));
  $effect(() => {
    const next = $resolvedTheme;
    const nextPalette = paletteKey(next);
    if (print || (next === theme && nextPalette === palette)) return;
    theme = next;
    palette = nextPalette;
    untrack(drawDiagrams);
  });

  function paletteKey(name: DiagramTheme): string {
    const { background, text, accent } = settings.palettes[name];
    return `${background}:${text}:${accent}`;
  }

  onMount(() => {
    if (print) return;
    // Images, diagrams, the front matter card, a resize or the reading width move blocks.
    const observer = new ResizeObserver(() => {
      if (diagramsWaiting) drawDiagrams();
      markWide();
      anchorsStale = true;
      scrollToLine(topLine);
    });
    observer.observe(page);
    // A late font can widen a block without resizing the page.
    document.fonts?.addEventListener('loadingdone', markWide);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener('loadingdone', markWide);
    };
  });

  // Parsed into an inert template first, so no relative src ever requests the app origin.
  function patch(next: RenderResult, path: string | null, remote: boolean) {
    const started = performance.now();
    const template = document.createElement('template');
    template.innerHTML = next.html;
    // Blocked again: fetches still queued must not go out.
    if (remoteWasAllowed && !remote) remoteImages.clear();
    remoteWasAllowed = remote;
    imagesLoading = [];
    remoteHeldBack = prepareImages(template.content, path, remote);
    wrapTables(template.content);
    const focusedTask = taskBox(document.activeElement)?.dataset.taskOffset;
    content.replaceChildren(template.content);
    // A toggle re-renders its box; focus stays on it, so Space works again.
    if (focusedTask !== undefined) {
      content.querySelector<HTMLElement>(`input[data-task-offset="${focusedTask}"]`)?.focus({ preventScroll: true });
    }
    // Formulas draw at once, so print copies and exports hold them (spec item 8).
    renderMathIn(content);
    // Known diagrams go in now; new ones arrive later and the ResizeObserver re-syncs.
    drawDiagrams();
    markWide();
    anchorsStale = true;
    scrollToLine(topLine);
    find?.refresh();
    timing('lintel:patch', started);
  }

  // The print root is hidden on screen, but its diagrams are drawn at once.
  function drawDiagrams() {
    diagramsWaiting = !print && scroller.clientHeight === 0;
    if (diagramsWaiting) return;
    const drawing = renderMermaidIn(content, theme);
    diagramsDrawn = drawing;
    // A drawn diagram or error box replaces its source after the search ran. A newer draw searches for itself.
    void drawing.then((placed) => {
      if (placed === 0 || diagramsDrawn !== drawing) return;
      markWide();
      find?.refresh();
    });
  }

  // Each patch and each drawn diagram brings new elements. The print root, which export uses
  // too, is never marked: print and export must not carry the screen's tab stops.
  function markWide() {
    if (!print) markScrollables(content);
  }

  // A block that fit while it had focus kept its tab stop; check again once focus has moved.
  function onFocusOut(event: FocusEvent) {
    if (inMarkedBlock(event.target)) queueMicrotask(markWide);
  }

  function measureAnchors(): Anchor[] {
    if (!anchorsStale) return anchors;
    const raw: Anchor[] = [{ line: 1, top: 0 }];
    for (const el of content.querySelectorAll<HTMLElement>(':scope > [data-source-line]')) {
      raw.push({ line: Number(el.dataset.sourceLine), top: el.offsetTop });
    }
    if (lineCount) raw.push({ line: lineCount + 1, top: content.offsetTop + content.offsetHeight });
    anchors = cleanAnchors(raw);
    // A hidden preview measures every top as 0; measure again once it shows.
    anchorsStale = scroller.clientHeight === 0;
    return anchors;
  }

  function onScroll() {
    // Our own scroll, unless the user has moved it since.
    if (ownTop !== null && Math.abs(scroller.scrollTop - ownTop) < 1) return;
    takeTopLine();
    onLineVisible?.(topLine);
  }

  /** Returns how many http(s) images it held back. */
  function prepareImages(root: DocumentFragment, path: string | null, remote: boolean): number {
    let heldBack = 0;
    for (const img of root.querySelectorAll('img')) {
      img.removeAttribute('srcset');
      const src = img.getAttribute('src') ?? '';
      const kind = classifyImageSrc(src);
      if (kind === 'data') continue;
      if (kind === 'remote') {
        const url = webImageUrl(src);
        if (url === null) {
          img.replaceWith(altBox(img, t('preview.webImagesOnly')));
        } else if (remote) {
          fill(img, url, remoteImages);
        } else {
          heldBack += 1;
          img.replaceWith(altBox(img, t('preview.remoteImagesBlocked'), { spokenOnly: true }));
        }
        continue;
      }
      const file = resolveTarget(path, src);
      if (file === null) {
        const why = t(path === null ? 'preview.saveForRelativeImages' : 'preview.imagePathNotSupported');
        img.replaceWith(altBox(img, why));
        continue;
      }
      fill(img, file, images);
    }
    return heldBack;
  }

  // The image never gets the document's src, only a data URI from Rust.
  function fill(img: HTMLImageElement, key: string, loader: ImageLoader) {
    // A known image is set in this pass, so a re-render never blinks it out.
    const known = loader.cached(key);
    if (known) {
      img.src = known;
      return;
    }
    img.removeAttribute('src');
    const loading = loader.load(key).then(
      (uri) => (img.src = uri),
      (err) => img.isConnected && img.replaceWith(altBox(img, loadFailure(err))),
    );
    if (print) imagesLoading.push(loading);
  }

  function loadFailure(err: unknown): string {
    if (!(err instanceof ImageStopped)) return rejectionText(err);
    return t(err.why === 'dropped' ? 'preview.imageDropped' : 'preview.imageCleared');
  }

  // The reason shows under the alt text and is the description: a title would reach neither
  // keyboard users nor every screen reader (spec item 5). Text inside a role="img" box does
  // not name it; aria-label does. Print and export never show a reason, which can name a path.
  // `spokenOnly`: the remote-images banner already says it once on screen (Ruling 187).
  function altBox(img: HTMLImageElement, why: string, { spokenOnly = false } = {}): HTMLElement {
    const box = document.createElement('span');
    box.className = 'image-alt';
    box.setAttribute('role', 'img');
    const name = img.alt || t('preview.image');
    box.setAttribute('aria-label', name);
    const reason = document.createElement('span');
    reason.className = spokenOnly && !print ? 'image-alt-reason sr-only' : 'image-alt-reason';
    reasonIds += 1;
    reason.id = `image-reason-${reasonIds}`;
    reason.textContent = print ? t('a11y.imageNotAvailable') : why;
    box.setAttribute('aria-describedby', reason.id);
    box.append(name, reason);
    return box;
  }

  function taskBox(target: EventTarget | null): HTMLInputElement | null {
    const box = target instanceof HTMLInputElement && target.dataset.taskOffset !== undefined ? target : null;
    return box && content.contains(box) ? box : null;
  }

  // Ruling 84 refuses every navigation after the first load, so links never navigate.
  function onClick(event: MouseEvent) {
    const box = taskBox(event.target);
    if (box) {
      // A refused toggle leaves the box as the document has it.
      if (!onToggleTask?.(Number(box.dataset.taskOffset))) event.preventDefault();
      return;
    }
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    if (!link || !content.contains(link)) return;
    event.preventDefault();
    follow(link.getAttribute('href') ?? '');
  }

  function onAuxClick(event: MouseEvent) {
    if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
  }

  function follow(href: string) {
    const action = classifyHref(href);
    if (action.kind === 'external') {
      openUrl(action.url).catch(showError);
    } else if (action.kind === 'anchor') {
      // By line, not by DOM id: raw HTML in the document can forge h- ids (Ruling 85).
      const id = headingIdFor(action.fragment, new Set(result.headings.map((h) => h.id)));
      const heading = result.headings.find((h) => h.id === id);
      if (!heading) return;
      scrollToLine(heading.line);
      onLineVisible?.(heading.line);
    } else if (action.kind === 'file') {
      const file = resolveTarget(docPath, action.target);
      if (file && isMarkdownPath(file)) void openPaths([file]);
    }
  }

  function showError(err: unknown) {
    void message(rejectionText(err), { title: 'Lintel', kind: 'error' });
  }

  // Read in Web Inspector: performance.getEntriesByName('lintel:patch') (Ruling 66).
  function timing(name: string, start: number) {
    performance.clearMeasures?.(name);
    performance.measure?.(name, { start, end: performance.now() });
  }
</script>

<div class="preview-frame" class:print>
  {#if showRemoteBanner && !print}
    <RemoteImagesBanner
      onLoad={loadRemoteImages}
      onAlwaysLoad={alwaysLoadRemoteImages}
      onDismiss={keepRemoteImagesBlocked}
    />
  {/if}
  <!-- Links inside handle the keyboard: Enter on a focused link fires click. -->
  <!-- aria-label before class: html.test.ts's byte-equal export fixture pins the attribute order. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <div
    aria-label={name}
    class="preview article"
    class:reading
    class:print
    bind:this={scroller}
    tabindex="0"
    role="region"
    onscroll={onScroll}
    onclick={onClick}
    onkeydown={onKeydown}
    onfocusout={onFocusOut}
    onauxclick={onAuxClick}
  >
    <!-- The card sits outside .content, which every patch replaces (Ruling 102). -->
    <div class="page" bind:this={page}>
      <FrontMatterCard data={result.frontMatter} error={result.frontMatterError} />
      <div class="content" bind:this={content}></div>
    </div>
  </div>
  {#if findOpen && !print}
    <PreviewFind
      bind:this={find}
      bind:query={findQuery}
      root={content}
      {scroller}
      onReveal={revealMatch}
      onClose={closeFindToPreview}
    />
  {/if}
</div>

<style>
  /* The article's look is in article.css; this is the scroller and the print root. */
  .preview-frame {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .preview {
    /* contain: paint keeps document SVG from drawing over the app (Ruling 88). */
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    contain: paint;
    overflow-anchor: none;
    box-sizing: border-box;
    outline: none;
  }

  /* The print root grows to its content, and the page margins replace the padding. */
  .preview-frame.print {
    display: block;
    height: auto;
  }

  .preview.print {
    overflow: visible;
    contain: none;
  }

  .print .page {
    max-width: none;
    padding: 0;
  }

  .print .content :global(:is(pre, table, .table-scroll, .mermaid-diagram, .math-display)) {
    overflow: visible;
  }

  .content :global(input[data-task-offset]) {
    cursor: pointer;
  }

  .print .content :global(pre) {
    white-space: pre-wrap;
  }

  /* The screen draws a diagram at full width and scrolls it; paper has no scroll. */
  .print .content :global(.mermaid-diagram > svg) {
    max-width: 100%;
  }
</style>
