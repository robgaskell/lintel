import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { EditorState, type StateEffect, type Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { openSearchPanel } from '@codemirror/search';
import { en } from '../i18n/en';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';
import { pseudoLocalize } from '../i18n/pseudo';
import { DEFAULT_SETTINGS, settings, type Settings } from '../settings/settings.svelte';
import { editorExtensions, fontCompartment } from './setup';
import {
  activeDocId,
  activePanelId,
  activeView,
  docIdOfPanel,
  followEditorFont,
  nextViewPanelId,
  registerView,
  relabelEditors,
  setActiveDocSource,
  setEditorsLocked,
  viewFor,
  viewForPanel,
  viewPanelId,
  viewsOf,
} from './views';

const changed = vi.hoisted(() => ({ cb: null as ((s: Settings) => void) | null }));
vi.mock('../settings/settings.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings/settings.svelte')>()),
  onSettingsChanged: (cb: (s: Settings) => void) => {
    changed.cb = cb;
    return () => (changed.cb = null);
  },
}));

const fakeView = (name: string) => ({ name }) as unknown as EditorView;

afterEach(() => setActiveDocSource(null));

describe('editor view registry', () => {
  it('returns the view of the active doc', () => {
    const a = fakeView('a');
    const b = fakeView('b');
    const forgetA = registerView('doc-a', 'doc-a', a);
    const forgetB = registerView('doc-b', 'doc-b', b);
    setActiveDocSource({ activePanelId: () => 'doc-b' });

    expect(activeView()).toBe(b);

    forgetA();
    forgetB();
  });

  it('forgets a view, but not a newer one registered for the same doc', () => {
    const first = fakeView('first');
    const second = fakeView('second');
    const forgetFirst = registerView('doc', 'doc', first);
    const forgetSecond = registerView('doc', 'doc', second);

    forgetFirst();
    expect(viewFor('doc')).toBe(second);

    forgetSecond();
    expect(viewFor('doc')).toBeNull();
  });

  it('has no active view when no tab is active', () => {
    const forget = registerView('doc', 'doc', fakeView('x'));
    setActiveDocSource({ activePanelId: () => null });

    expect(activeView()).toBeNull();
    forget();
  });
});

describe('views of one doc under two panel ids (M4.1)', () => {
  const editor = () =>
    new EditorView({ parent: document.body, state: EditorState.create({ doc: 'a' }) });

  it('makes panel ids from a doc id and finds the doc id again', () => {
    expect(viewPanelId('d', 1)).toBe('d');
    expect(viewPanelId('d', 2)).toBe('d~2');
    expect(docIdOfPanel('d')).toBe('d');
    expect(docIdOfPanel('d~2')).toBe('d');
    expect(docIdOfPanel(viewPanelId('d', 12))).toBe('d');
  });

  it("gives a new view the smallest free ~n from 2, never the doc id itself (M4.3)", () => {
    expect(nextViewPanelId('d', [])).toBe('d~2');
    expect(nextViewPanelId('d', ['d'])).toBe('d~2');
    expect(nextViewPanelId('d', ['d', 'd~2', 'd~4'])).toBe('d~3');
    expect(nextViewPanelId('d', ['d~2', 'd~3'])).toBe('d~4');
    expect(nextViewPanelId('d', ['e~2', 'dd~2'])).toBe('d~2');
  });

  it("finds each view by panel and by doc; the doc's view is the one focused last", () => {
    const a = editor();
    const b = editor();
    const other = editor();
    const forget = [registerView('d', 'd', a), registerView('d~2', 'd', b), registerView('e', 'e', other)];
    try {
      expect(viewForPanel('d')).toBe(a);
      expect(viewForPanel('d~2')).toBe(b);
      expect(viewForPanel('d~3')).toBeNull();
      expect(viewsOf('d')).toEqual([a, b]);

      a.focus();
      expect(viewFor('d')).toBe(a);
      b.focus();
      expect(viewFor('d')).toBe(b);
      a.focus();
      expect(viewFor('d')).toBe(a);

      forget[0]();
      expect(viewForPanel('d')).toBeNull();
      expect(viewsOf('d')).toEqual([b]);
      expect(viewFor('d')).toBe(b);
    } finally {
      forget.forEach((f) => f());
      [a, b, other].forEach((v) => v.destroy());
    }
  });

  it("gives the active panel's view, though another view of the doc was registered and focused later", () => {
    const active = editor();
    const other = editor();
    const forget = [registerView('d~2', 'd', active), registerView('d', 'd', other)];
    other.focus();
    setActiveDocSource({ activePanelId: () => 'd~2' });
    try {
      expect(viewFor('d')).toBe(other);
      expect(activePanelId()).toBe('d~2');
      expect(activeDocId()).toBe('d');
      expect(activeView()).toBe(active);
    } finally {
      forget.forEach((f) => f());
      [active, other].forEach((v) => v.destroy());
    }
  });
});

