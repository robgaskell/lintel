// jsdom has no CSS Custom Highlight API. This stands in for CSS.highlights and Highlight,
// and records every registry and highlight call.
type Call = { op: 'set' | 'delete' | 'add' | 'remove' | 'clear'; name?: string; text?: string };

export function stubHighlightApi() {
  const calls: Call[] = [];

  class FakeHighlight extends Set<AbstractRange> {
    priority = 0;
    constructor(...ranges: AbstractRange[]) {
      super();
      for (const range of ranges) this.add(range);
    }
    override add(range: AbstractRange): this {
      calls.push({ op: 'add', name: nameOf(this), text: String(range) });
      return super.add(range);
    }
    override delete(range: AbstractRange): boolean {
      calls.push({ op: 'remove', name: nameOf(this), text: String(range) });
      return super.delete(range);
    }
    override clear(): void {
      calls.push({ op: 'clear', name: nameOf(this) });
      super.clear();
    }
  }

  class FakeRegistry extends Map<string, FakeHighlight> {
    override set(name: string, highlight: FakeHighlight): this {
      calls.push({ op: 'set', name });
      return super.set(name, highlight);
    }
    override delete(name: string): boolean {
      calls.push({ op: 'delete', name });
      return super.delete(name);
    }
  }

  const registry = new FakeRegistry();
  const nameOf = (highlight: FakeHighlight) => [...registry].find(([, h]) => h === highlight)?.[0];
  const g = globalThis as unknown as { Highlight?: unknown; CSS: { highlights?: unknown } };
  g.Highlight = FakeHighlight;
  g.CSS.highlights = registry;
  const ranges = (name: string) => [...(registry.get(name) ?? [])] as Range[];
  return {
    calls,
    ranges,
    texts: (name: string) => ranges(name).map((r) => r.toString()),
    /** Every registered range that starts inside `node`, as [highlight name, text]. */
    rangesIn: (node: Node) =>
      [...registry].flatMap(([name, highlight]) =>
        [...highlight]
          .filter((r) => node.contains((r as Range).startContainer))
          .map((r) => [name, String(r)] as const),
      ),
    restore() {
      delete g.Highlight;
      delete g.CSS.highlights;
    },
  };
}
