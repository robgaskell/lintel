import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { cssRule, readSource } from '../../test/source';
import type { SpellLang } from '../ipc';
import StatusBar from './StatusBar.svelte';
import { registerLanguage, setUiLanguage, t } from '../i18n/index.svelte';
import { langUnknown, pickerLabel, pickerLabelUnknown } from '../spell/langLabels';

type Props = {
  line: number;
  col: number;
  words: number;
  saveState: 'saved' | 'unsaved' | 'untitled';
  lintCount: number | null;
  lintFixable: boolean;
  onFixAll?: () => void;
  onLintList?: () => void;
  lintListOpen?: boolean;
  lintConfigStatus?: { text: string; details: string | null } | null;
  notice: string | null;
  noticeDetails?: string | null;
  update: 'none' | 'ready';
  onUpdate?: () => void;
  reading?: boolean;
  spellLang?: { lang: SpellLang; source: 'document' | 'app'; unknownDocLang: string | null } | null;
  onSpellLang?: (lang: SpellLang | null) => void;
  locked?: boolean;
};

function bar(overrides: Partial<Props> = {}) {
  const props: Props = {
    line: 15,
    col: 32,
    words: 64,
    saveState: 'saved',
    lintCount: null,
    lintFixable: false,
    notice: null,
    update: 'none',
    ...overrides,
  };
  const view = render(StatusBar, props);
  return { ...view, text: () => view.container.textContent?.replace(/\s+/g, ' ').trim() };
}

