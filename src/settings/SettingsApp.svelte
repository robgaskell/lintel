<script module lang="ts">
  import type { Component } from 'svelte';
  import AppearanceSection from './AppearanceSection.svelte';
  import EditorSection from './EditorSection.svelte';
  import FilesSection from './FilesSection.svelte';
  import LintSection from './LintSection.svelte';
  import SpellingSection from './SpellingSection.svelte';
  import UpdatesSection from './UpdatesSection.svelte';
  import { t } from '../lib/i18n/index.svelte';
  import { rejectionText } from '../lib/i18n/uiError';
  import type { Messages } from '../lib/i18n/types';

  /** The sidebar, in order. Labels are read at each render, so they follow a change of language. */
  export const sections: { id: string; readonly label: string; component: Component }[] = [
    section('appearance', 'settings.section.appearance', AppearanceSection),
    section('editor', 'settings.section.editor', EditorSection),
    section('files', 'settings.section.files', FilesSection),
    section('lint', 'settings.section.lint', LintSection),
    section('spelling', 'spell.settingsSection', SpellingSection),
    section('updates', 'settings.section.updates', UpdatesSection),
  ];

  function section(id: string, key: keyof Messages, component: Component) {
    return {
      id,
      get label() {
        return t(key);
      },
      component,
    };
  }
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { loadSettings, settings, type Settings } from '../lib/settings/settings.svelte';
  import { DEFAULT_PALETTES, followTheme } from '../lib/theme/theme';
  import { saveErrorText } from './save.svelte';
  import { isMac } from '../lib/os/platform';
  import { SECTION_EVENT, SECTION_HEADING_ID } from './settingsWindow';
  import { applyUiLanguage, followUiLanguage } from '../lib/settings/uiLanguage';
  import { announce } from '../lib/ui/announce';
  import Announcer from '../lib/ui/Announcer.svelte';

  let current = $state(known(new URLSearchParams(location.search).get('section')) ?? sections[0].id);
  let ready = $state(false);
  // The reason only, so the message follows a change of language (Ruling 63).
  let loadFailure = $state<{ error: unknown } | null>(null);
  const loadError = $derived(loadFailure === null ? '' : t('settings.loadError', { error: rejectionText(loadFailure.error) }));
  const problem = $derived(loadError || saveErrorText());
  // A failed save announces itself in track().
  $effect(() => {
    if (loadError) announce(loadError, 'assertive');
  });
  const Section = $derived(sections.find((s) => s.id === current)!.component);
  let heading = $state<HTMLHeadingElement>();

  // Set once settings load (or fail to), so no title in the page's starting language flashes
  // between the opener's and the saved one (Ruling 76).
  let languageApplied = $state(false);

  // The opener names the window once; this keeps the name in the UI language (Ruling 59).
  $effect(() => {
    if (!languageApplied) return;
    getCurrentWindow()
      .setTitle(t('settings.windowTitle'))
      .catch((err) => console.error('Could not set the Settings window title:', err));
  });

  function known(id: unknown): string | null {
    return sections.some((s) => s.id === id) ? (id as string) : null;
  }

  onMount(() => {
    let disposed = false;
    let stopTheme = () => {};
    // This window has its own copy of the settings. Until it is loaded and kept in step
    // with other windows, a change here would save stale values (Ruling 140).
    const stopSettings = followUiLanguage();
    loadSettings().then(
      () => {
        if (disposed) return;
        applyUiLanguage(settings);
        languageApplied = true;
        stopTheme = followTheme(withDefaultPalettes, { remember: false });
        ready = true;
      },
      (err) => {
        loadFailure = { error: err };
        // The system's language, from followUiLanguage, stays.
        languageApplied = true;
      },
    );
    const stopSection = listen<string>(SECTION_EVENT, ({ payload }) => {
      const id = known(payload);
      if (id) void show(id);
    });
    return () => {
      disposed = true;
      stopSettings();
      stopTheme();
      stopSection.then((stop) => stop()).catch(() => {});
    };
  });

  // Runs on a click or a request from another window, never at first open (Ruling 34).
  async function show(id: string) {
    current = id;
    await tick();
    heading?.focus();
  }

  // A custom palette may be unreadable; the window that fixes it must stay readable (Ruling 158).
  // Not remembered, so the main window still starts in its own palette.
  function withDefaultPalettes(): Settings {
    return { ...settings, palettes: structuredClone(DEFAULT_PALETTES) as Settings['palettes'] };
  }

  // Windows and Linux give this window no menu bar, so Close Tab's Ctrl+W is handled here.
  function onKeydown(e: KeyboardEvent) {
    if (isMac() || !e.ctrlKey || e.key.toLowerCase() !== 'w') return;
    e.preventDefault();
    void getCurrentWindow().destroy();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="settings-app">
  <nav aria-label={t('settings.sectionsLabel')}>
    {#each sections as section (section.id)}
      <button
        type="button"
        aria-current={section.id === current ? 'page' : undefined}
        onclick={() => show(section.id)}>{section.label}</button
      >
    {/each}
  </nav>
  <main>
    {#if problem}
      <p class="error">{problem}</p>
    {/if}
    <fieldset disabled={!ready} aria-labelledby={SECTION_HEADING_ID}>
      <h2 id={SECTION_HEADING_ID} class="section-heading" tabindex="-1" bind:this={heading}>
        {sections.find((s) => s.id === current)?.label}
      </h2>
      <Section />
    </fieldset>
  </main>
</div>
<Announcer />

<style>
  .settings-app {
    display: flex;
    height: 100%;
    background: var(--chrome);
    color: var(--text);
    font-size: 13px;
  }

  nav {
    flex: 0 0 180px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 14px 10px;
    border-right: 1px solid var(--border);
    overflow-y: auto;
    color-scheme: var(--scheme);
  }

  nav button {
    padding: 7px 10px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted-strong);
    font: inherit;
    text-align: left;
  }

  nav button:hover {
    background: var(--hover);
  }

  nav button[aria-current='page'] {
    background: var(--inset);
    color: var(--text);
    font-weight: 600;
  }

  main {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    color-scheme: var(--scheme);
  }

  fieldset {
    display: flex;
    flex-direction: column;
    gap: 22px;
    min-width: 0;
    margin: 0;
    padding: 22px 28px 28px;
    border: 0;
  }

  .error {
    margin: 16px 28px 0;
    color: var(--lint-warning);
  }

  .section-heading {
    margin: 0 0 16px;
    font-size: 15px;
    font-weight: 600;
  }

  .section-heading:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* Controls shared by every section. */
  .settings-app :global(.field) {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* Some labels are h3 or h4 headings: this takes off the browser's heading size and margins. */
  .settings-app :global(.field-label) {
    margin: 0;
    font-size: inherit;
    font-weight: 600;
  }

  .settings-app :global(.hint) {
    color: var(--muted);
    font-size: 12px;
  }

  .settings-app :global(.grid2) {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 16px;
  }

  .settings-app :global(.choices) {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .settings-app :global(.choice) {
    height: 32px;
    padding: 0 14px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }

  /* One pixel less padding keeps the label still when the border thickens. */
  .settings-app :global(.choice[aria-pressed='true']) {
    padding: 0 13px;
    border: 2px solid var(--accent);
    font-weight: 600;
  }

  .settings-app :global(.choice:disabled),
  .settings-app :global(.choice[aria-disabled='true']) {
    color: var(--muted);
    cursor: default;
  }

  .settings-app :global(select),
  .settings-app :global(input[type='number']) {
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }

  .settings-app :global(:is(button, select, input):focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
</style>
