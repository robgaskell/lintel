import type { DockviewGroupPanel } from 'dockview-core';
import { plural } from '../i18n/index.svelte';

const counted = new WeakSet<DockviewGroupPanel>();

/**
 * Makes the group's overflow button count, and list, every tab in the group. dockview's own
 * count is the tabs not wholly in view, so it changed as the strip scrolled.
 */
export function countAllTabs(group: DockviewGroupPanel): void {
  if (counted.has(group)) return;
  counted.add(group);
  const strip = group.model.tabsListElement;
  // Only while the strip overflows: dockview shows the button whenever a tab is forced.
  group.model.header.setForcedOverflow(
    () => strip.scrollWidth > strip.clientWidth || strip.scrollHeight > strip.clientHeight,
  );
  // dockview rebuilds the button, and rewrites its number, with no event to hook.
  const actions = group.element.querySelector('.dv-right-actions-container');
  if (actions) new MutationObserver(() => nameOverflowButton(group)).observe(actions, { childList: true, subtree: true });
  nameOverflowButton(group);
}

export function nameOverflowButton(group: DockviewGroupPanel): void {
  const button = group.element.querySelector('.dv-tabs-overflow-dropdown-root');
  if (!button) return;
  const name = plural('a11y.tabCount', group.panels.length);
  // Attributes are not observed, so this does not call itself again.
  button.setAttribute('role', 'button');
  button.setAttribute('aria-label', name);
}
