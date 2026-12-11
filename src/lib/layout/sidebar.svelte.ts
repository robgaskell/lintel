export const MIN_WIDTH = 160;
const MAX_WIDTH = 480;
const DEFAULT_WIDTH = 210;
// The tab groups keep at least this much of the window.
const MIN_DOCK_WIDTH = 320;

export type SidebarMode = 'files' | 'outline';

export interface SidebarState {
  visible: boolean;
  folded: boolean;
  width: number; // one width for both modes
  mode: SidebarMode;
  folder: string | null; // the open folder
}

/**
 * This window's sidebar. Each window has its own webview, so module state is per window.
 * Persisted as WindowSession.sidebarVisible, sidebarFolded, sidebarWidth and sidebarMode.
 */
export const sidebar: SidebarState = $state({
  visible: true,
  folded: false,
  width: DEFAULT_WIDTH,
  mode: 'outline',
  folder: null,
});

/** The width a drag of the edge asks for, clamped to 160-480 px and rounded. */
export function setSidebarWidth(px: number): void {
  if (!Number.isFinite(px)) return;
  sidebar.width = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, px)));
}

export function resetSidebarWidth(): void {
  sidebar.width = DEFAULT_WIDTH;
}

/** The width to show: the saved one, narrowed to leave the tabs 320 px, but never below 160. */
export function shownSidebarWidth(saved: number, windowWidth: number): number {
  return Math.max(MIN_WIDTH, Math.min(saved, windowWidth - MIN_DOCK_WIDTH));
}

/** The widest the sidebar can show: 480 px, less in a window that must leave the tabs 320 px. */
export function maxSidebarWidth(windowWidth: number): number {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, windowWidth - MIN_DOCK_WIDTH));
}

/** A saved width is kept only as a whole number of px in range; a v0.1.0 session has none. */
export function restoreSidebarWidth(saved: unknown): number {
  return typeof saved === 'number' && Number.isInteger(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH
    ? saved
    : DEFAULT_WIDTH;
}

/** An unknown or missing mode starts in Outline, so an upgrader sees what they had. */
export function restoreSidebarMode(saved: unknown): SidebarMode {
  return saved === 'files' ? 'files' : 'outline';
}

/** Set by revealSidebar; WindowSidebar.svelte focuses the mode's stop once drawn, then clears it. */
export const sidebarFocus = $state({ wanted: false });

/** Shows, unfolds and selects `mode`, then moves focus to that mode's stop (spec item 3). */
export function revealSidebar(mode: SidebarMode): void {
  showSidebar(mode);
  sidebarFocus.wanted = true;
}

/** As revealSidebar, but focus stays put: an open from outside never takes it (Ruling 79). */
export function showSidebar(mode: SidebarMode): void {
  sidebar.visible = true;
  sidebar.folded = false;
  sidebar.mode = mode;
}

/** True while the sidebar is shown, unfolded, in `mode`. */
export function sidebarShows(mode: SidebarMode): boolean {
  return sidebar.visible && !sidebar.folded && sidebar.mode === mode;
}

export function setSidebarFolded(folded: boolean): void {
  sidebar.folded = folded;
}
