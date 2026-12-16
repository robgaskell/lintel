import {
  createDockview,
  type DockviewApi,
  type DockviewGroupDropLocation,
  type DockviewGroupPanel,
  type IContentRenderer,
  type ITabRenderer,
  type PanelTransfer,
  type Position,
  type SerializedDockview,
} from 'dockview-core';
import { mount, unmount } from 'svelte';
import { EditorView } from '@codemirror/view';
import {
  closeDocWithPrompt,
  confirmCloseAll,
  docs,
  handoffsSettled,
  removeDoc,
  type DocState,
} from '../docs/store.svelte';
import { setStartTopLine, topLineOf } from '../docs/cursor.svelte';
import { docIdOfPanel, nextViewPanelId, viewPanelId } from '../editor/views';
import { resolvedTheme, type ResolvedTheme } from '../theme/theme';
import { t } from '../i18n/index.svelte';
import DocPane, { PANE_MOVED, readFocusTarget } from './DocPane.svelte';
import Tab from './Tab.svelte';
import { attachTabMenu, tabPanelId } from './tabMenu';
import { countAllTabs, nameOverflowButton } from './tabCount';
import './vendor/dockview.css';
import './workspace.css';

// Only the doc id goes in params: dockview serialises params into the saved layout.
interface PanelParams {
  docId: string;
}

type GridNode =
  | { type: 'branch'; data: GridNode[] }
  | { type: 'leaf'; data: { views: string[]; activeView?: string } };

const COMPONENT = 'doc';

export interface ScreenPoint {
  x: number;
  y: number;
}

function outsideWindow(e: PointerEvent): boolean {
  return e.clientX < 0 || e.clientY < 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight;
}

function dockTheme(theme: ResolvedTheme) {
  return { name: `lintel-${theme}`, className: `dockview-theme-${theme} lintel-dock` };
}

/**
 * The tabbed editor groups of one window. Each panel is a view of an open doc; a doc's first
 * view has the doc id as its panel id (see viewPanelId).
 */
export class Workspace {
  private readonly api: DockviewApi;
  // By panel id.
  private readonly panes = new Map<string, HTMLElement>();
  // By doc id.
  private readonly closing = new Map<string, Promise<boolean>>();
  private readonly lastActivePanel = new Map<string, string>();
  private readonly focusListener: { dispose(): void };
  private readonly moveListener: { dispose(): void };
  private readonly groupsListener: { dispose(): void };
  private readonly overlayListener: { dispose(): void };
  private readonly dropListener: { dispose(): void };
  private readonly dragListeners: { dispose(): void }[];
  private readonly stopTheme: () => void;
  private readonly detachTabMenu: () => void;
  private readonly onKeydown = (e: KeyboardEvent) => this.closeTabFromKeyboard(e);
  private readonly onClick = (e: MouseEvent) => this.selectTabOnClick(e);
  private readonly onPointerDown = (e: PointerEvent) => {
    this.trackPress(e);
    this.activateGroupUnderPointer(e);
  };
  private readonly onDragKey = (e: KeyboardEvent) => this.cancelDragOnEscape(e);
  private readonly onWindowBlur = () => this.cancelDrag();
  // Ctrl+click on macOS: the native tab menu can take the release.
  private readonly onContextMenu = () => this.cancelDrag();
  private readonly onPointerMove = (e: PointerEvent) => {
    // No button held: the release was lost.
    if (e.pointerId === this.pressPointerId && e.buttons === 0) this.cancelDrag();
  };
  private readonly onPointerEnd = (e: PointerEvent) => this.endPress(e);
  private readonly dragOutsideListeners = new Set<(panelId: string, screen: ScreenPoint) => void>();
  private sorting = false;
  private pointerActivating = false;
  // The pointer pressed on a tab or group strip, until released. dockview drags once it moves 5 px.
  private pressPointerId: number | null = null;
  // dockview's drag once past its threshold. panelId is null for a whole group, which never
  // leaves the window (Ruling 42).
  private drag: { panelId: string | null } | null = null;

