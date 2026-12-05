import { StateEffect, StateField } from '@codemirror/state';
import { closeHoverTooltips, EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import type { LintIssue } from '../lint/lint';
import {
  describeByMessages,
  keyboardCardView,
  lintCardFor,
  lintIsBehind,
  lintIssuesAt,
  openLintCardAtCursor,
} from '../lint/lintExtension';
import {
  addToDictionary,
  ignoreWord,
  misspellingAt,
  replaceMisspelling,
  spellingSuggestions,
  type Misspelling,
} from '../spell/spellExtension';
import { spellStrings } from '../spell/strings';

/**
 * Alt+Enter: one card for the misspelt word and any lint issues at the cursor, or the lint
 * card alone when no word there is marked. Always takes the key, so it never types a newline.
 */
export function openCardAtCursor(view: EditorView): boolean {
  const head = view.state.selection.main.head;
  const word = misspellingAt(view.state, head);
  if (!word) return openLintCardAtCursor(view);
  openSpellingCard(view, word, lintIssuesAt(view, head));
  return true;
}

const setSpellingCard = StateEffect.define<Tooltip | null>();

// Its own field, not lint's: it must open in an editor without lint, and stay open when a
// lint result arrives. Like the lint card, it goes when the text or the cursor changes.
const spellingCard = StateField.define<Tooltip | null>({
  create: () => null,
  update(card, tr) {
    for (const effect of tr.effects) if (effect.is(setSpellingCard)) return effect.value;
    return card && (tr.docChanged || tr.selection) ? null : card;
  },
  provide: (field) => showTooltip.from(field),
});

// For a card opened before the lint caught up: adds the lint rows once it has (Ruling 77).
const lateLint = new WeakMap<Tooltip, () => void>();

const addLateLint = EditorView.updateListener.of((update) => {
  const tooltip = update.state.field(spellingCard, false);
  if (tooltip && !update.docChanged) lateLint.get(tooltip)?.();
});

// Opens at once; the suggestions fill in when the engine answers (Ruling 67).
function openSpellingCard(view: EditorView, word: Misspelling, issues: LintIssue[]): void {
  if (view.state.field(spellingCard, false) === undefined) {
    view.dispatch({ effects: StateEffect.appendConfig.of([spellingCard, addLateLint]) });
  }
  const head = view.state.selection.main.head;
  const tooltip: Tooltip = { pos: head, above: false, create: () => card };
  const isOpen = () => view.state.field(spellingCard, false) === tooltip;
  const close = () => {
    if (isOpen()) view.dispatch({ effects: setSpellingCard.of(null) });
  };
  const done = () => {
    close();
    view.focus();
  };
  const dom = issues.length > 0 ? lintCardFor(view, issues, done) : element('div', 'cm-lintCard');
  const { row, showSuggestions } = spellingRow(view, word, done);
  dom.prepend(row);
  const label = issues.length > 0 ? spellStrings.cardLabelWithLint : spellStrings.cardLabel;
  const card = keyboardCardView(view, dom, label, isOpen, close);
  if (lintIsBehind(view)) {
    lateLint.set(tooltip, () => {
      if (lintIsBehind(view)) return;
      lateLint.delete(tooltip);
      const late = lintIssuesAt(view, head);
      if (late.length === 0) return;
      dom.append(...lintCardFor(view, late, done).children);
      dom.setAttribute('aria-label', spellStrings.cardLabelWithLint);
      describeByMessages(dom);
    });
  }
  view.dispatch({ effects: [setSpellingCard.of(tooltip), closeHoverTooltips], scrollIntoView: true });
  // Not on Add: Enter straight after Alt+Enter must not save a word for good.
  dom.focus({ preventScroll: true });
  void spellingSuggestions(view.state, word.word).then((suggestions) => {
    if (!isOpen()) return;
    const first = showSuggestions(suggestions);
    if (first && document.activeElement === dom) first.focus({ preventScroll: true });
  });
}

function spellingRow(
  view: EditorView,
  at: Misspelling,
  done: () => void,
): { row: HTMLElement; showSuggestions: (suggestions: string[]) => HTMLButtonElement | null } {
  const row = element('div', 'cm-lintCard-issue');
  const actions = element('div', 'cm-lintCard-actions');
  actions.append(
    button(spellStrings.addToDictionary, 'cm-spellCard-add', () => {
      void addToDictionary(view.state, at.word);
      done();
    }),
    button(spellStrings.ignore, 'cm-spellCard-ignore', () => {
      ignoreWord(view.state, at.word);
      done();
    }),
  );
  row.append(
    element('strong', 'cm-lintCard-rule cm-spellCard-rule', spellStrings.cardHeading),
    element('p', 'cm-lintCard-message', spellStrings.cardMessage(at.word)),
    actions,
  );
  const showSuggestions = (suggestions: string[]): HTMLButtonElement | null => {
    if (suggestions.length === 0) {
      actions.before(element('p', 'cm-lintCard-source', spellStrings.noSuggestions));
      return null;
    }
    // A locked document takes no edits, so its suggestions are greyed out (Ruling 72).
    const locked = view.state.readOnly;
    const buttons = suggestions.map((suggestion) => {
      const el = button(suggestion, 'cm-spellCard-suggestion', () => {
        replaceMisspelling(view, at, suggestion);
        done();
      });
      el.setAttribute('aria-label', spellStrings.replaceWith(suggestion));
      el.disabled = locked;
      return el;
    });
    const list = element('div', 'cm-lintCard-actions');
    list.append(...buttons);
    actions.before(list);
    return locked ? null : buttons[0];
  };
  return { row, showSuggestions };
}

function element(tag: string, className: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const el = element('button', className, label) as HTMLButtonElement;
  el.type = 'button';
  el.addEventListener('click', onClick);
  return el;
}
