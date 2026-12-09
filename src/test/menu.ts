import { vi } from 'vitest';
import type { MenuHandlers } from '../lib/os/menu';

/** A menu entry, as the tests read it. */
export type Entry = {
  id?: string;
  text?: string;
  enabled?: boolean;
  accelerator?: string;
  item?: unknown;
  items?: Entry[];
  action?: (id?: string) => void;
};

/** Every handler a vi.fn(). Typed as MenuHandlers, so a handler added there fails svelte-check here. */
export function handlers(): MenuHandlers {
  return {
    quit: vi.fn(),
    newDoc: vi.fn(),
    open: vi.fn(),
    openRecent: vi.fn(),
    openRecentFolder: vi.fn(async () => {}),
    clearRecent: vi.fn(),
    save: vi.fn(),
    saveAs: vi.fn(),
    closeTab: vi.fn(),
    setMode: vi.fn(),
    toggleSidebar: vi.fn(),
    showFiles: vi.fn(),
    showOutline: vi.fn(),
    toggleToolbar: vi.fn(),
    print: vi.fn(),
    exportPdf: vi.fn(),
    exportHtml: vi.fn(),
    exportDocx: vi.fn(),
    openSettings: vi.fn(),
    nextTab: vi.fn(),
    previousTab: vi.fn(),
    split: vi.fn(),
    tabAction: vi.fn(),
    openNotices: vi.fn(),
    openGithub: vi.fn(),
    focusNextArea: vi.fn(),
    focusPreviousArea: vi.fn(),
    openFolder: vi.fn(async () => {}),
    closeFolder: vi.fn(),
  };
}

/** The entries and every submenu entry under them, in menu order. */
export function flatten(entries: readonly unknown[]): Entry[] {
  return (entries as Entry[]).flatMap((e) => [e, ...flatten(e.items ?? [])]);
}

export function byId(entries: readonly unknown[], id: string): Entry {
  const found = flatten(entries).find((e) => e.id === id);
  if (!found) throw new Error(`no menu item ${id}`);
  return found;
}
