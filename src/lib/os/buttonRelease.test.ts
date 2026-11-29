import { describe, expect, it } from 'vitest';
import { untilButtonsReleased } from './buttonRelease';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function settled(promise: Promise<boolean>): { value: boolean | undefined } {
  const state: { value: boolean | undefined } = { value: undefined };
  void promise.then((value) => (state.value = value));
  return state;
}

function press(buttons: number): MouseEvent {
  return new MouseEvent('contextmenu', { button: 2, buttons });
}

describe('untilButtonsReleased', () => {
  it('resolves at once when no button is held, as after a release on Windows', async () => {
    expect(await untilButtonsReleased(press(0))).toBe(true);
  });

  it('waits for the last button to go up', async () => {
    const released = settled(untilButtonsReleased(press(3)));

    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 2 }));
    await tick();
    expect(released.value).toBeUndefined();
    window.dispatchEvent(new MouseEvent('pointerup', { button: 2, buttons: 0 }));
    await tick();

    expect(released.value).toBe(true);
  });

  it('counts a cancelled press as released', async () => {
    const released = settled(untilButtonsReleased(press(2)));

    window.dispatchEvent(new Event('pointercancel'));
    await tick();

    expect(released.value).toBe(true);
  });

  it('gives up if the window loses focus first, and stops listening', async () => {
    const target = new EventTarget() as Window;
    const released = settled(untilButtonsReleased(press(2), target));

    target.dispatchEvent(new Event('blur'));
    await tick();
    expect(released.value).toBe(false);
    target.dispatchEvent(new MouseEvent('pointerup', { buttons: 0 }));
    await tick();

    expect(released.value).toBe(false);
  });

  it('stops listening once released', async () => {
    const target = new EventTarget() as Window;
    let added = 0;
    let removed = 0;
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = (...args: Parameters<typeof add>) => (added++, add(...args));
    target.removeEventListener = (...args: Parameters<typeof remove>) => (removed++, remove(...args));

    const released = untilButtonsReleased(press(2), target);
    target.dispatchEvent(new MouseEvent('mouseup', { buttons: 0 }));

    expect(await released).toBe(true);
    expect(added).toBeGreaterThan(0);
    expect(removed).toBe(added);
  });
});