  constructor(private readonly el: HTMLElement) {
    this.api = createDockview(el, {
      theme: dockTheme('light'),
      disableFloatingGroups: true,
      // On macOS, Tauri's file-drop handler keeps HTML5 drag events from the page.
      dndStrategy: 'pointer',
      defaultTabComponent: COMPONENT,
      createComponent: () => this.createPane(),
      createTabComponent: () => this.createTab(),
      // dockview reads these at each announcement, so they follow a language change. Lintel
      // floats, pops out and maximizes nothing, and draws its own tabs, so only these two show.
      messages: {
        panelOpened: (title) => t('a11y.tabOpened', { title }),
        panelClosed: (title) => t('a11y.tabClosed', { title }),
      },
    });
    this.focusListener = this.api.onDidActivePanelChange((e) => {
      if (!e.panel) return;
      this.lastActivePanel.set(docIdOfPanel(e.panel.id), e.panel.id);
      if (!this.pointerActivating) this.focusShownView(e.panel.id);
    });
    // Dockview's own overlay colours (drag targets, scrollbars) follow the app theme.
    this.stopTheme = resolvedTheme.subscribe((theme) => this.api.updateOptions({ theme: dockTheme(theme) }));
    this.moveListener = this.api.onDidMovePanel((e) => {
      // A drag or a drop into a group can put an unpinned tab left of a pinned one.
      this.sortPinnedFirst(e.panel.group);
      // The pane left the page during the move, which reset its scroll and took its focus.
      this.panes.get(e.panel.id)?.querySelector('[data-doc-pane]')?.dispatchEvent(new Event(PANE_MOVED));
      if (!this.sorting) this.focusShownView(e.panel.id);
    });
    // A move can make a group without onDidAddGroup, but never without a layout change.
    this.groupsListener = this.api.onDidLayoutChange(() => this.api.groups.forEach(countAllTabs));
    // A group never shows two views of one doc (spec Non-goals). Refusing the overlay keeps the
    // drop zone from lighting up; refusing the drop as well is the backup.
    this.overlayListener = this.api.onWillShowOverlay((e) => {
      if (this.dropShowsTwice(e.getData(), e.group, e.kind, e.position)) e.preventDefault();
    });
    this.dropListener = this.api.onWillDrop((e) => {
      if (this.dropShowsTwice(e.getData(), e.group, e.kind, e.position)) e.preventDefault();
    });
    this.dragListeners = [
      this.api.onWillDragPanel((e) => this.trackDrag(e.nativeEvent, e.panel.id)),
      this.api.onWillDragGroup((e) => this.trackDrag(e.nativeEvent, null)),
    ];
    window.addEventListener('keydown', this.onDragKey, true);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('contextmenu', this.onContextMenu, true);
    window.addEventListener('pointermove', this.onPointerMove, true);
    window.addEventListener('pointerup', this.onPointerEnd);
    window.addEventListener('pointercancel', this.onPointerEnd);
    // Capture phase, so this runs before dockview's own tab-list key handler.
    el.addEventListener('keydown', this.onKeydown, true);
    el.addEventListener('click', this.onClick);
    el.addEventListener('pointerdown', this.onPointerDown);
    this.detachTabMenu = attachTabMenu(el, this);
  }

  /** Adds the doc's first view, or activates the view it has. `referenceId` is a panel id. */
  openDoc(doc: DocState, opts?: { referenceId?: string; direction?: 'right' | 'below' }): void {
    if (this.panelIdsOf(doc.id).length > 0) {
      this.activateDoc(doc.id);
      return;
    }
    const params: PanelParams = { docId: doc.id };
    this.api.addPanel({
      id: viewPanelId(doc.id, 1),
      component: COMPONENT,
      title: doc.title,
      params,
      position: opts?.referenceId
        ? { referencePanel: opts.referenceId, direction: opts.direction ?? 'within' }
        : undefined,
    });
  }

  activate(panelId: string): void {
    this.api.getPanel(panelId)?.api.setActive();
    // Re-activating the active panel fires no event, but its shown view should still get focus.
    this.focusShownView(panelId);
  }

  /** Activates the doc's most recently active view, for callers that hold a doc id. */
  activateDoc(docId: string): void {
    const panelId = this.recentViewOf(docId);
    if (panelId !== undefined) this.activate(panelId);
  }