describe('followEditorFont (Ruling 170)', () => {
  const withSettings = (patch: Partial<Settings>) =>
    ({ ...structuredClone(DEFAULT_SETTINGS), ...patch }) as Settings;
  const editor = () =>
    new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'a', extensions: editorExtensions(() => {}) }),
    });

  it('gives editors made before the settings loaded the stored font at once', () => {
    const early = editor();
    const forget = registerView('doc-early', 'doc-early', early);
    const before = fontCompartment.get(early.state);
    const sizeBefore = getComputedStyle(early.scrollDOM).fontSize;
    settings.fontSize = 22;
    try {
      const stop = followEditorFont();
      expect(fontCompartment.get(early.state)).not.toBe(before);
      expect(getComputedStyle(early.scrollDOM).fontSize).not.toBe(sizeBefore);
      stop();
    } finally {
      settings.fontSize = DEFAULT_SETTINGS.fontSize;
      forget();
      early.destroy();
    }
  });

  it("reconfigures each editor's font compartment on an editor font or size change only", () => {
    const views = [editor(), editor()];
    const forget = views.map((v, i) => registerView(`doc-${i}`, `doc-${i}`, v));
    const stop = followEditorFont();
    const fonts = () => views.map((v) => fontCompartment.get(v.state));

    let before = fonts();
    for (const patch of [{ theme: 'dark' }, { readingFont: 'Georgia, serif' }] as const) {
      changed.cb!(withSettings(patch));
      expect(fonts(), JSON.stringify(patch)).toEqual(before);
      fonts().forEach((font, i) => expect(font).toBe(before[i]));
    }

    for (const patch of [{ fontSize: 20 }, { editorFont: 'Menlo, Consolas, monospace' }]) {
      changed.cb!(withSettings(patch));
      fonts().forEach((font, i) => expect(font, JSON.stringify(patch)).not.toBe(before[i]));
      before = fonts();
    }
    changed.cb!(withSettings({ fontSize: 20 }));
    for (const v of views) expect(getComputedStyle(v.scrollDOM).fontSize).toBe('18px');

    stop();
    expect(changed.cb).toBeNull();
    forget.forEach((f) => f());
    views.forEach((v) => v.destroy());
  });
});

describe('setEditorsLocked (Ruling 349)', () => {
  const editor = () =>
    new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'a', extensions: editorExtensions(() => {}) }),
    });

  it('makes every editor read-only, and those made while locked too, until unlocked', () => {
    const open = editor();
    const forget = registerView('doc-open', 'doc-open', open);
    try {
      setEditorsLocked(true);
      const later = editor();
      for (const view of [open, later]) {
        expect(view.state.readOnly).toBe(true);
        expect(view.contentDOM.getAttribute('contenteditable')).toBe('false');
      }
      later.destroy();

      setEditorsLocked(false);
      expect(open.state.readOnly).toBe(false);
      expect(open.contentDOM.getAttribute('contenteditable')).toBe('true');
      expect(editor().state.readOnly).toBe(false);
    } finally {
      setEditorsLocked(false);
      forget();
      open.destroy();
    }
  });
});

