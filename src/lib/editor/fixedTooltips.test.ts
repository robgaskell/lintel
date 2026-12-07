import { afterEach, describe, expect, it } from 'vitest';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import { editorExtensions } from './setup';

const setTip = StateEffect.define<Tooltip | null>();
const tipField = StateField.define<Tooltip | null>({
  create: () => null,
  update: (tip, tr) => tr.effects.reduce((at, e) => (e.is(setTip) ? e.value : at), tip),
  provide: (field) => showTooltip.from(field),
});

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

// CodeMirror measures in an animation frame, then again after its own short waits.
const measured = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 30));
};

describe('tooltips stay position: fixed (Ruling 201)', () => {
  // jsdom reports Safari's vendor and lays nothing out, as WebKit does for a hidden editor.
  it('after a measure while the editor shows nothing, so no group edge clips a card', async () => {
    expect(navigator.vendor).toMatch(/Apple/);
    view = new EditorView({ state: EditorState.create({ doc: 'a\nb\n', extensions: [editorExtensions(), tipField] }), parent: document.body });
    const card = () => view!.dom.querySelector<HTMLElement>(':scope > .cm-tooltip');

    view.dispatch({ effects: setTip.of({ pos: 0, create: () => ({ dom: document.createElement('div') }) }) });
    await measured();

    expect(card()).not.toBeNull();
    expect(card()!.style.position).toBe('fixed');
  });
});
