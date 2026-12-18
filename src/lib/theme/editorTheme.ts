import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

// Every colour is a CSS variable, so a theme change restyles open editors with no
// reconfigure. The view keeps CodeMirror's light base styles, so each rule the base sets
// per light/dark (selection, panels, buttons, fields, tooltips, matches) is set here.
const view = EditorView.theme({
  '&': { height: '100%', color: 'var(--editor-text)', backgroundColor: 'var(--editor-bg)' },
  '&.cm-focused': { outline: 'none' },
  // Font and size come from the font compartment in setup.ts.
  '.cm-scroller': {
    lineHeight: '1.7',
    colorScheme: 'var(--scheme)',
  },
  // The open lint list sets the variable, so the last line can scroll above it.
  '.cm-content': { padding: '18px 0 calc(18px + var(--lint-list-space, 0px))', caretColor: 'var(--accent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground': { backgroundColor: 'var(--selection-unfocused)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection':
    { backgroundColor: 'var(--selection)' },
  '.cm-gutters': { backgroundColor: 'var(--editor-bg)', color: 'var(--muted)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '30px', padding: '0 14px 0 8px' },
  // See-through, because the selection is drawn behind the lines.
  '.cm-activeLine': { backgroundColor: 'var(--active-line-tint)' },
  // Only the focused editor shows its active line (spec item 3).
  '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--editor-text)' },
  '.cm-searchMatch': { backgroundColor: 'var(--search-match)' },
  // The outline is a second cue besides the fill (WCAG 1.4.1).
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--search-match-current)',
    outline: '2px solid var(--text)',
  },
  // Not CodeMirror's 300: the editor host is no stacking context (Ruling 201), so this would draw
  // over the lint list and popups. It only needs to clear the scroller (0).
  '.cm-panels': { backgroundColor: 'var(--chrome)', color: 'var(--text)', zIndex: '2' },
  '.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-textfield': {
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    border: '1px solid var(--control-border)',
    borderRadius: '4px',
  },
  '.cm-textfield:focus': { outline: '2px solid var(--accent)', outlineOffset: '-1px' },
  '.cm-button': {
    backgroundColor: 'var(--bg)',
    backgroundImage: 'none',
    color: 'var(--text)',
    border: '1px solid var(--control-border)',
    borderRadius: '4px',
  },
  '.cm-button:active': { backgroundImage: 'none', backgroundColor: 'var(--toolbar-hover)' },
  // Room for CodeMirror's ×, which the base theme pins at the top right over row 1. One class
  // more than the base theme's selector, as for the labels below.
  '.cm-panels .cm-panel.cm-search': { paddingRight: '24px' },
  '.cm-panel.cm-search [name=close]': { color: 'var(--muted)' },
  // A 24 px target (Ruling 88), moved to the edge so it fills the padding and no more.
  '.cm-panels .cm-panel.cm-search [name=close]': { minWidth: '24px', minHeight: '24px', right: '0' },
  // Size C, as the toolbar and menus. CodeMirror's 70% and 80% follow the editor font.
  '.cm-panel.cm-search .cm-textfield, .cm-panel.cm-search .cm-button': {
    boxSizing: 'border-box',
    height: '28px',
    fontSize: '13px',
  },
  // One class more than the base theme's `.cm-panel.cm-search label`, so sheet order cannot decide.
  '.cm-panels .cm-panel.cm-search label': { fontSize: '13px' },
  // Not CodeMirror's 500, which would draw over the lint list and popups (Ruling 201). 20 clears
  // the next group's focus line (3) and dockview's tab marks (10), under the outline edge (99).
  '.cm-tooltip': {
    zIndex: '20',
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
  },
  '.cm-tooltip-section:not(:first-child)': { borderTop: '1px solid var(--border)' },
  // Lint (Ruling 272). Its base theme draws the underline as an image in a fixed colour.
  '.cm-lintRange-warning': {
    backgroundImage: 'none',
    textDecorationLine: 'underline',
    textDecorationStyle: 'wavy',
    textDecorationColor: 'var(--lint-warning)',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '4px',
  },
  // Spelling. The wavy line marks a word by shape, not colour alone (spec item 14); the card
  // says whether a mark is spelling or lint. The smaller offset keeps both lines in view.
  '.cm-spellError': {
    textDecorationLine: 'underline',
    textDecorationStyle: 'wavy',
    textDecorationColor: 'var(--spell-error)',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '2px',
  },
  '.cm-lintRange-active': { backgroundColor: 'var(--lint-active)' },
  '.cm-lintPoint-warning:after': { borderBottomColor: 'var(--lint-warning)' },
  '.cm-gutterElement.cm-lintLine': { color: 'var(--lint-warning)', fontWeight: '700' },
  '.cm-tooltip.cm-tooltip-hover, .cm-tooltip.cm-lintCard-keyboard': {
    borderRadius: '8px',
    boxShadow: 'var(--lint-card-shadow)',
  },
  '.cm-lintCard': {
    width: '340px',
    maxWidth: '80vw',
    boxSizing: 'border-box',
    padding: '10px 12px',
    color: 'var(--text)',
    fontFamily: 'var(--font-read)',
    fontSize: '12px',
    lineHeight: '1.5',
  },
  '.cm-lintCard-issue + .cm-lintCard-issue': {
    marginTop: '10px',
    paddingTop: '10px',
    borderTop: '1px solid var(--border)',
  },
  '.cm-lintCard-rule': { color: 'var(--lint-warning)', fontWeight: '700' },
  '.cm-lintCard-message': { margin: '0' },
  '.cm-lintCard-source': { margin: '4px 0 0', color: 'var(--muted-strong)' },
  // Wraps, so five long suggestions stay inside the card.
  '.cm-lintCard-actions': { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' },
  '.cm-lintCard-actions button': {
    height: '26px',
    // Spec item 14 (WCAG 2.5.8): a one-letter suggestion stays 24 px wide.
    minWidth: '24px',
    padding: '0 10px',
    border: '1px solid var(--control-border)',
    borderRadius: '5px',
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    font: 'inherit',
    cursor: 'pointer',
  },
  '.cm-lintCard-actions button:disabled': { opacity: '0.5', cursor: 'default' },
  '.cm-lintCard-actions .cm-lintCard-fix': {
    borderColor: 'var(--accent)',
    backgroundColor: 'var(--accent)',
    color: 'var(--bg)',
    fontWeight: '600',
  },
  '.cm-lintCard-actions button:focus-visible, .cm-lintCard-keyboard:focus-visible': {
    outline: '2px solid var(--accent)',
    outlineOffset: '2px',
  },
});

// Markdown marks are muted and headings bold, as in the Main artboard; code inside fences
// uses the preview's code colours.
const highlight = HighlightStyle.define([
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--muted)' },
  { tag: t.heading, fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--link)' },
  { tag: t.monospace, color: 'var(--editor-code)' },
  { tag: t.quote, color: 'var(--preview-quote-text)' },
  {
    tag: [t.keyword, t.operatorKeyword, t.controlKeyword, t.modifier, t.bool, t.null, t.atom, t.typeName],
    color: 'var(--preview-code-keyword)',
  },
  { tag: [t.string, t.special(t.string), t.regexp, t.inserted], color: 'var(--preview-code-string)' },
  {
    tag: [t.number, t.className, t.function(t.variableName), t.definition(t.variableName), t.propertyName, t.attributeName, t.labelName],
    color: 'var(--preview-code-title)',
  },
  { tag: t.comment, color: 'var(--preview-code-comment)' },
  { tag: [t.invalid, t.deleted], color: 'var(--lint-warning)' },
]);

/** The editor's look, from the theme variables (Ruling 130). */
export const editorTheme: Extension = [view, syntaxHighlighting(highlight)];
