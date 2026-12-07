import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { history, undo } from '@codemirror/commands';
import { forceLinting, setDiagnostics } from '@codemirror/lint';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { SpellLang } from '../ipc';
import { lintExtension, lintSource, openLintCardAtCursor } from '../lint/lintExtension';
import { misspellingAt, spellExtension, type SpellConfig } from '../spell/spellExtension';
import { readSource } from '../../test/source';
import { openCardAtCursor } from './issueCard';
import { editorExtensions, lockCompartment, lockExtension } from './setup';
import { t } from '../i18n/index.svelte';

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));
vi.mock('../lint/ruleSettings', () => ({ disableRule: vi.fn(async () => {}) }));
vi.mock('@codemirror/lint', async (importOriginal) => {
  const real = await importOriginal<typeof import('@codemirror/lint')>();
  return { ...real, forceLinting: vi.fn(real.forceLinting) };
});

const WRONG = new Set(['teh', 'Teh', 'wrold', 'Lintel', "Lintel's", 'Lintel’s']);
const LINT_CONFIG = { default: true };
const ALT_ENTER = { key: 'Enter', keyCode: 13, altKey: true };

let suggestions: Promise<string[]>;
const config = {
  enabled: () => true,
  language: () => 'en-GB' as const,
  lookup: () => async (words: string[]) => words.map((word) => !WRONG.has(word)),
  ignored: () => new Set<string>(),
  onError: vi.fn(),
  suggest: vi.fn((_lang: SpellLang, _word: string) => suggestions),
  addWord: vi.fn(async (_word: string) => {}),
  ignore: vi.fn((_word: string) => {}),
} satisfies SpellConfig;

let view: EditorView | null = null;

async function mount(doc: string, cursor: number, extensions: Extension = []): Promise<EditorView> {
  view = new EditorView({
    state: EditorState.create({ doc, extensions: [history(), editorExtensions(() => {}), extensions, spellExtension(config)] }),
    parent: document.body,
  });
  const v = view;
  await vi.waitFor(() => expect(misspellingAt(v.state, cursor)).not.toBeNull());
  v.dispatch({ selection: { anchor: cursor } });
  v.focus();
  return v;
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const card = () => document.querySelector<HTMLElement>('.cm-lintCard-keyboard');
const buttonNames = () => [...card()!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent);
const suggestionButtons = () => [...card()!.querySelectorAll<HTMLButtonElement>('.cm-spellCard-suggestion')];
const button = (className: string) => card()!.querySelector<HTMLButtonElement>(`.${className}`)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  suggestions = Promise.resolve(['the', 'ten', 'tech']);
  vi.mocked(forceLinting).mockClear();
  for (const fn of [config.onError, config.suggest, config.addWord, config.ignore]) fn.mockClear();
});

afterEach(() => {
  view?.destroy();
  view = null;
});

