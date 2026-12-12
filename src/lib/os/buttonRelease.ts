/**
 * Resolves true once no mouse button is held after `event`, or false if the window loses
 * focus first. macOS and Linux fire contextmenu on the press; a native menu shown then takes
 * the release, so WebKit thinks the button is still down and turns the next press into a
 * pointermove, and the first click after the menu is lost (v0.2 Ruling 61).
 */
export function untilButtonsReleased(event: MouseEvent, target: Window = window): Promise<boolean> {
  if (event.buttons === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (released: boolean) => {
      for (const type of ['pointerup', 'mouseup', 'pointercancel']) target.removeEventListener(type, onUp, true);
      target.removeEventListener('blur', onBlur);
      resolve(released);
    };
    const onUp = (e: Event) => {
      if (e.type !== 'pointercancel' && (e as MouseEvent).buttons !== 0) return;
      finish(true);
    };
    const onBlur = () => finish(false);
    for (const type of ['pointerup', 'mouseup', 'pointercancel']) target.addEventListener(type, onUp, true);
    target.addEventListener('blur', onBlur);
  });
}

// Menu key or Shift+F10. Pointer Events give it pointerId -1; an engine without them may give
// no position, and a real click at 0, 0 would be on the window's edge.
export function openedByKeyboard(event: MouseEvent): boolean {
  if ((event as Partial<PointerEvent>).pointerId === -1) return true;
  return event.clientX === 0 && event.clientY === 0;
}
