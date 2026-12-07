import { describe, expect, it, onTestFinished } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cssRule, readSource } from '../../test/source';
import NoticeDetails, { detailsContain } from './NoticeDetails.svelte';

const TEXT = 'Could not open 2 files: b.bin, c.bin';
// open.ts joins one line per file.
const DETAILS = 'Could not open /b.bin: not UTF-8\nCould not open /c.bin: not UTF-8';

function notice(details: string | null = DETAILS) {
  const view = render(NoticeDetails, { text: TEXT, details, id: 'notice-details', class: 'notice-text' });
  const button = () => view.getByRole('button', { name: TEXT });
  const panel = () => document.getElementById('notice-details');
  return { ...view, button, panel };
}

function outsideButton() {
  const outside = document.createElement('button');
  document.body.append(outside);
  onTestFinished(() => outside.remove());
  return outside;
}

describe('NoticeDetails (spec item 5)', () => {
  it('guard: is a plain span with the class it is given when there are no details, with no title', () => {
    const { container, queryByRole } = notice(null);

    const span = container.querySelector('span.notice-text');
    expect(span?.textContent).toBe(TEXT);
    expect(span?.hasAttribute('title')).toBe(false);
    expect(queryByRole('button')).toBeNull();
  });

  it('with details, is a button with the class that opens a panel showing them, with focus in it', async () => {
    const { button, panel } = notice();
    expect(button().classList).toContain('notice-text');
    expect(button().hasAttribute('title')).toBe(false);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(button().getAttribute('aria-haspopup')).toBe('dialog');
    expect(panel()).toBeNull();

    await fireEvent.click(button());

    expect(panel()?.textContent).toBe(DETAILS);
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(button().getAttribute('aria-controls')).toBe('notice-details');
    expect(document.activeElement).toBe(panel());
    // Named by the notice text, so a screen reader says what the details are of.
    expect(panel()?.getAttribute('role')).toBe('dialog');
    expect(document.getElementById(panel()!.getAttribute('aria-labelledby')!)).toBe(button());
  });

  it('describes the panel by its details, so a screen reader reads them as focus enters (Ruling 56)', async () => {
    const { button, panel } = notice();
    await fireEvent.click(button());

    const describedBy = panel()!.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const description = document.getElementById(describedBy!);
    expect(description).not.toBe(panel());
    expect(panel()!.contains(description)).toBe(true);
    expect(description?.textContent).toBe(DETAILS);
  });

  it('comes back closed when details return after a notice with none (Ruling 57)', async () => {
    const { button, panel, rerender } = notice();
    await fireEvent.click(button());
    expect(panel()).not.toBeNull();

    await rerender({ text: TEXT, details: null, id: 'notice-details', class: 'notice-text' });
    await rerender({ text: TEXT, details: DETAILS, id: 'notice-details', class: 'notice-text' });

    expect(panel()).toBeNull();
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Escape back to the button, and marks the key handled so App does not act on it (Ruling 44)', async () => {
    const { button, panel } = notice();
    await fireEvent.click(button());

    const notHandled = await fireEvent.keyDown(panel()!, { key: 'Escape' });

    expect(notHandled).toBe(false);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button());
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Escape on its button too', async () => {
    const { button, panel } = notice();
    await fireEvent.click(button());
    button().focus();

    expect(await fireEvent.keyDown(button(), { key: 'Escape' })).toBe(false);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('leaves Escape alone while closed, so App can clear the notice', async () => {
    const { button } = notice();

    expect(await fireEvent.keyDown(button(), { key: 'Escape' })).toBe(true);
  });

  it('closes when focus moves out, and stays open while it moves between the panel and its button', async () => {
    const { button, panel } = notice();
    await fireEvent.click(button());

    await fireEvent.focusOut(panel()!, { relatedTarget: button() });
    expect(panel()).not.toBeNull();

    await fireEvent.focusOut(button(), { relatedTarget: outsideButton() });
    expect(panel()).toBeNull();
  });

  it('closes on a press outside; a press on its own button is not outside', async () => {
    const { button, panel } = notice();
    await fireEvent.click(button());

    await fireEvent.pointerDown(panel()!);
    expect(panel()).not.toBeNull();
    await fireEvent.pointerDown(button());
    await fireEvent.click(button());
    expect(panel()).toBeNull();

    await fireEvent.click(button());
    await fireEvent.pointerDown(document.body);
    expect(panel()).toBeNull();
  });

  it('tells App where its button and open panel are (Ruling 44)', async () => {
    const { button, panel } = notice();
    const outside = outsideButton();
    expect(detailsContain('notice-details', button())).toBe(true);
    expect(detailsContain('lint-config-details', button())).toBe(false);
    expect(detailsContain('notice-details', outside)).toBe(false);
    expect(detailsContain('notice-details', null)).toBe(false);

    await fireEvent.click(button());

    expect(detailsContain('notice-details', panel())).toBe(true);
  });
});

describe('NoticeDetails: look (spec item 5, Ruling 45)', () => {
  const css = readSource('src/lib/ui/NoticeDetails.svelte');
  const rule = (selector: string) => cssRule(css, selector);

  it('puts the panel above the status bar, outside its clipping, as the language list does', () => {
    expect(rule('.details-panel')).toMatch(/position: fixed/);
    expect(rule('.details-panel')).toMatch(/bottom: 28px/);
    expect(rule('.details-panel')).toMatch(/z-index: 210/);
  });

  it('keeps the line breaks between the details', () => {
    expect(rule('.details-panel')).toMatch(/white-space: pre-line/);
  });

  it('gives the button a 24 px target and a focus ring the bar does not cut off', () => {
    expect(rule('.details-button')).toMatch(/min-height: 24px/);
    expect(rule('.details-button:focus-visible')).toMatch(/outline: 2px solid var\(--accent\)/);
    // Drawn inside the button, as the bar's overflow: hidden would clip one drawn outside.
    expect(rule('.details-button:focus-visible')).toMatch(/outline-offset: -2px/);
  });
});

describe('Details are never only in a title (spec item 5)', () => {
  it('leaves no notice or lint config details in a title anywhere in src', () => {
    const sources = (readdirSync('src', { recursive: true }) as string[])
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => /\.(ts|svelte)$/.test(file) && !/\.test\.ts$/.test(file));
    // A scan that found nothing would pass on its own.
    expect(sources).toEqual(expect.arrayContaining(['App.svelte', 'lib/ui/StatusBar.svelte']));
    const found = sources.filter((file) => {
      const text = readFileSync(join('src', file), 'utf8');
      return text.includes('title={noticeDetails}') || text.includes('title={lintConfigStatus.details}');
    });
    expect(found).toEqual([]);
  });
});
