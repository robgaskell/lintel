<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Compartment, type Extension } from '@codemirror/state';
  import { EditorView } from '@codemirror/view';
  import type { DocState } from '../docs/store.svelte';
  import { closeFollower, followDoc } from './docState';
  import { editorExtensions } from './setup';

  // Edits reach `doc.text` through the document state, which every view of the doc shares.
  let {
    doc,
    name,
    onReady,
    extensions = [],
  }: {
    doc: DocState;
    name: string; // the accessible name; follows a rename without a remount
    onReady?: (view: EditorView) => void;
    extensions?: Extension;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | undefined;
  const nameCompartment = new Compartment();
  const nameAttribute = (label: string) => EditorView.contentAttributes.of({ 'aria-label': label });

  onMount(() => {
    const initial = nameCompartment.of(nameAttribute(untrack(() => name)));
    const mounted = followDoc(doc, host, [editorExtensions(), extensions, initial]);
    view = mounted;
    onReady?.(mounted);
    return () => {
      closeFollower(mounted);
      view = undefined;
    };
  });

  $effect(() => {
    const label = name;
    if (view && view.contentDOM.getAttribute('aria-label') !== label) {
      view.dispatch({ effects: nameCompartment.reconfigure(nameAttribute(label)) });
    }
  });
</script>

<div class="editor" bind:this={host}></div>

<style>
  .editor {
    height: 100%;
    min-height: 0;
  }
</style>
