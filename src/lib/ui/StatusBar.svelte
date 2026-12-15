<script lang="ts">
  import { tick } from 'svelte';
  import { readingMinutes } from '../docs/stats';
  import { SPELL_LANGS, type SpellLang } from '../ipc';
  import type { ResolvedSpellLang } from '../spell/language';
  import NoticeDetails, { detailsContain, NOTICE_DETAILS_ID } from './NoticeDetails.svelte';
  import { plural, t } from '../i18n/index.svelte';
  import { langName, langUnknown, pickerLabel, pickerLabelUnknown } from '../spell/langLabels';

  let {
    line,
    col,
    words,
    saveState,
    lintCount,
    lintFixable,
    onFixAll,
    onLintList,
    lintListOpen = false,
    lintConfigStatus = null,
    notice,
    noticeDetails = null,
    update,
    onUpdate,
    reading = false,
    spellLang = null,
    onSpellLang,
    locked = false,
  }: {
    line: number;
    col: number;
    words: number;
    saveState: 'saved' | 'unsaved' | 'untitled';
    lintCount: number | null;
    lintFixable: boolean;
    onFixAll?: () => void;
    onLintList?: () => void; // opens or closes the lint list
    lintListOpen?: boolean;
    lintConfigStatus?: { text: string; details: string | null } | null;
    notice: string | null;
    noticeDetails?: string | null;
    update: 'none' | 'ready';
    onUpdate?: () => void;
    reading?: boolean; // Read mode shows reading time instead of cursor and save state
    spellLang?: ResolvedSpellLang | null;
    onSpellLang?: (lang: SpellLang | null) => void; // null: use the app default
    locked?: boolean; // editors are read-only while an update installs
  } = $props();

  // Keys, read in the markup, so a language change relabels the bar (Ruling 43).
  const SAVE_LABEL = { saved: 'status.saved', unsaved: 'status.unsaved', untitled: 'status.untitled' } as const;

  const LINT_CONFIG_DETAILS = 'lint-config-details';
  let footer = $state<HTMLElement>();
  const lintConfigButton = $derived(lintConfigStatus !== null && lintConfigStatus.details !== null);
  // Before the button goes, or focus would drop to the page (Ruling 196).
  $effect.pre(() => {
    if (!lintConfigButton && detailsContain(LINT_CONFIG_DETAILS, document.activeElement)) footer?.focus();
  });

  const langShown = $derived(
    spellLang === null
      ? ''
      : spellLang.unknownDocLang === null
        ? langName(spellLang.lang)
        : langUnknown(spellLang.lang, spellLang.unknownDocLang),
  );
  const langLabel = $derived(
    spellLang === null
      ? ''
      : spellLang.unknownDocLang === null
        ? pickerLabel(spellLang.lang)
        : pickerLabelUnknown(spellLang.lang, spellLang.unknownDocLang),
  );
  const langChoices = $derived(
    spellLang === null
      ? []
      : [
          ...SPELL_LANGS.map((lang) => ({
            lang,
            label: langName(lang),
            checked: spellLang.source === 'document' && spellLang.lang === lang,
          })),
          { lang: null, label: t('spell.useAppDefault'), checked: spellLang.source === 'app' },
        ],
  );

  let langOpen = $state(false);
  let langButton = $state<HTMLButtonElement>();
  let langList = $state<HTMLElement>();
  // Fixed above the button, as the status bar clips what overflows it.
  let langRight = $state(0);

  $effect(() => {
    if ((locked || !spellLang || !onSpellLang) && langOpen) langOpen = false;
  });

  async function toggleLangList() {
    if (langOpen) {
      langOpen = false;
      return;
    }
    if (!langButton) return;
    langRight = Math.max(0, window.innerWidth - langButton.getBoundingClientRect().right);
    langOpen = true;
    await tick();
    const checked = langChoices.findIndex((choice) => choice.checked);
    focusChoice(Math.max(checked, 0));
  }

  function focusChoice(index: number) {
    langList?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[index]?.focus();
  }

  function closeLangList() {
    langOpen = false;
    langButton?.focus();
  }

  // The item already checked changes nothing: "app default" must not drop an unknown lang.
  function chooseLang(choice: { lang: SpellLang | null; checked: boolean }) {
    closeLangList();
    if (!choice.checked) onSpellLang?.(choice.lang);
  }

  function onLangKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      // Handled, so App's Escape does not close the lint list too.
      event.preventDefault();
      closeLangList();
      return;
    }
    const items = [...(langList?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const index = items.indexOf(event.target as HTMLElement);
    const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : null;
    if (index === -1 || next === null) return;
    event.preventDefault();
    focusChoice(Math.min(Math.max(next, 0), items.length - 1));
  }

  // Tab out of the list closes it. A removed element gives no target, so focus counts as still here.
  function onLangFocusOut(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && !langList?.contains(next) && next !== langButton) langOpen = false;
  }

  $effect(() => {
    if (!langOpen) return;
    // The button's own click closes the list, so its press is not outside.
    const onPress = (event: PointerEvent) => {
      const target = event.target as Node;
      if (langList?.contains(target) || langButton?.contains(target)) return;
      langOpen = false;
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => window.removeEventListener('pointerdown', onPress, true);
  });
</script>

<!-- F6 focuses the bar itself when it holds no control (Ruling 2). -->
<footer class="status-bar" tabindex="-1" aria-label={t('a11y.statusBar')} bind:this={footer}>
  <!-- The count comes first: the facts change width with the mode, and would move it. -->
  <span class="group left">
    {#if lintCount !== null}
      {#if onLintList}
        <!-- LintList's outside-press check skips whatever controls it, so this click can close it. -->
        <button
          type="button"
          class="link lint"
          class:none={lintCount === 0}
          aria-expanded={lintListOpen}
          aria-controls={lintListOpen ? 'lint-list' : undefined}
          onclick={onLintList}>{plural('status.lintWarnings', lintCount)}</button
        >
      {:else}
        <span class="lint" class:none={lintCount === 0}>{plural('status.lintWarnings', lintCount)}</span>
      {/if}
      {#if lintFixable && onFixAll}
        <button type="button" class="link" onclick={onFixAll}>{t('status.fixAll')}</button>
      {/if}
    {/if}
    {#if lintConfigStatus}
      <NoticeDetails
        text={lintConfigStatus.text}
        details={lintConfigStatus.details}
        id={LINT_CONFIG_DETAILS}
        class="lint-config"
      />
    {/if}
    <span class="facts">
      {#if reading}
        <span>{plural('status.words', words)}</span>
        <span aria-hidden="true">·</span>
        <span>{plural('status.readingTime', readingMinutes(words))}</span>
      {:else}
        <span>{t('status.position', { line: String(line), col: String(col) })}</span>
        <span aria-hidden="true">·</span>
        <span>{plural('status.words', words)}</span>
        <span aria-hidden="true">·</span>
        <span>{t(SAVE_LABEL[saveState])}</span>
      {/if}
    </span>
  </span>
  <span class="group right">
    {#if notice}
      <!-- App's live region reads it out (Ruling 91). -->
      <NoticeDetails text={notice} details={noticeDetails} id={NOTICE_DETAILS_ID} class="notice-text" />
    {:else}
      <span class="notice-text">{t('status.fileType')}</span>
    {/if}
    {#if spellLang && onSpellLang}
      <button
        type="button"
        class="link spell-lang"
        aria-label={langLabel}
        title={langShown}
        aria-haspopup="menu"
        aria-expanded={langOpen}
        aria-controls={langOpen ? 'spell-lang-list' : undefined}
        disabled={locked}
        bind:this={langButton}
        onclick={toggleLangList}>{langShown}</button
      >
    {/if}
    {#if update === 'ready'}
      <button type="button" class="link update" onclick={onUpdate}>{t('status.updateReady')}</button>
    {/if}
  </span>
  {#if langOpen}
    <div
      id="spell-lang-list"
      class="lang-list"
      role="menu"
      aria-label={t('spell.pickerListLabel')}
      tabindex="-1"
      style:right="{langRight}px"
      bind:this={langList}
      onkeydown={onLangKeydown}
      onfocusout={onLangFocusOut}
    >
      {#each langChoices as choice (choice.lang)}
        <button
          type="button"
          class="lang-choice"
          role="menuitemradio"
          aria-checked={choice.checked}
          tabindex="-1"
          onclick={() => chooseLang(choice)}>{choice.label}</button
        >
      {/each}
    </div>
  {/if}
</footer>

<style>
  .status-bar {
    display: flex;
    flex: 0 0 28px;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    box-sizing: border-box;
    height: 28px;
    padding: 0 12px;
    overflow: hidden;
    background: var(--chrome);
    border-top: 1px solid var(--border);
    /* --muted fails 4.5:1 on --chrome (Ruling 111). */
    color: var(--muted-strong);
    font-size: 12px;
    white-space: nowrap;
  }

  /* Inside the box: the bar clips what overflows it. */
  .status-bar:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .group {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  /* The left group shrinks to the space the right group leaves. Inside it the lint config
     line goes first, then the facts are cut short; its buttons never shrink, so nothing in
     it reaches under the right group. */
  .left {
    flex: 0 1 auto;
  }

  /* The link never shrinks or clips: the notice gives way to its 4em floor, then the left
     group shrinks. Its width: 0 keeps the notice's text out of this group's minimum, which
     is then the link and that floor; the two flex-grow rules give the notice the rest. */
  .right {
    flex: 1 1 auto;
    justify-content: flex-end;
    min-width: auto;
    gap: 12px;
  }

  /* Global: NoticeDetails renders the notice, as a span or a button. */
  .right :global {
    .notice-text {
      flex: 1 1 auto;
      width: 0;
      min-width: 4em;
      overflow: hidden;
      text-overflow: ellipsis;
      text-align: right;
    }
  }

  /* A block, so the facts end in an ellipsis; the spaces between its spans are the gaps. */
  .facts {
    display: block;
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .left > button,
  .left > .lint {
    flex: none;
  }

  /* .link.lint outranks .link's accent colour. */
  .lint,
  .link.lint {
    color: var(--lint-warning);
    font-weight: 600;
  }

  /* No warnings is not a warning. The weight stays, so the count keeps its width. */
  .lint.none,
  .link.lint.none {
    color: inherit;
  }

  /* Global: NoticeDetails renders it. As a button it keeps a 24 px target. */
  .left :global {
    .lint-config {
      flex: 0 1000 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    button.lint-config {
      min-width: 24px;
    }
  }

  /* 24 px tall in the 28 px bar: the lint count, Fix all and the update button. */
  .link {
    min-height: 24px;
    padding: 0 3px;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }

  .update {
    flex: none;
    font-weight: 600;
  }

  /* Inside the box: the bar clips to 27 px, too little for a ring outside a 24 px button. */
  .link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: 2px;
  }

  /* 24 px tall in the 28 px bar (spec item 14). The min-width keeps "English (UK)" whole; a
     long message is cut short first. */
  .spell-lang {
    flex: 0 1 auto;
    box-sizing: border-box;
    min-width: 7.5em;
    max-width: 20em;
    min-height: 24px;
    padding: 0 4px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .spell-lang:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* Inside the box, as .link's, so the bar's overflow: hidden does not cut the ring off. */
  .spell-lang:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  /* The lint list's look (LintList.svelte), as a small menu just above the bar. */
  .lang-list {
    position: fixed;
    bottom: 28px;
    z-index: 210;
    display: flex;
    flex-direction: column;
    min-width: 12em;
    padding: 4px 0;
    color-scheme: var(--scheme);
    border: 1px solid var(--control-border);
    border-radius: 6px;
    box-shadow: var(--lint-card-shadow);
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-read);
    font-size: 12px;
    line-height: 1.5;
  }

  .lang-list:focus {
    outline: none;
  }

  .lang-choice {
    min-height: 24px;
    padding: 6px 12px;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .lang-choice:hover,
  .lang-choice[aria-checked='true'] {
    background: var(--toolbar-hover);
  }

  .lang-choice[aria-checked='true'] {
    font-weight: 600;
  }

  .lang-choice:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
</style>
