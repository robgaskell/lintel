import { defaultKeymap, historyKeymap, redo, undo } from '@codemirror/commands';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  Annotation,
  Compartment,
  EditorState,
  Facet,
  Prec,
  type Extension,
  type StateCommand,
} from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  type KeyBinding,
} from '@codemirror/view';
import { search, searchKeymap, searchPanelOpen } from '@codemirror/search';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { t } from '../i18n/index.svelte';
import type { Messages } from '../i18n/types';
import { isUnhandledEscape } from '../os/escapeKey';
import { settings, type Settings } from '../settings/settings.svelte';
import { editorFont } from '../theme/theme';
import { editorTheme } from '../theme/editorTheme';
import { formattingKeymap } from './commands';
import { blockFileDrops } from './imageDrop';
import { mathSyntax } from './mathSyntax';

/**
 * Holds the editor font and size. Reconfiguring it makes CodeMirror re-measure every line;
 * a CSS variable change alone left the gutter out of step with wrapped rows (Ruling 170).
 */
export const fontCompartment = new Compartment();

export function fontTheme(s: Pick<Settings, 'editorFont' | 'fontSize'>): Extension {
  const { family, size } = editorFont(s);
  return EditorView.theme({ '.cm-scroller': { fontFamily: family, fontSize: size } });
}

/** Holds CodeMirror's words in the UI language; views.ts swaps them when it changes. */
export const phrasesCompartment = new Compartment();

// Each phrase CodeMirror asks for in Lintel's editor: search, Go to line, view and commands.
const PHRASES: Record<string, keyof Messages> = {
  Find: 'cm.findField',
  Replace: 'cm.replaceField',
  next: 'cm.next',
  previous: 'cm.previous',
  all: 'cm.all',
  'match case': 'cm.matchCase',
  regexp: 'cm.regexp',
  'by word': 'cm.wholeWord',
  replace: 'cm.replace',
  'replace all': 'cm.replaceAll',
  close: 'cm.close',
  'current match': 'cm.currentMatch',
  'on line': 'cm.onLine',
  'replaced match on line $': 'cm.replacedMatchOnLine',
  'replaced $ matches': 'cm.replacedMatches',
  'Go to line': 'cm.goToLine',
  go: 'cm.go',
  'Control character': 'cm.controlCharacter',
  'Selection deleted': 'cm.selectionDeleted',
};

export function phrasesExtension(): Extension {
  const words = Object.entries(PHRASES).map(([phrase, key]) => [phrase, t(key)]);
  return EditorState.phrases.of(Object.fromEntries(words));
}

/** Locks the editor while an update installs (Rulings 349, 353). */
export const lockCompartment = new Compartment();
const lock = { on: false };

/** Marks a change a locked editor still takes: the file's own text, read from disk. */
export const lockExempt = Annotation.define<boolean>();

/**
 * While locked, keys (except moving, copying and Alt+Enter), typed input, paste, cut and drop are
 * swallowed before any other handler, and the change filter drops changes not marked
 * lockExempt. History changes skip that filter, so history is blocked at its keys and in
 * docState; selection undo and redo, which ignore read-only, have their keys bound to nothing here.
 */
export function lockExtension(locked: boolean): Extension {
  if (!locked) return [];
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    Prec.highest(
      EditorView.domEventHandlers({
        keydown: (event) => swallow(event, movesOrCopies(event) || opensIssueCard(event)),
        paste: (event) => swallow(event),
        cut: (event) => swallow(event),
        drop: (event) => swallow(event),
        beforeinput: (event) => swallow(event),
      }),
    ),
    Prec.highest(keymap.of(SELECTION_HISTORY_KEYS.map((key) => ({ key, run: () => true })))),
    EditorState.transactionFilter.of((tr) => (tr.docChanged && !tr.annotation(lockExempt) ? [] : tr)),
  ];
}

// historyKeymap's undoSelection and redoSelection keys, on every platform.
const SELECTION_HISTORY_KEYS = ['Mod-u', 'Alt-u', 'Mod-Shift-u'];

const MOVE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const LONE_MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'Escape']);
// With Cmd or Ctrl: copy, select all, find, find next; with Shift too, find previous.
const COPY_KEYS = new Set(['c', 'a', 'f', 'g', 'G']);

// Alt with an arrow moves or copies lines, so it is not a plain move.
function movesOrCopies(event: KeyboardEvent): boolean {
  if (LONE_MODIFIERS.has(event.key)) return true;
  if (MOVE_KEYS.has(event.key)) return !event.altKey;
  const mod = event.metaKey || event.ctrlKey;
  return mod && !event.altKey && COPY_KEYS.has(event.key) && copyKeyIsWhatItSays(event);
}

// CodeMirror also looks a key up by its keyCode, so a 'c' with U's keyCode runs Mod-u.
// Shift is for find previous only: Caps Lock turns Mod-Shift-c (code block) into 'c'.
function copyKeyIsWhatItSays(event: KeyboardEvent): boolean {
  const letter = event.key.toLowerCase();
  if (event.keyCode !== letter.toUpperCase().charCodeAt(0)) return false;
  return !event.shiftKey || letter === 'g';
}

