import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fireEvent, render, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { emit } from '@tauri-apps/api/event';
import { events, fakeStore, listenCalls, resetFakes } from '../test/fakes';
import { cssRule, readSource } from '../test/source';
import { SPELLING_WORDS_CHANGED, spellRemoveWord, spellWords } from '../lib/ipc';
import { loadSettings, settings, updateSettings } from '../lib/settings/settings.svelte';
import { announced } from '../lib/ui/announce';
import SpellingSection from './SpellingSection.svelte';
import { en } from '../lib/i18n/en';
import { registerLanguage, setUiLanguage } from '../lib/i18n/index.svelte';
import { pseudoLocalize } from '../lib/i18n/pseudo';

// The real updateSettings and words-changed event on in-memory fakes; the two word commands
// are stubbed, as the core fake has only update_settings (Ruling 107).
vi.mock('@tauri-apps/plugin-store', () => import('../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/event', () => import('../test/fakes').then((f) => f.eventModule));
vi.mock('@tauri-apps/api/core', () => import('../test/fakes').then((f) => f.coreModule));
vi.mock('../lib/settings/settings.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/settings/settings.svelte')>();
  return { ...real, updateSettings: vi.fn(real.updateSettings) };
});
const saved = vi.hoisted(() => ({ words: [] as string[] }));
vi.mock('../lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/ipc')>()),
  spellWords: vi.fn(async () => [...saved.words]),
  spellRemoveWord: vi.fn(async (word: string) => {
    saved.words = saved.words.filter((w) => w !== word);
  }),
}));

const store = () => fakeStore('settings.json');

/** Makes the next remove wait until the returned function is called. */
function holdNextRemove(): () => void {
  let finish = () => {};
  vi.mocked(spellRemoveWord).mockImplementationOnce(async (word) => {
    await new Promise<void>((resolve) => (finish = resolve));
    saved.words = saved.words.filter((w) => w !== word);
  });
  return () => finish();
}
const removeButton = (view: { getByRole: (role: 'button', options: { name: string }) => HTMLElement }, word: string) =>
  view.getByRole('button', { name: `Remove “${word}” from your words` });

beforeEach(async () => {
  resetFakes();
  await loadSettings();
  vi.mocked(updateSettings).mockClear();
  vi.mocked(spellWords).mockClear();
  vi.mocked(spellRemoveWord).mockClear();
  saved.words = [];
});

