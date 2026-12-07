/** The text a sighted reader sees: `textContent` without the visually hidden `.sr-only` parts. */
export function visibleText(el: Element | null | undefined): string | undefined {
  if (!el) return undefined;
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return copy.textContent ?? '';
}

/** An image box's shown parts in order, such as its alt text, then its reason. */
export function shownParts(box: Element | null | undefined): string[] | undefined {
  if (!box) return undefined;
  return [...box.childNodes]
    .filter((node) => !(node instanceof Element && node.classList.contains('sr-only')))
    .map((node) => node.textContent ?? '');
}
