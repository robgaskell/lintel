import type { ContrastProblem } from './theme';

/** The colour pairs a palette is checked against (spec item 7). Not shown: the editor shows problemSentence. */
export const pairNames = {
  textOnBackground: 'Text on background',
  textOnChrome: 'Text on chrome',
  linkOnBackground: 'Link on background',
  textOnCodeBackground: 'Text on code background',
  accentOnBackground: 'Accent on background',
  accentOnChrome: 'Accent on chrome',
  backgroundOnAccent: 'Background colour on accent',
  lintUnderlineOnBackground: 'Lint underline on background',
  spellingUnderlineOnBackground: 'Spelling underline on background',
} as const;

type PairName = (typeof pairNames)[keyof typeof pairNames];

export const paletteProblemsLeadIn = 'Some colours are hard to tell apart:';

// Plain words, no ratios (Ruling 87). Each ends with a full stop, so the list never runs
// together when a screen reader reads it as one description.
const problemSentences: Record<PairName, string> = {
  [pairNames.textOnBackground]: 'Text is hard to read on the page.',
  [pairNames.textOnChrome]: 'Text is hard to read on the toolbar and status bar.',
  [pairNames.linkOnBackground]: 'Links are hard to read on the page.',
  [pairNames.textOnCodeBackground]: 'Code is hard to read on its background.',
  [pairNames.accentOnBackground]: 'The accent colour is too faint on the page.',
  [pairNames.accentOnChrome]: 'The accent colour is too faint on the toolbar and status bar.',
  [pairNames.backgroundOnAccent]: 'Text on accent-coloured buttons is hard to read.',
  [pairNames.lintUnderlineOnBackground]: 'Lint underlines are hard to see on the page.',
  [pairNames.spellingUnderlineOnBackground]: 'Spelling underlines are hard to see on the page.',
};

export function problemSentence(problem: ContrastProblem): string {
  return problemSentences[problem.pair as PairName];
}
