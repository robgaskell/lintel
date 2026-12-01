import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorExtensions, setEditorEscape } from './setup';

describe("the editor's Escape binding for App (v0.2.2 M3.3)", () => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    document.body.replaceChildren();
  });

  function editorWithHandler() {
    const handler = vi.fn(() => true);
    stops.push(setEditorEscape(handler));
    const state = EditorState.create({ doc: 'hello', selection: { anchor: 0, head: 5 }, extensions: editorExtensions() });
    const view = new EditorView({ state, parent: document.body });
    stops.push(() => view.destroy());
    const escape = (init: KeyboardEventInit = {}) =>
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }));
    return { handler, escape };
  }

  it('passes a plain Escape to the handler', () => {
    const { handler, escape } = editorWithHandler();
    escape();
    expect(handler).toHaveBeenCalledOnce();
  });

  it('leaves an Escape that ends a composition to the input method', () => {
    const { handler, escape } = editorWithHandler();
    escape({ isComposing: true });
    expect(handler).not.toHaveBeenCalled();
  });
});
