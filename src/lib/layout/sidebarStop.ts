/**
 * The sidebar's one F6 stop (spec item 17): the strip's button for the current mode when
 * folded; in Outline the current heading; in Files the tree's tab stop, or Open Folder… with
 * no folder; else the selected mode tab (Ruling 10). `root` is the sidebar or holds it.
 */
export function sidebarStop(root: ParentNode): HTMLElement | null {
  const side = root instanceof Element && root.matches('.sidebar') ? root : root.querySelector('.sidebar');
  if (!side) return null;
  if (side.classList.contains('folded')) return side.querySelector<HTMLElement>(".strip button[aria-current='true']");
  const tab = side.querySelector<HTMLElement>("[role='tab'][aria-selected='true']");
  const stop =
    side.getAttribute('data-mode') === 'outline'
      ? "[role='tabpanel'] .rows [tabindex='0']"
      : "[role='tabpanel'] [role='tree'] [tabindex='0'], [role='tabpanel'] [data-sidebar-stop]";
  return side.querySelector<HTMLElement>(stop) ?? tab;
}
