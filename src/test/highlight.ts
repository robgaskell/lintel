// jsdom has no CSS Custom Highlight API. This stands in for CSS.highlights and Highlight.
class FakeHighlight extends Set<AbstractRange> {
  priority = 0;
  constructor(...ranges: AbstractRange[]) {
    super(ranges);
  }
}

export function stubHighlightApi() {
  const registry = new Map<string, FakeHighlight>();
  const g = globalThis as unknown as { Highlight?: unknown; CSS: { highlights?: unknown } };
  g.Highlight = FakeHighlight;
  g.CSS.highlights = registry;
  const ranges = (name: string) => [...(registry.get(name) ?? [])] as Range[];
  return {
    ranges,
    texts: (name: string) => ranges(name).map((r) => r.toString()),
    restore() {
      delete g.Highlight;
      delete g.CSS.highlights;
    },
  };
}
