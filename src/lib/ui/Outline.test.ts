import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/svelte';
import type { Heading } from '../render/markdown';
import Outline from './Outline.svelte';
import { cssRule, readSource } from '../../test/source';
import { registerLanguage, setUiLanguage } from '../i18n/index.svelte';

const headings: Heading[] = [
  { level: 1, text: 'Release checklist', id: 'h-release-checklist', line: 1 },
  { level: 2, text: 'Before you start', id: 'h-before-you-start', line: 5 },
  { level: 3, text: 'If the build fails', id: 'h-if-the-build-fails', line: 12 },
];

function outline(activeLine: number, onPick = vi.fn()) {
  const view = render(Outline, { title: 'a.md', headings, activeLine, onPick });
  const nav = within(view.container).getByRole('navigation', { name: 'Outline' });
  const links = within(nav).getAllByRole('link');
  return { ...view, links, onPick };
}

describe('Outline', () => {
  it('renders one link per heading, indented by level', () => {
    const { links } = outline(1);

    expect(links.map((a) => a.textContent)).toEqual(headings.map((h) => h.text));
    expect(links.map((a) => a.style.paddingLeft)).toEqual(['8px', '20px', '32px']);
    expect(links[1].getAttribute('href')).toBe('#h-before-you-start');
  });

  it('names each row by its text and heading level', () => {
    const goals: Heading[] = [{ level: 2, text: 'Goals', id: 'h-goals', line: 3 }];
    const view = render(Outline, { title: 'a.md', headings: goals, activeLine: 3, onPick: vi.fn() });

    expect(within(view.container).getByRole('link', { name: 'Goals, heading level 2' }).textContent).toBe('Goals');
  });

  // WCAG 2.5.3, matched without case (Ruling 42).
  it.each([
    ['en', 'Outline'],
    ['de', 'Gliederung'],
    ['xx', 'Überblick'],
  ])("names the outline, and each row with the words it shows, in '%s'", (tag, name) => {
    registerLanguage({
      tag: 'xx',
      nativeName: 'xx',
      messages: { 'outline.title': 'Überblick', 'a11y.outlineRow': '{text} (Ebene {level})' } as Record<string, string>,
    });
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const view = render(Outline, { title: 'a.md', headings, activeLine: 1, onPick: vi.fn() });
    const nav = view.container.querySelector('nav')!;

    expect(nav.getAttribute('aria-label')).toBe(name);
    for (const row of within(nav).getAllByRole('link')) {
      expect(row.getAttribute('aria-label')!.toLowerCase()).toContain(row.textContent!.toLowerCase());
    }
  });

  it("heads the list with the tab's title, as given (sidebar spec item 4)", () => {
    const view = render(Outline, { title: 'chapter-10.md', headings, activeLine: 1, onPick: vi.fn() });
    expect(view.container.querySelector('nav .label')?.textContent?.trim()).toBe('chapter-10.md');
  });

  // A file name keeps its case: Notes.md and notes.md are different files.
  it('shows the title in its own case', () => {
    const css = readSource('src/lib/ui/Outline.svelte').replace(/\r\n/g, '\n');
    expect(cssRule(css, '.label')).not.toMatch(/text-transform/);
  });

  it('heads an outline with no headings too', () => {
    const view = render(Outline, { title: 'notes.md', headings: [], activeLine: 1, onPick: vi.fn() });
    expect(view.container.querySelector('nav .label')?.textContent?.trim()).toBe('notes.md');
  });

  it('has no Collapse button: folding is the sidebar\'s (sidebar spec item 4)', () => {
    const view = render(Outline, { title: 'a.md', headings, activeLine: 1, onPick: vi.fn() });
    expect(view.container.querySelector('button')).toBeNull();
  });

  // Ruling 169: a title on every row made a screen reader read the heading twice.
  describe('a row title', () => {
    function hover(scrollWidth: number) {
      const goals: Heading[] = [{ level: 2, text: 'Goals', id: 'h-goals', line: 3 }];
      const view = render(Outline, { title: 'a.md', headings: goals, activeLine: 3, onPick: vi.fn() });
      const row = within(view.container).getByRole('link');
      Object.defineProperty(row, 'clientWidth', { configurable: true, value: 100 });
      Object.defineProperty(row, 'scrollWidth', { configurable: true, value: scrollWidth });
      expect(row.hasAttribute('title')).toBe(false);
      return { ...view, row, enter: () => fireEvent.pointerEnter(row), leave: () => fireEvent.pointerLeave(row) };
    }

    it('shows the full text when the row is cut off', async () => {
      const { row, enter } = hover(180);
      await enter();
      expect(row.getAttribute('title')).toBe('Goals');
    });

    it('is left off when the text fits', async () => {
      const { row, enter } = hover(100);
      await enter();
      expect(row.hasAttribute('title')).toBe(false);
    });

    it('goes when the pointer leaves', async () => {
      const { row, enter, leave } = hover(180);
      await enter();

      await leave();

      expect(row.hasAttribute('title')).toBe(false);
    });

    // Rows are keyed by slug, so an edited heading keeps its link element.
    it('shows the new text after the heading is edited under the same slug', async () => {
      const { row, enter, leave, rerender } = hover(180);
      await enter();
      await leave();

      await rerender({ headings: [{ level: 2, text: 'Goals!', id: 'h-goals', line: 3 }] });

      expect(within(document.body).getByRole('link', { name: 'Goals!, heading level 2' })).toBe(row);
      expect(row.hasAttribute('title')).toBe(false);
      await enter();
      expect(row.getAttribute('title')).toBe('Goals!');
    });
  });

  it('marks the heading at activeLine as current', () => {
    const { links } = outline(5);

    expect(links.map((a) => a.getAttribute('aria-current'))).toEqual([null, 'true', null]);
  });

  it('marks the last heading above activeLine when it falls between headings', () => {
    const { links } = outline(9.5);
    expect(links[1].getAttribute('aria-current')).toBe('true');

    const before = outline(0.5).links;
    expect(before.every((a) => a.getAttribute('aria-current') === null)).toBe(true);
  });

  it('calls onPick with the clicked heading and does not follow the link', async () => {
    const { links, onPick } = outline(1);

    const notPrevented = await fireEvent.click(links[2]);

    expect(onPick).toHaveBeenCalledExactlyOnceWith(headings[2]);
    expect(notPrevented).toBe(false);
  });

  it('ignores modifier clicks and stops middle-click defaults (Ruling 122)', async () => {
    const { links, onPick } = outline(1);

    expect(await fireEvent.click(links[1], { metaKey: true })).toBe(false);
    expect(await fireEvent.click(links[1], { shiftKey: true })).toBe(false);
    expect(await fireEvent(links[1], new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('is one tab stop, on the current heading, moved by arrow keys; Enter picks (Ruling 122)', async () => {
    const { links, onPick } = outline(5);
    expect(links.map((a) => a.tabIndex)).toEqual([-1, 0, -1]);

    links[1].focus();
    await fireEvent.keyDown(links[1], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(links[2]);
    expect(links.map((a) => a.tabIndex)).toEqual([-1, -1, 0]);

    await fireEvent.keyDown(links[2], { key: 'Home' });
    expect(document.activeElement).toBe(links[0]);
    await fireEvent.keyDown(links[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(links[0]);
    await fireEvent.keyDown(links[0], { key: 'End' });
    expect(document.activeElement).toBe(links[2]);

    await fireEvent.keyDown(links[2], { key: 'Enter' });
    expect(onPick).toHaveBeenCalledExactlyOnceWith(headings[2]);
  });

  it('makes the first row the tab stop when no heading is current', () => {
    const { links } = outline(0.5);
    expect(links.map((a) => a.tabIndex)).toEqual([0, -1, -1]);
  });

  it('updates at most two rows when the current heading changes (Ruling 119)', async () => {
    const reads = new Set<number>();
    const many = Array.from({ length: 100 }, (_, i) => {
      const plain = { level: 2 as const, id: `h-s${i}`, line: i * 10 + 1 };
      // Rows re-render by reading text; count which headings were read.
      return Object.defineProperty(plain, 'text', {
        enumerable: true,
        get: () => (reads.add(i), `Section ${i}`),
      }) as Heading;
    });
    const view = render(Outline, { title: 'a.md', headings: many, activeLine: 1, onPick: vi.fn() });
    reads.clear();

    await view.rerender({ activeLine: 41 });

    expect([...reads].every((i) => i === 0 || i === 4)).toBe(true);
    const current = view.container.querySelector('[aria-current="true"]');
    expect(current?.textContent).toBe('Section 4');
  });

  it('shows at most 5,000 rows and says how many more there are (Ruling 119)', () => {
    const many: Heading[] = Array.from({ length: 5003 }, (_, i) => ({
      level: 2,
      text: `S${i}`,
      id: `h-s${i}`,
      line: i + 1,
    }));
    const view = render(Outline, { title: 'a.md', headings: many, activeLine: 1, onPick: vi.fn() });

    expect(view.container.querySelectorAll('a')).toHaveLength(5000);
    expect(view.getByText('… 3 more headings')).toBeTruthy();
  });

  it('says so when the document has no headings', () => {
    const { getByText } = render(Outline, { title: 'a.md', headings: [], activeLine: 1, onPick: vi.fn() });
    expect(getByText('No headings')).toBeTruthy();
  });
});
