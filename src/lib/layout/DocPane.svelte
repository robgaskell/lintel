<script lang="ts" module>
  import type { Transaction, TransactionSpec } from '@codemirror/state';
  import { EditorView } from '@codemirror/view';

  /** Sent to a pane's root after dockview moves its panel, within or between groups. */
  export const PANE_MOVED = 'lintel-pane-moved';
  // How the user scrolls a pane; a scroll with none of these first came from the layout.
  const USER_SCROLLS = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;
  // CodeMirror does not export the scrollIntoView effect's type; its value's class tells it apart.
  const ScrollTarget = (EditorView.scrollIntoView(0).value as object).constructor as abstract new () => object;

  function setsSelectionOrScroll(tr: Transaction): boolean {
    return tr.selection !== undefined || tr.scrollIntoView || tr.effects.some((e) => e.value instanceof ScrollTarget);
  }

  const shownPreviews = new Map<string, () => HTMLElement | null>();

  /** The pane's preview element while it shows, in Read or Split, the doc's text as it is now. */
  export function shownPreview(panelId: string): HTMLElement | null {
    return shownPreviews.get(panelId)?.() ?? null;
  }

  /** What takes the keyboard in Read: the preview, or the error shown in its place (Ruling 41). */
  export function readFocusTarget(pane: ParentNode | null | undefined): HTMLElement | null {
    return pane?.querySelector<HTMLElement>('.preview, .render-error') ?? null;
  }
</script>

