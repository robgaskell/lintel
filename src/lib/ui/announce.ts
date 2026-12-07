import { readonly, writable } from 'svelte/store';

export type Urgency = 'polite' | 'assertive';

const regions = writable<Record<Urgency, string>>({ polite: '', assertive: '' });
/** What the Announcer's status (polite) and alert (assertive) regions hold. */
export const announced = readonly(regions);

const waiting: Record<Urgency, string[]> = { polite: [], assertive: [] };
const timers: Partial<Record<Urgency, ReturnType<typeof setTimeout>>> = {};

/**
 * Has a screen reader read `text`. The region empties now and fills a task later, so the
 * same text twice is read twice. Texts sent in one task are read together, each once (two
 * panes on one doc). Empty text withdraws what is waiting and empties the region.
 */
export function announce(text: string, urgency: Urgency = 'polite'): void {
  clearTimeout(timers[urgency]);
  regions.update((r) => ({ ...r, [urgency]: '' }));
  if (text === '') {
    waiting[urgency] = [];
    return;
  }
  if (!waiting[urgency].includes(text)) waiting[urgency].push(text);
  timers[urgency] = setTimeout(() => {
    const joined = waiting[urgency].join(' ');
    waiting[urgency] = [];
    regions.update((r) => ({ ...r, [urgency]: joined }));
  }, 0);
}
