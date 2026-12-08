<script lang="ts">
  import { settings, type Palette } from '../lib/settings/settings.svelte';
  import {
    DEFAULT_PALETTES,
    PAIR_INPUTS,
    paletteProblems,
    problemSentence,
    type ContrastProblem,
    type ResolvedTheme,
  } from '../lib/theme/theme';
  import { t, tParts } from '../lib/i18n/index.svelte';
  import type { Messages } from '../lib/i18n/types';
  import { save } from './save.svelte';

  const themes: { id: ResolvedTheme; heading: keyof Messages }[] = [
    { id: 'light', heading: 'settings.palette.lightHeading' },
    { id: 'dark', heading: 'settings.palette.darkHeading' },
  ];
  const colours: { key: keyof Palette; label: keyof Messages }[] = [
    { key: 'background', label: 'settings.palette.background' },
    { key: 'text', label: 'settings.palette.text' },
    { key: 'accent', label: 'settings.palette.accent' },
    { key: 'link', label: 'settings.palette.link' },
    { key: 'codeBackground', label: 'settings.palette.codeBackground' },
  ];

  function setColour(theme: ResolvedTheme, key: keyof Palette, value: string) {
    save({ palettes: { [theme]: { [key]: value.toUpperCase() } } });
  }

  const LIST_DELAY_MS = 500;

  function currentProblems(): Record<ResolvedTheme, ContrastProblem[]> {
    return {
      light: paletteProblems(settings.palettes.light, 'light'),
      dark: paletteProblems(settings.palettes.dark, 'dark'),
    };
  }

  // The macOS colour panel fires input all through a drag, so the list (a live region)
  // follows only once the colours stop changing; saving does not wait (Ruling 85).
  let shown = $state(currentProblems());
  $effect(() => {
    const next = currentProblems();
    const timer = setTimeout(() => (shown = next), LIST_DELAY_MS);
    return () => clearTimeout(timer);
  });

  // The accent is chosen with the swatches, so it is kept (Ruling 162).
  function restoreDefaults(theme: ResolvedTheme) {
    const { background, text, link, codeBackground } = DEFAULT_PALETTES[theme];
    save({ palettes: { [theme]: { background, text, link, codeBackground } } });
  }
</script>

<div class="palette-editor" id="palette-editor">
  {#each themes as theme (theme.id)}
    {@const p = settings.palettes[theme.id]}
    {@const problems = shown[theme.id]}
    {@const weak = new Set(problems.flatMap((problem) => PAIR_INPUTS[problem.pair]))}
    {@const list = `palette-${theme.id}-problems`}
    {@const leadIn = `palette-${theme.id}-problems-lead-in`}
    <div class="palette" role="group" aria-labelledby="palette-{theme.id}">
      <h4 class="field-label" id="palette-{theme.id}">{t(theme.heading)}</h4>
      <div class="sample" style:background={p.background} style:color={p.text} style:border-color={p.accent}>
        {#each tParts('settings.palette.sample') as part, i (i)}{#if part.slot === 'link'}<span style:color={p.link}
              >{part.text}</span
            >{:else if part.slot === 'code'}<code style:background={p.codeBackground}>{part.text}</code
            >{:else}{part.text}{/if}{/each}
      </div>
      {#each colours as colour (colour.key)}
        {@const id = `colour-${theme.id}-${colour.key}`}
        <div class="colour">
          <input
            {id}
            type="color"
            value={settings.palettes[theme.id][colour.key].toLowerCase()}
            aria-describedby={weak.has(colour.key) ? `${leadIn} ${list}` : undefined}
            oninput={(e) => setColour(theme.id, colour.key, e.currentTarget.value)}
          />
          <label for={id}>{t(colour.label)}</label>
        </div>
      {/each}
      <!-- Always in the page, so screen readers hear the lead-in and list when they change
           (spec item 7). Atomic, so a change reads the lead-in too, not just the new line.
           No empty list: some screen readers read "list, 0 items". -->
      <div class="problems" role="status" aria-atomic="true">
        {#if problems.length > 0}
          <p id={leadIn}>{t('theme.paletteProblemsLeadIn')}</p>
          <ul id={list}>
            {#each problems as problem (problem.pair)}
              <li>{problemSentence(problem)}</li>
            {/each}
          </ul>
        {/if}
      </div>
      <button type="button" class="choice" onclick={() => restoreDefaults(theme.id)}
        >{t('settings.palette.restore')}</button
      >
    </div>
  {/each}
</div>

<style>
  .palette-editor {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 16px;
    padding: 14px;
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .palette {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }

  .sample {
    padding: 6px 10px;
    border: 1px solid;
    border-radius: 6px;
  }

  .sample code {
    padding: 1px 4px;
    border-radius: 4px;
  }

  .colour {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
  }

  input[type='color'] {
    width: 36px;
    height: 26px;
    padding: 0 2px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--bg);
  }

  /* Takes back the group's gap while empty; display: none would stop it being a live region. */
  .problems:not(:has(li)) {
    margin-top: -8px;
  }

  .problems p {
    margin: 0 0 2px;
    font-size: 12px;
  }

  .problems ul {
    margin: 0;
    padding-left: 18px;
    font-size: 12px;
  }
</style>