<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import Editor from '../editor/Editor.svelte';
  import Preview from '../ui/Preview.svelte';
  import Toolbar from '../ui/Toolbar.svelte';
  import ConflictBanner from '../ui/ConflictBanner.svelte';
  import { setTopLine, takeStartCursor, takeStartTopLine, trackCursor } from '../docs/cursor.svelte';
  import { keepMine, loadDisk } from '../docs/reload';
  import { attachEditorContextMenu } from '../editor/contextMenu';
  import { toggleTask } from '../editor/tasks';
  import { goTo, registerFind, registerPane, registerView, takePendingGoTo, viewPlace } from '../editor/views';
  import { editorName, previewName } from '../a11y/names';
  import { announce, setPaneShown, withdraw } from '../ui/announce';
  import { announceWhile } from '../ui/announceWhile.svelte';
  import { attachLint } from '../lint/lintState.svelte';
  import { attachSpelling } from '../spell/spellState.svelte';
  import { settings } from '../settings/settings.svelte';
  import { largeFileNotices } from '../os/open';
  import { extractHeadings } from '../render/headings';
  import { renderMarkdown, type Heading, type RenderResult } from '../render/markdown';
  import { createScrollLock, renderDelayMs } from '../render/scrollSync';
  import { textSource, type DocState, type ViewMode } from '../docs/store.svelte';
  import { outlineSources } from './outline.svelte';
  import { sidebar } from './sidebar.svelte';
  import { t } from '../i18n/index.svelte';

  // `panelId` names this view's tab; `doc.id` names the document it shows.
  let { doc, panelId }: { doc: DocState; panelId: string } = $props();

  let pane: HTMLDivElement;
  let view: EditorView | null = null;
  let preview = $state<ReturnType<typeof Preview>>();
  let result = $state.raw<RenderResult | null>(null);
  let renderedLines = $state(1);
  let renderError = $state<string | null>(null);
  const largeFile = $derived(largeFileNotices.has(doc.id));

  // Restored from the session: scrolled to the top once the pane shows (Ruling 208).
  const startLine = untrack(() => takeStartTopLine(panelId));
  let startPending = startLine !== undefined;
  // The pane can still change size after the start line is applied, and a scroll clamped
  // or kept in place by that would replace the line. Until the user acts, it is put back.
  let holdingStart = startPending;
  // True while this pane dispatches its own scroll, which must not end the hold.
  let ownDispatch = false;
  // First visible source line, from whichever side the user scrolled last.
  let topLine = $state(startLine ?? 1);
  $effect(() => setTopLine(panelId, topLine));
  // At the end, the last heading is on screen though it never reaches the top (Ruling 122).
  let scrolledToEnd = $state(false);
  // Marks the editor scroll that following the preview causes, so it is not sent back.
  const editorLock = createScrollLock(300);
  let paneHidden = $state(false);
  // Known only once the observer reports a size: a background tab's pane mounts out of the page.
  let paneShown = $state(false);
  setPaneShown(() => paneShown);
  announceWhile(() => (largeFile ? t('a11y.largeFilePreviewOffIn', { title: doc.title }) : null));
  // Not when the error has focus, as entering Read gives it: focus reads it already (Ruling 68).
  let errorEl = $state<HTMLParagraphElement>();
  let spokenError: string | null = null;
  function unsayError() {
    if (spokenError !== null) withdraw(spokenError, 'assertive');
    spokenError = null;
  }
  $effect(() => {
    if (!renderError || !paneShown || !errorEl || document.activeElement === errorEl) return;
    spokenError = t('a11y.renderErrorIn', { title: doc.title, error: renderError });
    announce(spokenError, 'assertive');
    return unsayError;
  });
  const cleanups: (() => void)[] = [];
  const place = $derived(viewPlace(panelId));
  onMount(() => registerPane(panelId));

  function onReady(editor: EditorView) {
    view = editor;
    const start = takeStartCursor(doc.id);
    if (start !== undefined) {
      const at = cursorAt(editor, start.line, start.col);
      dispatchOwn(editor, {
        selection: { anchor: at },
        effects: EditorView.scrollIntoView(at, { y: 'center' }),
      });
    }
    editor.scrollDOM.addEventListener('scroll', onEditorScroll, { passive: true });
    if (startPending && pane?.clientHeight > 0) showStartLine();
    cleanups.push(
      registerView(panelId, doc.id, editor),
      trackCursor(panelId, editor),
      attachLint(doc.id, editor),
      attachSpelling(doc.id, editor),
      attachEditorContextMenu(editor),
      () => editor.scrollDOM.removeEventListener('scroll', onEditorScroll),
    );
  }

  function showStartLine() {
    startPending = false;
    if (!view || doc.mode === 'read') return;
    view.requestMeasure();
    putEditorBack(topLine);
  }

  // Find asked for before the first render, or while a render error shows, opens on the next preview.
  let findPending = false;

  function openFind() {
    if (preview) preview.openFind();
    else findPending = true;
  }

  // A new preview starts at its own line 1; it shows the pane's line instead.
  $effect(() => {
    const shown = preview;
    if (!shown) return;
    untrack(() => {
      shown.scrollToLine(topLine);
      if (findPending) shown.openFind();
      findPending = false;
    });
  });

  // Ends the hold on any transaction, but this pane's own, that sets a selection or asks to
  // scroll. Comparing selections would miss a go-to to where the cursor already is.
  const endHoldOnMove = EditorView.updateListener.of((update) => {
    if (holdingStart && !ownDispatch && update.transactions.some(setsSelectionOrScroll)) releaseStart();
  });

  function releaseStart() {
    holdingStart = false;
  }

  function dispatchOwn(editor: EditorView, spec: TransactionSpec) {
    ownDispatch = true;
    try {
      editor.dispatch(spec);
    } finally {
      ownDispatch = false;
    }
  }

  function onEditorScroll() {
    if (!view || paneHidden || editorLock.skip()) return;
    if (holdingStart) {
      putEditorBack(topLine);
      return;
    }
    topLine = editorTopLine(view);
    scrolledToEnd = atEnd(view.scrollDOM);
    if (doc.mode === 'split') preview?.scrollToLine(topLine);
  }

  function onPreviewLine(line: number) {
    if (paneHidden) return;
    if (holdingStart) {
      preview?.scrollToLine(topLine);
      return;
    }
    topLine = line;
    scrolledToEnd = atEnd(pane.querySelector('.preview'));
    if (doc.mode === 'split') scrollEditorTo(line);
  }

  function atEnd(scroller: Element | null): boolean {
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight) return false;
    return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
  }

  // Fractional, so the preview moves smoothly through a long wrapped line.
  function editorTopLine(editor: EditorView): number {
    const height = Math.max(0, editor.scrollDOM.scrollTop - editor.documentPadding.top);
    const block = editor.lineBlockAtHeight(height);
    const line = editor.state.doc.lineAt(block.from).number;
    if (block.height <= 0) return line;
    return line + Math.min(1, Math.max(0, (height - block.top) / block.height));
  }

  function scrollEditorTo(line: number) {
    if (!view) return;
    editorLock.hold();
    // yMargin 0: the default 5 px would leave the line short of the top (Ruling 83).
    dispatchOwn(view, {
      effects: EditorView.scrollIntoView(lineStart(view, line), { y: 'start', yMargin: 0 }),
    });
  }

  // For putting a pane's line back. scrollIntoView lines up line 1's text, which sits below
  // the content padding, so line 1 goes to the very top instead.
  function putEditorBack(line: number) {
    if (!view) return;
    if (line >= 2) {
      scrollEditorTo(line);
    } else if (view.scrollDOM.scrollTop !== 0) {
      editorLock.hold();
      view.scrollDOM.scrollTop = 0;
    }
  }

  function cursorAt(editor: EditorView, line: number, col: number): number {
    const from = lineStart(editor, line);
    const length = editor.state.doc.lineAt(from).length;
    return from + Math.min(Math.max(0, col - 1), length);
  }

  // Headings can lag the text by a debounce, so the line may no longer exist.
  function lineStart(editor: EditorView, line: number): number {
    const n = Math.min(Math.max(1, Math.floor(line)), editor.state.doc.lines);
    return editor.state.doc.line(n).from;
  }

  // Ruling 108: the hidden editor in Read is left alone. Focus goes to the view shown, so
  // the keyboard carries on there.
  function pickHeading(heading: Heading) {
    topLine = heading.line;
    scrolledToEnd = false;
    if (doc.mode !== 'read' && view) {
      view.dispatch({ selection: { anchor: lineStart(view, heading.line) } });
      scrollEditorTo(heading.line);
      view.focus();
    }
    if (doc.mode !== 'edit') preview?.scrollToLine(heading.line);
    if (doc.mode === 'read') preview?.focus();
  }

  // Debounced render. Showing the preview renders at once; edits wait (spec: Large files).
  let previewShown = false;
  let renderedText: string | null = null;
  $effect(() => {
    // The text is read when rendered, not on each key.
    const length = textSource(doc).length;
    const shown = doc.mode !== 'edit';
    const justShown = shown && !previewShown;
    previewShown = shown;
    if (!shown) return;
    if (justShown || renderedText === null) {
      renderChanged();
      return;
    }
    const timer = setTimeout(renderChanged, renderDelayMs(length));
    return () => clearTimeout(timer);
  });

  function renderChanged() {
    const text = doc.text;
    if (text !== renderedText) renderNow(text);
  }

  // A debounced render can still be on its way; a render error shows no preview.
  function currentPreview(): HTMLElement | null {
    if (doc.mode === 'edit' || renderedText !== doc.text) return null;
    return pane.querySelector<HTMLElement>('.preview');
  }

  function renderNow(text: string) {
    const started = performance.now();
    try {
      result = renderMarkdown(text, { interactiveTasks: true });
      renderedLines = text.split('\n').length;
      renderError = null;
    } catch (err) {
      renderError = String(err);
    }
    renderedText = text;
    // Read in Web Inspector: performance.getEntriesByName('lintel:render') (Ruling 66).
    performance.clearMeasures?.('lintel:render');
    performance.measure?.('lintel:render', { start: started, end: performance.now() });
  }

  // The preview's render carries headings; Edit mode extracts its own (Ruling 107), debounced
  // and never while the tab is hidden, so opening a tab does not wait on it (Ruling 119).
  // Nor while the outline is not shown: sidebar hidden, folded or in Files. Showing it extracts at once.
  let extracted = $state.raw<Heading[]>([]);
  let extractedText: string | null = null;
  const outlineShown = () => sidebar.visible && !sidebar.folded && sidebar.mode === 'outline';
  let columnOpen = untrack(outlineShown);
  let seenSource: unknown = null;
  $effect(() => {
    const source = textSource(doc);
    // An edit waits for the debounce to read the text; any other change may take it now.
    const edited = source !== seenSource;
    seenSource = source;
    const open = outlineShown();
    const justOpened = open && !columnOpen;
    columnOpen = open;
    if (!open || doc.mode !== 'edit' || paneHidden) return;
    if (!edited || justOpened) {
      const text = doc.text;
      if (text === extractedText) return;
      if (result && renderedText === text) {
        extracted = result.headings;
        extractedText = text;
        return;
      }
      if (justOpened) {
        extracted = extractHeadings(text);
        extractedText = text;
        return;
      }
    }
    const timer = setTimeout(() => {
      const text = doc.text;
      if (text === extractedText) return;
      extracted = result && renderedText === text ? result.headings : extractHeadings(text);
      extractedText = text;
    }, renderDelayMs(source.length));
    return () => clearTimeout(timer);
  });
  const headings = $derived(doc.mode !== 'edit' && result ? result.headings : extracted);

  let shownMode: ViewMode | null = null;
  $effect(() => {
    const mode = doc.mode;
    untrack(() => modeChanged(mode));
  });

  function modeChanged(mode: ViewMode) {
    const previous = shownMode;
    shownMode = mode;
    // The notice goes once the user asks for a preview (Ruling 79).
    if (mode !== 'edit') largeFileNotices.delete(doc.id);
    if (previous === null || previous === mode) return;
    if (mode !== 'read') {
      preview?.closeFind();
      findPending = false;
    }
    // Any switch uses it up; one set over 1000 ms ago is dropped as stale (Rulings 26, 28).
    const pending = takePendingGoTo(panelId);
    if (previous === 'read' && view) {
      // The editor stays mounted while hidden (Ruling 77), but its layout is stale.
      view.requestMeasure();
      scrollEditorTo(topLine);
      // After that scroll, which would replace this one's (Ruling 23).
      if (pending !== undefined) {
        goTo(view, Math.min(pending, view.state.doc.length));
        topLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      }
    }
    void tick().then(() => {
      if (mode !== 'edit') preview?.scrollToLine(topLine);
      if (mode === 'read') preview?.focus();
      else view?.focus();
    });
  }

  // Moving the panel to another group takes the pane out of the page as well, but the
  // observer below sees no hidden spell then.
  function restoreScroll() {
    if (!pane.isConnected) return;
    if (view && doc.mode !== 'read') {
      view.requestMeasure();
      putEditorBack(topLine);
    }
    if (doc.mode !== 'edit') preview?.scrollToLine(topLine);
  }

  onMount(() => {
    // Dockview takes a hidden tab's pane out of the page, which resets its scroll (Ruling 83).
    const observer = new ResizeObserver(([entry]) => {
      const hidden = !entry || entry.contentRect.height === 0;
      if (startPending && !hidden && view) showStartLine();
      else if (!hidden && holdingStart) restoreScroll();
      else if (paneHidden && !hidden && view && doc.mode !== 'read') {
        view.requestMeasure();
        putEditorBack(topLine);
      }
      paneHidden = hidden;
      paneShown = !hidden;
    });
    observer.observe(pane);
    pane.addEventListener(PANE_MOVED, restoreScroll);
    for (const type of USER_SCROLLS) pane.addEventListener(type, releaseStart, { capture: true, passive: true });
    outlineSources.set(panelId, {
      get headings() {
        return headings;
      },
      get activeLine() {
        return scrolledToEnd ? Number.POSITIVE_INFINITY : topLine;
      },
      pick: pickHeading,
    });
    const forgetFind = registerFind(panelId, openFind);
    shownPreviews.set(panelId, currentPreview);
    return () => {
      forgetFind();
      if (shownPreviews.get(panelId) === currentPreview) shownPreviews.delete(panelId);
      observer.disconnect();
      pane.removeEventListener(PANE_MOVED, restoreScroll);
      for (const type of USER_SCROLLS) pane.removeEventListener(type, releaseStart, { capture: true });
      outlineSources.delete(panelId);
    };
  });

  onDestroy(() => {
    for (const cleanup of cleanups) cleanup();
  });
