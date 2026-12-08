import {
  forEachDiagnostic,
  forceLinting,
  linter,
  setDiagnosticsEffect,
  type Diagnostic,
} from '@codemirror/lint';
import {
  Prec,
  RangeSet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Text,
} from '@codemirror/state';
import {
  closeHoverTooltips,
  EditorView,
  GutterMarker,
  gutterLineClass,
  hoverTooltip,
  showTooltip,
  type Tooltip,
  type TooltipView,
} from '@codemirror/view';
import { message } from '@tauri-apps/plugin-dialog';
import { t } from '../i18n/index.svelte';
import { uiErrorText } from '../i18n/uiError';
import type { LintIssue } from './lint';
import { disableRule } from './ruleSettings';
import { issueMessage } from './ruleText';

export const LINT_DELAY_MS = 400;
/** Larger documents are not linted, so typing in them stays quick (Ruling 268). */
export const MAX_LINT_BYTES = 1_000_000;

type LintModule = typeof import('./lint');

// markdownlint is loaded on the first lint, so startup and Settings never parse it.
let loading: Promise<LintModule> | null = null;
let loaded: LintModule | null = null;

function loadLint(): Promise<LintModule> {
  loading ??= import('./lint').then(
    (module) => (loaded = module),
    (err) => {
      loading = null;
      throw err;
    },
  );
  return loading;
}

// The issue behind each diagnostic, for the hover card.
const issueOf = new WeakMap<Diagnostic, LintIssue>();
// The config file each issue's rules came from; null for Settings.
const sourceOf = new WeakMap<LintIssue, string | null>();

/** The last result for a document, which all its views share, so each text is linted once (Ruling 31 e). */
export interface SharedLint {
  last: { text: string; key: string; issues: LintIssue[] } | null;
}

/**
 * Lints the editor's text with the config `getConfig` returns, or not at all when it
 * returns null (linting off). `onIssues` hears each result; null means "not linted".
 * `getSource` names the config file in force, or null for the rules in Settings.
 */
export function lintSource(
  getConfig: () => object | null,
  onIssues: (issues: LintIssue[] | null) => void,
  getSource: () => string | null = () => null,
  shared: SharedLint = { last: null },
): (view: EditorView) => Promise<Diagnostic[]> {
  return async (view) => {
    const doc = view.state.doc;
    const config = getConfig();
    const source = getSource();
    if (!config || tooBig(doc)) {
      skipped.set(doc, config ? 'not-linted' : 'off');
      onIssues(null);
      return [];
    }
    const { lintText } = await loadLint();
    // The linter drops a result for old text anyway; this keeps it from the status bar too.
    if (view.state.doc !== doc) return [];
    const text = doc.toString();
    const key = JSON.stringify([config, source]);
    let issues: LintIssue[];
    if (shared.last?.text === text && shared.last.key === key) {
      issues = shared.last.issues;
    } else {
      try {
        issues = lintText(text, config);
      } catch (err) {
        console.error('Could not lint this document:', err);
        skipped.set(doc, 'not-linted');
        onIssues(null);
        return [];
      }
      shared.last = { text, key, issues };
    }
    skipped.delete(doc);
    onIssues(issues);
    return issues.map((issue) => {
      sourceOf.set(issue, source);
      // Built on each lint; a Language change lints again (followLintSettings).
      const diagnostic: Diagnostic = {
        from: issue.from,
        to: issue.to,
        severity: 'warning',
        message: issueMessage(issue),
      };
      issueOf.set(diagnostic, issue);
      return diagnostic;
    });
  };
}

// Texts the linter gave no problems for because it did not read them.
const skipped = new WeakMap<Text, 'off' | 'not-linted'>();

function tooBig(doc: Text): boolean {
  // Each character is one to three bytes, so most documents need no encoding.
  if (doc.length > MAX_LINT_BYTES) return true;
  if (doc.length * 3 <= MAX_LINT_BYTES) return false;
  return new TextEncoder().encode(doc.toString()).length > MAX_LINT_BYTES;
}

const refreshLint = StateEffect.define<null>();

