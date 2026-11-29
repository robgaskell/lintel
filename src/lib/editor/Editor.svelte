<script lang="ts">
  import { onMount } from 'svelte';
  import type { Extension } from '@codemirror/state';
  import type { EditorView } from '@codemirror/view';
  import type { DocState } from '../docs/store.svelte';
  import { closeFollower, followDoc } from './docState';
  import { editorExtensions } from './setup';

  // Edits reach `doc.text` through the document state, which every view of the doc shares.
  let {
    doc,
    onReady,
    extensions = [],
  }: {
    doc: DocState;
    onReady?: (view: EditorView) => void;
    extensions?: Extension;
  } = $props();

  let host: HTMLDivElement;

  onMount(() => {
    const view = followDoc(doc, host, [editorExtensions(), extensions]);
    onReady?.(view);
    return () => closeFollower(view);
  });
</script>

<div class="editor" bind:this={host}></div>

<style>
  .editor {
    height: 100%;
    min-height: 0;
  }
</style>
