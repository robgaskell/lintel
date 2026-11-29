const SIZE = 100;

/**
 * jsdom has no layout or hit-testing, so dockview's pointer drag finds no drop target. This
 * makes every element a 100 px square at the origin and lets the test say which element is
 * under the pointer. Returns the setter and the undo.
 */
export function fakeHitTest(): { under(el: Element | null): void; undo(): void } {
  let target: Element | null = null;
  const doc = document as unknown as Record<string, unknown>;
  const proto = HTMLElement.prototype;
  const keys = ['offsetWidth', 'offsetHeight', 'getBoundingClientRect'] as const;
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const);
  const rect = { x: 0, y: 0, left: 0, top: 0, right: SIZE, bottom: SIZE, width: SIZE, height: SIZE };
  doc.elementsFromPoint = () => (target ? [target] : []);
  doc.elementFromPoint = () => target;
  Object.defineProperty(proto, 'offsetWidth', { configurable: true, get: () => SIZE });
  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: () => SIZE });
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ ...rect, toJSON: () => rect }) as DOMRect,
  });
  return {
    under: (el) => (target = el),
    undo: () => {
      delete doc.elementsFromPoint;
      delete doc.elementFromPoint;
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(proto, key, descriptor);
        else delete (proto as unknown as Record<string, unknown>)[key];
      }
    },
  };
}

export const MOUSE = 7;

export function mouse(type: string, x: number, y: number, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: MOUSE,
    pointerType: 'mouse',
    clientX: x,
    clientY: y,
    ...init,
  });
}
