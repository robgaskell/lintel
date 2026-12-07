import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFakes } from '../test/fakes';
import { fireEvent, render, within } from '@testing-library/svelte';
import { DEFAULT_SETTINGS, settings, updateSettings } from '../lib/settings/settings.svelte';
import PaletteEditor from './PaletteEditor.svelte';

// The real updateSettings on in-memory fakes, watched, so nested patches merge as they do live.
vi.mock('@tauri-apps/plugin-store', () => import('../test/fakes').then((f) => f.storeModule));
vi.mock('@tauri-apps/api/event', () => import('../test/fakes').then((f) => f.eventModule));
vi.mock('@tauri-apps/api/core', () => import('../test/fakes').then((f) => f.coreModule));
vi.mock('../lib/settings/settings.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/settings/settings.svelte')>();
  return { ...real, updateSettings: vi.fn(real.updateSettings) };
});

// Saves go through the update queue, and the problem list follows 500 ms after the last
// change (Ruling 85); running the fake clock past both lets them land.
const settle = () => vi.advanceTimersByTimeAsync(600);

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers();
  resetFakes();
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS));
  vi.mocked(updateSettings).mockClear();
});

function palette(theme: 'Light' | 'Dark') {
  const { getByRole } = render(PaletteEditor);
  return within(getByRole('group', { name: `${theme} palette` }));
}

// The element a colour field's aria-describedby points at, or null.
function describedBy(group: ReturnType<typeof within>, label: string): HTMLElement | null {
  const id = group.getByLabelText(label).getAttribute('aria-describedby');
  return id ? document.getElementById(id) : null;
}

// The sentences listed in a palette's status, in order.
function problems(group: ReturnType<typeof within>): string[] {
  return within(group.getByRole('status'))
    .queryAllByRole('listitem')
    .map((item) => item.textContent ?? '');
}

// Which of the five fields point at the palette's problem list.
function describedFields(group: ReturnType<typeof within>): string[] {
  const list = group.queryByRole('list');
  return ['Background', 'Text', 'Accent', 'Link', 'Code background'].filter(
    (label) => list !== null && describedBy(group, label) === list,
  );
}