describe("CodeMirror's phrases (spec item 8, Ruling 49)", () => {
  const editor = () =>
    new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'a b a', extensions: editorExtensions(() => {}) }),
    });
  // Every word the search panel shows or says: labels, placeholders, names and buttons.
  const panelText = (view: EditorView) => {
    const panel = view.dom.querySelector('.cm-panel.cm-search')!;
    const fields = [...panel.querySelectorAll('input:not([type=checkbox])')].flatMap((el) => [
      el.getAttribute('placeholder'),
      el.getAttribute('aria-label'),
    ]);
    const buttons = [...panel.querySelectorAll('button')].map((el) => el.getAttribute('aria-label') ?? el.textContent);
    const labels = [...panel.querySelectorAll('label')].map((el) => el.textContent);
    return [...fields, ...buttons, ...labels];
  };
  const ENGLISH = ['Find', 'Find', 'Replace', 'Replace', 'next', 'previous', 'all', 'replace', 'replace all', 'close'];
  const CHECKS = ['match case', 'regexp', 'whole word'];

  function inPseudo() {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    onTestFinished(() => setUiLanguage('en'));
    setUiLanguage('en-XA');
  }

  it('wraps every phrase of the search panel, Go to line and the announcements in en-XA', () => {
    inPseudo();
    const view = editor();
    onTestFinished(() => view.destroy());
    openSearchPanel(view);

    const shown = panelText(view);
    expect(shown).toHaveLength(ENGLISH.length + CHECKS.length);
    for (const text of shown) expect(text).toMatch(/^⟦.*⟧$/);
    for (const phrase of ['Go to line', 'go', 'current match', 'on line', 'Control character', 'Selection deleted']) {
      expect(view.state.phrase(phrase), phrase).toMatch(/^⟦.*⟧$/);
    }
    // CodeMirror puts the number in for `$`.
    expect(view.state.phrase('replaced $ matches', 3)).toMatch(/^⟦replaced 3 matches~+⟧$/);
    expect(view.state.phrase('replaced match on line $', 12)).toMatch(/^⟦replaced match on line 12~+⟧$/);
  });

  it("relabels an open editor's search panel when the language changes, keeping its query", () => {
    inPseudo();
    const view = editor();
    const forget = registerView('doc-phrases', 'doc-phrases', view);
    onTestFinished(() => {
      forget();
      view.destroy();
    });
    openSearchPanel(view);
    const field = view.dom.querySelector<HTMLInputElement>('.cm-search [name=search]')!;
    field.value = 'b';
    field.dispatchEvent(new Event('change', { bubbles: true }));
    expect(panelText(view)[0]).toMatch(/^⟦Find~+⟧$/);

    setUiLanguage('en');
    relabelEditors();

    expect(panelText(view)).toEqual([...ENGLISH, ...CHECKS]);
    expect(view.dom.querySelector<HTMLInputElement>('.cm-search [name=search]')!.value).toBe('b');
  });

  it('relabels every open editor and puts each back where it was scrolled (Ruling 65)', () => {
    inPseudo();
    const views = [editor(), editor()];
    const forget = views.map((view, i) => registerView(`doc-relabel-${i}`, `doc-relabel-${i}`, view));
    onTestFinished(() => {
      forget.forEach((f) => f());
      views.forEach((view) => view.destroy());
    });
    const kind = (effect: StateEffect<unknown>) =>
      (effect.value as { isSnapshot?: boolean } | null)?.isSnapshot ? 'snapshot' : 'other';
    const sent = views.map((view) => {
      const effects: string[][] = [];
      const dispatch = view.dispatch.bind(view) as (tr: Transaction) => void;
      vi.spyOn(view, 'dispatch').mockImplementation(((spec: TransactionSpec) => {
        const tr = view.state.update(spec);
        effects.push(tr.effects.map(kind));
        dispatch(tr);
      }) as EditorView['dispatch']);
      return effects;
    });

    setUiLanguage('en');
    relabelEditors();

    for (const [i, view] of views.entries()) {
      expect(view.state.phrase('next'), `view ${i}`).toBe('next');
      // The phrases change redraws the editor and drops any scroll in the same transaction,
      // so the snapshot comes after it.
      expect(sent[i], `view ${i}`).toEqual([['other'], ['snapshot']]);
      // CodeMirror's own record of where to scroll on its next measure: the snapshot survived.
      expect((view as unknown as { viewState: { scrollTarget: unknown } }).viewState.scrollTarget, `view ${i}`).not.toBeNull();
    }
  });

  it('gives an editor made after a change the new phrases', () => {
    inPseudo();
    const view = editor();
    onTestFinished(() => view.destroy());

    expect(view.state.phrase('next')).toMatch(/^⟦next~+⟧$/);
    expect(view.state.phrase('by word')).toMatch(/^⟦whole word~+⟧$/);
  });
});
