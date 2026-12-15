import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { flatten, handlers, type Entry } from '../../test/menu';
import type { LintIssue } from '../lint/lint';
import { renderLintCard } from '../lint/lintExtension';
import { menuEntries } from '../os/menu';
import type { Platform } from '../os/platform';
import { DEFAULT_SETTINGS } from '../settings/settings.svelte';
import { applyUiLanguage } from '../settings/uiLanguage';
import StatusBar from '../ui/StatusBar.svelte';
import Toolbar from '../ui/Toolbar.svelte';
import { shortcut } from '../ui/shortcut';
import { hint } from '../ui/formattingHint';
import { cycleHeading, toggleBold, toggleItalic } from '../editor/commands';
import { createDoc } from '../docs/store.svelte';
import { tabMenuItems } from '../layout/tabMenu';
import type { TreeNode } from '../files/tree.svelte';
import { treeMenuItems, type TreeMenuTarget } from '../files/treeMenu';
import { de } from './de';
import { en } from './en';
import { setUiLanguage, t, uiLanguage } from './index.svelte';

// The shipped German, chosen as a user would: Settings' ui.language is 'de' (spec item 10).
beforeEach(() => applyUiLanguage({ ...structuredClone(DEFAULT_SETTINGS), ui: { language: 'de' } }));
afterEach(() => setUiLanguage('en'));

const PLATFORMS: Platform[] = ['macos', 'windows', 'linux'];
const TREE_NODE: TreeNode = { entry: { name: 'a.md', path: '/notes/a.md', kind: 'file', link: false }, children: null, expanded: false, truncated: false, error: null };
const TREE_TARGETS: TreeMenuTarget[] = [{ kind: 'row', node: TREE_NODE }, { kind: 'header' }];

const kindOf = (e: Entry) => (typeof e.item === 'string' ? e.item : Object.keys(e.item as object)[0]);
const predefinedTexts = (platform: Platform) =>
  flatten(menuEntries(handlers(), [], platform) as Entry[])
    .filter((e) => e.item !== undefined && e.item !== 'Separator')
    .map((e) => [kindOf(e), e.text]);

// The letter after each single &; && is a literal & (muda, Ruling 98).
const accessKeys = (label: string) => [...label.replaceAll('&&', '').matchAll(/&(.)/gu)].map((m) => m[1]!.toLowerCase());

// Each menu's own items, the menu bar included, as label lists.
function menus(entries: Entry[]): string[][] {
  const own = entries.map((e) => e.text).filter((text): text is string => text !== undefined);
  return [own, ...entries.flatMap((e) => (e.items ? menus(e.items) : []))];
}

// Two items in one menu with the same letter: the second never gets Alt+letter.
function accessKeyProblems(labels: string[]): string[] {
  const seen = new Map<string, string>();
  return labels.flatMap((label) => {
    const keys = accessKeys(label);
    if (keys.length > 1) return [`${label} has ${keys.length} access keys`];
    if (keys.length === 0) return [];
    const other = seen.get(keys[0]!);
    seen.set(keys[0]!, label);
    return other ? [`${label} and ${other} share ${keys[0]}`] : [];
  });
}

