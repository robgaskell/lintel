import { announce, paneShown, withdraw, type Urgency } from './announce';

/**
 * Announces `text()` while it is set and the pane shows, and withdraws it when either ends
 * or the caller goes. Call during component setup. The same text again is not read again.
 */
export function announceWhile(text: () => string | null, urgency: Urgency = 'polite'): void {
  const shown = paneShown();
  const spoken = $derived(text());
  $effect(() => {
    const said = spoken;
    if (!said || !shown()) return;
    announce(said, urgency);
    return () => withdraw(said, urgency);
  });
}
