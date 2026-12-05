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
};