describe('German, chosen in Settings (spec item 10)', () => {
  it('is the UI language, and the page says so', () => {
    expect(uiLanguage.tag).toBe('de');
    expect(document.documentElement.lang).toBe('de');
  });

  it('names the menu bar and the File menu in German on each OS', () => {
    const top = (platform: Platform) => menuEntries(handlers(), [], platform).map((e) => e.text);
    const file = (platform: Platform) =>
      (menuEntries(handlers(), [], platform)[platform === 'macos' ? 1 : 0] as Entry).items!.map((e) => e.text).filter(Boolean);

    expect(top('macos')).toEqual(['Lintel', 'Datei', 'Bearbeiten', 'Ansicht', 'Fenster', 'Hilfe']);
    expect(top('windows')).toEqual(['Datei', 'Bearbeiten', 'Ansicht', 'Fenster', 'Hilfe']);
    expect(top('linux')).toEqual(top('windows'));
    const fileOnMac = [
      'Neu',
      'Öffnen …',
      'Ordner öffnen …',
      'Zuletzt geöffnet',
      'Speichern',
      'Speichern unter …',
      'Tab schließen',
      'Ordner schließen',
      'Drucken …',
      'Als PDF exportieren …',
      'Als HTML exportieren …',
      'Als Word exportieren …',
    ];
    expect(file('macos')).toEqual(fileOnMac);
    expect(file('windows')).toEqual([...fileOnMac, 'Einstellungen …', 'Beenden']);
    expect(file('linux')).toEqual(file('windows'));
  });

  // muda would show its own English for these 16 items (Ruling 31).
  it("names muda's predefined items in German on each OS", () => {
    const edit = [
      ['Cut', 'Aus&schneiden'],
      ['Copy', '&Kopieren'],
      ['Paste', '&Einfügen'],
      ['SelectAll', '&Alles auswählen'],
    ];

    expect(predefinedTexts('macos')).toEqual([
      ['About', 'Über Lintel'],
      ['Services', 'Dienste'],
      ['Hide', 'Lintel ausblenden'],
      ['HideOthers', 'Andere ausblenden'],
      ['ShowAll', 'Alle einblenden'],
      ...edit,
      ['Minimize', '&Minimieren'],
      ['Maximize', 'Zoomen'],
      ['BringAllToFront', 'Alle nach vorne bringen'],
    ]);
    expect(predefinedTexts('windows')).toEqual([...edit, ['Minimize', '&Minimieren'], ['Maximize', 'Ma&ximieren'], ['About', '&Info']]);
    expect(predefinedTexts('linux')).toEqual([...edit, ['About', '&Info']]);
    expect(['cut', 'copy', 'paste', 'selectAll'].map((k) => t(`contextMenu.${k}` as keyof typeof en))).toEqual(edit.map(([, text]) => text));
  });

  it('shows 2 lint warnings in the status bar', () => {
    const { getByRole, container } = render(StatusBar, {
      line: 3,
      col: 7,
      words: 1234,
      saveState: 'unsaved',
      lintCount: 2,
      lintFixable: true,
      onFixAll: vi.fn(),
      onLintList: vi.fn(),
      notice: null,
      update: 'none',
    });

    expect(getByRole('button', { name: '2 Lint-Warnungen' })).toBeTruthy();
    expect(getByRole('button', { name: 'Alle beheben' })).toBeTruthy();
    expect(container.textContent).toContain('1.234 Wörter');
    expect(container.textContent).toContain('Z. 3, Sp. 7');
  });

  it("shows MD018's lint card in German, and markdownlint's detail as it comes", () => {
    const md018: LintIssue = {
      rule: 'MD018',
      alias: 'no-missing-space-atx',
      line: 1,
      from: 0,
      to: 1,
      description: 'from markdownlint',
      detail: 'Expected: one space',
      fixable: true,
      raw: {},
    };
    const card = renderLintCard([md018], { fix: vi.fn(), turnOff: vi.fn() });
    const text = (selector: string) => [...card.querySelectorAll(selector)].map((el) => el.textContent);

    expect(text('.cm-lintCard-message')).toEqual(['Kein Leerzeichen nach der Raute einer ATX-Überschrift [Expected: one space]']);
    expect(text('button')).toEqual(['Beheben', 'Diese Regel ausschalten']);
    expect(text('.cm-lintCard-source')).toEqual(['Regel aus den Lintel-Einstellungen']);
  });
});