</script>

<div class="doc-pane" data-doc-pane={panelId} bind:this={pane}>
  <Toolbar
    {panelId}
    mode={doc.mode}
    formatting={settings.showToolbar}
    onModeChange={(m) => (doc.mode = m)}
  />
  <div class="panes mode-{doc.mode}">
    <div class="doc-column">
      {#if doc.external === 'conflict'}
        <ConflictBanner fileName={doc.title} onKeep={() => keepMine(doc.id)} onLoad={() => loadDisk(doc.id)} />
      {/if}
      {#if largeFile}
        <div class="notice">{t('a11y.largeFilePreviewOff')}</div>
      {/if}
      <div class="doc-row">
        <!-- Inert in Read, so keys never edit a hidden document. -->
        <div class="editor-host" inert={doc.mode === 'read'}>
          <Editor {doc} name={editorName(doc.title, place)} {onReady} extensions={endHoldOnMove} />
        </div>
        <div class="preview-host">
          {#if renderError}
            <p class="render-error" tabindex="-1" bind:this={errorEl} onfocus={unsayError}>{renderError}</p>
          {:else if result}
            <Preview
              bind:this={preview}
              {result}
              docId={doc.id}
              docPath={doc.path}
              name={previewName(doc.title, place)}
              reading={doc.mode === 'read'}
              lineCount={renderedLines}
              onLineVisible={onPreviewLine}
              onToggleTask={(offset) => toggleTask(doc.id, offset, renderedText ?? '')}
            />
          {/if}
        </div>
      </div>
    </div>
  </div>
</div>

<style>
  .doc-pane {
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--editor-bg);
  }

  .panes {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .doc-column {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }

  .doc-row {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .editor-host,
  .preview-host {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
  }

  /* Not on the editor host: a stacking context there capped CodeMirror's cards (z-index 500),
     so the next group's editor covered them (Ruling 201). */
  .preview-host {
    isolation: isolate;
  }

  /* The focus sign (spec item 3), inside the host so nothing clips it. A border, not a
     background, so Windows high contrast keeps it. */
  .editor-host:focus-within::before,
  .preview-host:focus-within::before {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    left: 0;
    border-top: 2px solid var(--accent);
    pointer-events: none;
  }

  /* Above the find panel (editorTheme.ts), under the outline edge, lint list and popups. */
  .editor-host:focus-within::before {
    z-index: 3;
  }

  /* Above the preview's own find bar; the host's isolation keeps it inside. */
  .preview-host:focus-within::before {
    z-index: 301;
  }

  .mode-split .editor-host {
    border-right: 1px solid var(--toolbar-border);
  }

  .mode-edit .preview-host,
  .mode-read .editor-host {
    display: none;
  }

  .render-error {
    margin: 22px 32px;
    color: var(--muted-strong);
  }
</style>
