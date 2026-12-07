import { getContext, setContext } from 'svelte';
import { readonly, writable } from 'svelte/store';

export type Urgency = 'polite' | 'assertive';

const regions = writable<Record<Urgency, string>>({ polite: '', assertive: '' });
/** What the Announcer's status (polite) and alert (assertive) regions hold. */
export const announced = readonly(regions);

// Each text with how many callers sent it, so one withdraw leaves another caller's copy.
type Texts = Map<string, number>;
const waiting: Record<Urgency, Texts> = { polite: new Map(), assertive: new Map() };
const shown: Record<Urgency, Texts> = { polite: new Map(), assertive: new Map() };
const timers: Partial<Record<Urgency, ReturnType<typeof setTimeout>>> = {};

function setRegion(urgency: Urgency, text: string) {
  regions.update((r) => ({ ...r, [urgency]: text }));
}

/**
 * Has a screen reader read `text`. The region empties now and fills a task later, so the
 * same text twice is read twice. Texts sent in one task are read together, each once (two
 * panes on one doc). Empty text withdraws what is waiting and empties the region.
 */
export function announce(text: string, urgency: Urgency = 'polite'): void {
  clearTimeout(timers[urgency]);
  setRegion(urgency, '');
  shown[urgency].clear();
  if (text === '') {
    waiting[urgency].clear();
    return;
  }
  waiting[urgency].set(text, (waiting[urgency].get(text) ?? 0) + 1);
  timers[urgency] = setTimeout(() => {
    shown[urgency] = waiting[urgency];
    waiting[urgency] = new Map();
    setRegion(urgency, [...shown[urgency].keys()].join(' '));
  }, 0);
}

/** Takes back one copy of `text`: unread, it is not read; shown alone, the region empties. */
export function withdraw(text: string, urgency: Urgency = 'polite'): void {
  if (takeOne(waiting[urgency], text)) {
    if (waiting[urgency].size === 0) clearTimeout(timers[urgency]);
  } else if (takeOne(shown[urgency], text) && shown[urgency].size === 0) {
    setRegion(urgency, '');
  }
}

function takeOne(texts: Texts, text: string): boolean {
  const count = texts.get(text);
  if (count === undefined) return false;
  if (count > 1) texts.set(text, count - 1);
  else texts.delete(text);
  return true;
}

const PANE_SHOWN = Symbol('pane shown');

/** For a pane: whether it shows, so what its children announce waits while it is hidden. */
export function setPaneShown(isShown: () => boolean): void {
  setContext(PANE_SHOWN, isShown);
}

/** Whether the pane around this component shows; true outside a pane. */
export function paneShown(): () => boolean {
  return getContext<(() => boolean) | undefined>(PANE_SHOWN) ?? (() => true);
}

