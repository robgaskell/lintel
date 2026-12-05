// jsdom has no CSS Custom Highlight API. This stands in for CSS.highlights and Highlight,
// and records the names the registry is given.
export function stubHighlightApi() {
  class FakeHighlight extends Set<AbstractRange> {
    priority = 0;
  }

  const setNames: string[] = [];
  class FakeRegistry extends Map<string, FakeHighlight> {
    override set(name: string, highlight: FakeHighlight): this {
      setNames.push(name);
      return super.set(name, highlight);
    }
  }

  const registry = new FakeRegistry();
  const g = globalThis as unknown as { Highlight?: unknown; CSS: { highlights?: unknown } };
  g.Highlight = FakeHighlight;
  g.CSS.highlights = registry;
  const ranges = (name: string) => [...(registry.get(name) ?? [])] as Range[];
  return {
    setNames,
    ranges,
    texts: (name: string) => ranges(name).map((r) => r.toString()),
    /** Every registered range that starts or ends inside `node`, as [highlight name, text]. */
    rangesIn: (node: Node) =>
      [...registry].flatMap(([name, highlight]) =>
        [...highlight]
          .filter((r) => node.contains((r as Range).startContainer) || node.contains((r as Range).endContainer))
          .map((r) => [name, String(r)] as const),
      ),
    restore() {
      delete g.Highlight;
      delete g.CSS.highlights;
    },
  };
}