/** Lints `view` again now, as after a settings change; the linter itself only reacts to edits. */
export function relint(view: EditorView): void {
  view.dispatch({ effects: refreshLint.of(null) });
  forceLinting(view);
}

/**
 * Lints 400 ms after each edit: a wavy underline under each problem, its line number
 * marked, and a lint card with Fix and Turn off this rule, on hover or Option+Enter.
 */
export function lintExtension(
  getConfig: () => object | null,
  onIssues: (issues: LintIssue[] | null) => void,
  getSource?: () => string | null,
  shared?: SharedLint,
): Extension {
  return [
    linter(lintSource(getConfig, onIssues, getSource, shared), {
      delay: LINT_DELAY_MS,
      needsRefresh: (update) => update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLint))),
      // null, not [], drops the linter's own tooltip; the card below replaces it.
      tooltipFilter: () => null as unknown as Diagnostic[],
    }),
    lintLines,
    keyboardCard,
    lintedDoc,
    awaitingLint,
    openWhenLinted,
    wakeLintWaiters,
    cancelWaitOnLeave,
    // The card goes once the text or the problems change. In the lint delay after an edit it can
    // still show the old problems, whose Fix then does nothing (lint.ts refuses them).
    hoverTooltip((view, pos, side) => lintCard(view, pos, side), {
      hideOnChange: true,
      hideOn: (tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect)),
    }),
  ];
}

const lintLineMarker = new (class extends GutterMarker {
  elementClass = 'cm-lintLine';
})();

// The line numbers of lines with a problem, as in the Main artboard.
const lintLines = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(lines, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect)) return markLines(tr.state, effect.value);
    }
    return tr.docChanged ? lines.map(tr.changes) : lines;
  },
  provide: (field) => gutterLineClass.from(field),
});

function markLines(state: EditorState, diagnostics: readonly Diagnostic[]): RangeSet<GutterMarker> {
  const starts = new Set(diagnostics.map((d) => state.doc.lineAt(Math.min(d.from, state.doc.length)).from));
  return RangeSet.of([...starts].sort((a, b) => a - b).map((start) => lintLineMarker.range(start)));
}

/** The issues under `pos` and the range they cover together, or null. */
export function issuesAt(
  state: EditorState,
  pos: number,
  side: -1 | 1,
): { from: number; to: number; issues: LintIssue[] } | null {
  const issues: LintIssue[] = [];
  let start = Infinity;
  let end = -Infinity;
  forEachDiagnostic(state, (diagnostic, from, to) => {
    // As the linter's own tooltip decides: an edge counts only on the side being hovered.
    const covers =
      pos >= from && pos <= to && (from === to || ((pos > from || side > 0) && (pos < to || side < 0)));
    const issue = issueOf.get(diagnostic);
    if (!covers || !issue) return;
    issues.push(issue);
    start = Math.min(start, from);
    end = Math.max(end, to);
  });
  return issues.length ? { from: start, to: end, issues } : null;
}

function lintCard(view: EditorView, pos: number, side: -1 | 1): Tooltip | null {
  if (view.state.field(keyboardCard, false)) return null;
  const found = issuesAt(view.state, pos, side);
  if (!found) return null;
  return {
    pos: found.from,
    end: found.to,
    above: false,
    create: () => ({ dom: renderLintCard(found.issues, cardActions(view), sourceOf.get(found.issues[0]) ?? null) }),
  };
}

export const setKeyboardCard = StateEffect.define<Tooltip | null>();
// true when Option+Enter starts waiting for a fresh lint, false to stop.
const waitForLint = StateEffect.define<boolean>();

// The card Option+Enter opens. Like the hover card, it goes when the text, the cursor or the
// problems change.
const keyboardCard = StateField.define<Tooltip | null>({
  create: () => null,
  update(card, tr) {
    for (const effect of tr.effects) if (effect.is(setKeyboardCard)) return effect.value;
    if (!card) return null;
    const stale = tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setDiagnosticsEffect));
    return stale ? null : card;
  },
  provide: (field) => showTooltip.from(field),
});

