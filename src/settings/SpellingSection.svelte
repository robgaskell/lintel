<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { onSpellingWordsChanged, SPELL_LANGS, spellRemoveWord, spellWords } from '../lib/ipc';
  import { settings, type Settings } from '../lib/settings/settings.svelte';
  import { save } from './save.svelte';
  import { announce } from '../lib/ui/announce';
  import { t } from '../lib/i18n/index.svelte';
  import { langName } from '../lib/spell/langLabels';

  type Language = Settings['spelling']['language'];

  const languages: { value: Language; label: string }[] = $derived([
    { value: 'auto', label: t('spell.langAutomatic') },
    ...SPELL_LANGS.map((lang) => ({ value: lang, label: langName(lang) })),
  ]);

  let words = $state<string[] | null>(null);
  let loadFailed = $state(false);
  // The word, not the message, so the message follows a change of language (Ruling 63).
  let notRemoved = $state<string | null>(null);
  const problem = $derived(
    loadFailed ? t('spell.wordsNotLoaded') : notRemoved === null ? '' : t('spell.wordNotRemoved', { word: notRemoved }),
  );
  $effect(() => {
    if (problem) announce(problem, 'assertive');
  });
  let list = $state<HTMLUListElement>();
  let empty = $state<HTMLParagraphElement>();
  let asked = 0;
  let removing = false;

  // Fetched whole after every change, so only the newest answer may show.
  async function refresh() {
    const ask = ++asked;
    try {
      const fetched = await spellWords();
      if (ask !== asked) return;
      words = fetched;
      loadFailed = false;
      notRemoved = null;
    } catch {
      if (ask === asked) loadFailed = true;
    }
  }

  // Focus moves onto the next Remove button, so a double click's second click or a held
  // Enter would remove that word too. Not `disabled`: a disabled button cannot take focus.
  async function remove(e: MouseEvent, word: string, index: number) {
    if (removing || e.detail > 1) return;
    removing = true;
    const removed = await spellRemoveWord(word).then(
      () => true,
      () => false,
    );
    if (removed) {
      notRemoved = null;
      words = (words ?? []).filter((w) => w !== word);
      await tick();
      // The next word's button, else the previous one, else the message (Ruling 109).
      const buttons = list?.querySelectorAll<HTMLButtonElement>('.remove') ?? [];
      (buttons[Math.min(index, buttons.length - 1)] ?? empty)?.focus();
    } else {
      notRemoved = word;
    }
    removing = false;
  }

  function ignoreRepeat(e: KeyboardEvent) {
    if (e.repeat) e.preventDefault();
  }

  onMount(() => {
    let closed = false;
    // Unlistening takes a round trip, so an event can still arrive after close.
    const stop = onSpellingWordsChanged(() => {
      if (!closed) void refresh();
    });
    // Fetched once listening, so no change falls between the two.
    stop
      .catch(() => {})
      .then(() => {
        if (!closed) void refresh();
      });
    return () => {
      closed = true;
      asked++;
      stop.then((unlisten) => unlisten()).catch(() => {});
    };
  });
</script>

<div class="field">
  <label class="switch-row">
    <input
      type="checkbox"
      role="switch"
      aria-describedby="spell-check-hint"
      checked={settings.spelling.enabled}
      onchange={(e) => save({ spelling: { enabled: e.currentTarget.checked } })}
    />
    {t('spell.checkSpelling')}
  </label>
  <p class="hint" id="spell-check-hint">{t('spell.checkSpellingHint')}</p>
</div>

<div class="field">
  <label class="field-label" for="spell-language">{t('spell.languageLabel')}</label>
  <select
    id="spell-language"
    aria-describedby="spell-language-hint"
    value={settings.spelling.language}
    onchange={(e) => save({ spelling: { language: e.currentTarget.value as Language } })}
  >
    {#each languages as language (language.value)}
      <option value={language.value}>{language.label}</option>
    {/each}
  </select>
  <p class="hint" id="spell-language-hint">{t('spell.languageHint')}</p>
</div>

<div class="field">
  <h3 class="field-label" id="spell-words-label">{t('spell.wordsLabel')}</h3>
  <p class="hint" id="spell-words-hint">{t('spell.wordsHint')}</p>
  {#if problem}
    <p class="problem">{problem}</p>
  {/if}
  {#if words?.length}
    <ul class="words" aria-labelledby="spell-words-label" aria-describedby="spell-words-hint" bind:this={list}>
      {#each words as word, index (word)}
        <li>
          <span class="word">{word}</span>
          <button
            type="button"
            class="remove"
            aria-label={t('spell.removeLabel', { word })}
            onkeydown={ignoreRepeat}
            onclick={(e) => remove(e, word, index)}>{t('spell.remove')}</button
          >
        </li>
      {/each}
    </ul>
  {:else if words}
    <p class="hint" tabindex="-1" bind:this={empty}>{t('spell.noWords')}</p>
  {/if}
</div>

<style>
  .switch-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 24px;
  }

  .switch-row input {
    margin: 0;
    accent-color: var(--accent);
  }

  .hint,
  .problem {
    margin: 0;
  }

  .problem {
    color: var(--lint-warning);
  }

  select {
    align-self: flex-start;
  }

  .words {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-width: 420px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .words li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .word {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .remove {
    flex: none;
    min-width: 24px;
    min-height: 28px;
    padding: 0 10px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }

  .remove:hover {
    background: var(--hover);
  }
</style>