describe('SpellingSection: switch and language (spec items 5 and 11)', () => {
  it('turns spelling off and on, keeping the language', async () => {
    const { getByRole } = render(SpellingSection);
    const toggle = getByRole('switch', { name: 'Check spelling' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    await fireEvent.click(toggle);

    await vi.waitFor(() => expect(settings.spelling.enabled).toBe(false));
    expect(updateSettings).toHaveBeenCalledWith({ spelling: { enabled: false } });
    expect(store().data.get('spelling')).toEqual({ enabled: false, language: 'auto' });
    expect(toggle.checked).toBe(false);

    await fireEvent.click(toggle);

    await vi.waitFor(() => expect(settings.spelling.enabled).toBe(true));
    expect(store().data.get('spelling')).toEqual({ enabled: true, language: 'auto' });
    expect(toggle.checked).toBe(true);
  });

  it('offers Automatic, English (UK) and English (US), and saves the one chosen', async () => {
    const { getByRole } = render(SpellingSection);
    const list = getByRole('combobox', { name: 'Language' }) as HTMLSelectElement;
    expect(within(list).getAllByRole('option').map((o) => [(o as HTMLOptionElement).value, o.textContent])).toEqual([
      ['auto', 'Automatic'],
      ['en-GB', 'English (UK)'],
      ['en-US', 'English (US)'],
    ]);
    expect(list.value).toBe('auto');

    await fireEvent.change(list, { target: { value: 'en-US' } });

    await vi.waitFor(() => expect(settings.spelling.language).toBe('en-US'));
    expect(updateSettings).toHaveBeenCalledWith({ spelling: { language: 'en-US' } });
    expect(store().data.get('spelling')).toEqual({ enabled: true, language: 'en-US' });
  });

  it('relabels the language list when the UI language changes (Ruling 15)', () => {
    registerLanguage({ tag: 'en-XA', nativeName: 'XA', messages: pseudoLocalize(en) });
    onTestFinished(() => setUiLanguage('en'));
    const { getByRole } = render(SpellingSection);

    setUiLanguage('en-XA');
    flushSync();

    const list = getByRole('combobox', { name: '⟦Language~~~~⟧' });
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([
      '⟦Automatic~~~~⟧',
      '⟦English (UK)~~~~~⟧',
      '⟦English (US)~~~~~⟧',
    ]);
  });

  it('shows the saved language', async () => {
    store().data.set('version', 1);
    store().data.set('spelling', { enabled: false, language: 'en-GB' });
    await loadSettings();

    const { getByRole } = render(SpellingSection);

    expect((getByRole('combobox', { name: 'Language' }) as HTMLSelectElement).value).toBe('en-GB');
    expect((getByRole('switch', { name: 'Check spelling' }) as HTMLInputElement).checked).toBe(false);
  });
});

describe('SpellingSection: your words (spec item 10)', () => {
  it('lists the saved words in the order given, each with its own Remove button', async () => {
    saved.words = ['colour', 'Lintel', 'organise'];
    const view = render(SpellingSection);

    const list = await vi.waitFor(() => view.getByRole('list', { name: 'Your words' }));
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('.word')!.textContent)).toEqual(['colour', 'Lintel', 'organise']);
    expect(removeButton(view, 'Lintel').textContent!.trim()).toBe('Remove');
    expect(within(list).getAllByRole('button')).toHaveLength(3);
  });

  // WCAG 2.5.3, matched without case (Ruling 42).
  it.each(['en', 'de'])("names each Remove button with the word it shows and the saved word, in '%s'", async (tag) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    saved.words = ['colour', 'Lintel'];
    const view = render(SpellingSection);

    const buttons = await vi.waitFor(() => {
      const found = [...view.container.querySelectorAll<HTMLButtonElement>('.words .remove')];
      expect(found).toHaveLength(2);
      return found;
    });
    buttons.forEach((button, i) => {
      const name = button.getAttribute('aria-label')!.toLowerCase();
      expect(name).toContain(button.textContent!.trim().toLowerCase());
      expect(name).toContain(saved.words[i]!.toLowerCase());
    });
  });

  it('says so when there are no saved words', async () => {
    const view = render(SpellingSection);

    const empty = await vi.waitFor(() => view.getByText('You have no saved words. Add to Dictionary saves a word here.'));
    expect(view.queryByRole('list', { name: 'Your words' })).toBeNull();
    expect(empty.getAttribute('tabindex')).toBe('-1');
  });

  it('removes a word and moves focus to the next Remove button (Ruling 109)', async () => {
    saved.words = ['colour', 'Lintel', 'organise'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'Lintel'));

    removeButton(view, 'Lintel').focus();
    await fireEvent.click(removeButton(view, 'Lintel'));

    expect(spellRemoveWord).toHaveBeenCalledWith('Lintel');
    await vi.waitFor(() => expect(view.queryByRole('button', { name: 'Remove “Lintel” from your words' })).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(removeButton(view, 'organise')));
  });

  it('moves focus to the previous Remove button after the last word goes', async () => {
    saved.words = ['colour', 'Lintel'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'Lintel'));

    await fireEvent.click(removeButton(view, 'Lintel'));

    await vi.waitFor(() => expect(document.activeElement).toBe(removeButton(view, 'colour')));
  });

  it('moves focus to the empty-list message after the only word goes', async () => {
    saved.words = ['colour'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'colour'));

    await fireEvent.click(removeButton(view, 'colour'));

    await vi.waitFor(() =>
      expect(document.activeElement).toBe(view.getByText('You have no saved words. Add to Dictionary saves a word here.')),
    );
  });

  it('keeps the word and says so when it could not be removed', async () => {
    saved.words = ['colour'];
    vi.mocked(spellRemoveWord).mockRejectedValueOnce(new Error('disk full'));
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'colour'));

    await fireEvent.click(removeButton(view, 'colour'));

    await vi.waitFor(() => expect(view.container.querySelector('.problem')?.textContent).toBe('Could not remove “colour” from your words.'));
    await vi.waitFor(() => expect(get(announced).assertive).toBe('Could not remove “colour” from your words.'));
    expect(view.container.querySelector('.problem')?.getAttribute('role')).toBeNull();
    expect(removeButton(view, 'colour')).toBeTruthy();
  });

  // A browser clicks again on each repeat of a held Enter, now on the button focus moved to.
  it('removes only one word while Enter is held down', async () => {
    saved.words = ['colour', 'Lintel', 'organise'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'Lintel'));
    const pressEnter = async (button: HTMLElement, repeat: boolean) => {
      if (await fireEvent.keyDown(button, { key: 'Enter', repeat })) await fireEvent.click(button, { detail: 0 });
    };

    const finish = holdNextRemove();

    removeButton(view, 'Lintel').focus();
    await pressEnter(removeButton(view, 'Lintel'), false);
    await pressEnter(removeButton(view, 'Lintel'), true);
    finish();
    await vi.waitFor(() => expect(document.activeElement).toBe(removeButton(view, 'organise')));
    await pressEnter(removeButton(view, 'organise'), true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(vi.mocked(spellRemoveWord).mock.calls).toEqual([['Lintel']]);
    expect(removeButton(view, 'organise')).toBeTruthy();
  });

  // Keyboard and assistive-tech clicks have detail 0, so only the running-remove guard stops them.
  it('ignores a second Remove while one is running', async () => {
    saved.words = ['colour', 'Lintel'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'Lintel'));
    const finish = holdNextRemove();

    await fireEvent.click(removeButton(view, 'Lintel'), { detail: 0 });
    await fireEvent.click(removeButton(view, 'Lintel'), { detail: 0 });
    finish();
    await vi.waitFor(() => expect(view.queryByRole('button', { name: 'Remove “Lintel” from your words' })).toBeNull());

    expect(vi.mocked(spellRemoveWord).mock.calls).toEqual([['Lintel']]);
  });

  // The second click of a double click lands on the next row's button, which moved up.
  it('removes only one word on a double click', async () => {
    saved.words = ['colour', 'Lintel', 'organise'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'Lintel'));

    const finish = holdNextRemove();

    await fireEvent.click(removeButton(view, 'Lintel'), { detail: 1 });
    await fireEvent.click(removeButton(view, 'Lintel'), { detail: 2 });
    finish();
    await vi.waitFor(() => expect(view.queryByRole('button', { name: 'Remove “Lintel” from your words' })).toBeNull());
    await fireEvent.click(removeButton(view, 'organise'), { detail: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(vi.mocked(spellRemoveWord).mock.calls).toEqual([['Lintel']]);
    expect(removeButton(view, 'organise')).toBeTruthy();
  });

  // Rust sends words-changed during every remove, so the refresh may land before or after it returns.
  it('moves focus to the next Remove button when words-changed comes before and after the remove returns', async () => {
    saved.words = ['colour', 'Lintel', 'organise'];
    vi.mocked(spellRemoveWord).mockImplementationOnce(async (word) => {
      saved.words = saved.words.filter((w) => w !== word);
      await emit(SPELLING_WORDS_CHANGED, { added: [], removed: [word] });
      await vi.waitFor(() => expect(document.querySelector('[aria-label="Remove “Lintel” from your words"]')).toBeNull());
    });
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'Lintel'));

    removeButton(view, 'Lintel').focus();
    await fireEvent.click(removeButton(view, 'Lintel'));
    await vi.waitFor(() => expect(document.activeElement).toBe(removeButton(view, 'organise')));
    await emit(SPELLING_WORDS_CHANGED, { added: [], removed: ['Lintel'] });
    await vi.waitFor(() => expect(spellWords).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.activeElement).toBe(removeButton(view, 'organise'));
  });

  it('clears a failed remove message once the list refreshes', async () => {
    saved.words = ['colour', 'teh'];
    vi.mocked(spellRemoveWord).mockRejectedValueOnce(new Error('disk full'));
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'colour'));
    await fireEvent.click(removeButton(view, 'colour'));
    await vi.waitFor(() => expect(view.container.querySelector('.problem')).not.toBeNull());

    saved.words = ['colour'];
    await emit(SPELLING_WORDS_CHANGED, { added: [], removed: ['teh'] });

    await vi.waitFor(() => expect(view.container.querySelector('.problem')).toBeNull());
  });

  // Otherwise a word saved between the first fetch and the listen would never show.
  it('listens for words-changed before it first fetches the words', async () => {
    let listening: boolean | undefined;
    vi.mocked(spellWords).mockImplementationOnce(async () => {
      listening = listenCalls.some((call) => call.event === SPELLING_WORDS_CHANGED);
      return [];
    });

    render(SpellingSection);

    await vi.waitFor(() => expect(listening).toBe(true));
  });

  it('still lists the words when it cannot listen for changes', async () => {
    saved.words = ['colour'];
    events.failNextListen = new Error('no events');
    const view = render(SpellingSection);

    await vi.waitFor(() => removeButton(view, 'colour'));
  });

  it('says so when the words could not be loaded', async () => {
    vi.mocked(spellWords).mockRejectedValueOnce(new Error('unreadable'));
    const view = render(SpellingSection);

    await vi.waitFor(() => expect(view.container.querySelector('.problem')?.textContent).toBe('Could not load your words.'));
    await vi.waitFor(() => expect(get(announced).assertive).toBe('Could not load your words.'));
    expect(view.queryByText('You have no saved words. Add to Dictionary saves a word here.')).toBeNull();
  });

  it('refreshes when another window saves or removes a word', async () => {
    saved.words = ['colour'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'colour'));

    saved.words = ['colour', 'teh'];
    await emit(SPELLING_WORDS_CHANGED, { added: ['teh'], removed: [] });

    await vi.waitFor(() => removeButton(view, 'teh'));
    saved.words = ['teh'];
    await emit(SPELLING_WORDS_CHANGED, { added: [], removed: ['colour'] });
    await vi.waitFor(() => expect(view.queryByRole('button', { name: 'Remove “colour” from your words' })).toBeNull());
  });

  it('shows the newest list when two refreshes answer out of order', async () => {
    saved.words = ['colour'];
    const view = render(SpellingSection);
    await vi.waitFor(() => removeButton(view, 'colour'));
    let answerOld = (_: string[]) => {};
    vi.mocked(spellWords).mockImplementationOnce(() => new Promise((resolve) => (answerOld = resolve)));

    await emit(SPELLING_WORDS_CHANGED, { added: ['teh'], removed: [] });
    saved.words = ['colour', 'teh', 'wrold'];
    await emit(SPELLING_WORDS_CHANGED, { added: ['wrold'], removed: [] });
    await vi.waitFor(() => removeButton(view, 'wrold'));
    answerOld(['colour', 'teh']);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(removeButton(view, 'wrold')).toBeTruthy();
  });

  it('stops listening once closed', async () => {
    const view = render(SpellingSection);
    await vi.waitFor(() => expect(spellWords).toHaveBeenCalledTimes(1));

    view.unmount();
    await emit(SPELLING_WORDS_CHANGED, { added: ['teh'], removed: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(spellWords).toHaveBeenCalledTimes(1);
  });
});