// The text the shown problems were linted from: null before the first result and after a
// settings change.
const lintedDoc = StateField.define<Text | null>({
  create: () => null,
  update(doc, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect)) return tr.state.doc;
      if (effect.is(refreshLint)) return null;
    }
    return doc;
  },
});

// Set while Option+Enter waits for a lint of the current text; an edit or cursor move drops it.
const awaitingLint = StateField.define<boolean>({
  create: () => false,
  update(waiting, tr) {
    for (const effect of tr.effects) if (effect.is(waitForLint)) return effect.value;
    if (!waiting || tr.docChanged || tr.selection) return false;
    return !tr.effects.some((e) => e.is(setDiagnosticsEffect));
  },
});

const openWhenLinted = EditorView.updateListener.of((update) => {
  const linted = update.startState.field(awaitingLint, false) && !update.state.field(awaitingLint);
  if (!linted || update.docChanged || update.selectionSet) return;
  // A view cannot dispatch inside the update that brought the result.
  queueMicrotask(() => {
    if (stillInUse(update.view)) openCard(update.view, false);
  });
});

// A tab switch can hide or detach the editor without a blur, as the window takes Ctrl+Tab
// before the editor sees it; a card must not open there.
function stillInUse(view: EditorView): boolean {
  return view.hasFocus && view.dom.isConnected && view.dom.checkVisibility?.() !== false;
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);

// Any key but a modifier, or focus leaving the text, stops a pending card. Observers run
// before every handler and cannot take the key, so this also sees keys a keymap takes, such
// as undo with nothing to undo. Keys the window takes first, such as Ctrl+Tab, never reach
// the editor; stillInUse covers those.
const cancelWaitOnLeave = Prec.highest(
  EditorView.domEventObservers({
    keydown: (event, view) => {
      if (!MODIFIER_KEYS.has(event.key)) cancelWait(view);
    },
    blur: (_event, view) => cancelWait(view),
  }),
);

function cancelWait(view: EditorView): void {
  if (view.state.field(awaitingLint, false)) view.dispatch({ effects: waitForLint.of(false) });
}

/**
 * Option+Enter: opens the lint card for the issues at the cursor, focused on the first Fix,
 * or on the card when none is fixable. Always takes the key, so it never types a newline.
 */
export function openLintCardAtCursor(view: EditorView): boolean {
  openCard(view, true);
  return true;
}

function openCard(view: EditorView, mayLint: boolean): void {
  const linted = view.state.field(lintedDoc, false);
  // Editors without linting have no card.
  if (linted === undefined) return;
  if (!linted?.eq(view.state.doc)) {
    // Problems from older text would offer a Fix that does nothing, so lint now and open then.
    if (mayLint) {
      view.dispatch({ effects: waitForLint.of(true) });
      forceLinting(view);
    }
    return;
  }
  const head = view.state.selection.main.head;
  const issues = issuesAtCursor(view.state, head);
  if (issues.length === 0) return;
  // At the cursor, which is scrolled into view: CodeMirror hides a card whose place is off screen.
  const tooltip: Tooltip = { pos: head, above: false, create: () => card };
  const isOpen = () => view.state.field(keyboardCard, false) === tooltip;
  const close = () => {
    if (isOpen()) view.dispatch({ effects: setKeyboardCard.of(null) });
  };
  const dom = lintCardFor(view, issues, () => {
    close();
    view.focus();
  });
  const card = keyboardCardView(view, dom, t('lint.card.label'), isOpen, close);
  view.dispatch({ effects: [setKeyboardCard.of(tooltip), closeHoverTooltips], scrollIntoView: true });
  // The card is placed on the next measure, so focusing must not scroll.
  (card.dom.querySelector<HTMLElement>('.cm-lintCard-fix') ?? card.dom).focus({ preventScroll: true });
}

// The cursor has no side, so a range's start and end both count.
function issuesAtCursor(state: EditorState, pos: number): LintIssue[] {
  return (issuesAt(state, pos, 1) ?? issuesAt(state, pos, -1))?.issues ?? [];
}