describe('German names and keys', () => {
  // Speech input matches words, so each name has the letter it shows as a word (WCAG 2.5.3, Rulings 42 and 96).
  it('names the B, I and H buttons with the letter each shows, as a word', () => {
    const view = render(Toolbar, { panelId: 'p1', mode: 'edit', formatting: true, onModeChange: vi.fn() });
    const buttons = [...view.getByRole('toolbar', { name: 'Formatierung' }).querySelectorAll('button')];
    const glyphs = buttons.filter((b) => /^\p{L}$/u.test(b.textContent!.trim()));

    expect(glyphs.map((b) => b.textContent!.trim())).toEqual(['B', 'I', 'H']);
    for (const b of glyphs) {
      const words = b.getAttribute('aria-label')!.toLowerCase().split(/[^\p{L}]+/u);
      expect(words).toContain(b.textContent!.trim().toLowerCase());
    }
  });

  // A suggestion button shows the word alone (WCAG 2.5.3).
  it('puts the suggestion each spelling button shows in its name', () => {
    expect(t('spell.replaceWith', { suggestion: 'Farbe' })).toContain('Farbe');
  });

  // The tooltip adds "(keys)" after the name, so a name with brackets would show two groups.
  it('shows one bracket group in the B, I and H tooltips on each OS', () => {
    const tips = (mac: boolean) =>
      [
        hint(t('toolbar.bold'), toggleBold, mac),
        hint(t('toolbar.italic'), toggleItalic, mac),
        hint(t('toolbar.heading'), cycleHeading, mac),
      ];

    expect(tips(false)).toEqual(['Fett, B (Strg+B)', 'Kursiv, I (Strg+I)', 'Überschrift, H (Strg+Umschalt+H)']);
    expect(tips(true)).toEqual(['Fett, B (⌘B)', 'Kursiv, I (⌘I)', 'Überschrift, H (⇧⌘H)']);
  });

  // The editor's search panel and Read's find bar say the same words, each label capitalised.
  it('uses one set of find words in the search panel and the find bar', () => {
    expect(t('find.next')).toMatch(new RegExp(`^${t('cm.next')} `, 'u'));
    expect(t('find.previous')).toMatch(new RegExp(`^${t('cm.previous')} `, 'u'));
    expect([t('cm.findField'), t('cm.replaceField')]).toEqual([t('find.field'), t('dialog.replace')]);
    const panel = ['cm.next', 'cm.previous', 'cm.all', 'cm.matchCase', 'cm.regexp', 'cm.wholeWord', 'cm.replace', 'cm.replaceAll', 'cm.close'];
    expect(panel.map((key) => t(key as keyof typeof en)).filter((label) => !/^\p{Lu}/u.test(label))).toEqual([]);
  });

  // macOS symbols stay; German keyboards say Strg and Umschalt (Rulings 55 and 97).
  it('shows shortcuts as each platform names its keys', () => {
    expect(shortcut('Z', { shift: true, mac: true })).toBe('⇧⌘Z');
    expect(shortcut('Z', { shift: true, mac: false })).toBe('Strg+Umschalt+Z');
    expect(t('keys.cmd')).toBe('Befehl');
  });

  // The editor menu's labels come from the catalog: its builder is not exported.
  it('gives each item its own access key, at most one per label, in the menu bar, tab menu, Files menus and editor menu', () => {
    for (const platform of PLATFORMS) {
      for (const labels of menus(menuEntries(handlers(), ['/notes/a&b.md'], platform) as Entry[])) {
        expect(accessKeyProblems(labels), platform).toEqual([]);
      }
      const tabMenu = tabMenuItems(createDoc({ path: '/notes/a.md', raw: 'x', hash: 'h', mode: 'edit' }), platform);
      expect(accessKeyProblems(tabMenu.map((item) => item.label)), platform).toEqual([]);
      for (const target of TREE_TARGETS) {
        expect(accessKeyProblems(treeMenuItems(target, platform, true).map((item) => item.label)), platform).toEqual([]);
      }
    }
    const spelling = [t('spell.menuHeading', { word: 'Wort' }), t('spell.noSuggestions'), t('spell.addToDictionary'), t('spell.ignore')];
    const usual = Object.keys(en).filter((key) => key.startsWith('contextMenu.'));
    expect(accessKeyProblems([...spelling, ...usual.map((key) => t(key as keyof typeof en))])).toEqual([]);
  });

  // Like the tab menu, the Files menus have no access keys (Ruling 144).
  it('names the Files menus in German, with no access keys (sidebar spec items 15 and 16)', () => {
    const reveal = { macos: 'Im Finder zeigen', windows: 'Im Explorer anzeigen', linux: 'Im Ordner anzeigen' };
    for (const platform of PLATFORMS) {
      const [row, header] = TREE_TARGETS.map((target) => treeMenuItems(target, platform, true).map((item) => item.label));
      expect(row, platform).toEqual([
        'Öffnen',
        'Zur Seite öffnen',
        'Neue Datei',
        'Neuer Ordner',
        'Umbenennen …',
        'In den Papierkorb verschieben',
        reveal[platform],
        'Pfad kopieren',
      ]);
      expect(header, platform).toEqual(['Neue Datei', 'Neuer Ordner', 'Alle einklappen']);
      expect([...row!, ...header!].filter((label) => label.includes('&')), platform).toEqual([]);
    }
  });

  it('names Open Folder… and Close Folder in the File menu, keeping its access keys unique (sidebar spec item 16)', () => {
    for (const platform of PLATFORMS) {
      const file = (menuEntries(handlers(), ['/notes/a.md'], platform) as Entry[]).find((e) => e.text === 'Datei')!;
      const texts = file.items!.map((e) => e.text);
      expect(texts.indexOf('Ordner öffnen …'), platform).toBe(texts.indexOf('Öffnen …') + 1);
      expect(texts.indexOf('Ordner schließen'), platform).toBe(texts.indexOf('Tab schließen') + 1);
      expect(accessKeyProblems(texts.filter((text): text is string => text !== undefined)), platform).toEqual([]);
    }
  });

  // English says "from last session" in both; German says it one way too.
  it('words what is missing from the last session the same way for files and folders', () => {
    const messages: Record<string, unknown> = de.messages;
    const session = Object.entries(messages)
      .filter(([key]) => key === 'notice.missingFromSession' || key === 'notice.folderMissing')
      .flatMap(([, value]) => (typeof value === 'string' ? [value] : Object.values(value as Record<string, string>)));
    expect(session).toHaveLength(3);
    for (const text of session) expect(text).toContain(' aus der letzten Sitzung ');
    expect(messages['notice.missingFromSession']).toEqual({
      one: '{n} Datei aus der letzten Sitzung wurde nicht gefunden',
      other: '{n} Dateien aus der letzten Sitzung wurden nicht gefunden',
    });
  });

  // The field and Rust both show errors.names.*, so the reasons match (Ruling 151).
  it('words each name refusal the same under the field and from Rust, with one word for an item (sidebar spec item 16)', () => {
    const messages: Record<string, unknown> = de.messages;
    const refusals = Object.keys(messages).filter((key) => key.startsWith('errors.names.'));
    expect(refusals).toHaveLength(10);
    expect(messages['errors.names.trailing']).toBe('Ein Name darf nicht mit einem Leerzeichen oder einem Punkt enden.');
    expect(messages['errors.names.exists']).toBe('Hier gibt es bereits ein Element namens {name}.');
    expect(messages['files.moreNotShown']).toBe('Weitere Elemente werden nicht angezeigt.');
    expect(messages['errors.names.dots']).toBe('„.“ und „..“ können nicht als Namen verwendet werden.');
    expect(messages['errors.names.hidden']).toBe('Lintel blendet node_modules und Namen aus, die mit einem Punkt beginnen. Daher kann dieser Name nicht verwendet werden.');
    expect(messages['notice.folderMissing']).toBe('Der Ordner {name} aus der letzten Sitzung wurde nicht gefunden.');
    expect(messages['errors.folders.timedOut']).toBe('Der Ordner {name} hat nicht rechtzeitig geantwortet.');
  });

  it('finds two items sharing a letter, and a label with two', () => {
    expect(accessKeyProblems(['&Kopieren', '&Kürzen', 'Rock && Roll'])).toEqual(['&Kürzen and &Kopieren share k']);
    expect(accessKeyProblems(['&A&B'])).toEqual(['&A&B has 2 access keys']);
  });

  // A word German shares with English is listed here, so a key copied over untranslated fails.
  it('translates every entry, apart from names and words German uses too', () => {
    const same = Object.keys(en).filter((key) => JSON.stringify(de.messages[key as keyof typeof en]) === JSON.stringify(en[key as keyof typeof en]));

    expect(same).toEqual(SAME_AS_ENGLISH);
  });
});

// Names, formats and words German shares with English: Lintel, Code, Lint, Editor, Updates, Orange,
// Pink, System, Text, Link, Version, Markdown, HTML.
const SAME_AS_ENGLISH = [
  'a11y.windowTitle',
  'a11y.windowTitleNoTab',
  'a11y.emptyWindowHeading',
  'a11y.code',
  'lint.lintMenu',
  'lint.issueWithDetail',
  'settings.section.editor',
  'settings.section.lint',
  'settings.section.updates',
  'settings.accent.orange',
  'settings.accent.pink',
  'settings.font.system',
  'settings.palette.text',
  'settings.palette.link',
  'settings.updates.versionLabel',
  'settings.updates.version',
  'contextMenu.link',
  'dialog.filterMarkdown',
  'errors.uiError.plain',
  'export.filterHtml',
  'toolbar.link',
  'status.fileType',
];