describe('StatusBar', () => {
  it('shows a broken lint config in the lint area, with the error behind its button (Ruling 287, spec item 5)', async () => {
    const { getByText, getByRole } = bar({
      lintCount: 2,
      lintConfigStatus: { text: 'Lint config error: .markdownlint.json', details: 'Comma expected on line 3.' },
      notice: 'a.md reloaded from disk',
    });

    const status = getByRole('button', { name: 'Lint config error: .markdownlint.json' });
    expect(status.classList).toContain('lint-config');
    expect(status.hasAttribute('title')).toBe(false);
    expect(status.closest('.group')!.classList.contains('right')).toBe(false);
    expect(getByText('a.md reloaded from disk')).toBeTruthy();

    await fireEvent.click(status);
    expect(document.getElementById(status.getAttribute('aria-controls')!)?.textContent).toBe('Comma expected on line 3.');
  });

  it('guard: shows a lint config note with no details as plain text', () => {
    const { container, queryByRole } = bar({ lintConfigStatus: { text: 'Lint config: .markdownlint.json', details: null } });

    expect(container.querySelector('span.lint-config')?.textContent).toBe('Lint config: .markdownlint.json');
    expect(queryByRole('button', { name: 'Lint config: .markdownlint.json' })).toBeNull();
  });

  describe('moves focus to the bar when the focused lint config button goes (Ruling 196, spec item 4)', () => {
    const ERROR = { text: 'Lint config error: .markdownlint.json', details: 'Comma expected on line 3.' };

    for (const [why, next] of [
      ['the config is fixed', null],
      ['the error becomes a note', { text: 'Lint config: .markdownlint.json', details: null }],
    ] as const) {
      it(`when ${why}`, async () => {
        const { getByRole, rerender } = bar({ lintConfigStatus: ERROR });
        getByRole('button', { name: ERROR.text }).focus();

        await rerender({ lintConfigStatus: next });

        expect(document.activeElement).toBe(getByRole('contentinfo', { name: 'Status bar' }));
      });
    }

    it('from its open panel too', async () => {
      const { getByRole, rerender } = bar({ lintConfigStatus: ERROR });
      await fireEvent.click(getByRole('button', { name: ERROR.text }));
      document.getElementById('lint-config-details')!.focus();

      await rerender({ lintConfigStatus: null });

      expect(document.activeElement).toBe(getByRole('contentinfo', { name: 'Status bar' }));
    });

    it('guard: leaves focus alone when it is elsewhere', async () => {
      const outside = document.body.appendChild(document.createElement('button'));
      onTestFinished(() => outside.remove());
      const { rerender } = bar({ lintConfigStatus: ERROR });
      outside.focus();

      await rerender({ lintConfigStatus: null });

      expect(document.activeElement).toBe(outside);
    });
  });

  it('makes a notice with details a button that opens them (spec item 5)', async () => {
    const { getByRole } = bar({ notice: 'Could not open 1 file: b.bin', noticeDetails: 'Could not open /b.bin: not UTF-8' });

    const button = getByRole('button', { name: 'Could not open 1 file: b.bin' });
    expect(button.classList).toContain('notice-text');
    expect(button.hasAttribute('title')).toBe(false);
    await fireEvent.click(button);
    expect(document.getElementById(button.getAttribute('aria-controls')!)?.textContent).toBe('Could not open /b.bin: not UTF-8');
  });

  it('shows no lint config status when there is none', () => {
    const { container } = bar({ lintCount: 0 });

    expect(container.querySelector('.lint-config')).toBeNull();
  });

  it('shows cursor, word count and save state', () => {
    const { getByText, text } = bar();

    expect(getByText('Ln 15, Col 32')).toBeTruthy();
    expect(getByText('64 words')).toBeTruthy();
    expect(getByText('Saved')).toBeTruthy();
    expect(text()).toContain('Ln 15, Col 32 · 64 words · Saved');
    expect(text()).toContain('Markdown · UTF-8');
  });

  it('shows "Unsaved" for a dirty doc and a plain label for an untitled one', () => {
    expect(bar({ saveState: 'unsaved' }).getByText('Unsaved')).toBeTruthy();
    expect(bar({ saveState: 'untitled' }).getByText('Not saved yet')).toBeTruthy();
  });

  it('shows the lint count, and no lint text when the count is null', () => {
    expect(bar({ lintCount: 2 }).getByText('2 lint warnings')).toBeTruthy();
    expect(bar({ lintCount: 1 }).getByText('1 lint warning')).toBeTruthy();

    const { text } = bar({ lintCount: null });
    expect(text()).not.toMatch(/lint/i);
  });

  it('makes the lint count a button that opens the lint list, only when lint results exist (Ruling 23)', async () => {
    const onLintList = vi.fn();
    const { getByRole, rerender } = bar({ lintCount: 2, onLintList });
    const button = getByRole('button', { name: '2 lint warnings' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.hasAttribute('aria-controls')).toBe(false);

    await fireEvent.click(button);
    expect(onLintList).toHaveBeenCalledOnce();

    await rerender({ lintListOpen: true });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe('lint-list');

    await rerender({ lintCount: 0 });
    expect(getByRole('button', { name: '0 lint warnings' })).toBeTruthy();

    const off = bar({ lintCount: null, onLintList });
    expect(off.container.querySelector('button')).toBeNull();
  });

  it('offers Fix all only when lint is fixable and a handler is given', async () => {
    const onFixAll = vi.fn();
    expect(bar({ lintCount: 2, lintFixable: false, onFixAll }).queryByRole('button', { name: 'Fix all' })).toBeNull();

    const { getByRole } = bar({ lintCount: 2, lintFixable: true, onFixAll });
    await fireEvent.click(getByRole('button', { name: 'Fix all' }));
    expect(onFixAll).toHaveBeenCalledOnce();
  });

  it('shows "Update ready: restart" only when an update is ready', async () => {
    expect(bar({ update: 'none' }).queryByText('Update ready: restart')).toBeNull();

    const onUpdate = vi.fn();
    const { getByRole } = bar({ update: 'ready', onUpdate });
    await fireEvent.click(getByRole('button', { name: 'Update ready: restart' }));
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it('shows a notice in place of the file type', () => {
    const { getByText, text } = bar({ notice: 'a.md reloaded from disk' });
    expect(getByText('a.md reloaded from disk')).toBeTruthy();
    expect(text()).not.toContain('UTF-8');
  });

  it('shows words and reading time, without cursor or save state, in Read mode', () => {
    const { text, queryByText } = bar({ reading: true, words: 412 });

    expect(text()).toContain('412 words · 3 min read');
    expect(queryByText('Ln 15, Col 32')).toBeNull();
    expect(queryByText('Saved')).toBeNull();
  });
});

describe('StatusBar: the lint count keeps one place in every mode (v0.2.2 spec item 7)', () => {
  // The count's x is the width of what comes before it. The facts change with the mode and
  // with every number in them, so none of them may come before the count.
  function around(reading: boolean) {
    const { container } = bar({
      reading,
      line: reading ? 1 : 1234,
      col: reading ? 1 : 56,
      words: 412,
      lintCount: 2,
      lintFixable: true,
      onFixAll: () => {},
      onLintList: () => {},
    });
    const count = container.querySelector('button.lint')!;
    const before = document.createRange();
    before.setStart(container.querySelector('footer')!, 0);
    before.setEndBefore(count);
    return {
      before: before.toString().trim(),
      first: count.parentElement?.firstElementChild === count,
      next: count.nextElementSibling?.textContent,
    };
  }

  it('puts nothing before the count, and Fix all straight after it, in Edit, Split and Read', () => {
    // Edit and Split render the same bar; Read swaps the facts.
    for (const reading of [false, true]) expect(around(reading)).toEqual({ before: '', first: true, next: 'Fix all' });
  });

  it('shows no warnings in the bar\'s own colour, and 1 or more in the warning colour', () => {
    const css = readSource('src/lib/ui/StatusBar.svelte');
    expect(cssRule(css, '.link.lint')).toMatch(/color: var\(--lint-warning\);/);
    expect(cssRule(css, '.link.lint.none')).toMatch(/color: inherit;/);
    for (const onLintList of [() => {}, undefined]) {
      for (const [count, none] of [[0, true], [1, false], [2, false]] as const) {
        const { container, unmount } = bar({ lintCount: count, onLintList });
        expect(container.querySelector('.lint')!.classList.contains('none'), `${count}`).toBe(none);
        unmount();
      }
    }
  });

  it('starts the bar with the group that holds the count', () => {
    const { container } = bar({ lintCount: 2, onLintList: () => {} });
    expect(container.querySelector('footer')!.firstElementChild?.classList).toContain('left');
  });
});

describe('StatusBar: nothing overlaps and the update link is never clipped (spec item 4c)', () => {
  // jsdom lays nothing out, so the rules are checked. Measured in Chrome from 480 px up, with
  // long facts, lint warnings, Fix all, a long lint config line and a long notice: no two
  // items overlap, every button takes its own clicks, and the link stays whole.
  const css = readSource('src/lib/ui/StatusBar.svelte');
  const rule = (selector: string) => cssRule(css, selector);

  it('never shrinks the link', () => {
    expect(rule('.update')).toMatch(/flex: none/);
  });

  it("keeps only the notice's floor in the right group's minimum, beside the link", () => {
    expect(rule('.notice-text')).toMatch(/[^-]width: 0;/);
    expect(rule('.right')).toMatch(/min-width: auto/);
  });

  it('gives the notice the space left over, cut short with an ellipsis', () => {
    expect(rule('.right')).toMatch(/flex: 1 1 auto/);
    expect(rule('.notice-text')).toMatch(/flex: 1 1 auto/);
    expect(rule('.notice-text')).toMatch(/min-width: 4em[^}]*overflow: hidden[^}]*text-overflow: ellipsis/);
  });

  it('keeps some notice text in view at 480 px, with the link, the count and Fix all (v0.2.2 spec item 7)', () => {
    // v0.2.1 Ruling 26 let the notice go to nothing; v0.2.2 lifts it.
    const floor = /[^-]min-width: ([\d.]+)em/.exec(rule('.notice-text'));
    expect(Number(floor?.[1])).toBeGreaterThanOrEqual(3);
  });

  it('lets the left group shrink, so it never reaches under the right group', () => {
    expect(rule('.group')).toMatch(/min-width: 0/);
    expect(rule('.left')).toMatch(/flex: 0 1 auto/);
  });

  it('cuts the facts short with an ellipsis, as a block that can shrink', () => {
    const facts = rule('.facts');
    expect(facts).toMatch(/display: block/);
    expect(facts).toMatch(/min-width: 0/);
    expect(facts).toMatch(/overflow: hidden/);
    expect(facts).toMatch(/text-overflow: ellipsis/);
  });

  it('never shrinks the lint buttons, so each stays whole and clickable', () => {
    expect(css).toMatch(/\.left > button,\s*\.left > \.lint \{[^}]*flex: none/);
  });

  it('gives up the lint config line first', () => {
    expect(rule('.lint-config')).toMatch(/flex: 0 1000 auto/);
    expect(rule('.lint-config')).toMatch(/min-width: 0[^}]*overflow: hidden[^}]*text-overflow: ellipsis/);
  });

  it('marks the groups the rules name', () => {
    const { container } = bar({ lintCount: 2, lintFixable: true, onFixAll: () => {}, onLintList: () => {} });
    const left = container.querySelector('.group.left');
    expect(left?.querySelector('.facts')).toBeTruthy();
    expect([...left!.children].filter((c) => c.tagName === 'BUTTON')).toHaveLength(2);
    expect(container.querySelector('.group.right')).toBeTruthy();
  });

  it('puts the notice and the file type in the cut-short span', () => {
    expect(bar({ notice: 'a.md reloaded from disk' }).getByText('a.md reloaded from disk').classList).toContain('notice-text');
    expect(bar({}).getByText('Markdown · UTF-8').classList).toContain('notice-text');
  });

  it("leaves reading the notice out to App's live region, so it is not read twice (Ruling 91)", () => {
    expect(bar({ notice: 'a.md reloaded from disk' }).queryByRole('status')).toBeNull();
  });
});

