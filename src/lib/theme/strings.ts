import type { ContrastProblem } from './theme';

/** The colour pairs the palette editor names (spec item 7), each a whole phrase for translation. */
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

/** For example "Accent on background: 2.1 to 1, needs 3 to 1". */
export function problemSentence(problem: ContrastProblem): string {
  return `${problem.pair}: ${problem.ratio.toFixed(1)} to 1, needs ${problem.needed} to 1`;
}