describe('Alt+Enter on a misspelt word (spec item 8, Ruling 67)', () => {
  it('opens a named card at once with Add and Ignore, then fills in the suggestions', async () => {
    let answer!: (words: string[]) => void;
    suggestions = new Promise((resolve) => (answer = resolve));
    const v = await mount('a teh b', 3);

    expect(press(v.contentDOM, ALT_ENTER).defaultPrevented).toBe(true);

    expect(card()!.getAttribute('role')).toBe('dialog');
    expect(card()!.getAttribute('aria-label')).toBe(t('spell.cardLabel'));
    expect(card()!.textContent).toContain(t('spell.cardMessage', { word: 'teh' }));
    expect(buttonNames()).toEqual([t('spell.addToDictionary'), t('spell.ignore')]);
    expect(config.suggest).toHaveBeenCalledWith('en-GB', 'teh');
    expect(v.state.doc.toString()).toBe('a teh b');

    answer(['the', 'ten']);
    await settle();

    expect(buttonNames()).toEqual([
      t('spell.replaceWith', { suggestion: 'the' }),
      t('spell.replaceWith', { suggestion: 'ten' }),
      t('spell.addToDictionary'),
      t('spell.ignore'),
    ]);
    expect(suggestionButtons().map((b) => b.textContent)).toEqual(['the', 'ten']);
  });

  it('names the spelling row in words and describes the card with it', async () => {
    const v = await mount('a teh b', 3);

    openCardAtCursor(v);

    expect(card()!.querySelector('.cm-spellCard-rule')!.textContent).toBe(t('spell.cardHeading'));
    const described = card()!.getAttribute('aria-describedby')!.split(' ');
    expect(described.map((id) => document.getElementById(id)!.textContent)).toContain(t('spell.cardMessage', { word: 'teh' }));
  });

  it('focuses the first suggestion once they arrive, and Enter replaces the word', async () => {
    const v = await mount('a teh b', 3);
    press(v.contentDOM, ALT_ENTER);
    await settle();

    expect(document.activeElement).toBe(suggestionButtons()[0]);
    press(document.activeElement!, { key: 'Enter', keyCode: 13 });

    expect(v.state.doc.toString()).toBe('a the b');
    expect(card()).toBeNull();
    expect(v.state.selection.main.head).toBe(5);
    expect(document.activeElement).toBe(v.contentDOM);
  });

  it('replaces the word as one Undo step, apart from the typing before it (Ruling 71)', async () => {
    const v = await mount('wrold a  b', 0);
    v.dispatch({ changes: { from: 8, insert: 'teh' }, selection: { anchor: 11 }, userEvent: 'input.type' });
    await vi.waitFor(() => expect(misspellingAt(v.state, 11)).not.toBeNull());
    press(v.contentDOM, ALT_ENTER);
    await settle();

    suggestionButtons()[0].click();
    expect(v.state.doc.toString()).toBe('wrold a the b');
    undo(v);

    expect(v.state.doc.toString()).toBe('wrold a teh b');
  });

  it('goes round its buttons with Tab and Shift+Tab, and Escape closes it back to the editor', async () => {
    const v = await mount('a teh b', 3);
    press(v.contentDOM, ALT_ENTER);
    await settle();

    press(document.activeElement!, { key: 'Tab', keyCode: 9, shiftKey: true });
    expect(document.activeElement).toBe(button('cm-spellCard-ignore'));
    press(document.activeElement!, { key: 'Tab', keyCode: 9 });
    expect(document.activeElement).toBe(suggestionButtons()[0]);

    press(document.activeElement!, { key: 'Escape', keyCode: 27 });

    expect(card()).toBeNull();
    expect(document.activeElement).toBe(v.contentDOM);
    expect(v.state.doc.toString()).toBe('a teh b');
  });

  it('Add to Dictionary saves the word and closes the card', async () => {
    const v = await mount('a teh b', 3);
    press(v.contentDOM, ALT_ENTER);

    button('cm-spellCard-add').click();

    expect(config.addWord).toHaveBeenCalledWith('teh');
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(v.contentDOM);
  });

  it('Ignore ignores the word and closes the card', async () => {
    const v = await mount('a teh b', 3);
    press(v.contentDOM, ALT_ENTER);

    button('cm-spellCard-ignore').click();

    expect(config.ignore).toHaveBeenCalledWith('teh');
    expect(card()).toBeNull();
  });

  it('opens at once with lint turned off, and never waits for a lint (Ruling 68)', async () => {
    const v = await mount('a teh b', 3, lintExtension(() => null, () => {}));
    // The lint delay after an edit: the lint result is older than the text.
    v.dispatch({ changes: { from: 7, insert: '.' }, selection: { anchor: 3 } });

    press(v.contentDOM, ALT_ENTER);

    expect(card()!.getAttribute('aria-label')).toBe(t('spell.cardLabel'));
    expect(forceLinting).not.toHaveBeenCalled();
  });

  it('shows the spelling row and the lint issues together when the word has both (spec item 8)', async () => {
    const doc = '# T\n\n**Teh cat**\n';
    const v = await mount(doc, 8, lintExtension(() => LINT_CONFIG, () => {}));
    v.dispatch(setDiagnostics(v.state, await lintSource(() => LINT_CONFIG, () => {})(v)));
    v.dispatch({ selection: { anchor: 8 } });

    press(v.contentDOM, ALT_ENTER);

    expect(card()!.getAttribute('aria-label')).toBe(t('spell.cardLabelWithLint'));
    expect(card()!.querySelector('.cm-spellCard-rule')!.textContent).toBe(t('spell.cardHeading'));
    expect(card()!.querySelector('.cm-lintCard-rule:not(.cm-spellCard-rule)')!.textContent).toBe(
      'MD036 no-emphasis-as-heading',
    );
  });

  it('guard: falls back to the lint card when the word at the cursor is spelt right', async () => {
    const v = await mount('a teh b', 3, lintExtension(() => LINT_CONFIG, () => {}));
    v.dispatch({ selection: { anchor: 0 } });

    expect(openCardAtCursor(v)).toBe(true);

    expect(card()).toBeNull();
    expect(forceLinting).toHaveBeenCalled();
  });

  it('closes an open lint card at the same spot when it opens', async () => {
    const doc = '# T\n\n**Teh cat**\n';
    const v = await mount(doc, 8, lintExtension(() => LINT_CONFIG, () => {}));
    v.dispatch(setDiagnostics(v.state, await lintSource(() => LINT_CONFIG, () => {})(v)));
    v.dispatch({ selection: { anchor: 8 } });
    openLintCardAtCursor(v);
    // The window loses focus: the lint card stays open, so no focus change closes it later.
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    onTestFinished(() => hasFocus.mockRestore());
    (document.activeElement as HTMLElement).blur();
    await settle();
    expect(document.querySelectorAll('.cm-lintCard-keyboard')).toHaveLength(1);

    openCardAtCursor(v);

    const cards = [...document.querySelectorAll('.cm-lintCard-keyboard')];
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual([t('spell.cardLabelWithLint')]);
  });

  it('opens no lint card in a locked document, whose Fix buttons could do nothing', async () => {
    const doc = '# T\n\n**Bold teh**\n';
    const v = await mount(doc, 12, [lintExtension(() => LINT_CONFIG, () => {}), lockExtension(true)]);
    v.dispatch(setDiagnostics(v.state, await lintSource(() => LINT_CONFIG, () => {})(v)));
    v.dispatch({ selection: { anchor: 8 } });

    expect(press(v.contentDOM, ALT_ENTER).defaultPrevented).toBe(true);

    expect(card()).toBeNull();
    expect(forceLinting).not.toHaveBeenCalled();
  });

  it('greys out the suggestions while the document is locked; Add and Ignore still work (Ruling 72)', async () => {
    let answer!: (words: string[]) => void;
    suggestions = new Promise((resolve) => (answer = resolve));
    // The lock takes Alt+Enter, as for the lint card, so the card opens before it.
    const v = await mount('a teh b', 3);
    press(v.contentDOM, ALT_ENTER);
    v.dispatch({ effects: lockCompartment.reconfigure(lockExtension(true)) });
    answer(['the', 'ten', 'tech']);
    await settle();

    expect(suggestionButtons().map((b) => b.disabled)).toEqual([true, true, true]);
    expect(document.activeElement).toBe(card());
    press(card()!, { key: 'Tab', keyCode: 9 });
    expect(document.activeElement).toBe(button('cm-spellCard-add'));
    button('cm-spellCard-ignore').click();
    expect(config.ignore).toHaveBeenCalledWith('teh');
  });

  it('opens on Alt+Enter in a locked document, with its suggestions greyed out (Rulings 72 and 78)', async () => {
    const v = await mount('a teh b', 3, lockExtension(true));

    expect(press(v.contentDOM, ALT_ENTER).defaultPrevented).toBe(true);
    await settle();

    expect(card()!.getAttribute('aria-label')).toBe(t('spell.cardLabel'));
    expect(suggestionButtons().map((b) => b.disabled)).toEqual([true, true, true]);
    button('cm-spellCard-add').click();
    expect(config.addWord).toHaveBeenCalledWith('teh');
    expect(v.state.doc.toString()).toBe('a teh b');
  });

  it('adds and ignores the stem of a possessive, with either apostrophe (Ruling 76)', async () => {
    for (const word of ["Lintel's", 'Lintel’s']) {
      for (const action of ['cm-spellCard-add', 'cm-spellCard-ignore']) {
        const v = await mount(`a ${word} b`, 4);
        press(v.contentDOM, ALT_ENTER);
        expect(card()!.textContent).toContain(t('spell.cardMessage', { word }));

        button(action).click();
        v.destroy();
        view = null;
      }
    }

    expect(config.addWord.mock.calls).toEqual([['Lintel'], ['Lintel']]);
    expect(config.ignore.mock.calls).toEqual([['Lintel'], ['Lintel']]);
  });

  it('adds the lint rows when a lint of the current text lands while it is open (Ruling 77)', async () => {
    const doc = '# T\n\n**Teh cat**\n';
    const v = await mount(doc, 8, lintExtension(() => LINT_CONFIG, () => {}));
    // The text changes after the last lint, so the card opens before the next one.
    v.dispatch(setDiagnostics(v.state, []));
    v.dispatch({ changes: { from: doc.length, insert: '\nend\n' }, selection: { anchor: 8 } });
    press(v.contentDOM, ALT_ENTER);
    expect(card()!.querySelectorAll('.cm-lintCard-issue')).toHaveLength(1);

    v.dispatch(setDiagnostics(v.state, await lintSource(() => LINT_CONFIG, () => {})(v)));

    expect(card()!.getAttribute('aria-label')).toBe(t('spell.cardLabelWithLint'));
    expect(card()!.querySelector('.cm-lintCard-rule:not(.cm-spellCard-rule)')!.textContent).toBe(
      'MD036 no-emphasis-as-heading',
    );
    const described = card()!.getAttribute('aria-describedby')!.split(' ');
    expect(described.map((id) => document.getElementById(id)!.textContent)).toContain(
      card()!.querySelectorAll('.cm-lintCard-message')[1].textContent,
    );
  });

  it('guard: replaces nothing when the document locks after the suggestions show (Ruling 72)', async () => {
    const v = await mount('a teh b', 3);
    press(v.contentDOM, ALT_ENTER);
    await settle();
    v.dispatch({ effects: lockCompartment.reconfigure(lockExtension(true)) });

    suggestionButtons()[0].click();

    expect(v.state.doc.toString()).toBe('a teh b');
  });

  it('keeps Add and Ignore and throws nothing when the suggestions fail (Rulings 40 and 73)', async () => {
    config.suggest.mockRejectedValueOnce(new Error('engine down'));
    const v = await mount('a teh b', 3);

    press(v.contentDOM, ALT_ENTER);
    await settle();

    expect(buttonNames()).toEqual([t('spell.addToDictionary'), t('spell.ignore')]);
    expect(card()!.textContent).toContain(t('spell.noSuggestions'));
    expect(config.onError).toHaveBeenCalledOnce();
  });

  it('throws nothing and leaves the word marked when Add to Dictionary fails (Ruling 73)', async () => {
    config.addWord.mockRejectedValueOnce(new Error('dictionary.txt unreadable'));
    const v = await mount('a teh b', 3);
    press(v.contentDOM, ALT_ENTER);

    button('cm-spellCard-add').click();
    await settle();

    expect(config.onError).toHaveBeenCalledOnce();
    expect(misspellingAt(v.state, 3)).not.toBeNull();
  });

  it('makes every card button at least 24 by 24 px (spec item 14)', () => {
    const theme = readSource('src/lib/theme/editorTheme.ts').replace(/\r\n/g, '\n');
    const rule = theme.match(/'\.cm-lintCard-actions button': \{([^}]*)\}/)?.[1] ?? '';

    expect(rule).toContain("height: '26px'");
    expect(rule).toContain("minWidth: '24px'");
  });
});