  /**
   * Closes one view. While the doc has another view open, only this one goes, with no prompt;
   * the last view closes the doc as closeDoc does (spec item 12).
   */
  closeView(panelId: string): Promise<boolean> {
    const docId = docIdOfPanel(panelId);
    const keepFocus = this.keepTabFocus(panelId);
    let closing: Promise<boolean>;
    if (!this.panelIdsOf(docId).some((other) => other !== panelId)) closing = this.closeDoc(docId);
    else {
      this.removePanels([panelId]);
      closing = Promise.resolve(true);
    }
    return closing.then((closed) => {
      if (closed) keepFocus();
      return closed;
    });
  }

  // Closing the active tab moves focus through the activation event. Closing another tab that has
  // keyboard focus would drop it to body, so the tab taking its place gets it (Ruling 38).
  private keepTabFocus(panelId: string): () => void {
    const panel = this.api.getPanel(panelId);
    if (!panel || panelId === this.activePanelId() || !this.tabElement(panelId)?.contains(document.activeElement)) {
      return () => {};
    }
    const siblings = panel.group.panels;
    const index = siblings.indexOf(panel);
    const neighbour = (siblings[index + 1] ?? siblings[index - 1])?.id;
    return () => {
      const tab = neighbour ? this.tabElement(neighbour) : null;
      const active = this.activePanelId();
      if (tab) tab.focus();
      else if (active) this.focusShownView(active);
    };
  }

  private tabElement(panelId: string): HTMLElement | null {
    for (const tab of this.el.querySelectorAll<HTMLElement>('.lintel-tab')) {
      if (tab.dataset.panelId === panelId) return tab.closest<HTMLElement>('.dv-tab');
    }
    return null;
  }

  /** Closes every view of the doc. False when the user cancels the prompt or the save fails; the tabs stay. */
  closeDoc(docId: string): Promise<boolean> {
    // A doc already gone, as one handed to another window, leaves its tabs at once.
    if (!docs.has(docId)) {
      this.removeViews(docId);
      return Promise.resolve(true);
    }
    const running = this.closing.get(docId);
    if (running) return running;
    const promise = this.runClose(docId).finally(() => this.closing.delete(docId));
    this.closing.set(docId, promise);
    return promise;
  }

  /** Pinned tabs sort to the left of their group, keeping their relative order, in each group the doc is in. */
  setPinned(docId: string, pinned: boolean): void {
    const doc = docs.get(docId);
    if (!doc) return;
    doc.pinned = pinned;
    for (const panelId of this.panelIdsOf(docId)) {
      const panel = this.api.getPanel(panelId);
      if (panel) this.sortPinnedFirst(panel.group);
    }
  }

  /**
   * Closes the other unpinned tabs in the group of `panelId`, after one round of prompts
   * (Rulings 166, 172). Each tab closes as closeView does.
   */
  closeOthers(panelId: string): Promise<void> {
    return this.closeUnpinned(this.groupPanelIds(panelId).filter((other) => other !== panelId));
  }

  /** Closes the unpinned tabs on one side of `panelId` in its group's tab strip, as closeOthers does. */
  closeToSide(panelId: string, side: 'left' | 'right'): Promise<void> {
    return this.closeUnpinned(this.panelIdsToSide(panelId, side));
  }

  /** The tabs on one side of `panelId` in its group's tab strip, pinned ones included. */
  panelIdsToSide(panelId: string, side: 'left' | 'right'): string[] {
    const ids = this.groupPanelIds(panelId);
    const at = ids.indexOf(panelId);
    if (at < 0) return [];
    return side === 'left' ? ids.slice(0, at) : ids.slice(at + 1);
  }

  /** Closes the unpinned tabs in the group of `panelId`, or of the active tab, as closeOthers does. */
  closeAll(panelId?: string): Promise<void> {
    return this.closeUnpinned(this.groupPanelIds(panelId));
  }

  /**
   * Keeps the tab where it is and opens another view of its doc in a new group on that side,
   * also for a lone tab (spec item 11). Returns the new view's panel id, or null when the tab
   * has gone, as when it closed while its tab menu was open.
   */
  split(panelId: string, direction: 'right' | 'below'): string | null {
    return this.openView(docIdOfPanel(panelId), { referenceId: panelId, direction });
  }

