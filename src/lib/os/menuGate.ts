let blocked: () => boolean = () => false;

/** While `isBlocked` is true, no menu item and no key of one acts, as under a modal prompt (Ruling 133). */
export function setMenuBlocked(isBlocked: () => boolean): void {
  blocked = isBlocked;
}

export function menuBlocked(): boolean {
  return blocked();
}
