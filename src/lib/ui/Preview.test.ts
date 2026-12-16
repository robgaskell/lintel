import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import { cleanup, render } from '@testing-library/svelte';
import { message } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { fetchRemoteImage, readImageAsDataUri } from '../ipc';
import { ImageLoader } from '../render/imageLoader';
import { openPaths } from '../os/open';
import { findMatches } from '../render/findText';
import { renderMarkdown } from '../render/markdown';
import { renderMermaidIn } from '../render/mermaid';
import { DEFAULT_SETTINGS, settings, updateSettings, type Settings } from '../settings/settings.svelte';
import { applyTheme } from '../theme/theme';
import { fakePreviewLayout, fakeScrollWidths } from '../../test/layout';
import { stubHighlightApi } from '../../test/highlight';
import { readSource } from '../../test/source';
import { shownParts, visibleText } from '../../test/visibleText';
import katex from 'katex';
import { announced } from './announce';
import Preview from './Preview.svelte';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';

vi.mock('../ipc', () => ({
  readImageAsDataUri: vi.fn(),
  fetchRemoteImage: vi.fn(),
  claimPath: vi.fn(async () => null),
  frontendReady: vi.fn(async () => []),
  releasePath: vi.fn(async () => {}),
  transferPath: vi.fn(async () => 1),
  completeHandoff: vi.fn(async () => true),
  cancelHandoff: vi.fn(async () => true),
  // applyTheme sets the window appearance too (Ruling 195).
  setWindowAppearance: vi.fn(async () => {}),
}));
vi.mock('../settings/settings.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings/settings.svelte')>()),
  updateSettings: vi.fn(async () => {}),
}));
vi.mock('../os/open', () => ({ openPaths: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ setBackgroundColor: async () => {} }),
}));
// Real mermaid cannot lay out under jsdom.
const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));
// Passed through, but counted.
vi.mock('../render/mermaid', async (importOriginal) => {
  const real = await importOriginal<typeof import('../render/mermaid')>();
  return { ...real, renderMermaidIn: vi.fn(real.renderMermaidIn) };
});
vi.mock('../render/findText', async (importOriginal) => {
  const real = await importOriginal<typeof import('../render/findText')>();
  return { ...real, findMatches: vi.fn(real.findMatches) };
});
let mermaidTheme: string | undefined;

const readImage = vi.mocked(readImageAsDataUri);
const fetchRemote = vi.mocked(fetchRemoteImage);
let docCount = 0;

beforeEach(() => {
  vi.clearAllMocks();
  readImage.mockImplementation(async (path) => `data:image/png;base64,${btoa(path)}`);
  fetchRemote.mockImplementation(async (url) => `data:image/png;base64,${btoa(url)}`);
  settings.remoteImages = 'ask';
  mermaid.initialize.mockImplementation((config: { theme?: string }) => (mermaidTheme = config.theme));
  mermaid.render.mockImplementation(async (id: string, src: string) => ({
    svg: `<svg id="${id}" xmlns="http://www.w3.org/2000/svg"><text>${mermaidTheme}:${src.trim()}</text></svg>`,
  }));
});

afterEach(() => applyTheme(withTheme('light')));

function withTheme(theme: Settings['theme']): Settings {
  return { ...structuredClone(DEFAULT_SETTINGS), theme } as Settings;
}

function show(src: string, docPath: string | null = '/notes/doc.md', onLineVisible = vi.fn()) {
  docCount += 1;
  const view = render(Preview, { result: renderMarkdown(src), docId: `doc-${docCount}`, docPath, onLineVisible });
  return { ...view, onLineVisible };
}

const BLOCKED = 'Remote images are blocked to protect your privacy.';
const HTTP_ONLY = 'Lintel loads images from http and https addresses only.';

// The image box's reason, found by id as a screen reader finds it.
function reasonOf(box: Element | null): string | null | undefined {
  const id = box?.getAttribute('aria-describedby');
  return id ? document.getElementById(id)?.textContent : null;
}

function click(el: Element | null, type = 'click'): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: type === 'auxclick' ? 1 : 0 });
  el!.dispatchEvent(event);
  return event;
}

describe('Preview name (spec item 1)', () => {
  it('names its region from the name prop', () => {
    const { getByRole } = render(Preview, { result: renderMarkdown('a\n'), docId: 'doc-named', name: 'notes.md, preview' });

    expect(getByRole('region', { name: 'notes.md, preview' })).toBeTruthy();
  });

  it('guard: is named "Preview" without a name, as print and export mount it', () => {
    const { getByRole } = show('a\n');

    expect(getByRole('region', { name: 'Preview' })).toBeTruthy();
  });
});