  /**
   * Adds a view of an open doc in a new group beside the view `referenceId`, scrolled to the
   * line that view shows, or with `ownTopLine` the line of the doc's own most recent view (else 1).
   * Returns its panel id; null, adding nothing, when the doc is not open or that view has gone.
   */
  openView(docId: string, opts: { referenceId: string; direction: 'right' | 'below'; ownTopLine?: boolean }): string | null {
    const doc = docs.get(docId);
    if (!doc || !this.api.getPanel(opts.referenceId)) return null;
    const panelId = nextViewPanelId(docId, this.api.panels.map((panel) => panel.id));
    // Set first: the pane reads it as it mounts, inside addPanel.
    const lineFrom = opts.ownTopLine ? this.recentViewOf(docId) : opts.referenceId;
    setStartTopLine(panelId, lineFrom === undefined ? 1 : topLineOf(lineFrom));
    const params: PanelParams = { docId };
    const moved = this.panesMovedBy(() =>
      this.api.addPanel({
        id: panelId,
        component: COMPONENT,
        title: doc.title,
        params,
        position: { referencePanel: opts.referenceId, direction: opts.direction },
      }),
    );
    for (const pane of moved) pane.querySelector('[data-doc-pane]')?.dispatchEvent(new Event(PANE_MOVED));
    return panelId;
  }

  groupCount(): number {
    return this.api.groups.length;
  }

  /** Activates the next tab of the active group in visible order, wrapping at the end. */
  nextTab(): void {
    this.stepTab(1);
  }

  previousTab(): void {
    this.stepTab(-1);
  }

  activePanelId(): string | null {
    return this.api.activePanel?.id ?? null;
  }

  activeDocId(): string | null {
    const panelId = this.activePanelId();
    return panelId === null ? null : docIdOfPanel(panelId);
  }

  /** Whether a group shows one of the doc's tabs now, active group or not. */
  isVisible(docId: string): boolean {
    return this.panelIdsOf(docId).some((panelId) => {
      const panel = this.api.getPanel(panelId);
      return panel !== undefined && panel.group.activePanel === panel;
    });
  }

  /** Left to right and top to bottom across groups, then tab order within each group. */
  panelIdsInOrder(): string[] {
    const root = this.api.toJSON().grid.root as unknown as GridNode;
    return leafViews(root);
  }

  /** Each doc once, at the place of its first view in panelIdsInOrder. */
  docIdsInOrder(): string[] {
    return [...new Set(this.panelIdsInOrder().map(docIdOfPanel))];
  }

  toJSON(): unknown {
    return this.api.toJSON();
  }

  /**
   * Every doc the layout names must already be in `docs`; panels for missing docs are dropped,
   * as are panels whose saved doc is not the doc their id names (a hand-edited layout).
   * A doc in `docs` that the layout leaves out keeps a tab, even when the layout is rejected.
   */
  fromJSON(layout: unknown): void {
    try {
      this.api.fromJSON(layout as SerializedDockview);
    } finally {
      for (const panel of [...this.api.panels]) {
        const docId = docIdOfPanel(panel.id);
        const saved = (panel.params as PanelParams | undefined)?.docId;
        if (!docs.has(docId) || saved !== docId) this.api.removePanel(panel);
      }
      for (const doc of docs.values()) {
        if (this.panelIdsOf(doc.id).length === 0) this.openDoc(doc);
      }
    }
  }

  /**
   * Calls `cb` when a dragged tab is released outside the window, with the release's screen
   * point in CSS pixels. Nothing moves here; the caller decides where the doc goes.
   */
  onDragOutside(cb: (panelId: string, screen: ScreenPoint) => void): () => void {
    this.dragOutsideListeners.add(cb);
    return () => this.dragOutsideListeners.delete(cb);
  }

  /** Calls `cb` with the panel id of each newly active tab. */
  onActiveChange(cb: (panelId: string | null) => void): () => void {
    const listener = this.api.onDidActivePanelChange((e) => cb(e.panel?.id ?? null));
    return () => listener.dispose();
  }

  /** Calls `cb` after tabs or groups are added, removed, moved, switched or resized, once per burst. */
  onLayoutChange(cb: () => void): () => void {
    const listener = this.api.onDidLayoutChange(() => cb());
    return () => listener.dispose();
  }

  /** The tab reads the title live; this keeps the title dockview stores in the layout current. */
  refreshTab(panelId: string): void {
    const doc = docs.get(docIdOfPanel(panelId));
    if (doc) this.api.getPanel(panelId)?.api.setTitle(doc.title);
  }

