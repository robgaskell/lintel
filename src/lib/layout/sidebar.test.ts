import { beforeEach, describe, expect, it } from 'vitest';
import {
  maxSidebarWidth,
  MIN_WIDTH,
  resetSidebarWidth,
  restoreSidebarWidth,
  setSidebarWidth,
  shownSidebarWidth,
  sidebar,
} from './sidebar.svelte';

beforeEach(() => {
  sidebar.width = 210;
});

describe('sidebar width (v0.2 item 8)', () => {
  it('starts visible, unfolded, in Outline, with no folder, at 210 px', () => {
    expect({ ...sidebar }).toEqual({ visible: true, folded: false, width: 210, mode: 'outline', folder: null });
  });

  it('clamps a dragged width to 160-480 and rounds it', () => {
    setSidebarWidth(300.6);
    expect(sidebar.width).toBe(301);
    setSidebarWidth(1000);
    expect(sidebar.width).toBe(480);
    setSidebarWidth(20);
    expect(sidebar.width).toBe(160);
  });

  it('ignores a width that is not a number', () => {
    setSidebarWidth(300);
    setSidebarWidth(Number.NaN);
    expect(sidebar.width).toBe(300);
  });

  it('resets to 210 px', () => {
    setSidebarWidth(400);
    resetSidebarWidth();
    expect(sidebar.width).toBe(210);
  });

  it.each([
    ['missing', undefined],
    ['above 480', 600],
    ['below 160', 100],
    ['not whole', 250.5],
    ['not a number', 'x'],
  ])('restores 210 for a saved width that is %s', (_, saved) => {
    expect(restoreSidebarWidth(saved)).toBe(210);
  });

  it('restores a saved whole width inside 160-480 as it is', () => {
    expect(restoreSidebarWidth(300)).toBe(300);
    expect(restoreSidebarWidth(160)).toBe(160);
    expect(restoreSidebarWidth(480)).toBe(480);
  });
});

describe('shown sidebar width (Ruling 15 of the v0.2 ledger)', () => {
  it.each([
    [480, 480, 160],
    [480, 600, 280],
    [250, 600, 250],
    [480, 800, 480],
    [480, 1200, 480],
    [300, 400, 160],
  ])('shows a saved %i px column at %i px of window as %i px', (saved, windowWidth, shown) => {
    expect(shownSidebarWidth(saved, windowWidth)).toBe(shown);
  });
});

describe('the widest the sidebar can be (Ruling 101)', () => {
  it.each([
    [1200, 480],
    [800, 480],
    [600, 280],
    [480, 160],
    [300, 160],
  ])('is %i px of window less the 320 px the tabs keep, within 160-480: %i px', (windowWidth, widest) => {
    expect(maxSidebarWidth(windowWidth)).toBe(widest);
  });

  it('is never below the narrowest, 160 px', () => {
    expect(MIN_WIDTH).toBe(160);
  });
});
