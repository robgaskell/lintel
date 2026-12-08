<script module lang="ts">
  // Names are catalog keys, read at each render (Ruling 63).
  export const ACCENTS = [
    { name: 'settings.accent.blue', light: '#2563EB', dark: '#8AB4FF' },
    { name: 'settings.accent.teal', light: '#0F766E', dark: '#5EEAD4' },
    { name: 'settings.accent.violet', light: '#7C3AED', dark: '#C4B5FD' },
    { name: 'settings.accent.orange', light: '#C2410C', dark: '#FDBA74' },
    { name: 'settings.accent.pink', light: '#BE185D', dark: '#F9A8D4' },
  ] as const;

  /** A font choice: its family name, or null for the system font, which the catalog names. */
  export type FontChoice = { family: string | null; value: string };

  export const READING_FONTS: FontChoice[] = [
    { family: null, value: '' },
    { family: 'Georgia', value: 'Georgia, serif' },
    { family: 'Charter', value: "Charter, 'Bitstream Charter', serif" },
    { family: 'Iowan Old Style', value: "'Iowan Old Style', Palatino, serif" },
  ];

  export const EDITOR_FONTS: FontChoice[] = [
    { family: null, value: '' },
    { family: 'Menlo', value: 'Menlo, Consolas, monospace' },
    { family: 'JetBrains Mono', value: "'JetBrains Mono', monospace" },
    { family: 'Cascadia Code', value: "'Cascadia Code', monospace" },
  ];
</script>

<script lang="ts">
  import {
    settings,
    type RemoteImagesChoice,
    type SettingsPatch,
    type ThemeChoice,
  } from '../lib/settings/settings.svelte';
  import { resolvedTheme } from '../lib/theme/theme';
  import { languages, t, tParts } from '../lib/i18n/index.svelte';
  import type { Messages } from '../lib/i18n/types';
  import PaletteEditor from './PaletteEditor.svelte';
  import { save } from './save.svelte';

  const MIN_SIZE = 12;
  const MAX_SIZE = 24;

  const themes: { id: ThemeChoice; label: keyof Messages }[] = [
    { id: 'light', label: 'settings.theme.light' },
    { id: 'dark', label: 'settings.theme.dark' },
    { id: 'system', label: 'settings.theme.system' },
  ];
  const remoteChoices: { id: RemoteImagesChoice; label: keyof Messages }[] = [
    { id: 'ask', label: 'settings.remoteImages.ask' },
    { id: 'load', label: 'settings.remoteImages.load' },
    { id: 'block', label: 'settings.remoteImages.block' },
  ];

  let customOpen = $state(false);

  function update(patch: SettingsPatch) {
    save(patch);
  }

  // This window always wears the default palette (Ruling 158), so the preview shows the real one.
  const palette = $derived(settings.palettes[$resolvedTheme]);

  // A colour picker gives lower-case hex; the presets are upper-case.
  function isPicked(accent: (typeof ACCENTS)[number]): boolean {
    const { light, dark } = settings.palettes;
    return (
      light.accent.toUpperCase() === accent.light && dark.accent.toUpperCase() === accent.dark
    );
  }

  function pickAccent(accent: (typeof ACCENTS)[number]) {
    update({ palettes: { light: { accent: accent.light }, dark: { accent: accent.dark } } });
  }

  function setSize(value: string) {
    const size = Math.round(Number(value));
    if (!Number.isFinite(size)) return;
    update({ fontSize: Math.min(MAX_SIZE, Math.max(MIN_SIZE, size)) });
  }

  // A tag Lintel lacks works as Match system (Ruling 14), so it shows as that.
  function shownLanguage(setting: string): string {
    return languages().some((language) => language.tag === setting) ? setting : 'auto';
  }

  // A hand-edited font outside the list still shows, rather than a blank select.
  function withCurrent(fonts: FontChoice[], current: string): FontChoice[] {
    return fonts.some((f) => f.value === current) ? fonts : [...fonts, { family: current, value: current }];
  }
</script>