/** The issues at `pos` if the last lint read the text as it is now, else none. Never starts a lint (Ruling 68). */
export function lintIssuesAt(view: EditorView, pos: number): LintIssue[] {
  return lintIsBehind(view) ? [] : issuesAtCursor(view.state, pos);
}

/**
 * What the problems shown in `view` say about its text: 'behind' when they are from older
 * text or there are none yet, 'off' or 'not-linted' when the linter skipped it.
 */
export function lintStatus(view: EditorView): 'linted' | 'behind' | 'off' | 'not-linted' {
  const linted = view.state.field(lintedDoc, false);
  if (linted === undefined) return 'off';
  if (!linted?.eq(view.state.doc)) return 'behind';
  return skipped.get(linted) ?? 'linted';
}

/** True in a linted editor whose last lint did not read the text as it is now. */
export function lintIsBehind(view: EditorView): boolean {
  const linted = view.state.field(lintedDoc, false);
  return linted !== undefined && !linted?.eq(view.state.doc);
}

/** Most time lintCaughtUp waits for a lint that may never come, as when markdownlint fails to load. */
const LINT_WAIT_MS = 2000;

/**
 * Resolves once the problems shown in `view` are from its current text, linting now if they
 * are not, or after LINT_WAIT_MS whatever has happened (Ruling 90).
 */
export function lintCaughtUp(view: EditorView): Promise<void> {
  if (!lintIsBehind(view)) return Promise.resolve();
  return new Promise((resolve) => {
    const waiting = lintWaiters.get(view) ?? new Set();
    lintWaiters.set(view, waiting);
    const done = () => {
      clearTimeout(timer);
      waiting.delete(done);
      resolve();
    };
    const timer = setTimeout(done, LINT_WAIT_MS);
    waiting.add(done);
    forceLinting(view);
  });
}

const lintWaiters = new WeakMap<EditorView, Set<() => void>>();

const wakeLintWaiters = EditorView.updateListener.of((update) => {
  const waiting = lintWaiters.get(update.view);
  if (waiting?.size && !lintIsBehind(update.view)) for (const done of [...waiting]) done();
});

/** The lint card for `issues`, whose buttons act in `view` and then call `done`. */
export function lintCardFor(view: EditorView, issues: LintIssue[], done: () => void): HTMLElement {
  const actions = cardActions(view);
  return renderLintCard(
    issues,
    {
      fix: (issue) => {
        actions.fix(issue);
        done();
      },
      turnOff: (issue) => {
        actions.turnOff(issue);
        done();
      },
    },
    sourceOf.get(issues[0]) ?? null,
  );
}

let messageIds = 0;

/** Describes `card` by its messages; call again after adding rows. */
export function describeByMessages(card: HTMLElement): void {
  const messages = [...card.querySelectorAll<HTMLElement>('.cm-lintCard-message')];
  card.setAttribute('aria-describedby', messages.map((m) => (m.id ||= `cm-lintCard-message-${++messageIds}`)).join(' '));
}

/**
 * Makes `card` a keyboard card: a dialog named `label`, described by its messages. Tab goes
 * round its buttons, Escape closes it, and it closes when focus leaves card and editor.
 */