describe('PaletteEditor', () => {
  it('edits all five colours of each theme', () => {
    const { getByRole } = render(PaletteEditor);
    for (const theme of ['Light', 'Dark'] as const) {
      const group = within(getByRole('group', { name: `${theme} palette` }));
      for (const name of ['Background', 'Text', 'Accent', 'Link', 'Code background']) {
        expect((group.getByLabelText(name) as HTMLInputElement).type).toBe('color');
      }
    }
  });

  it("saves a picked colour by key path into its theme's palette only, in upper case", async () => {
    const light = palette('Light');

    await fireEvent.input(light.getByLabelText('Link'), { target: { value: '#1d4ed8' } });
    await settle();

    expect(updateSettings).toHaveBeenLastCalledWith({ palettes: { light: { link: '#1D4ED8' } } });
    expect(settings.palettes).toEqual({
      light: { ...DEFAULT_SETTINGS.palettes.light, link: '#1D4ED8' },
      dark: DEFAULT_SETTINGS.palettes.dark,
    });
  });

  it('keeps both of two colours picked in quick succession (Ruling 159)', async () => {
    const light = palette('Light');

    await fireEvent.input(light.getByLabelText('Text'), { target: { value: '#111111' } });
    await fireEvent.input(light.getByLabelText('Link'), { target: { value: '#1d4ed8' } });
    await settle();

    expect(settings.palettes.light).toMatchObject({ text: '#111111', link: '#1D4ED8' });
  });

  it('lists no problems for the default palettes, in an empty status in each palette', () => {
    const { getByRole } = render(PaletteEditor);
    for (const theme of ['Light', 'Dark'] as const) {
      const group = within(getByRole('group', { name: `${theme} palette` }));
      const status = group.getByRole('status');
      expect(status.textContent?.trim(), theme).toBe('');
      expect(group.queryByRole('list'), theme).toBeNull();
      for (const label of ['Background', 'Text', 'Accent', 'Link', 'Code background']) {
        expect(group.getByLabelText(label).hasAttribute('aria-describedby'), label).toBe(false);
      }
    }
  });

  it('lists each failing pair with its ratio when text is under 4.5:1, and still saves (Ruling 145)', async () => {
    const light = palette('Light');
    const status = light.getByRole('status');

    await fireEvent.input(light.getByLabelText('Text'), { target: { value: '#999999' } });
    await settle();

    expect(updateSettings).toHaveBeenLastCalledWith({ palettes: { light: { text: '#999999' } } });
    expect(light.getByRole('status')).toBe(status);
    expect(problems(light)).toEqual([
      'Text on background: 2.8 to 1, needs 4.5 to 1',
      'Text on chrome: 2.7 to 1, needs 4.5 to 1',
      'Text on code background: 2.5 to 1, needs 4.5 to 1',
    ]);
    expect(describedFields(light)).toEqual(['Background', 'Text', 'Code background']);
    expect(light.queryByText('Low contrast: hard to read')).toBeNull();
  });

  it('lists the link on the background in its own theme only', async () => {
    const { getByRole } = render(PaletteEditor);
    const dark = within(getByRole('group', { name: 'Dark palette' }));
    const light = within(getByRole('group', { name: 'Light palette' }));

    await fireEvent.input(dark.getByLabelText('Link'), { target: { value: '#333333' } });
    await settle();

    expect(problems(dark)).toEqual(['Link on background: 1.4 to 1, needs 4.5 to 1']);
    expect(describedFields(dark)).toEqual(['Background', 'Link']);
    expect(problems(light)).toEqual([]);
  });

  it('lists text on the chrome when text passes on the background but not around it (Ruling 149)', async () => {
    const light = palette('Light');

    // 4.54:1 on white, but under 4.5:1 on the slightly darker chrome.
    await fireEvent.input(light.getByLabelText('Text'), { target: { value: '#767676' } });
    await settle();

    expect(problems(light)).toEqual([
      'Text on chrome: 4.3 to 1, needs 4.5 to 1',
      'Text on code background: 4.1 to 1, needs 4.5 to 1',
    ]);
  });

  it('lists text on the code background and points both its fields at it (Ruling 158)', async () => {
    const light = palette('Light');

    await fireEvent.input(light.getByLabelText('Code background'), { target: { value: '#333333' } });
    await settle();

    expect(problems(light)).toEqual(['Text on code background: 1.3 to 1, needs 4.5 to 1']);
    expect(describedFields(light)).toEqual(['Text', 'Code background']);
  });

  it('lists a weak accent on the background, on the chrome and under background-coloured text', async () => {
    const light = palette('Light');

    await fireEvent.input(light.getByLabelText('Accent'), { target: { value: '#bbbbbb' } });
    await settle();

    expect(problems(light)).toEqual([
      'Accent on background: 1.9 to 1, needs 3 to 1',
      'Accent on chrome: 1.7 to 1, needs 3 to 1',
      'Background colour on accent: 1.9 to 1, needs 4.5 to 1',
    ]);
    expect(describedFields(light)).toEqual(['Background', 'Text', 'Accent']);
  });

  it('shows the edited colours in a sample, as this window does not wear them (Ruling 158)', async () => {
    const light = palette('Light');

    await fireEvent.input(light.getByLabelText('Background'), { target: { value: '#102030' } });
    await settle();

    expect(light.getByText(/^Text, a/).style.background).toBe('rgb(16, 32, 48)');
  });

  // Dragging in the macOS colour panel fires input all the way through (Ruling 85).
  it('changes the status once for five quick colour changes, after they stop, while saving each', async () => {
    const light = palette('Light');
    const status = light.getByRole('status');
    let changes = 0;
    const observer = new MutationObserver(() => changes++);
    observer.observe(status, { childList: true, subtree: true, characterData: true });

    for (const value of ['#bbbbbb', '#aaaaaa', '#cccccc', '#dddddd', '#999999']) {
      await fireEvent.input(light.getByLabelText('Accent'), { target: { value } });
      await vi.advanceTimersByTimeAsync(100);
    }
    const shownWhileDragging = problems(light);
    const describedWhileDragging = describedBy(light, 'Accent');

    await vi.advanceTimersByTimeAsync(500);
    observer.disconnect();

    expect(changes).toBe(1);
    expect(updateSettings).toHaveBeenCalledTimes(5);
    expect(shownWhileDragging).toEqual([]);
    expect(describedWhileDragging).toBeNull();
    expect(problems(light)[0]).toBe('Accent on background: 2.8 to 1, needs 3 to 1');
    expect(describedBy(light, 'Accent')).toBe(light.getByRole('list'));
  });

  it('puts back the default colours of a theme but keeps its accent (Ruling 162)', async () => {
    await updateSettings({ palettes: { dark: { text: '#333333', accent: '#5EEAD4' } } });
    const dark = palette('Dark');
    expect(problems(dark)).toContain('Text on background: 1.4 to 1, needs 4.5 to 1');

    await fireEvent.click(dark.getByRole('button', { name: 'Restore default colours' }));
    await settle();

    expect(settings.palettes.dark).toEqual({ ...DEFAULT_SETTINGS.palettes.dark, accent: '#5EEAD4' });
    expect(dark.getByRole('status').textContent?.trim()).toBe('');
    expect(dark.queryByRole('list')).toBeNull();
    expect(describedBy(dark, 'Text')).toBeNull();
  });
});
