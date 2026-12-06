import type { SpellLang } from '../ipc';

/** Every spelling string a user sees (spec item 15): whole sentences, or functions that build them. */
export const spellStrings = {
  menuHeading: (word: string) => `Spelling: “${word}” is not in the dictionary`,
  noSuggestions: 'No spelling suggestions',
  addToDictionary: 'Add to Dictionary',
  ignore: 'Ignore',
  cardHeading: 'Spelling',
  cardMessage: (word: string) => `“${word}” is not in the dictionary.`,
  replaceWith: (suggestion: string) => `Replace with “${suggestion}”`,
  cardLabel: 'Spelling at the cursor',
  cardLabelWithLint: 'Spelling and lint issues at the cursor',
  spellingMenu: 'Spelling',
  nextMisspelling: 'Next Misspelling',
  // Notices from Next Misspelling when it selects no word.
  noMoreMisspellings: 'No more misspelt words',
  spellingOff: 'Spelling is off',
  searchBusy: 'The text kept changing, so the spelling search stopped',
  searchFailed: 'The spell checker did not answer',
  searchUnfinished: 'Could not check the rest of the document for spelling',
  // The status bar language picker (spec item 7).
  // Each state written out whole, for translation; `code` is the document's own lang value.
  langName: (lang: SpellLang) => (lang === 'en-US' ? 'English (US)' : 'English (UK)'),
  langUnknown: (lang: SpellLang, code: string) =>
    lang === 'en-US' ? `English (US), as “${code}” is not understood` : `English (UK), as “${code}” is not understood`,
  pickerLabel: (lang: SpellLang) =>
    lang === 'en-US' ? 'Spelling language: English (US)' : 'Spelling language: English (UK)',
  pickerLabelUnknown: (lang: SpellLang, code: string) =>
    lang === 'en-US'
      ? `Spelling language: English (US), as “${code}” is not understood`
      : `Spelling language: English (UK), as “${code}” is not understood`,
  pickerListLabel: 'Spelling language',
  useAppDefault: 'Use the app default',
  langNotChanged: 'Could not set the language. Check the --- lines at the top of the document.',
  // Settings > Spelling (spec items 5, 10 and 11).
  settingsSection: 'Spelling',
  checkSpelling: 'Check spelling',
  checkSpellingHint: 'Marks misspelt words in Edit. This is separate from lint.',
  languageLabel: 'Language',
  langAutomatic: 'Automatic',
  languageHint: 'Automatic follows your system language. A lang: key in front matter sets the language of one document.',
  wordsLabel: 'Your words',
  wordsHint: 'Words you add to the dictionary, for every language.',
  noWords: 'You have no saved words. Add to Dictionary saves a word here.',
  remove: 'Remove',
  removeLabel: (word: string) => `Remove “${word}” from your words`,
  wordsNotLoaded: 'Could not load your words.',
  wordNotRemoved: (word: string) => `Could not remove “${word}” from your words.`,
};