export function keyboardCardView(
  view: EditorView,
  card: HTMLElement,
  label: string,
  isOpen: () => boolean,
  close: () => void,
): TooltipView {
  const closeToEditor = () => {
    close();
    view.focus();
  };
  card.classList.add('cm-lintCard-keyboard');
  card.tabIndex = -1;
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', label);
  describeByMessages(card);
  // Keys pressed in the card never reach CodeMirror's keymaps, which listen on the text only.
  card.addEventListener('keydown', (event) => onCardKey(event, card, closeToEditor));
  let hasFocus = false;
  card.addEventListener('focusin', () => (hasFocus = true));
  // Closes when focus leaves both card and editor, but not when the whole window loses focus.
  const onFocusOut = (event: FocusEvent) => {
    const to = event.relatedTarget;
    if (to instanceof Node && card.contains(to)) return;
    if (to instanceof Node) {
      hasFocus = false;
      if (!view.contentDOM.contains(to)) close();
      return;
    }
    // Focus went nowhere: a click on a plain area, the window losing focus, or the card being
    // removed, which can happen inside view.destroy(), where dispatching crashes a plugin.
    queueMicrotask(() => {
      if (!card.isConnected || !document.hasFocus() || card.contains(document.activeElement) || view.hasFocus) return;
      hasFocus = false;
      close();
    });
  };
  card.addEventListener('focusout', onFocusOut);
  return {
    dom: card,
    mount: () => view.contentDOM.addEventListener('focusout', onFocusOut),
    destroy: () => {
      view.contentDOM.removeEventListener('focusout', onFocusOut);
      // Closed by an edit, cursor move or lint result while focused: focus goes back to the text.
      // When the editor itself is destroyed the card is still set, so nothing happens.
      // A new card that took focus first keeps it (Ruling 184).
      if (hasFocus && !isOpen()) {
        queueMicrotask(() => {
          if (view.dom.isConnected && !view.dom.contains(document.activeElement)) view.focus();
        });
      }
    },
  };
}

function onCardKey(event: KeyboardEvent, card: HTMLElement, closeToEditor: () => void): void {
  const modified = event.ctrlKey || event.metaKey || event.altKey;
  if (event.key === 'Enter' || event.key === ' ') {
    // Only a plain press acts, so a held or repeated Option+Enter cannot apply a fix. Taking
    // Space on keydown also stops the button's own click on keyup (Ruling 92).
    const plain = !modified && !event.shiftKey && !event.repeat;
    if (plain && event.target instanceof HTMLButtonElement) event.target.click();
  } else if (modified) return;
  else if (event.key === 'Escape') closeToEditor();
  else if (event.key === 'Tab') focusNextButton(card, event.shiftKey ? -1 : 1);
  else return;
  event.preventDefault();
}

// Tab and Shift+Tab go round the card's buttons instead of leaving the card.
function focusNextButton(card: HTMLElement, step: 1 | -1): void {
  const buttons = [...card.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  if (buttons.length === 0) return;
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length;
  buttons[next].focus();
}

export interface CardActions {
  fix(issue: LintIssue): void;
  turnOff(issue: LintIssue): void;
}

/** What the card's buttons do in `view`. */
export function cardActions(view: EditorView): CardActions {
  return {
    // An issue exists only once markdownlint has loaded.
    fix: (issue) => loaded?.fixOne(view, issue),
    turnOff: (issue) => {
      disableRule(issue.alias).catch((err) =>
        message(
          t('lint.card.turnOffFailed', { rule: issue.rule, error: uiErrorText(err) }),
          { title: 'Lintel', kind: 'error' },
        ),
      );
    },
  };
}

/**
 * The lint card: for each issue, its rule, message, where the rule came from, Fix (when
 * fixable) and Turn off this rule. Turn off writes to Settings, so it is left out while a
 * config file sets the rules (`source`, Ruling 287).
 */
export function renderLintCard(issues: LintIssue[], actions: CardActions, source: string | null = null): HTMLElement {
  const card = element('div', 'cm-lintCard');
  for (const issue of issues) {
    const row = element('div', 'cm-lintCard-issue');
    row.append(
      element('strong', 'cm-lintCard-rule', `${issue.rule} ${issue.alias}`),
      element('p', 'cm-lintCard-message', issueMessage(issue)),
      element('p', 'cm-lintCard-source', source === null ? t('lint.card.fromSettings') : t('lint.card.setBy', { source })),
    );
    const buttons = element('div', 'cm-lintCard-actions');
    if (issue.fixable) buttons.append(button(t('lint.card.fix'), 'cm-lintCard-fix', () => actions.fix(issue)));
    if (source === null) {
      buttons.append(button(t('lint.card.turnOff'), 'cm-lintCard-off', () => actions.turnOff(issue)));
    }
    if (buttons.childElementCount > 0) row.append(buttons);
    card.append(row);
  }
  return card;
}

export function element(tag: string, className: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const el = element('button', className, label) as HTMLButtonElement;
  el.type = 'button';
  el.addEventListener('click', onClick);
  return el;
}