describe('StatusBar: the spelling language picker (spec item 7)', () => {
  const uk = { lang: 'en-GB', source: 'app', unknownDocLang: null } as const;
  const usDoc = { lang: 'en-US', source: 'document', unknownDocLang: null } as const;

  function picker(overrides: Partial<Props> = {}) {
    const onSpellLang = vi.fn();
    const view = bar({ spellLang: uk, onSpellLang, ...overrides });
    onTestFinished(() => view.unmount());
    const button = () => view.getByRole('button', { name: pickerLabel('en-GB') }) as HTMLButtonElement;
    const items = () => view.queryAllByRole('menuitemradio');
    return { ...view, onSpellLang, button, items };
  }

  it("shows the document's language as a button with an accessible name", () => {
    const { button } = picker();
    expect(button().textContent).toBe('English (UK)');
    expect([button().tagName, button().getAttribute('type')]).toEqual(['BUTTON', 'button']);

    const us = bar({ spellLang: usDoc, onSpellLang: () => {} });
    expect(us.getByRole('button', { name: 'Spelling language: English (US)' }).textContent).toBe('English (US)');
  });

  it('says when the front matter lang is not understood', () => {
    const { getByRole } = bar({ spellLang: { lang: 'en-GB', source: 'app', unknownDocLang: 'de' }, onSpellLang: () => {} });
    const shown = langUnknown('en-GB', 'de');

    expect(getByRole('button', { name: pickerLabelUnknown('en-GB', 'de') }).textContent).toBe(shown);
    expect(shown).toBe('English (UK), as “de” is not understood');
    // WCAG 2.5.3: the name holds the words shown.
    expect(pickerLabelUnknown('en-GB', 'de')).toBe('Spelling language: English (UK), as “de” is not understood');
    expect(pickerLabelUnknown('en-US', 'de')).toBe('Spelling language: English (US), as “de” is not understood');
  });

  // WCAG 2.5.3, matched without case (Ruling 42).
  it.each(['en', 'de'])("names the picker with the words it shows, in '%s'", (tag) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const cases = [
      uk,
      usDoc,
      { lang: 'en-GB', source: 'app', unknownDocLang: 'fr' } as const,
      { lang: 'en-US', source: 'document', unknownDocLang: 'fr' } as const,
    ];

    for (const spellLang of cases) {
      const view = bar({ spellLang, onSpellLang: () => {} });
      const button = view.container.querySelector<HTMLButtonElement>('.spell-lang')!;

      expect(button.textContent!.trim()).not.toBe('');
      expect(button.getAttribute('aria-label')!.toLowerCase()).toContain(button.textContent!.trim().toLowerCase());
      view.unmount();
    }
  });

  it('shows no picker without a language or a handler', () => {
    expect(bar({ spellLang: null, onSpellLang: () => {} }).queryByText('English (UK)')).toBeNull();
    expect(bar({ spellLang: uk }).queryByText('English (UK)')).toBeNull();
  });

  it('opens a list of both languages and the app default, with focus on the one in force', async () => {
    const { items, getByRole } = picker({ spellLang: usDoc });
    const open = getByRole('button', { name: 'Spelling language: English (US)' });
    expect([open.getAttribute('aria-expanded'), open.getAttribute('aria-haspopup')]).toEqual(['false', 'menu']);
    expect(items()).toHaveLength(0);

    await fireEvent.click(open);

    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(open.getAttribute('aria-controls')).toBe('spell-lang-list');
    expect(getByRole('menu', { name: t('spell.pickerListLabel') }).id).toBe('spell-lang-list');
    expect(items().map((item) => item.textContent)).toEqual(['English (UK)', 'English (US)', 'Use the app default']);
    expect(items().map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(document.activeElement).toBe(items()[1]);
  });

  it('checks the app default when the document sets no language it knows', async () => {
    const { button, items } = picker();
    await fireEvent.click(button());

    expect(items().map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    expect(document.activeElement).toBe(items()[2]);
  });

  it('hands over the choice, closes and gives focus back to the button', async () => {
    const gbDoc = { lang: 'en-GB', source: 'document', unknownDocLang: null } as const;
    for (const [index, lang, spellLang] of [[0, 'en-GB', uk], [1, 'en-US', uk], [2, null, gbDoc]] as const) {
      const { button, items, onSpellLang, unmount } = picker({ spellLang });
      await fireEvent.click(button());
      await fireEvent.click(items()[index]);

      expect(onSpellLang).toHaveBeenCalledExactlyOnceWith(lang);
      expect(items()).toHaveLength(0);
      expect(document.activeElement).toBe(button());
      unmount();
    }
  });

  it('changes nothing when the item already checked is chosen, and closes', async () => {
    const fr = { lang: 'en-GB', source: 'app', unknownDocLang: 'fr' } as const;
    for (const [spellLang, index, name] of [
      [fr, 2, pickerLabelUnknown('en-GB', 'fr')],
      [usDoc, 1, pickerLabel('en-US')],
    ] as const) {
      const { items, onSpellLang, getByRole, unmount } = picker({ spellLang });
      const open = getByRole('button', { name });
      await fireEvent.click(open);
      expect(items()[index].getAttribute('aria-checked')).toBe('true');
      await fireEvent.click(items()[index]);

      expect(onSpellLang).not.toHaveBeenCalled();
      expect(items()).toHaveLength(0);
      expect(document.activeElement).toBe(open);
      unmount();
    }
  });

  it('moves with the arrow keys, closes on Escape and gives focus back to the button', async () => {
    const { button, items } = picker();
    await fireEvent.click(button());

    await fireEvent.keyDown(items()[2], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items()[1]);
    await fireEvent.keyDown(items()[1], { key: 'ArrowUp' });
    await fireEvent.keyDown(items()[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items()[0]);
    await fireEvent.keyDown(items()[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items()[1]);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    items()[1].dispatchEvent(escape);
    await Promise.resolve();
    expect(items()).toHaveLength(0);
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button());
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on a press outside, but not on a press on its own button, which toggles it', async () => {
    const { button, items } = picker();
    await fireEvent.click(button());

    await fireEvent.pointerDown(button());
    expect(items()).toHaveLength(3);
    await fireEvent.click(button());
    expect(items()).toHaveLength(0);

    await fireEvent.click(button());
    await fireEvent.pointerDown(document.body);
    expect(items()).toHaveLength(0);
  });

  it('is disabled while the document is locked, and a lock closes an open list', async () => {
    const { button, items, rerender } = picker();
    await fireEvent.click(button());
    expect(items()).toHaveLength(3);

    await rerender({ locked: true });
    expect(button().disabled).toBe(true);
    expect(items()).toHaveLength(0);
  });

  it('opens no list from a click on the locked button', async () => {
    const { button, items } = picker({ locked: true });
    await fireEvent.click(button());
    expect(items()).toHaveLength(0);
  });

  it('takes every word it shows from the catalog (spec item 15, Ruling 99)', async () => {
    registerLanguage({
      tag: 'xx',
      nativeName: 'xx',
      messages: {
        'spell.langNameUK': 'name-uk',
        'spell.langNameUS': 'name-us',
        'spell.langUnknownUS': 'unknown-us-{code}',
        'spell.pickerLabelUK': 'label-uk',
        'spell.pickerLabelUnknownUS': 'label-unknown-us-{code}',
        'spell.pickerListLabel': 'list-label',
        'spell.useAppDefault': 'app-default',
      },
    });
    setUiLanguage('xx');
    onTestFinished(() => setUiLanguage('en'));
    const { getByRole, getAllByRole, rerender } = bar({ spellLang: uk, onSpellLang: () => {} });

    expect(getByRole('button', { name: 'label-uk' }).textContent).toBe('name-uk');
    await fireEvent.click(getByRole('button', { name: 'label-uk' }));
    expect(getByRole('menu', { name: 'list-label' })).toBeTruthy();
    expect(getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['name-uk', 'name-us', 'app-default']);
    await rerender({ spellLang: { lang: 'en-US', source: 'app', unknownDocLang: 'zz' } });
    expect(getByRole('button', { name: 'label-unknown-us-zz' }).textContent).toBe('unknown-us-zz');
  });

  // An empty fixture `de-x-fixture`, a tag that never ships, shows English words with German digit grouping.
  it('groups counts in the UI language, but never the line and column (Ruling 34)', async () => {
    registerLanguage({ tag: 'de-x-fixture', nativeName: 'de-x-fixture', messages: {} });
    setUiLanguage('de-x-fixture');
    onTestFinished(() => setUiLanguage('en'));
    const { text, rerender } = bar({ line: 1234, col: 5678, words: 1234, lintCount: 1234, lintFixable: false, onLintList: vi.fn() });

    expect(text()).toContain('1.234 lint warnings');
    expect(text()).toContain('Ln 1234, Col 5678 · 1.234 words');

    await rerender({ reading: true, words: 250_000 });
    expect(text()).toContain('250.000 words · 1.250 min read');
  });
});

describe('StatusBar: the picker meets WCAG 2.2 AA (spec item 14)', () => {
  const css = readSource('src/lib/ui/StatusBar.svelte');
  const rule = (selector: string) => cssRule(css, selector);
  const px = (decls: string, prop: string) => Number(new RegExp(`(?:^|[\\s;])${prop}: (\\d+)px`).exec(decls)?.[1] ?? 0);

  it('makes the button and each list item at least 24 by 24 px', () => {
    expect(px(rule('.spell-lang'), 'min-height')).toBeGreaterThanOrEqual(24);
    expect(rule('.spell-lang')).toMatch(/min-width: [\d.]+em/);
    expect(px(rule('.lang-choice'), 'min-height')).toBeGreaterThanOrEqual(24);
  });

  it('shows focus on the button and the items, inside the bar so it is not cut off', () => {
    expect(rule('.spell-lang:focus-visible')).toMatch(/outline: 2px solid var\(--accent\)/);
    expect(rule('.spell-lang:focus-visible')).toMatch(/outline-offset: -2px;/);
    expect(rule('.lang-choice:focus-visible')).toMatch(/outline: 2px solid var\(--accent\)/);
  });

  it('keeps the language name whole and cuts a long message short', () => {
    expect(rule('.spell-lang')).toMatch(/overflow: hidden/);
    expect(rule('.spell-lang')).toMatch(/text-overflow: ellipsis/);
  });
});

describe('StatusBar: an F6 stop of its own (spec item 8, Ruling 102)', () => {
  it('can take focus itself, named "Status bar", for when it holds no control', () => {
    const { getByRole } = bar();
    const footer = getByRole('contentinfo', { name: 'Status bar' });

    expect(footer.getAttribute('tabindex')).toBe('-1');
    footer.focus();
    expect(document.activeElement).toBe(footer);
  });

  it('draws its focus ring inside the bar, which clips what overflows', () => {
    const rule = cssRule(readSource('src/lib/ui/StatusBar.svelte'), '.status-bar:focus-visible');

    expect(rule).toMatch(/outline: 2px solid var\(--accent\)/);
    expect(rule).toMatch(/outline-offset: -2px/);
  });
});

describe('StatusBar: its links are 24 px tall targets (M4.5)', () => {
  const css = readSource('src/lib/ui/StatusBar.svelte');

  // One rule covers the lint count, Fix all and the update button (Ruling 166).
  it('makes every link at least 24 px tall', () => {
    expect(cssRule(css, '.link')).toMatch(/min-height: 24px;/);
    const { container } = bar({ lintCount: 3, lintFixable: true, onLintList: vi.fn(), onFixAll: vi.fn(), update: 'ready' });
    const links = [...container.querySelectorAll('button.link')].map((b) => b.textContent);
    expect(links).toEqual(['3 lint warnings', 'Fix all', 'Update ready: restart']);
  });

  // The bar clips to 27 px, too little for a ring outside a 24 px button.
  it('draws the focus ring inside the link, so the bar does not cut it off', () => {
    expect(cssRule(css, '.link:focus-visible')).toMatch(/outline-offset: -2px;/);
  });

  // An inset ring on an unpadded link would touch its text (Ruling 201).
  it('pads each link so its inside focus ring clears the text', () => {
    expect(cssRule(css, '.link')).toMatch(/padding: 0 3px;/);
    expect(cssRule(css, '.spell-lang')).toMatch(/padding: 0 4px;/);
  });
});
