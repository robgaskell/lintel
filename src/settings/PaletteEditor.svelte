<script lang="ts">
  import { settings, type Palette } from '../lib/settings/settings.svelte';
  import {
    DEFAULT_PALETTES,
    PAIR_INPUTS,
    paletteProblems,
    type ContrastProblem,
    type ResolvedTheme,
  } from '../lib/theme/theme';
  import { paletteProblemsLeadIn, problemSentence } from '../lib/theme/strings';
  import { save } from './save.svelte';

  const themes: { id: ResolvedTheme; label: string }[] = [
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ];
  const colours: { key: keyof Palette; label: string }[] = [
    { key: 'background', label: 'Background' },
    { key: 'text', label: 'Text' },
    { key: 'accent', label: 'Accent' },
    { key: 'link', label: 'Link' },
    { key: 'codeBackground', label: 'Code background' },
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
      <span class="field-label" id="palette-{theme.id}">{theme.label} palette</span>
      <div class="sample" style:background={p.background} style:color={p.text} style:border-color={p.accent}>
        Text, a <span style:color={p.link}>link</span> and
        <code style:background={p.codeBackground}>code</code>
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
          <label for={id}>{colour.label}</label>
        </div>
      {/each}
      <!-- Always in the page, so screen readers hear the lead-in and list when they change
           (spec item 7). Atomic, so a change reads the lead-in too, not just the new line.
           No empty list: some screen readers read "list, 0 items". -->
      <div class="problems" role="status" aria-atomic="true">
        {#if problems.length > 0}
          <p id={leadIn}>{paletteProblemsLeadIn}</p>
          <ul id={list}>
            {#each problems as problem (problem.pair)}
              <li>{problemSentence(problem)}</li>
            {/each}
          </ul>
        {/if}
      </div>
      <button type="button" class="choice" onclick={() => restoreDefaults(theme.id)}
        >Restore default colours</button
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