  /** After a language change: dockview names a closed tab from its stored title. */
  refreshTabs(): void {
    for (const panel of this.api.panels) this.refreshTab(panel.id);
    this.api.groups.forEach(nameOverflowButton);
  }

  dispose(): void {
    this.el.removeEventListener('keydown', this.onKeydown, true);
    this.el.removeEventListener('click', this.onClick);
    this.el.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('keydown', this.onDragKey, true);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('contextmenu', this.onContextMenu, true);
    window.removeEventListener('pointermove', this.onPointerMove, true);
    window.removeEventListener('pointerup', this.onPointerEnd);
    window.removeEventListener('pointercancel', this.onPointerEnd);
    for (const listener of this.dragListeners) listener.dispose();
    this.detachTabMenu();
    this.focusListener.dispose();
    this.moveListener.dispose();
    this.groupsListener.dispose();
    this.overlayListener.dispose();
    this.dropListener.dispose();
    this.dragOutsideListeners.clear();
    this.stopTheme();
    this.api.dispose();
  }

  private async runClose(docId: string): Promise<boolean> {
    // A tab on its way to another window is never asked about (Ruling 217).
    await handoffsSettled();
    if (docs.has(docId) && !(await closeDocWithPrompt(docId))) return false;
    this.removeViews(docId);
    return true;
  }

  private recentViewOf(docId: string): string | undefined {
    const views = this.panelIdsOf(docId);
    const last = this.lastActivePanel.get(docId);
    return last !== undefined && views.includes(last) ? last : views[0];
  }

  private panelIdsOf(docId: string): string[] {
    return this.api.panels.map((panel) => panel.id).filter((panelId) => docIdOfPanel(panelId) === docId);
  }

  private removeViews(docId: string): void {
    this.lastActivePanel.delete(docId);
    this.removePanels(this.panelIdsOf(docId));
  }

  private removePanels(panelIds: string[]): void {
    // dockview throws if a drag ends after its tab has gone.
    if (panelIds.length > 0) this.cancelDrag();
    for (const panelId of panelIds) {
      const panel = this.api.getPanel(panelId);
      if (panel) this.api.removePanel(panel);
      const docId = docIdOfPanel(panelId);
      if (this.lastActivePanel.get(docId) === panelId) this.lastActivePanel.delete(docId);
    }
  }

  /**
   * Closes these tabs. A doc with a view left open loses only these views; the others close
   * whole, after one round of prompts. Cancel at any prompt closes nothing, as with Quit (Ruling 32).
   */
  private async closeUnpinned(panelIds: string[]): Promise<void> {
    // As in runClose: a tab on its way to another window is never asked about.
    await handoffsSettled();
    const targets = panelIds.filter((id) => this.api.getPanel(id) && docs.has(docIdOfPanel(id)));
    const unpinned = targets.filter((id) => !docs.get(docIdOfPanel(id))?.pinned);
    const docIds = [...new Set(unpinned.map(docIdOfPanel))];
    const closing = docIds.filter((docId) => this.panelIdsOf(docId).every((id) => unpinned.includes(id)));
    if (!(await confirmCloseAll(closing, (id) => this.activateDoc(id)))) return;
    this.removePanels(unpinned.filter((id) => !closing.includes(docIdOfPanel(id))));
    for (const id of closing) {
      // Already asked: a Don't Save answer leaves the doc dirty, so closeDoc would ask again.
      removeDoc(id);
      this.removeViews(id);
    }
  }

  // Whether dropping the dragged tab, or whole group, into `group` this way shows a doc there twice.
  private dropShowsTwice(
    data: PanelTransfer | undefined,
    group: DockviewGroupPanel | undefined,
    kind: DockviewGroupDropLocation,
    position: Position,
  ): boolean {
    // Other drops on a group's content, and edge drops, make a new group.
    const joins = kind === 'tab' || kind === 'header_space' || (kind === 'content' && position === 'center');
    // A drag within its own group only reorders.
    if (!joins || !data || !group || data.viewId !== this.api.id || data.groupId === group.id) return false;
    const dragged =
      data.panelId !== null ? [data.panelId] : (this.api.getGroup(data.groupId)?.panels.map((p) => p.id) ?? []);
    return dragged.some((panelId) => this.showsOtherView(group, panelId));
  }

