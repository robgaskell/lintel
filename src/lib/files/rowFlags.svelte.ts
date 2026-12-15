/**
 * Yes-or-no marks on tree rows, by row key. Each row reads only its own key, so a mark that
 * turns on or off updates just that row, not all 5,000 (Ruling 54).
 */
export class RowFlags {
  #on: Record<string, boolean> = $state({});
  #keys = new Set<string>();

  has(key: string): boolean {
    return this.#on[key] === true;
  }

  /** Marks exactly `keys`, writing only the marks that change. */
  set(keys: Iterable<string>): void {
    const next = new Set(keys);
    for (const key of this.#keys) if (!next.has(key)) this.#on[key] = false;
    for (const key of next) if (!this.#keys.has(key)) this.#on[key] = true;
    this.#keys = next;
  }
}
