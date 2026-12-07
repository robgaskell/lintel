import { enRules } from './en.rules';
import type { Catalog } from './types';

/**
 * The English source catalog, which every other language is checked against. Keys are stable
 * ids, never the English text. Each full sentence is one entry with named values such as `{title}`.
 */
export const en = {
  // Accessibility: names and sentences a user hears.
  'a11y.editorName': '{title}, Markdown source',
  'a11y.editorNameOfView': '{title}, Markdown source, view {view}',
  'a11y.previewName': '{title}, preview',
  'a11y.previewNameOfView': '{title}, preview, view {view}',
  'a11y.windowTitle': '{title} — Lintel',
  'a11y.windowTitleNoTab': 'Lintel',
  // The empty window's hidden h1, so a screen reader's heading list has a top.
  'a11y.emptyWindowHeading': 'Lintel',
  // Print and export mount a preview with no document to name.
  'a11y.preview': 'Preview',
  // Read through the announcer when each appears (spec item 5).
  'a11y.updateReady': 'Lintel {version} is ready to install.',
  'a11y.changedOnDisk': '{fileName} changed on disk while you have unsaved edits.',
  'a11y.remoteImagesBlocked': 'This document has remote images. They were blocked to protect your privacy.',
  'a11y.largeFilePreviewOff': 'Large file: preview is off. Switch to Split or Read to render it.',
  // Spoken versions name the doc, since a pane may show beside others.
  'a11y.largeFilePreviewOffIn': '{title} is a large file: preview is off. Switch to Split or Read to render it.',
  'a11y.renderErrorIn': '{title} could not be shown. {error}',
  'a11y.installingUpdate': 'Installing update…',
  // F6 can land on the bar itself when it holds only text (Ruling 2).
  'a11y.statusBar': 'Status bar',
  'a11y.focusNextArea': 'Focus Next Area',
  'a11y.focusPreviousArea': 'Focus Previous Area',
  'a11y.outlineWidth': '{px} pixels',
  // A diagram's name when its source has no accTitle line.
  'a11y.diagram': 'Diagram',
  // An image box's reason in print and export, which must not name a local path (Ruling 133).
  'a11y.imageNotAvailable': 'Image not available',
  // The names of a wide table's and code block's scroll regions.
  'a11y.table': 'Table',
  'a11y.code': 'Code',
  // Outline rows are links, not headings, so the name carries the level.
  'a11y.outlineRow': '{text}, heading level {level}',
  // A tab's name is its title, then these states, joined by commas (spec item 1).
  'a11y.tabPinned': 'pinned',
  'a11y.tabUnsaved': 'unsaved changes',
  'a11y.tabUpdated': 'updated',
  'a11y.tabDeletedOnDisk': 'deleted on disk',
  'a11y.tabChangedOnDisk': 'changed on disk',

  // Lint menus and notices (spec item 8).
  'lint.lintMenu': 'Lint',
  'lint.nextLintProblem': 'Next Lint Problem',
  'lint.showFixes': 'Show Fixes at Cursor',
  // Notices from Next Lint Problem when it moves nowhere (Ruling 110).
  'lint.noMoreProblems': 'No more lint problems',
  'lint.lintOff': 'Lint is off',
  'lint.notLinted': 'This document was not linted',
  'lint.lintUnfinished': 'Lint has not finished',
  // Each rule's description: generated from markdownlint by scripts/gen-lint-rules.mjs (spec item 9).
  ...enRules,
  // markdownlint's detail, such as "Expected: dash; Actual: asterisk", stays English (spec item 9).
  'lint.issueWithDetail': '{description} [{detail}]',
  // The lint card.
  'lint.card.label': 'Lint issues at the cursor',
  'lint.card.fromSettings': 'Rule from Lintel settings',
  'lint.card.setBy': 'Rule set by {source}',
  'lint.card.fix': 'Fix',
  'lint.card.turnOff': 'Turn off this rule',
  'lint.card.turnOffFailed': 'Could not turn off {rule}: {error}',
  // A lint config file's state in the status bar. `{problem}` is the JSON parser's own words.
  'lint.config.error': 'Lint config error',
  'lint.config.errorIn': 'Lint config error: {name}',
  'lint.config.notRules': 'Expected a set of rules, such as MD013: false.',
  'lint.config.extendsNotFollowed': '{name}: extends is not followed',
  'lint.config.loop': 'The file refers to itself in a loop.',
  'lint.config.jsonError': '{problem} on line {line}.',

  // Settings > Appearance > Language (spec item 4). Each language is listed by its own name.
  'settings.languageLabel': 'Language',
  'settings.languageAuto': 'Match system',
  // Spelling (spec item 15).
  'spell.menuHeading': 'Spelling: “{word}” is not in the dictionary',
  'spell.noSuggestions': 'No spelling suggestions',
  'spell.addToDictionary': 'Add to Dictionary',
  'spell.ignore': 'Ignore',
  'spell.cardHeading': 'Spelling',
  'spell.cardMessage': '“{word}” is not in the dictionary.',
  'spell.replaceWith': 'Replace with “{suggestion}”',
  'spell.cardLabel': 'Spelling at the cursor',
  'spell.cardLabelWithLint': 'Spelling and lint issues at the cursor',
  'spell.spellingMenu': 'Spelling',
  'spell.nextMisspelling': 'Next Misspelling',
  // Notices from Next Misspelling when it selects no word.
  'spell.noMoreMisspellings': 'No more misspelt words',
  'spell.spellingOff': 'Spelling is off',
  'spell.searchBusy': 'The text kept changing, so the spelling search stopped',
  'spell.searchFailed': 'The spell checker did not answer',
  'spell.searchUnfinished': 'Could not check the rest of the document for spelling',
  // The status bar language picker (spec item 7). Each state is written out whole;
  // `{code}` is the document's own lang value.
  'spell.langNameUS': 'English (US)',
  'spell.langNameUK': 'English (UK)',
  'spell.langUnknownUS': 'English (US), as “{code}” is not understood',
  'spell.langUnknownUK': 'English (UK), as “{code}” is not understood',
  'spell.pickerLabelUS': 'Spelling language: English (US)',
  'spell.pickerLabelUK': 'Spelling language: English (UK)',
  'spell.pickerLabelUnknownUS': 'Spelling language: English (US), as “{code}” is not understood',
  'spell.pickerLabelUnknownUK': 'Spelling language: English (UK), as “{code}” is not understood',
  'spell.pickerListLabel': 'Spelling language',
  'spell.useAppDefault': 'Use the app default',
  'spell.langNotChanged': 'Could not set the language. Add or change the lang: line by hand.',
  // Settings > Spelling (spec items 5, 10 and 11).
  'spell.settingsSection': 'Spelling',
  'spell.checkSpelling': 'Check spelling',
  'spell.checkSpellingHint': 'Marks misspelt words in Edit. This is separate from lint.',
  'spell.languageLabel': 'Language',
  'spell.langAutomatic': 'Automatic',
  'spell.languageHint':
    'Automatic follows your system language. A lang: key in front matter sets the language of one document.',
  'spell.wordsLabel': 'Your words',
  'spell.wordsHint': 'Words you add to the dictionary, for every language.',
  'spell.noWords': 'You have no saved words. Add to Dictionary saves a word here.',
  'spell.remove': 'Remove',
  'spell.removeLabel': 'Remove “{word}” from your words',
  'spell.wordsNotLoaded': 'Could not load your words.',
  'spell.wordNotRemoved': 'Could not remove “{word}” from your words.',

  // Palette contrast problems (spec item 7), one per checked pair in theme.ts.
  'theme.paletteProblemsLeadIn': 'Some colours are hard to tell apart:',
  // Plain words, no ratios (Ruling 87). Each ends with a full stop, so the list never runs
  // together when a screen reader reads it as one description.
  'theme.pair.textOnBackground': 'Text is hard to read on the page.',
  'theme.pair.textOnChrome': 'Text is hard to read on the toolbar and status bar.',
  'theme.pair.linkOnBackground': 'Links are hard to read on the page.',
  'theme.pair.textOnCodeBackground': 'Code is hard to read on its background.',
  'theme.pair.accentOnBackground': 'The accent colour is too faint on the page.',
  'theme.pair.accentOnChrome': 'The accent colour is too faint on the toolbar and status bar.',
  'theme.pair.backgroundOnAccent': 'Text on accent-coloured buttons is hard to read.',
  'theme.pair.lintUnderlineOnBackground': 'Lint underlines are hard to see on the page.',
  'theme.pair.spellingUnderlineOnBackground': 'Spelling underlines are hard to see on the page.',
} as const satisfies Catalog;