  private showsOtherView(group: DockviewGroupPanel, panelId: string): boolean {
    const docId = docIdOfPanel(panelId);
    return group.panels.some((panel) => panel.id !== panelId && docIdOfPanel(panel.id) === docId);
  }

  /**
   * The panes that `change` moves under another parent, as a split across a group's row or column
   * does to that group's element. Leaving the page reset their scroll, as on a tab move (Ruling 40).
   */
  private panesMovedBy(change: () => void): HTMLElement[] {
    const ancestors = (pane: HTMLElement) => {
      const chain: Element[] = [];
      for (let el = pane.parentElement; el && el !== this.el; el = el.parentElement) chain.push(el);
      return chain;
    };
    const before = [...this.panes.values()].map((pane) => ({ pane, chain: ancestors(pane) }));
    change();
    return before
      .filter(({ pane, chain }) => {
        const now = ancestors(pane);
        return pane.isConnected && (now.length !== chain.length || now.some((el, i) => el !== chain[i]));
      })
      .map(({ pane }) => pane);
  }

  private groupPanelIds(panelId?: string): string[] {
    const group = panelId === undefined ? this.api.activeGroup : this.api.getPanel(panelId)?.group;
    return group?.panels.map((panel) => panel.id) ?? [];
  }

  private stepTab(step: 1 | -1): void {
    const group = this.api.activeGroup;
    const panels = group?.panels ?? [];
    const current = group?.activePanel;
    if (panels.length < 2 || !current) return;
    const index = panels.indexOf(current);
    this.activate(panels[(index + step + panels.length) % panels.length].id);
  }

  private sortPinnedFirst(group: DockviewGroupPanel): void {
    // Each moveTo below fires onDidMovePanel, which calls back here.
    if (this.sorting) return;
    const isPinned = (panelId: string) => docs.get(docIdOfPanel(panelId))?.pinned === true;
    const panels = group.panels;
    const order = [...panels.filter((p) => isPinned(p.id)), ...panels.filter((p) => !isPinned(p.id))];
    if (order.every((panel, i) => panel === panels[i])) return;
    const active = this.api.activePanel;
    const hadFocus = order.some((panel) => this.panes.get(panel.id)?.contains(document.activeElement));
    this.sorting = true;
    try {
      order.forEach((panel, i) => {
        if (group.panels[i] === panel) return;
        // Moving the group's shown tab without activating it would show a neighbour instead;
        // activating any other tab would show that one (Ruling 175).
        panel.api.moveTo({ group, index: i, skipSetActive: panel !== group.activePanel });
      });
    } finally {
      this.sorting = false;
    }
    // Moving a group's shown tab also makes that group the active one.
    if (active && this.api.activePanel !== active) active.api.setActive();
    // A moved pane leaves the page for a moment, which drops its focus to body (Ruling 94).
    const shown = this.api.activePanel;
    if (shown && (hadFocus || document.activeElement === document.body)) this.focusShownView(shown.id);
  }

  // dockview closes a focused tab on Delete or Backspace by removing its panel, which would
  // skip the unsaved-changes prompt and leave the doc in `docs` with no tab.
  private closeTabFromKeyboard(e: KeyboardEvent): void {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    const panelId = tabPanelId(e.target);
    if (!panelId) return;
    e.preventDefault();
    e.stopPropagation();
    // A pinned tab has no close button, so the keys do nothing either (Ruling 48).
    if (docs.get(docIdOfPanel(panelId))?.pinned) return;
    void this.closeView(panelId);
  }

  private trackPress(e: PointerEvent): void {
    const source = e.target instanceof Element ? e.target.closest('.dv-tab, .dv-void-container') : null;
    if (e.button === 0 && source) this.pressPointerId = e.pointerId;
  }

  private trackDrag(start: DragEvent | PointerEvent, panelId: string | null): void {
    if (!(start instanceof PointerEvent)) return;
    this.pressPointerId = start.pointerId;
    this.drag = { panelId };
  }

