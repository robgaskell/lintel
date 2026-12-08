import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forEachDiagnostic } from '@codemirror/lint';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { eventModule, resetFakes } from '../../test/fakes';
import { registerView } from '../editor/views';
import { setUiLanguage } from '../i18n/index.svelte';
import { DEFAULT_SETTINGS, loadSettings, settings } from '../settings/settings.svelte';
import { followUiLanguage } from '../settings/uiLanguage';
import { lintExtension, openLintCardAtCursor } from './lintExtension';
import { followLintSettings } from './lintState.svelte';

vi.mock('@tauri-apps/plugin-store', () => import('../../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/event', () => import('../../test/fakes').then((f) => f.eventModule));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));

const TEXT = '# T\n\n- a\n* b\n';
const EN_MD004 = 'Unordered list style';
const DE_MD004 = 'Stil ungeordneter Listen';
const DETAIL = '[Expected: dash; Actual: asterisk]';
const cleanups: (() => void)[] = [];

beforeEach(() => {
  resetFakes();
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
});

afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) cleanup();
  setUiLanguage('en');
});

function messages(view: EditorView): string[] {
  const found: string[] = [];
  forEachDiagnostic(view.state, (diagnostic) => found.push(diagnostic.message));
  return found;
}

describe('lint text after a Language change (the whole chain)', () => {
  // Tauri calls a window's listeners in no set order, in one task. The lint listener goes first
  // here, so only lintSource's await on loadLint lets the language change land before the text.
  it('lints again and gives every problem and its card the new language', async () => {
    await loadSettings();
    const view = new EditorView({
      state: EditorState.create({ doc: TEXT, extensions: lintExtension(() => ({ default: true }), () => {}) }),
      parent: document.body,
    });
    cleanups.push(() => view.destroy());
    cleanups.push(registerView('a', 'a', view));
    cleanups.push(followLintSettings());
    cleanups.push(followUiLanguage());
    await vi.waitFor(() => expect(messages(view)).toContain(`${EN_MD004} ${DETAIL}`));

    // The fake delivers each listener in its own timer; run them back to back, as Tauri does.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await eventModule.emit('lintel://settings-changed', { revision: 1, changes: { ui: { language: 'de' } } });
    vi.runOnlyPendingTimers();
    vi.useRealTimers();

    await vi.waitFor(() => expect(messages(view)).toContain(`${DE_MD004} ${DETAIL}`));
    expect(messages(view).filter((m) => m.startsWith(EN_MD004))).toEqual([]);
    view.dispatch({ selection: EditorSelection.cursor(TEXT.indexOf('* b')) });
    openLintCardAtCursor(view);
    const card = [...document.querySelectorAll('.cm-lintCard-message')].map((m) => m.textContent);
    expect(card).toContain(`${DE_MD004} ${DETAIL}`);
  });
});
