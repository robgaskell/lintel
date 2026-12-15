import { SvelteMap } from 'svelte/reactivity';
import type { Heading } from '../render/markdown';

/** What the window's one outline panel shows for a view; its pane keeps it current. */
export interface OutlineSource {
  readonly headings: Heading[];
  readonly activeLine: number;
  pick(heading: Heading): void;
}

/** Keyed by panel id, so each view has its own. The outline shows the active panel's entry (Ruling 181). */
export const outlineSources: Map<string, OutlineSource> = new SvelteMap();