describe('Preview images', () => {
  it('shows a remote image as its alt text and never fetches it', () => {
    const { container } = show('![A chart](https://example.com/c.png)\n');

    expect(container.querySelector('img')).toBeNull();
    const box = container.querySelector('.image-alt');
    expect(shownParts(box)).toEqual(['A chart']);
    expect(readImage).not.toHaveBeenCalled();
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it('loads a relative image through the app, never by its relative src', async () => {
    const { container } = show('![pic](img/a%20b.png)\n');
    const img = container.querySelector('img')!;

    // Before the data URI arrives the image has no src at all.
    expect(img.hasAttribute('src')).toBe(false);
    expect(readImage).toHaveBeenCalledWith('/notes/img/a b.png');
    await vi.waitFor(() => expect(img.getAttribute('src')).toBe(`data:image/png;base64,${btoa('/notes/img/a b.png')}`));
  });

  it('reuses a loaded image on the next render without asking again', async () => {
    const { container, rerender } = show('![pic](a.png)\n');
    await vi.waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toMatch(/^data:/));

    void rerender({ result: renderMarkdown('Changed.\n\n![pic](a.png)\n') });
    flushSync();

    // Set in the same pass as the patch, so the image never blinks out.
    expect(container.querySelector('img')?.getAttribute('src')).toMatch(/^data:/);
    expect(readImage).toHaveBeenCalledTimes(1);
  });

  it('shows the alt text with the reason when an image cannot be read', async () => {
    readImage.mockRejectedValue({
      code: 'files.notAnImage',
      args: {},
      message: 'Lintel shows png, jpg, jpeg, gif, webp and svg images only.',
    });
    const { container, getByRole } = show('![notes](a.bmp)\n');

    await vi.waitFor(() => expect(shownParts(container.querySelector('.image-alt'))).toEqual(['notes', 'Lintel shows png, jpg, jpeg, gif, webp and svg images only.']));
    expect(getByRole('img', { name: 'notes', description: /svg images only/ }).hasAttribute('title')).toBe(false);
  });

  it('drops srcset, so no candidate URL is ever fetched', () => {
    const { container } = show('<img src="a.png" srcset="https://evil.test/x.png 2x">\n');

    expect(container.querySelector('img')?.hasAttribute('srcset')).toBe(false);
  });

  it('forgets its local and remote images when it closes (Rulings 105, 137)', () => {
    const clear = vi.spyOn(ImageLoader.prototype, 'clear');
    const { unmount } = show('![pic](a.png)\n');
    expect(clear).not.toHaveBeenCalled();

    unmount();

    expect(clear).toHaveBeenCalledTimes(2);
    clear.mockRestore();
  });

  it('cannot place a relative image in an unsaved document', () => {
    const { container } = show('![pic](a.png)\n', null);

    expect(shownParts(container.querySelector('.image-alt'))).toEqual(['pic', 'Save the document to show relative images.']);
    expect(readImage).not.toHaveBeenCalled();
  });

  // Built at patch time, so a language change must patch again (Ruling 38).
  it("says why in the UI language, and again in a new one, as is an image's fallback name", () => {
    registerLanguage({
      tag: 'xx',
      nativeName: 'xx',
      messages: { 'preview.saveForRelativeImages': 'Erst sichern.', 'preview.image': 'Bild' } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
    const { container } = show('![pic](a.png)\n\n![](b.png)\n', null);
    expect(shownParts(container.querySelector('.image-alt'))).toEqual(['pic', 'Save the document to show relative images.']);

    setUiLanguage('xx');
    flushSync();

    const boxes = container.querySelectorAll('.image-alt');
    expect(shownParts(boxes[0]!)).toEqual(['pic', 'Erst sichern.']);
    expect(boxes[1]!.getAttribute('aria-label')).toBe('Bild');
  });

  // What a real loader rejects with when it stops without reading.
  async function stopped(why: 'dropped' | 'cleared'): Promise<unknown> {
    if (why === 'dropped') {
      const loader = new ImageLoader(async () => 'data:,too big', 1, 4, { readOnce: true });
      await loader.load('a');
      return loader.load('a').catch((err: unknown) => err);
    }
    const loader = new ImageLoader(() => new Promise<string>(() => {}), 50, 1);
    void loader.load('a');
    const waiting = loader.load('b').catch((err: unknown) => err);
    loader.clear();
    return waiting;
  }

  it.each([
    ['dropped', 'preview.imageDropped', 'Dropped to save memory. Reopen the document to load it again.'],
    ['cleared', 'preview.imageCleared', 'The document no longer needs this image.'],
  ] as const)('says why a %s image stopped loading, in the UI language (Ruling 87)', async (why, key, english) => {
    const load = vi.spyOn(ImageLoader.prototype, 'load').mockRejectedValue(await stopped(why));
    onTestFinished(() => load.mockRestore());
    registerLanguage({ tag: 'xx', nativeName: 'xx', messages: { [key]: 'Angehalten.' } as Record<string, string> });
    onTestFinished(() => setUiLanguage('en'));
    const { container } = show('![pic](a.png)\n');
    await vi.waitFor(() => expect(shownParts(container.querySelector('.image-alt'))).toEqual(['pic', english]));

    setUiLanguage('xx');
    flushSync();

    await vi.waitFor(() => expect(shownParts(container.querySelector('.image-alt'))).toEqual(['pic', 'Angehalten.']));
  });
});

describe('Preview images for screen readers (spec item 9)', () => {
  it('names a blocked remote image by its alt text and gives the reason as its description', () => {
    const { getByRole } = show('![A chart](https://example.com/c.png)\n');

    const box = getByRole('img', { name: 'A chart', description: 'Remote images are blocked to protect your privacy.' });
    expect(box.hasAttribute('title')).toBe(false);
    expect(shownParts(box)).toEqual(['A chart']);
  });

  it('names a broken image by its alt text and gives the load error as its description', async () => {
    readImage.mockRejectedValue('Could not read /notes/gone.png: No such file or directory');
    const { getByRole } = show('![Gone](gone.png)\n');

    const box = await vi.waitFor(() =>
      getByRole('img', { name: 'Gone', description: 'Could not read /notes/gone.png: No such file or directory' }),
    );
    expect(box.hasAttribute('title')).toBe(false);
    expect(shownParts(box)).toEqual(['Gone', 'Could not read /notes/gone.png: No such file or directory']);
  });

  it('names an image with no alt text "Image"', () => {
    const { getByRole } = show('![](https://example.com/c.png)\n');

    expect(getByRole('img', { name: 'Image', description: 'Remote images are blocked to protect your privacy.' })).toBeTruthy();
  });

  it('gives each image its own description id', () => {
    const { container } = show('![One](https://example.com/1.png) ![Two](https://example.com/2.png)\n');

    const ids = [...container.querySelectorAll('.image-alt')].map((box) => box.getAttribute('aria-describedby'));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => id && container.querySelector(`.image-alt > #${id}.image-alt-reason`))).toBe(true);
  });

  it('hides the privacy reason on screen, as the banner says it once, but shows every other reason (Ruling 187)', async () => {
    readImage.mockRejectedValue('Could not read /notes/gone.png: No such file or directory');
    const { container, getByRole } = show('![Web](https://example.com/w.png) ![Far](ftp://example.com/f.png) ![Gone](gone.png)\n');

    const web = getByRole('img', { name: 'Web', description: BLOCKED });
    expect(web.querySelector('.image-alt-reason')!.classList.contains('sr-only')).toBe(true);
    expect(shownParts(web)).toEqual(['Web']);
    expect(shownParts(getByRole('img', { name: 'Far' }))).toEqual(['Far', 'Lintel loads images from http and https addresses only.']);
    await vi.waitFor(() =>
      expect(shownParts(getByRole('img', { name: 'Gone' }))).toEqual(['Gone', 'Could not read /notes/gone.png: No such file or directory']),
    );
    // Only the banner says it, not each image; Find skips .sr-only text too.
    expect(visibleText(container.querySelector('.content'))).not.toContain('privacy');
  });

  it('points each description at its own pane when two previews show images (Ruling 135)', () => {
    const panes = [
      show('![One](https://example.com/1.png) ![Two](ftp://example.com/2.png)\n').container,
      show('![Three](https://example.com/3.png) ![Four](ftp://example.com/4.png)\n').container,
    ];

    for (const pane of panes) {
      const boxes = [...pane.querySelectorAll('[aria-describedby]')];
      expect(boxes).toHaveLength(2);
      for (const box of boxes) expect(pane.contains(document.getElementById(box.getAttribute('aria-describedby')!))).toBe(true);
    }
  });
});

describe('Preview remote images (spec: Remote images)', () => {
  const BANNER = 'This document has remote images.';
  const CHART = '![A chart](https://example.com/c.png)\n';
  const chartUri = `data:image/png;base64,${btoa('https://example.com/c.png')}`;

  function banner(container: Element) {
    return [...container.querySelectorAll('.remote-images')].find((el) => el.textContent?.includes(BANNER));
  }

  function button(container: Element, name: string) {
    return [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
    )!;
  }

  it("with 'ask', shows the banner and gives the image no network src", async () => {
    const { container } = show(CHART);

    expect(banner(container)).toBeDefined();
    await vi.waitFor(() => expect(get(announced).polite).toContain(BANNER));
    expect(container.querySelector('img')).toBeNull();
    expect(shownParts(container.querySelector('.image-alt'))).toEqual(['A chart']);
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it('Load images fetches through Rust and sets the data URI, for that doc only', async () => {
    const first = show(CHART);
    const second = show('![Map](https://example.com/m.png)\n');

    click(button(first.container, 'Load images'));
    flushSync();

    expect(fetchRemote).toHaveBeenCalledWith('https://example.com/c.png');
    await vi.waitFor(() => expect(first.container.querySelector('img')?.getAttribute('src')).toBe(chartUri));
    expect(banner(first.container)).toBeUndefined();
    expect(banner(second.container)).toBeDefined();
    expect(second.container.querySelector('img')).toBeNull();
    expect(fetchRemote).toHaveBeenCalledTimes(1);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('keeps the choice for the doc if its preview is built again, and asks for a new doc', async () => {
    const result = renderMarkdown(CHART);
    const first = render(Preview, { result, docId: 'kept-doc', docPath: '/notes/doc.md' });
    click(button(first.container, 'Load images'));
    first.unmount();

    const again = render(Preview, { result, docId: 'kept-doc', docPath: '/notes/doc.md' });
    const reopened = render(Preview, { result, docId: 'reopened-doc', docPath: '/notes/doc.md' });

    expect(banner(again.container)).toBeUndefined();
    await vi.waitFor(() => expect(again.container.querySelector('img')?.getAttribute('src')).toBe(chartUri));
    expect(banner(reopened.container)).toBeDefined();
  });

  it("Always load saves 'load' and hides the banner", async () => {
    const { container } = show(CHART);

    click(button(container, 'Always load'));
    flushSync();

    expect(updateSettings).toHaveBeenCalledWith({ remoteImages: 'load' });
    expect(banner(container)).toBeUndefined();
    await vi.waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(chartUri));
  });

  // As update_settings rejects when the store cannot save.
  it('says why Always load could not be saved, in words from the catalog', async () => {
    vi.mocked(updateSettings).mockRejectedValueOnce({
      code: 'settings.notSaved',
      args: { reason: 'disk full' },
      message: 'Rust English',
    });
    const { container } = show(CHART);

    click(button(container, 'Always load'));
    flushSync();

    await vi.waitFor(() =>
      expect(vi.mocked(message)).toHaveBeenCalledWith('Could not save settings: disk full', { title: 'Lintel', kind: 'error' }),
    );
  });

  it('closing the banner keeps the image blocked', () => {
    const { container } = show(CHART);

    click(button(container, 'Keep images blocked'));
    flushSync();

    expect(banner(container)).toBeUndefined();
    expect(container.querySelector('img')).toBeNull();
    expect(shownParts(container.querySelector('.image-alt'))).toEqual(['A chart']);
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it("with 'load', fetches with no banner, and //host as https (Ruling 124)", async () => {
    settings.remoteImages = 'load';
    const { container } = show('![A](https://example.com/c.png) ![B](//example.com/b.png)\n');

    expect(banner(container)).toBeUndefined();
    expect(fetchRemote).toHaveBeenCalledWith('https://example.com/c.png');
    expect(fetchRemote).toHaveBeenCalledWith('https://example.com/b.png');
    await vi.waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(chartUri));
  });

  it("with 'block', shows no banner and never fetches", () => {
    settings.remoteImages = 'block';
    const { container } = show(CHART);

    expect(banner(container)).toBeUndefined();
    expect(shownParts(container.querySelector('.image-alt'))).toEqual(['A chart']);
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it('shows no banner for a doc without remote images, nor for other schemes', () => {
    const { container } = show('![pic](a.png) ![old](ftp://example.com/a.png) ![x](data:image/png;base64,AA)\n');

    expect(banner(container)).toBeUndefined();
    expect([...container.querySelectorAll('.image-alt')].map((b) => shownParts(b))).toEqual([['old', HTTP_ONLY]]);
  });

  it('never loads another scheme, even when remote images are allowed', () => {
    settings.remoteImages = 'load';
    const { container } = show('![old](ftp://example.com/a.png)\n');

    expect(shownParts(container.querySelector('.image-alt'))).toEqual(['old', HTTP_ONLY]);
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it('shows the alt text with the reason when a fetch fails', async () => {
    settings.remoteImages = 'load';
    fetchRemote.mockRejectedValue({ code: 'files.notImageFile', args: {}, message: 'Not an image file.' });
    const { container } = show(CHART);

    await vi.waitFor(() => expect(reasonOf(container.querySelector('.image-alt'))).toBe('Not an image file.'));
    expect(shownParts(container.querySelector('.image-alt'))).toEqual(['A chart', 'Not an image file.']);
  });

  // Ruling 137: a remote image is fetched at most once while the doc is open.
  it('makes no new fetch when the doc renders again after a failure', async () => {
    settings.remoteImages = 'load';
    fetchRemote.mockRejectedValue('The server answered 404 Not Found.');
    const { container, rerender } = show(CHART);
    await vi.waitFor(() => expect(container.querySelector('.image-alt')).not.toBeNull());

    for (const edit of ['One.', 'Two.', 'Three.']) {
      void rerender({ result: renderMarkdown(`${edit}\n\n${CHART}`) });
      flushSync();
      await vi.waitFor(() => expect(reasonOf(container.querySelector('.image-alt'))).toContain('404'));
    }

    expect(fetchRemote).toHaveBeenCalledTimes(1);
  });

  // Ruling 73: the failure is kept as Rust sent it, so a later render says it in a new language.
  it('says why a fetch failed in the language in use when the doc renders again', async () => {
    registerLanguage({
      tag: 'en-x-fixture',
      nativeName: 'Fixture',
      messages: { 'errors.remote.serverAnswered': 'Fixture: {status}' },
    });
    onTestFinished(() => setUiLanguage('en'));
    settings.remoteImages = 'load';
    fetchRemote.mockRejectedValue({
      code: 'remote.serverAnswered',
      args: { status: '404 Not Found' },
      message: 'The server answered 404 Not Found.',
    });
    const { container, rerender } = show(CHART);
    await vi.waitFor(() => expect(reasonOf(container.querySelector('.image-alt'))).toBe('The server answered 404 Not Found.'));

    setUiLanguage('en-x-fixture');
    void rerender({ result: renderMarkdown(`Again.\n\n${CHART}`) });
    flushSync();

    await vi.waitFor(() => expect(reasonOf(container.querySelector('.image-alt'))).toBe('Fixture: 404 Not Found'));
    expect(fetchRemote).toHaveBeenCalledTimes(1);
  });

  it('sends no queued fetch after the preview closes', async () => {
    settings.remoteImages = 'load';
    const pending: (() => void)[] = [];
    fetchRemote.mockImplementation((url) => new Promise((resolve) => pending.push(() => resolve(`data:${url}`))));
    const images = Array.from({ length: 12 }, (_, i) => `![${i}](https://example.com/${i}.png)`).join('\n\n');
    const { unmount } = show(images);
    expect(fetchRemote).toHaveBeenCalledTimes(4);

    unmount();
    for (const finish of pending) finish();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchRemote).toHaveBeenCalledTimes(4);
  });

  it('sends no queued fetch once remote images are blocked again', async () => {
    settings.remoteImages = 'load';
    const pending: (() => void)[] = [];
    fetchRemote.mockImplementation((url) => new Promise((resolve) => pending.push(() => resolve(`data:${url}`))));
    const images = Array.from({ length: 12 }, (_, i) => `![${i}](https://example.com/${i}.png)`).join('\n\n');
    const { container } = show(images);

    settings.remoteImages = 'block';
    flushSync();
    for (const finish of pending) finish();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchRemote).toHaveBeenCalledTimes(4);
    expect(container.querySelectorAll('img')).toHaveLength(0);
  });

  it('fetches an image used twice only once', async () => {
    settings.remoteImages = 'load';
    const { container } = show(`${CHART}\n${CHART}`);

    await vi.waitFor(() => expect(container.querySelectorAll(`img[src="${chartUri}"]`)).toHaveLength(2));
    expect(fetchRemote).toHaveBeenCalledTimes(1);
  });
});

describe('Preview links', () => {
  it('opens a web link in the system browser and never navigates', () => {
    const { container } = show('[site](https://example.com/a)\n');

    const event = click(container.querySelector('a'));

    expect(event.defaultPrevented).toBe(true);
    expect(openUrl).toHaveBeenCalledWith('https://example.com/a');
  });

  it('scrolls to a heading for #anchor and reports its line', () => {
    const { container, onLineVisible } = show('[go](#Details)\n\nText\n\n## Details\n');

    const event = click(container.querySelector('a'));

    expect(event.defaultPrevented).toBe(true);
    expect(onLineVisible).toHaveBeenCalledWith(5);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('ignores an anchor that only raw HTML claims, so a forged id leads nowhere', () => {
    const { container, onLineVisible } = show('[go](#h-fake)\n\n<div id="h-fake">x</div>\n');

    expect(click(container.querySelector('a')).defaultPrevented).toBe(true);
    expect(onLineVisible).not.toHaveBeenCalled();
  });

  it('opens a relative .md link through openPaths, resolved against the doc folder', () => {
    const { container } = show('[next](../other.md#part)\n');

    click(container.querySelector('a'));

    expect(openPaths).toHaveBeenCalledWith(['/other.md']);
  });

  it('does nothing for a link to a file that is not markdown, but still never navigates', () => {
    const { container } = show('[data](data.csv)\n');

    expect(click(container.querySelector('a')).defaultPrevented).toBe(true);
    expect(openPaths).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('never lets a middle click on a link do its default', () => {
    const { container } = show('[site](https://example.com/a)\n');

    expect(click(container.querySelector('a'), 'auxclick').defaultPrevented).toBe(true);
  });

  it('handles a click on an element inside a link', () => {
    const { container } = show('[**bold**](mailto:a@b.test)\n');

    click(container.querySelector('a strong'));

    expect(openUrl).toHaveBeenCalledWith('mailto:a@b.test');
  });
});

describe('Preview layout', () => {
  it('replaces the previous render, and caps the width only when reading', async () => {
    const { container, rerender } = show('# One\n');
    expect(container.querySelector('.preview')?.classList.contains('reading')).toBe(false);

    await rerender({ result: renderMarkdown('# Two\n'), reading: true });

    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelector('h1')?.textContent).toBe('Two');
    expect(container.querySelector('.preview')?.classList.contains('reading')).toBe(true);
  });

  it('loads article.css, which styles its .article root (Ruling 322)', () => {
    const { container } = show('# One\n');
    expect(container.querySelector('.preview')!.classList.contains('article')).toBe(true);
    const sheets = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '');
    expect(sheets.some((css) => css.includes('.article.reading .page'))).toBe(true);
  });
});

describe('Preview scroll sync', () => {
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => restoreLayout());

  function scrollBy(scroller: Element, top: number) {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event('scroll'));
  }

  it('reports a user scroll, but not the scroll scrollToLine made', () => {
    const { component, container, onLineVisible } = show('# A\n\nb\n\nc\n');
    const scroller = container.querySelector('.preview')!;

    component.scrollToLine(3);
    expect(scroller.scrollTop).toBe(100);
    scroller.dispatchEvent(new Event('scroll'));
    expect(onLineVisible).not.toHaveBeenCalled();

    scrollBy(scroller, 200);
    expect(onLineVisible).toHaveBeenCalledWith(5);
  });

  it('syncs lines after the last block toward the end of the content', () => {
    const view = render(Preview, { result: renderMarkdown('# A\n\nb\n'), docId: 'doc-end', lineCount: 6 });

    view.component.scrollToLine(5);

    // Between line 3 at 100 px and the end (line 7) at 200 px.
    expect(view.container.querySelector('.preview')!.scrollTop).toBe(150);
  });

  it('still syncs to the block after a diagram draws (Ruling 100)', async () => {
    const src = '# A\n\n```mermaid\ngraph TD; Sync\n```\n\nc\n';
    const { container, rerender, onLineVisible } = show(src);
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram')).not.toBeNull());
    // The next patch measures with the drawn diagram in place.
    await rerender({ result: renderMarkdown(src + '\nd\n') });

    scrollBy(container.querySelector('.preview')!, 100);

    expect(onLineVisible).toHaveBeenCalledWith(3);
  });

  it('ignores a forged source line in raw HTML (Ruling 85)', () => {
    const src = '# A\n\n<div data-source-line="50">x</div>\n\nc\n\nd\n\ne\n';
    const { container, onLineVisible } = show(src);

    scrollBy(container.querySelector('.preview')!, 150);

    expect(onLineVisible).toHaveBeenCalledWith(4);
  });
});

describe('Preview diagrams', () => {
  const diagram = (name: string) => '# A\n\n```mermaid\ngraph TD; ' + name + '\n```\n\nc\n';
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => restoreLayout());

  it('draws its diagrams once when it mounts, not again for the unchanged theme (Ruling 304)', async () => {
    const { container } = show(diagram('Once'));
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());

    expect(renderMermaidIn).toHaveBeenCalledTimes(1);
  });

  it('draws nothing in a hidden tab until it is shown (Ruling 115)', async () => {
    restoreLayout(); // jsdom without the fake layout measures 0: hidden
    restoreLayout = () => {};
    const resized: (() => void)[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const { container } = show(diagram('Hidden'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mermaid.initialize).not.toHaveBeenCalled();
      expect(container.querySelector('pre.mermaid-src')).not.toBeNull();

      Object.defineProperty(container.querySelector('.preview'), 'clientHeight', { value: 400 });
      for (const callback of resized) callback();

      await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it('draws a mermaid block as a diagram that keeps its source line', async () => {
    const { container } = show(diagram('Draw'));

    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());
    const box = container.querySelector<HTMLElement>('.content > .mermaid-diagram')!;
    expect(box.dataset.sourceLine).toBe('3');
    expect(box.textContent).toBe('default:graph TD; Draw');
  });

  it('keeps a drawn diagram through an edit elsewhere, without drawing it again', async () => {
    const { container, rerender } = show(diagram('Keep'));
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram')).not.toBeNull());

    void rerender({ result: renderMarkdown(diagram('Keep') + '\nMore.\n') });
    flushSync();

    expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull();
    expect(container.querySelector('pre.mermaid-src')).toBeNull();
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it('shows a broken diagram as an error box and still renders the rest', async () => {
    mermaid.render.mockRejectedValue(new Error('Parse error on line 1:\nfoo'));
    const { container } = show(diagram('Broken'));

    await vi.waitFor(() =>
      expect(container.querySelector('.mermaid-error strong')?.textContent).toBe(
        'Parse error on line 1 of the diagram (file line 4):',
      ),
    );
    expect(container.querySelector('h1')?.textContent).toBe('A');
    expect(container.querySelector('.content p')?.textContent).toBe('c');
  });

  it('draws diagrams again in the dark theme when the resolved theme changes (Ruling 128)', async () => {
    applyTheme(withTheme('light'));
    const { container } = show(diagram('Theme'));
    await vi.waitFor(() => expect(container.querySelector('svg')?.textContent).toBe('default:graph TD; Theme'));

    applyTheme(withTheme('dark'));

    await vi.waitFor(() => expect(container.querySelector('svg')?.textContent).toBe('dark:graph TD; Theme'));
  });

  it('draws diagrams again when the palette of the shown theme changes', async () => {
    applyTheme(withTheme('light'));
    const was = settings.palettes.light;
    onTestFinished(() => void (settings.palettes.light = was));
    const { container } = show('```mermaid\npie\n  "A" : 1\n```\n');
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());

    settings.palettes.light = { ...was, accent: '#B91C1C' };
    flushSync();

    await vi.waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(2));
  });

  it('draws a new preview in the theme already applied', async () => {
    applyTheme(withTheme('dark'));
    const { container } = show(diagram('Late'));

    await vi.waitFor(() => expect(container.querySelector('svg')?.textContent).toBe('dark:graph TD; Late'));
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it('is an image named and described from accTitle and accDescr, with its SVG hidden (spec item 9)', async () => {
    const { container, getByRole } = show('```mermaid\ngraph TD\n  accTitle: Sales\n  accDescr: By month\n  A-->B\n```\n');
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());

    const wrapper = getByRole('img', { name: 'Sales', description: 'By month' });
    expect(wrapper.classList).toContain('mermaid-diagram');
    expect(wrapper.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });

  // A language change patches again, so both come back in the new language (Rulings 38, 50).
  it('names a diagram and says why a formula is not drawn in the UI language, and again in a new one', async () => {
    registerLanguage({
      tag: 'xx',
      nativeName: 'xx',
      messages: { 'a11y.diagram': 'Schaubild', 'render.math.tooDeep': 'Zu tief.' } as Record<string, string>,
    });
    onTestFinished(() => setUiLanguage('en'));
    const deep = `${'{'.repeat(45)}x${'}'.repeat(45)}`;
    const { container, getByRole } = show(`${diagram('Named')}\n$$\n${deep}\n$$\n\nInline $${deep}$.\n`);
    await vi.waitFor(() => expect(getByRole('img', { name: 'Diagram' })).toBeTruthy());
    expect(container.querySelector('.math-error strong')!.textContent).toBe('This formula is nested too deeply to draw.');

    setUiLanguage('xx');
    flushSync();

    await vi.waitFor(() => expect(getByRole('img', { name: 'Schaubild' })).toBeTruthy());
    expect(container.querySelector('.math-error strong')!.textContent).toBe('Zu tief.');
    const inline = container.querySelector<HTMLElement>('.math-inline-error')!;
    expect([inline.title, inline.querySelector('.sr-only')!.textContent]).toEqual(['Zu tief.', 'Zu tief.']);
  });

  it('is named "Diagram" without accTitle (spec item 9)', async () => {
    const { container, getByRole } = show(diagram('Plain'));
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());

    const wrapper = getByRole('img', { name: 'Diagram' });
    expect(wrapper.hasAttribute('aria-describedby')).toBe(false);
    expect(wrapper.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('Preview wide content (spec item 9)', () => {
  const TABLE = '| Item | Price |\n|---|---:|\n| Tea | 2 |\n';
  const DIAGRAM = '```mermaid\ngraph TD\n  accTitle: Sales\n  A-->B\n```\n';
  let wide = true;
  let restoreLayout: () => void;
  let restoreWidths: () => void;
  beforeEach(() => {
    wide = true;
    restoreLayout = fakePreviewLayout();
    restoreWidths = fakeScrollWidths((el) => wide && el.matches('.table-scroll, pre, .mermaid-diagram'));
  });
  afterEach(() => {
    restoreWidths();
    restoreLayout();
  });

  it('marks a wide table after every patch, since the patch replaces it', async () => {
    const { container, getByRole, rerender } = show(TABLE);
    const first = getByRole('region', { name: 'Table' });
    expect(first.getAttribute('tabindex')).toBe('0');

    await rerender({ result: renderMarkdown('# Costs\n\n' + TABLE) });

    const second = getByRole('region', { name: 'Table' });
    expect(second).not.toBe(first);
    expect(second.getAttribute('tabindex')).toBe('0');
    expect(container.querySelector('.content')!.contains(second)).toBe(true);
  });

  // Ruling 10: marked once, so the names must follow a language change.
  it('names a wide table and code block in the UI language, and again in a new one', () => {
    registerLanguage({ tag: 'xx', nativeName: 'xx', messages: { 'a11y.table': 'Tabelle', 'a11y.code': 'Quelltext' } as Record<string, string> });
    onTestFinished(() => setUiLanguage('en'));
    const { getByRole } = show(TABLE + '\n```\ncode\n```\n');
    expect(getByRole('region', { name: 'Table' })).toBeTruthy();

    setUiLanguage('xx');
    flushSync();

    expect(getByRole('region', { name: 'Tabelle' })).toBeTruthy();
    expect(getByRole('region', { name: 'Quelltext' })).toBeTruthy();
  });

  it('marks a wide diagram drawn after the patch, which stays an image named by its accTitle (Ruling 142)', async () => {
    const { container, getByRole } = show(DIAGRAM);
    expect(container.querySelector('pre.mermaid-src')?.hasAttribute('tabindex')).toBe(false);

    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());

    const diagram = getByRole('img', { name: 'Sales' });
    expect(diagram.getAttribute('tabindex')).toBe('0');
  });

  it('marks the diagram drawn again for a new theme (Ruling 142)', async () => {
    applyTheme(withTheme('light'));
    const { container, getByRole } = show(DIAGRAM);
    await vi.waitFor(() => expect(container.querySelector('svg')?.textContent).toContain('default:'));
    const light = getByRole('img', { name: 'Sales' });

    applyTheme(withTheme('dark'));

    await vi.waitFor(() => expect(container.querySelector('svg')?.textContent).toContain('dark:'));
    const dark = getByRole('img', { name: 'Sales' });
    expect(dark).not.toBe(light);
    expect(dark.getAttribute('tabindex')).toBe('0');
  });

  it('marks and unmarks on a resize', () => {
    const resized: (() => void)[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      wide = false;
      const { queryByRole } = show(TABLE);
      expect(queryByRole('region', { name: 'Table' })).toBeNull();

      wide = true;
      for (const callback of resized) callback();
      expect(queryByRole('region', { name: 'Table' })?.getAttribute('tabindex')).toBe('0');

      wide = false;
      for (const callback of resized) callback();
      expect(queryByRole('region', { name: 'Table' })).toBeNull();
      expect(document.querySelector('.content [tabindex]')).toBeNull();
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("scrolls a table the document wrote as HTML in a wrapper of its own, marked like any other (Ruling 155)", () => {
    const { container, getAllByRole } = show('<table data-source-line="1"><tr><td>Raw</td></tr></table>\n\n' + TABLE);
    const wrappers = [...container.querySelectorAll('.content > .table-scroll')];
    expect(wrappers.map((el) => el.firstElementChild?.localName)).toEqual(['table', 'table']);
    expect(container.querySelector('.table-scroll .table-scroll')).toBeNull();
    // Scroll sync reads top-level lines, so a line the document wrote moves to the wrapper.
    expect([wrappers[0]!.getAttribute('data-source-line'), wrappers[0]!.firstElementChild!.hasAttribute('data-source-line')]).toEqual(['1', false]);
    expect(getAllByRole('region', { name: 'Table' })).toEqual(wrappers);
  });

  it('checks widths again when fonts finish loading, and stops when it goes (Ruling 156)', () => {
    const fonts = new EventTarget();
    const added = vi.spyOn(fonts, 'addEventListener');
    const removed = vi.spyOn(fonts, 'removeEventListener');
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
    try {
      wide = false;
      const { queryByRole, unmount } = show(TABLE);
      expect(queryByRole('region', { name: 'Table' })).toBeNull();

      wide = true;
      fonts.dispatchEvent(new Event('loadingdone'));
      expect(queryByRole('region', { name: 'Table' })).not.toBeNull();

      const listener = added.mock.calls.find(([type]) => type === 'loadingdone')?.[1];
      expect(listener).toBeTypeOf('function');
      unmount();
      expect(removed).toHaveBeenCalledWith('loadingdone', listener);
    } finally {
      delete (document as unknown as Record<string, unknown>).fonts;
    }
  });

  it('takes the tab stop from a block that fits once focus leaves it (Ruling 160)', async () => {
    const fonts = new EventTarget();
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
    try {
      const { container, getByRole, queryByRole } = show(TABLE + '\n[after](https://example.com/)\n');
      const wrapper = getByRole('region', { name: 'Table' });
      wrapper.focus();
      wide = false;
      fonts.dispatchEvent(new Event('loadingdone'));
      expect(wrapper.getAttribute('tabindex')).toBe('0');

      container.querySelector<HTMLElement>('.content a')!.focus();

      await vi.waitFor(() => expect(queryByRole('region', { name: 'Table' })).toBeNull());
      expect(wrapper.hasAttribute('tabindex')).toBe(false);
    } finally {
      delete (document as unknown as Record<string, unknown>).fonts;
    }
  });

  it("draws a diagram at its natural width, which mermaid gives as a max-width, so a wide one can scroll (Ruling 154)", async () => {
    mermaid.render.mockImplementation(async (id: string) => ({
      svg: `<svg id="${id}" width="100%" style="max-width: 1234.5px; background-color: white;" viewBox="0 0 1234.5 80" xmlns="http://www.w3.org/2000/svg"><text>wide</text></svg>`,
    }));
    // A source of its own, so no earlier test's drawing comes from the cache.
    const { container } = show('```mermaid\ngraph LR; Wide\n```\n');
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());

    const svg = container.querySelector<SVGSVGElement>('.mermaid-diagram svg')!;
    expect(svg.getAttribute('width')).toBe('1234.5');
    expect(svg.style.maxWidth).toBe('');
    expect(svg.style.backgroundColor).toBe('white');
  });

  it('never marks the print root', async () => {
    const { container } = render(Preview, { result: renderMarkdown(TABLE + '\n' + DIAGRAM), docId: 'doc-print', print: true });
    await vi.waitFor(() => expect(container.querySelector('.mermaid-diagram svg')).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(container.querySelector('.table-scroll')).not.toBeNull();
    expect(container.querySelector('.content [tabindex], .content [role="region"]')).toBeNull();
  });
});

describe('Preview maths (M1.2)', () => {
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => restoreLayout());

  it('draws formulas during the patch, before diagrams, with no wait', async () => {
    const real = vi.mocked(renderMermaidIn).getMockImplementation()!;
    let drawnFirst: boolean | undefined;
    vi.mocked(renderMermaidIn).mockImplementationOnce((el, theme) => {
      drawnFirst = el.querySelector('.math-inline .katex') !== null;
      return real(el, theme);
    });
    const { container, rerender } = show('Area $\\pi r^2$.\n\n$$\nx^2\n$$\n');

    expect(container.querySelector('.content .math-inline > .katex')).not.toBeNull();
    expect(container.querySelector('.content > .math-display[data-source-line="3"] .katex-display')).not.toBeNull();
    expect(drawnFirst).toBe(true);

    void rerender({ result: renderMarkdown('Now $y$ and $\\frac{1}{$.\n') });
    flushSync();
    expect(container.querySelector('.math-inline > .katex')!.textContent).toContain('y');
    expect(visibleText(container.querySelector('.math-inline-error'))).toBe('$\\frac{1}{$');
  });

  it('does not run KaTeX again for formulas a new patch leaves unchanged (Ruling 29)', () => {
    const { container, rerender } = show('Kept $k_{patch}$.\n\n$$\nk_{block}\n$$\n');
    const render = vi.spyOn(katex as unknown as { __renderToDomTree: (s: string, o: object) => unknown }, '__renderToDomTree');

    void rerender({ result: renderMarkdown('Kept $k_{patch}$, more text.\n\n$$\nk_{block}\n$$\n\nNew $k_{new}$.\n') });
    flushSync();

    expect(render.mock.calls.map(([source]) => source)).toEqual(['k_{new}']);
    render.mockRestore();
    expect(container.querySelectorAll('.content .katex')).toHaveLength(3);
  });

  it("imports math.css itself; article.css stays without it (exports inline article.css)", () => {
    const source = readSource('src/lib/ui/Preview.svelte').replace(/\r\n/g, '\n');
    expect(source).toMatch(/^\s*import '\.\.\/render\/math\.css';$/m);
    expect(readSource('src/lib/render/article.css')).not.toMatch(/math|katex/i);
    show('$x$\n');
    const sheets = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '');
    expect(sheets.some((css) => css.includes('.katex-display') && css.includes('.math-error'))).toBe(true);
  });
});

describe('Preview front matter', () => {
  it('shows the card above the document and keeps it through a re-render', async () => {
    const { container, rerender } = show('---\nname: plan-reviewer\ntools: [Bash, Read]\n---\n# Title\n');

    expect(container.querySelector('.page > .front-matter + .content')).not.toBeNull();
    expect(container.querySelectorAll('.fm-pill')).toHaveLength(2);
    expect(container.querySelector('.content')?.textContent).not.toContain('---');

    await rerender({ result: renderMarkdown('---\nname: other\n---\n# Title\n') });

    expect(container.querySelector('.front-matter')?.textContent).toContain('other');
  });

  it('shows invalid YAML as the card with its error line', () => {
    const { container } = show('---\nname: [unclosed\n---\n# Title\n');

    expect(container.querySelector('.fm-error')?.textContent).toMatch(/at line \d+, column \d+/);
  });
});

describe('Preview find (v0.2.1 M1.3)', () => {
  let restoreLayout: () => void;
  beforeEach(() => (restoreLayout = fakePreviewLayout()));
  afterEach(() => restoreLayout());

  function openFind(view: ReturnType<typeof show>) {
    view.component.openFind();
    flushSync();
    const bar = view.container.querySelector<HTMLElement>('.find-bar');
    const input = bar?.querySelector<HTMLInputElement>('input') ?? null;
    const count = () => bar?.querySelector('.count')?.textContent?.trim();
    const type = (text: string) => {
      input!.value = text;
      input!.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
    };
    const key = (k: string, init: KeyboardEventInit = {}, target: Element = input!) => {
      const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      flushSync();
      return event;
    };
    const button = (name: string) => bar!.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
    return { bar, input, count, type, key, button };
  }

  const marks = (container: Element) => [...container.querySelectorAll('mark.lintel-find')].map((m) => m.textContent);
  const currentMarks = (container: Element) =>
    [...container.querySelectorAll('mark.lintel-find.current')].map((m) => m.textContent);

  const currentIndex = (container: Element) => {
    const marks = [...container.querySelectorAll('mark.lintel-find')];
    return marks.findIndex((m) => m.classList.contains('current'));
  };

  // Both are counts, so both are grouped (Ruling 56); an empty fixture `de-x-fixture` groups with dots.
  it('groups both numbers of the match count in the UI language', () => {
    registerLanguage({ tag: 'de-x-fixture', nativeName: 'de-x-fixture', messages: {} });
    setUiLanguage('de-x-fixture');
    onTestFinished(() => setUiLanguage('en'));
    const view = show(`${'t '.repeat(1234)}\n`);
    const { count, type, key } = openFind(view);

    type('t');
    expect(count()).toBe('1 of 1.234');
    key('Enter', { shiftKey: true });
    expect(count()).toBe('1.234 of 1.234');
  });

  it('opens a find bar with its field focused', () => {
    const view = show('Text.\n');

    const { bar, input } = openFind(view);

    expect(bar).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('guard: keeps the count an aria-live element in the open bar, empty before a search, filled in place after (spec item 5)', () => {
    const { bar, type } = openFind(show('One cat.\n'));
    const count = bar!.querySelector('.count')!;

    expect(count.getAttribute('aria-live')).toBe('polite');
    expect(count.textContent).toBe('');
    type('cat');
    expect(bar!.querySelector('.count')).toBe(count);
    expect(count.textContent).toBe('1 of 1');
  });

  // Size C (v0.2.2 M1.2), as the editor's search panel.
  it('sets the field, buttons and count at 13px, the field and buttons 28px tall', () => {
    const { bar, input, button } = openFind(show('Text.\n'));
    const count = bar!.querySelector<HTMLElement>('.count')!;

    for (const el of [input!, button('Previous match'), button('Next match')]) {
      const style = getComputedStyle(el);
      expect([el.getAttribute('aria-label'), style.fontSize, style.height, style.boxSizing])
        .toEqual([el.getAttribute('aria-label'), '13px', '28px', 'border-box']);
    }
    expect(getComputedStyle(count).fontSize).toBe('13px');
  });

  it('never opens a find bar in the print root', () => {
    const view = render(Preview, { result: renderMarkdown('Text.\n'), docId: 'doc-print', print: true });

    view.component.openFind();
    flushSync();

    expect(view.container.querySelector('.find-bar')).toBeNull();
  });

  it('finds "bold text" in `**bold** text`, ignoring case, and counts the matches', () => {
    const view = show('Some **bold** text.\n');
    const { type, count } = openFind(view);

    type('bold text');
    expect(count()).toBe('1 of 1');
    expect(marks(view.container)).toEqual(['bold', ' text']);
    expect(currentMarks(view.container)).toEqual(['bold', ' text']);
    type('BOLD TEXT');
    expect(count()).toBe('1 of 1');
    expect(marks(view.container)).toEqual(['bold', ' text']);
    expect(currentMarks(view.container)).toEqual(['bold', ' text']);
    type('bolder');
    expect(count()).toBe('No results');
    expect(view.container.querySelector('mark')).toBeNull();
    type('');
    expect(count()).toBe('');
  });

  it('paints the marks of each query in turn, typed over the marks of the last', () => {
    const view = show('Some text here, tea.\n');
    const { type, count, key } = openFind(view);
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => errors.push(e.error);
    window.addEventListener('error', onError);
    try {
      type('t');
      expect([count(), marks(view.container)]).toEqual(['1 of 3', ['t', 't', 't']]);
      type('te');
      expect([count(), marks(view.container)]).toEqual(['1 of 2', ['te', 'te']]);
      key('Enter');
      expect([count(), currentMarks(view.container)]).toEqual(['2 of 2', ['te']]);
      expect(currentIndex(view.container)).toBe(1);
      type('tex');
      expect([count(), marks(view.container)]).toEqual(['1 of 1', ['tex']]);
      type('t');
      expect([count(), marks(view.container)]).toEqual(['1 of 3', ['t', 't', 't']]);
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
    }
  });

  it('searches nothing for a query of spaces only', () => {
    const view = show('- a\n- b\n\n| x | y |\n| - | - |\n| 1 | 2 |\n\nx y\n');
    const before = view.container.querySelector('.content')!.innerHTML;
    const { type, count } = openFind(view);

    type(' ');
    expect(count()).toBe('');
    expect(view.container.querySelector('mark')).toBeNull();
    type('   ');
    expect(count()).toBe('');
    expect(view.container.querySelector('.content')!.innerHTML).toBe(before);
  });

  it('closes on Escape with focus in the preview, and the key goes no further', () => {
    const view = show('one\n');
    const { type } = openFind(view);
    type('one');
    const scroller = view.container.querySelector<HTMLElement>('.preview')!;
    scroller.focus();
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    try {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      view.container.querySelector('.content p')!.dispatchEvent(event);
      flushSync();

      expect(view.container.querySelector('.find-bar')).toBeNull();
      expect(view.container.querySelector('mark')).toBeNull();
      expect(event.defaultPrevented).toBe(true);
      expect(seen).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', seen);
    }
  });

  it('leaves Escape in the preview alone while the bar is closed', () => {
    const view = show('one\n');
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    try {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      view.container.querySelector('.preview')!.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(seen).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', seen);
    }
  });

  it('goes to the next match on Enter and the down button, and back on Shift+Enter and the up button, wrapping', () => {
    const view = show('one\n\ntwo one\n\nthree one\n');
    const { type, count, key, button } = openFind(view);

    type('one');
    expect([count(), currentIndex(view.container)]).toEqual(['1 of 3', 0]);
    key('Enter');
    expect([count(), currentIndex(view.container)]).toEqual(['2 of 3', 1]);
    button('Next match').click();
    flushSync();
    expect([count(), currentIndex(view.container)]).toEqual(['3 of 3', 2]);
    key('Enter');
    expect([count(), currentIndex(view.container)]).toEqual(['1 of 3', 0]);
    key('Enter', { shiftKey: true });
    expect([count(), currentIndex(view.container)]).toEqual(['3 of 3', 2]);
    button('Previous match').click();
    flushSync();
    expect([count(), currentIndex(view.container)]).toEqual(['2 of 3', 1]);
  });

  it('starts at the first match not above the top of the view, or the first match when all are', () => {
    const view = show('word a\n\nword b\n\nword c\n\nword d\n\nword e\n');
    const paragraphs = [...view.container.querySelectorAll('p')];
    // Scrolled 250 px: paragraph i ends at (i + 1) * 100 - 250, so the first two are above the top.
    let scrolled = 250;
    const rangeRect = vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const bottom = (paragraphs.indexOf(this.startContainer.parentElement as HTMLParagraphElement) + 1) * 100 - scrolled;
      return { top: bottom - 20, bottom } as DOMRect;
    });
    try {
      const { type } = openFind(view);

      type('word');
      expect(currentIndex(view.container)).toBe(2);
      scrolled = 900;
      type('wor');
      expect(currentIndex(view.container)).toBe(0);
    } finally {
      rangeRect.mockRestore();
    }
  });

  it('starts below a line cut off at the top of a pane, skips a match with no box, and does not scroll', () => {
    const view = show('word a\n\nword b\n\nword c\n\nword d\n\nword e\n\nword f\n');
    const paragraphs = [...view.container.querySelectorAll('p')];
    const scroller = view.container.querySelector<HTMLElement>('.preview')!;
    // The pane starts 100 px down the window. b straddles its top edge; d has no box (hidden).
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 500 } as DOMRect);
    const tops = [-50, 90, 200, null, 400, 450];
    const rangeRect = vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const start = this.startContainer;
      const top = tops[paragraphs.indexOf((start instanceof Element ? start : start.parentElement!).closest('p')!)];
      return (top === null ? { top: 0, bottom: 0 } : { top, bottom: top + 20 }) as DOMRect;
    });
    try {
      const { type, count } = openFind(view);

      type('w');
      type('wo');
      type('word');

      expect(count()).toBe('3 of 6');
      expect(scroller.scrollTop).toBe(0);
    } finally {
      rangeRect.mockRestore();
    }
  });

  it('centres a match sideways in a wide code block', () => {
    const view = show('```\nfar to the right, needle\n```\n');
    const pre = view.container.querySelector<HTMLElement>('pre')!;
    Object.defineProperty(pre, 'scrollWidth', { value: 1000 });
    Object.defineProperty(pre, 'clientWidth', { value: 200 });
    vi.spyOn(pre, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 200, width: 200 } as DOMRect);
    const rangeRect = vi
      .spyOn(Range.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 500, right: 540, width: 40, top: 0, bottom: 0, height: 0 } as DOMRect);
    try {
      openFind(view).type('needle');
      // 500 - (200 - 40) / 2.
      expect(pre.scrollLeft).toBe(420);
    } finally {
      rangeRect.mockRestore();
    }
  });

  it('centres a match sideways in a wide table, by scrolling its wrapper (Ruling 158)', () => {
    const view = show('| a | b |\n| - | - |\n| far | to the right, needle |\n');
    const wrapper = view.container.querySelector<HTMLElement>('.table-scroll')!;
    Object.defineProperty(wrapper, 'scrollWidth', { value: 1000 });
    Object.defineProperty(wrapper, 'clientWidth', { value: 200 });
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 200, width: 200 } as DOMRect);
    const rangeRect = vi
      .spyOn(Range.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 500, right: 540, width: 40, top: 0, bottom: 0, height: 0 } as DOMRect);
    try {
      openFind(view).type('needle');
      expect(wrapper.scrollLeft).toBe(420);
    } finally {
      rangeRect.mockRestore();
    }
  });

  it('scrolls the current match into view, and a resize then keeps it there', () => {
    const resized: (() => void)[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100 }) as DOMRect;
    const rangeRect = vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(rect(950, 20));
    try {
      const view = show(Array.from({ length: 9 }, (_, i) => `p${i}`).join('\n\n') + '\n\nneedle\n');
      const scroller = view.container.querySelector<HTMLElement>('.preview')!;
      vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(0, 400));
      const { type } = openFind(view);

      type('needle');
      // Centred: 950 - (400 - 20) / 2.
      expect(scroller.scrollTop).toBeCloseTo(760);

      for (const callback of resized) callback();
      expect(scroller.scrollTop).toBeCloseTo(760);
    } finally {
      rangeRect.mockRestore();
      globalThis.ResizeObserver = original;
    }
  });

  it('closes on Escape, clears the marks and puts the DOM back, and the key goes no further', () => {
    const view = show('one **two** one\n');
    const before = view.container.querySelector('.content')!.innerHTML;
    const { type, key } = openFind(view);
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    try {
      type('one');
      expect(view.container.querySelectorAll('mark')).toHaveLength(2);

      const event = key('Escape');

      expect(view.container.querySelector('.find-bar')).toBeNull();
      expect(view.container.querySelector('.content')!.innerHTML).toBe(before);
      expect(event.defaultPrevented).toBe(true);
      expect(seen).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(view.container.querySelector('.preview'));
    } finally {
      window.removeEventListener('keydown', seen);
    }
  });

  it('closes on the x button, and on Escape with focus on a bar button', () => {
    const view = show('one\n');
    let find = openFind(view);
    find.type('one');

    find.button('Close find bar').click();
    flushSync();
    expect(view.container.querySelector('.find-bar')).toBeNull();
    expect(view.container.querySelector('mark')).toBeNull();

    find = openFind(view);
    find.key('Escape', {}, find.button('Next match'));
    expect(view.container.querySelector('.find-bar')).toBeNull();
  });

  it('selects the query when opened again, and keeps it through a close', () => {
    const view = show('one\n');
    const { type, input, key } = openFind(view);
    type('one');

    view.component.openFind();
    flushSync();
    expect([input!.selectionStart, input!.selectionEnd]).toEqual([0, 3]);
    expect(document.activeElement).toBe(input);

    key('Escape');
    const again = openFind(view);
    expect(again.input!.value).toBe('one');
    expect([again.input!.selectionStart, again.input!.selectionEnd]).toEqual([0, 3]);
    expect(again.count()).toBe('1 of 1');
  });

  it('keeps the bar open and searches again when the preview renders again, keeping the current match if it is still there', async () => {
    const view = show('one\n\none\n\none\n');
    const { type, key, count } = openFind(view);
    type('one');
    key('Enter');
    expect(count()).toBe('2 of 3');

    await view.rerender({ result: renderMarkdown('one\n\none\n\none\n\none\n') });
    expect(count()).toBe('2 of 4');
    expect(marks(view.container)).toEqual(['one', 'one', 'one', 'one']);
    expect(currentIndex(view.container)).toBe(1);
    // The search after the diagrams settle runs on the painted DOM.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(count()).toBe('2 of 4');
    expect(marks(view.container)).toEqual(['one', 'one', 'one', 'one']);
    expect(currentIndex(view.container)).toBe(1);

    await view.rerender({ result: renderMarkdown('one\n') });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(count()).toBe('1 of 1');
    expect(marks(view.container)).toEqual(['one']);

    await view.rerender({ result: renderMarkdown('two\n') });
    expect(count()).toBe('No results');
    expect(view.container.querySelector('.find-bar')).not.toBeNull();
  });

  it('searches again once a diagram has drawn', async () => {
    mermaid.render.mockRejectedValue(new Error('Parse error on line 1:\nzebra'));
    const view = show('# A\n\n```mermaid\ngraph TD; Stripes\n```\n');
    const { type, count } = openFind(view);

    type('zebra');

    await vi.waitFor(() => expect(count()).toBe('1 of 1'));
    expect(marks(view.container)).toEqual(['zebra']);
  });

  it('searches once per render when the render draws no diagram', async () => {
    const view = show('one\n');
    openFind(view).type('one');
    await new Promise((resolve) => setTimeout(resolve, 20));
    vi.mocked(findMatches).mockClear();

    await view.rerender({ result: renderMarkdown('one\n\none\n') });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(findMatches).toHaveBeenCalledOnce();
  });

  it('searches again after the patch draws formulas, so their TeX is never counted or marked', async () => {
    const view = show('Edge $e^2$ here.\n');
    const { type, key, count } = openFind(view);
    const inFormula = () => view.container.querySelectorAll('.math-inline mark').length;
    type('e');
    key('Enter');
    expect(count()).toBe('2 of 4');

    // The same document twice: the second patch redraws from the cache.
    for (const src of ['Edge $e^2$ here.\n\nMore $e$.\n', 'Edge $e^2$ here.\n\nMore $e$.\n']) {
      await view.rerender({ result: renderMarkdown(src) });
      expect(count()).toBe('2 of 5');
      expect(marks(view.container)).toEqual(['E', 'e', 'e', 'e', 'e']);
      expect(currentIndex(view.container)).toBe(1);
      expect(inFormula()).toBe(0);
    }
  });

  it('skips the search after a draw that a newer draw replaced', async () => {
    const view = show('# A\n\n```mermaid\ngraph TD; Both\n```\n');
    await vi.waitFor(() => expect(view.container.querySelector('.mermaid-diagram')).not.toBeNull());
    // Both themes cached, so each draw below places its diagram at once.
    applyTheme(withTheme('dark'));
    await vi.waitFor(() => expect(view.container.querySelector('svg')?.textContent).toBe('dark:graph TD; Both'));
    applyTheme(withTheme('light'));
    await vi.waitFor(() => expect(view.container.querySelector('svg')?.textContent).toBe('default:graph TD; Both'));
    openFind(view).type('both');
    vi.mocked(findMatches).mockClear();

    applyTheme(withTheme('dark'));
    flushSync();
    applyTheme(withTheme('light'));
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(findMatches).toHaveBeenCalledOnce();
  });

  it('colours marks in rules of their own, which a webview without ::highlight still reads', () => {
    openFind(show('one\n'));
    const css = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n');
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim());

    const markRules = selectors.filter((sel) => sel.includes('mark.lintel-find'));
    expect(markRules.length).toBeGreaterThanOrEqual(2);
    expect(markRules.filter((sel) => sel.includes('::highlight'))).toEqual([]);
    expect(selectors.some((sel) => sel.includes('::highlight(lintel-find-current)'))).toBe(true);
  });

  it('gives the count a fixed minimum width, so the buttons do not move as it changes', () => {
    openFind(show('one\n'));
    const css = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n');
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => /\.count\b/.test(m[1]) && /min-width/.test(m[2]));

    expect(rule?.[2]).toMatch(/min-width:\s*[1-9]/);
  });

  describe('on the Highlight API path (v0.2.1 Ruling 25)', () => {
    let api: ReturnType<typeof stubHighlightApi>;
    beforeEach(() => (api = stubHighlightApi()));
    // Unmounted first: a bar clears its highlights as it goes.
    afterEach(() => {
      cleanup();
      api.restore();
    });

    const expected = (view: ReturnType<typeof show>, query: string) =>
      findMatches(view.container.querySelector('.content')!, query).flatMap((match) =>
        match.map((p) => p.node.data.slice(p.from, p.to)),
      );
    const registered = (view: ReturnType<typeof show>) => api.rangesIn(view.container).map(([, text]) => text);

    it('uses the Highlight API when there is one: no marks, and the highlights go on close', () => {
      const view = show('one **two** two\n');
      const before = view.container.querySelector('.content')!.innerHTML;
      const { type, key, count } = openFind(view);

      type('two');
      expect(count()).toBe('1 of 2');
      expect(view.container.querySelector('mark')).toBeNull();
      expect(view.container.querySelector('.content')!.innerHTML).toBe(before);
      expect(api.texts('lintel-find-current')).toEqual(['two']);
      expect(api.texts('lintel-find')).toEqual(['two']);
      type('one two');
      expect(api.texts('lintel-find-current')).toEqual(['one ', 'two']);

      key('Escape');
      expect(api.texts('lintel-find')).toEqual([]);
      expect(api.texts('lintel-find-current')).toEqual([]);
    });

    it('keeps only the latest search registered, and nothing of this preview once the bar closes', () => {
      const view = show('A **bold** bolt, then **bold** text.\n');
      const { type, key } = openFind(view);

      for (const query of ['b', 'bo', 'bol', 'bold', 'bold ', 'bold t', 'bold text']) {
        type(query);
        expect(registered(view).sort()).toEqual(expected(view, query).sort());
      }
      key('Enter');
      key('Enter', { shiftKey: true });
      expect(registered(view).sort()).toEqual(expected(view, 'bold text').sort());

      key('Escape');
      expect(registered(view)).toEqual([]);
      expect([...api.setNames].sort()).toEqual([
        'lintel-find',
        'lintel-find-current',
      ]);
    });

    it('leaves nothing registered after a close by Escape in the preview, by the x button and after reopening', () => {
      const view = show('A **bold** bolt.\n');
      let find = openFind(view);
      find.type('bold');
      view.container.querySelector('.content p')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(registered(view)).toEqual([]);

      find = openFind(view);
      expect(registered(view)).toEqual(['bold']);
      find.type('bo');
      find.button('Close find bar').click();
      flushSync();
      expect(registered(view)).toEqual([]);
    });

    it("never removes another preview's highlights", () => {
      const one = show('A **bold** bolt.\n');
      const two = show('More **bold** here.\n');
      const findOne = openFind(one);
      findOne.type('bold');
      const findTwo = openFind(two);
      findTwo.type('bo');
      findTwo.type('bold');

      findOne.key('Escape');
      expect(registered(one)).toEqual([]);
      expect(registered(two)).toEqual(['bold']);
      findTwo.key('Escape');
      expect(registered(two)).toEqual([]);
    });

    it('repaints the searched text for a frame after highlights go, on a new search, a step and a close', () => {
      const frames: FrameRequestCallback[] = [];
      const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
      const runFrames = () => frames.splice(0).forEach((cb) => cb(0));
      try {
        const view = show('A **bold** bolt, **bold**.\n');
        const content = view.container.querySelector<HTMLElement>('.content')!;
        const { type, key } = openFind(view);

        type('bo');
        runFrames();
        runFrames();
        expect(content.style.opacity).toBe('');

        type('bol');
        expect(content.style.opacity).toBe('0.999');
        runFrames();
        expect(content.style.opacity).toBe('0.999');
        runFrames();
        expect(content.style.opacity).toBe('');

        key('Enter');
        expect(content.style.opacity).toBe('0.999');
        runFrames();
        runFrames();

        key('Escape');
        expect(content.style.opacity).toBe('0.999');
        runFrames();
        runFrames();
        expect(content.style.opacity).toBe('');
        expect(content.getAttribute('style')).toBeNull();
      } finally {
        raf.mockRestore();
      }
    });
  });
});

describe('Preview task boxes (v0.2.2 M1.3)', () => {
  function showTasks(src: string, onToggleTask = vi.fn(() => true)) {
    docCount += 1;
    const view = render(Preview, {
      result: renderMarkdown(src, { interactiveTasks: true }),
      docId: `doc-${docCount}`,
      onToggleTask,
    });
    const boxes = () => [...view.container.querySelectorAll<HTMLInputElement>('.content input')];
    return { ...view, onToggleTask, boxes };
  }

  function space(el: Element, repeat = false): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true, repeat });
    el.dispatchEvent(event);
    return event;
  }

  it('asks for the toggle at the box source offset on a click, and keeps the flip it took', () => {
    const { boxes, onToggleTask } = showTasks('- [ ] a\n- [x] b\n');

    const event = click(boxes()[1]);

    expect(onToggleTask).toHaveBeenCalledExactlyOnceWith(10);
    expect(event.defaultPrevented).toBe(false);
    expect(boxes()[1].checked).toBe(false);
  });

  it('puts the box back when the toggle is refused', () => {
    const { boxes } = showTasks('- [ ] a\n', vi.fn(() => false));

    const event = click(boxes()[0]);

    expect(event.defaultPrevented).toBe(true);
    expect(boxes()[0].checked).toBe(false);
  });

  it('toggles on Space on a focused box, once however long the key is held', () => {
    const { boxes, onToggleTask } = showTasks('- [ ] a\n');
    boxes()[0].focus();

    const first = space(boxes()[0]);
    space(boxes()[0], true);

    expect(first.defaultPrevented).toBe(true);
    expect(onToggleTask).toHaveBeenCalledExactlyOnceWith(2);
    expect(boxes()[0].checked).toBe(true);
  });

  it('keeps focus on the toggled box when the next render replaces it', async () => {
    const { boxes, rerender } = showTasks('- [ ] a\n- [ ] b\n');
    boxes()[1].focus();
    space(boxes()[1]);

    await rerender({ result: renderMarkdown('- [ ] a\n- [x] b\n', { interactiveTasks: true }) });

    expect(document.activeElement).toBe(boxes()[1]);
    expect(boxes()[1].checked).toBe(true);
  });

  it('does nothing for a box without an offset, as print and export render them', () => {
    const onToggleTask = vi.fn(() => true);
    docCount += 1;
    const { container } = render(Preview, { result: renderMarkdown('- [ ] a\n'), docId: `doc-${docCount}`, onToggleTask });

    click(container.querySelector('.content input'));

    expect(onToggleTask).not.toHaveBeenCalled();
  });
});