// The card still opens, so Add and Ignore work; its edits stay greyed out (Rulings 72, 78).
function opensIssueCard(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function swallow(event: Event, allowed = false): boolean {
  if (allowed) return false;
  event.preventDefault();
  return true;
}

/** Whether editors made from now on start read-only. views.ts locks the open ones. */
export function setNewEditorsLocked(locked: boolean): void {
  lock.on = locked;
}

export function editorsLocked(): boolean {
  return lock.on;
}

let escapeHandler: () => boolean = () => false;

/** App's handler for Escape in any editor; it returns true when it closed something. */
export function setEditorEscape(handler: () => boolean): () => void {
  escapeHandler = handler;
  return () => {
    if (escapeHandler === handler) escapeHandler = () => false;
  };
}

// Ahead of CodeMirror's Escape, which collapses a selection and so hides the key from App.
// An open find panel still takes the first Escape, as it did before.
const escapeFirst = Prec.highest(
  keymap.of([
    { any: (view, event) => isUnhandledEscape(event) && !searchPanelOpen(view.state) && escapeHandler() },
  ]),
);

/** Runs a history command for a view whose history is kept elsewhere. */
export type HistoryRoute = (command: StateCommand, view: EditorView) => boolean;

/** Set by docState on each view of a document, whose views share one history (Ruling 31). */
export const historyRoute = Facet.define<HistoryRoute, HistoryRoute | null>({
  combine: (routes) => routes[0] ?? null,
});

/** Runs undo, redo or selection undo on the history `view` shows, wherever it is kept. */
export function runHistoryCommand(view: EditorView, command: StateCommand): boolean {
  const route = view.state.facet(historyRoute);
  return route ? route(command, view) : command(view);
}

/**
 * historyKeymap, each key run through runHistoryCommand, plus Ctrl+Shift+Z for Redo on
 * every platform: historyKeymap has it on macOS and Linux only, and the page leaves Redo to
 * the editor when it has focus (v0.2 Ruling 62).
 */
export const routedHistoryKeymap: readonly KeyBinding[] = [
  ...historyKeymap,
  { key: 'Mod-Shift-z', run: redo, preventDefault: true },
].map((binding) => ({
  ...binding,
  run: binding.run && routed(binding.run as StateCommand),
}));

function routed(command: StateCommand): (view: EditorView) => boolean {
  return (view) => runHistoryCommand(view, command);
}

// The browser's own undo and redo run the document's history; left alone, Chromium made them plain edits.
const nativeHistory = EditorView.domEventHandlers({
  beforeinput: (event, view) => {
    const command = event.inputType === 'historyUndo' ? undo : event.inputType === 'historyRedo' ? redo : null;
    if (!command) return false;
    event.preventDefault();
    runHistoryCommand(view, command);
    return true;
  },
});

// The open lint list covers the editor's bottom, so every scroll into view stops above it.
const lintListCover = EditorView.coveredMargins.of((view) => {
  const list = view.dom.ownerDocument.getElementById('lint-list');
  return list ? { bottom: list.getBoundingClientRect().top, elt: list } : null;
});

// CodeMirror's Safari check reads where a new tooltip at left 0px landed. Read while the editor is
// hidden (a background tab, Read), it makes tooltips absolute for good, and dockview clips cards at the
// group edge (Ruling 201). Lintel has no transformed ancestor, so new tooltips start at -1px instead.
// An editor built with a tooltip already in its state skips this; Lintel builds none that way.
export const fixedTooltips = EditorView.updateListener.of((update) => {
  for (const el of update.view.dom.children) {
    if (el instanceof HTMLElement && el.classList.contains('cm-tooltip') && el.style.left === '0px') el.style.left = '-1px';
  }
});

/**
 * Extensions for one markdown editor; `onChange` gets the full text after each edit. The
 * history itself is not here: docState keeps it in the document's main state.
 */
export function editorExtensions(onChange?: (text: string) => void): Extension[] {
  return [
    // minimalSetup less its history; editorTheme replaces its highlighting.
    highlightSpecialChars(),
    drawSelection(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    keymap.of([...defaultKeymap, ...routedHistoryKeymap]),
    nativeHistory,
    blockFileDrops,
    // Above minimalSetup, whose Mod-i (select parent syntax) would otherwise beat italic.
    Prec.high(keymap.of(formattingKeymap)),
    search(),
    keymap.of(searchKeymap),
    phrasesCompartment.of(phrasesExtension()),
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    markdown({ base: markdownLanguage, codeLanguages: languages, extensions: mathSyntax }),
    EditorView.lineWrapping,
    lintListCover,
    escapeFirst,
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange?.(update.state.doc.toString());
    }),
    editorTheme,
    fixedTooltips,
    fontCompartment.of(fontTheme(settings)),
    lockCompartment.of(lockExtension(lock.on)),
  ];
}