describe('SpellingSection meets WCAG 2.2 AA (spec item 14)', () => {
  const css = readSource('src/settings/SpellingSection.svelte');
  const px = (decls: string, prop: string) => Number(new RegExp(`(?:^|[\\s;])${prop}: (\\d+)px`).exec(decls)?.[1] ?? 0);

  // The switch's label is part of its target, so the row's height is what counts.
  it('makes each Remove button and the switch row at least 24 by 24 px', () => {
    expect(px(cssRule(css, '.remove'), 'min-height')).toBeGreaterThanOrEqual(24);
    expect(px(cssRule(css, '.remove'), 'min-width')).toBeGreaterThanOrEqual(24);
    expect(px(cssRule(css, '.switch-row'), 'min-height')).toBeGreaterThanOrEqual(24);
  });

  it('shows focus on the Remove buttons through the shared Settings rule', () => {
    const shared = readSource('src/settings/SettingsApp.svelte');
    expect(shared).toMatch(/:global\(:is\(button, select, input\):focus-visible\) \{\s*outline: 2px solid var\(--accent\)/);
    expect(cssRule(css, '.remove')).not.toMatch(/outline: (none|0)/);
  });
});

describe('SpellingSection heading (spec item 9)', () => {
  it('names the word list with a level 3 heading', async () => {
    saved.words = ['wrold'];
    const view = render(SpellingSection);

    await vi.waitFor(() => view.getByRole('list', { name: 'Your words' }));

    expect(view.queryByRole('heading', { level: 3, name: 'Your words' })?.classList.contains('field-label')).toBe(true);
  });
});
