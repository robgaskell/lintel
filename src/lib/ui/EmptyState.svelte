<script module lang="ts">
  /** The Open a file button under `root`, if an empty window shows one. */
  export function openFileButton(root: ParentNode): HTMLElement | null {
    return root.querySelector<HTMLElement>('.empty-state .open-file');
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { homeDir } from '@tauri-apps/api/path';
  import { currentPlatform, isMac } from '../os/platform';
  import { shortHome } from '../files/paths';
  import { t, tParts } from '../i18n/index.svelte';

  let {
    recent,
    onOpen,
    onNew,
    onOpenRecent,
  }: {
    recent: string[]; // newest first
    onOpen: () => void;
    onNew: () => void;
    onOpenRecent: (path: string) => void;
  } = $props();

  const mac = isMac();
  const platform = currentPlatform();
  let openButton = $state<HTMLButtonElement>();
  let home = $state('');

  onMount(() => {
    homeDir()
      .then((path) => (home = path))
      .catch((err) => console.error('Could not find the home folder:', err));
  });

  // Checked a tick after mount: the last tab's pane, which may hold focus, leaves the page
  // after its doc leaves the store (Ruling 31). Focus on a control still in the page stays.
  onMount(() => {
    const timer = setTimeout(() => {
      const focused = document.activeElement;
      if (!focused || focused === document.body) openButton?.focus();
    }, 0);
    return () => clearTimeout(timer);
  });

  function split(path: string): { name: string; folder: string } {
    const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return { name: path.slice(cut + 1), folder: path.slice(0, Math.max(cut, 0)) };
  }
</script>

<div class="empty-state">
  <h1 class="visually-hidden">{t('a11y.emptyWindowHeading')}</h1>
  <div class="card">
    <!-- One entry, so a translation can put the two buttons in its own order (Ruling 40). -->
    <p class="lead">
      {#each tParts('window.openOrCreate', { mod: t(mac ? 'keys.cmd' : 'keys.ctrl') }) as part, i (i)}{#if part.slot === 'open'}<button
            type="button"
            class="link open-file"
            bind:this={openButton}
            onclick={onOpen}>{part.text}</button
          >{:else if part.slot === 'create'}<button type="button" class="link" onclick={onNew}>{part.text}</button
          >{:else}{part.text}{/if}{/each}
    </p>
    {#if recent.length > 0}
      <h2>{t('window.recent')}</h2>
      <ul>
        {#each recent as path (path)}
          {@const { name, folder } = split(path)}
          <li>
            <button type="button" class="recent" title={path} onclick={() => onOpenRecent(path)}>
              <span class="name">{name}</span>
              <span class="folder">{shortHome(folder, home, platform)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</div>

<style>
  .empty-state {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: var(--editor-bg);
    color: var(--muted-strong);
  }

  /* Out of flow, so the centred card does not move. */
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .card {
    width: min(420px, 100%);
  }

  .lead {
    margin: 0;
    font-size: 15px;
    text-align: center;
  }

  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }

  h2 {
    margin: 28px 0 6px;
    padding: 0 10px;
    color: var(--muted-strong);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .recent {
    display: flex;
    width: 100%;
    gap: 8px;
    align-items: baseline;
    padding: 6px 10px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .recent:hover {
    background: var(--toolbar-hover);
  }

  .name {
    flex: none;
    font-weight: 600;
  }

  .folder {
    overflow: hidden;
    color: var(--muted-strong);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .link:focus-visible,
  .recent:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }
</style>