<div class="field">
  <h3 class="field-label" id="theme-label">{t('settings.theme.heading')}</h3>
  <div class="choices" role="group" aria-labelledby="theme-label">
    {#each themes as theme (theme.id)}
      <button
        type="button"
        class="choice"
        aria-pressed={settings.theme === theme.id}
        onclick={() => update({ theme: theme.id })}>{t(theme.label)}</button
      >
    {/each}
  </div>
</div>

<div class="field">
  <h3 class="field-label" id="accent-label">{t('settings.accent.heading')}</h3>
  <div class="choices accents" role="group" aria-labelledby="accent-label">
    {#each ACCENTS as accent (accent.name)}
      <button
        type="button"
        class="swatch"
        aria-label={t(accent.name)}
        title={t(accent.name)}
        aria-pressed={isPicked(accent)}
        style:--swatch={accent.light}
        style:--swatch-dark={accent.dark}
        onclick={() => pickAccent(accent)}
      ></button>
    {/each}
    <button
      type="button"
      class="choice"
      aria-expanded={customOpen}
      aria-controls="palette-editor"
      onclick={() => (customOpen = !customOpen)}>{t('settings.accent.custom')}</button
    >
  </div>
  {#if customOpen}
    <PaletteEditor />
  {/if}
</div>

<div class="grid2">
  <label class="field">
    <span class="field-label">{t('settings.readingFont')}</span>
    <select
      value={settings.readingFont}
      onchange={(e) => update({ readingFont: e.currentTarget.value })}
    >
      {#each withCurrent(READING_FONTS, settings.readingFont) as font (font.value)}
        <option value={font.value}>{font.family ?? t('settings.font.system')}</option>
      {/each}
    </select>
  </label>
  <label class="field">
    <span class="field-label">{t('settings.editorFont')}</span>
    <select
      value={settings.editorFont}
      onchange={(e) => update({ editorFont: e.currentTarget.value })}
    >
      {#each withCurrent(EDITOR_FONTS, settings.editorFont) as font (font.value)}
        <option value={font.value}>{font.family ?? t('settings.font.systemMono')}</option>
      {/each}
    </select>
  </label>
  <label class="field">
    <span class="field-label">{t('settings.languageLabel')}</span>
    <select
      value={shownLanguage(settings.ui.language)}
      onchange={(e) => update({ ui: { language: e.currentTarget.value } })}
    >
      <option value="auto">{t('settings.languageAuto')}</option>
      {#each languages() as language (language.tag)}
        <option value={language.tag} lang={language.tag}>{language.nativeName}</option>
      {/each}
    </select>
  </label>
</div>

<label class="field">
  <span class="field-label">{t('settings.textSize', { size: settings.fontSize })}</span>
  <input
    class="size"
    type="range"
    min={MIN_SIZE}
    max={MAX_SIZE}
    step="1"
    value={settings.fontSize}
    oninput={(e) => setSize(e.currentTarget.value)}
  />
</label>

<div class="field">
  <h3 class="field-label" id="preview-label">{t('settings.preview.heading')}</h3>
  <div
    class="preview"
    role="group"
    aria-labelledby="preview-label"
    style:background={palette.background}
    style:color={palette.text}
  >
    <div class="preview-title">{t('settings.preview.title')}</div>
    <div>
      {#each tParts('settings.preview.sample') as part, i (i)}{#if part.slot === 'strong'}<strong>{part.text}</strong
        >{:else if part.slot === 'link'}<span class="preview-link" style:color={palette.link}>{part.text}</span
        >{:else if part.slot === 'code'}<code style:background={palette.codeBackground}>{part.text}</code
        >{:else}{part.text}{/if}{/each}
    </div>
  </div>
</div>

<div class="field">
  <h3 class="field-label" id="remote-label">{t('settings.remoteImages.heading')}</h3>
  <div class="choices" role="group" aria-labelledby="remote-label">
    {#each remoteChoices as choice (choice.id)}
      <button
        type="button"
        class="choice"
        aria-pressed={settings.remoteImages === choice.id}
        onclick={() => update({ remoteImages: choice.id })}>{t(choice.label)}</button
      >
    {/each}
  </div>
</div>

<style>
  .accents {
    align-items: center;
    gap: 10px;
  }

  .swatch {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--swatch);
  }

  :global(:root[data-theme='dark']) .swatch {
    background: var(--swatch-dark);
  }

  .swatch[aria-pressed='true'] {
    border: 2px solid var(--bg);
    box-shadow: 0 0 0 2px var(--swatch);
  }

  :global(:root[data-theme='dark']) .swatch[aria-pressed='true'] {
    box-shadow: 0 0 0 2px var(--swatch-dark);
  }

  .size {
    max-width: 360px;
    accent-color: var(--accent);
  }

  .preview {
    padding: 16px 18px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-family: var(--font-read);
    font-size: var(--size-read);
    line-height: 1.6;
  }

  .preview-title {
    margin-bottom: 6px;
    font-size: 1.4em;
    font-weight: 700;
  }

  .preview-link {
    text-decoration: underline;
  }

  .preview code {
    padding: 1px 4px;
    border-radius: 4px;
    font-family: var(--font-edit);
    font-size: 0.9em;
  }
</style>