  private endPress(e: PointerEvent): void {
    if (e.pointerId !== this.pressPointerId) return;
    const drag = this.drag;
    if (e.type === 'pointerup' && drag !== null && outsideWindow(e)) {
      // dockview drops on the target it hovered last, which a quick flick out leaves set.
      this.cancelDrag();
      if (drag.panelId === null) return;
      for (const cb of [...this.dragOutsideListeners]) cb(drag.panelId, { x: e.screenX, y: e.screenY });
      return;
    }
    this.pressPointerId = null;
    this.drag = null;
  }

  /**
   * Ends a press or pointer drag with no drop. dockview waits for the pointerup; if the webview loses it,
   * the next click drops the tab (Ruling 39).
   */
  private cancelDrag(): boolean {
    const pointerId = this.pressPointerId;
    if (pointerId === null) return false;
    this.pressPointerId = null;
    this.drag = null;
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId }));
    return true;
  }

  private cancelDragOnEscape(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !this.cancelDrag()) return;
    e.preventDefault();
    e.stopPropagation();
  }

  // A press on a group's preview moves no focus, so dockview would leave the group inactive.
  private activateGroupUnderPointer(e: PointerEvent): void {
    const pane = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-doc-pane]') : null;
    const panel = pane?.dataset.docPane ? this.api.getPanel(pane.dataset.docPane) : undefined;
    if (!panel || panel === this.api.activePanel) return;
    // Focus stays where the press puts it, so a press in the preview keeps its selection.
    this.pointerActivating = true;
    try {
      panel.api.setActive();
    } finally {
      this.pointerActivating = false;
    }
  }

  // dockview selects on pointerdown only, so a click with no pointer (an accessibility
  // press) would do nothing; the close button stops its own click (Rulings 135, 168).
  private selectTabOnClick(e: MouseEvent): void {
    const panelId = tabPanelId(e.target);
    if (panelId && panelId !== this.activePanelId()) this.activate(panelId);
  }

  private createPane(): IContentRenderer {
    const element = document.createElement('div');
    element.style.height = '100%';
    let component: ReturnType<typeof mount> | null = null;
    let panelId: string | null = null;
    return {
      element,
      init: ({ params, api }) => {
        const doc = docs.get((params as unknown as PanelParams).docId);
        if (!doc) return;
        panelId = api.id;
        this.panes.set(panelId, element);
        component = mount(DocPane, { target: element, props: { doc, panelId } });
      },
      dispose: () => {
        if (component) unmount(component);
        if (panelId) this.panes.delete(panelId);
      },
    };
  }

  private createTab(): ITabRenderer {
    const element = document.createElement('div');
    element.style.height = '100%';
    let component: ReturnType<typeof mount> | null = null;
    return {
      element,
      init: ({ params, api, containerApi, tabLocation }) => {
        const docId = (params as unknown as PanelParams).docId;
        const doc = docs.get(docId);
        if (!doc) return;
        component = mount(Tab, {
          target: element,
          props: {
            doc,
            panelId: api.id,
            onClose: () => void this.closeView(api.id),
            // The overflow list's copy of a tab adds no name and no listener (Ruling 150).
            api:
              tabLocation === 'header' ?
                {
                  onDidTitleChange: (listener) => api.onDidTitleChange(listener),
                  onDidMove: (listener) =>
                    containerApi.onDidMovePanel((e) => {
                      if (e.panel.id === api.id) listener();
                    }),
                }
              : null,
          },
        });
      },
      dispose: () => {
        if (component) unmount(component);
      },
    };
  }

  // The editor, or in Read the preview (Ruling 108), as DocPane does after a mode change.
  private focusShownView(panelId: string): void {
    if (docs.get(docIdOfPanel(panelId))?.mode !== 'read') return this.focusEditor(panelId);
    setTimeout(() => {
      if (this.activePanelId() !== panelId) return;
      readFocusTarget(this.panes.get(panelId))?.focus({ preventScroll: true });
    }, 0);
  }

  // Deferred: the editor may not be mounted yet, and a tab click focuses the tab after this runs.
  private focusEditor(panelId: string): void {
    setTimeout(() => {
      if (this.activePanelId() !== panelId) return;
      const editor = this.panes.get(panelId)?.querySelector<HTMLElement>('.cm-editor');
      if (editor) EditorView.findFromDOM(editor)?.focus();
    }, 0);
  }
}

function leafViews(node: GridNode): string[] {
  if (node.type === 'leaf') return [...node.data.views];
  return node.data.flatMap(leafViews);
}
