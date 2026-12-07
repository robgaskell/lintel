/**
 * A notice's live-region text: its text, then each line of its details, as sentences, since
 * the region runs lines together.
 */
export function noticeWithDetails(text: string, details: string): string {
  return [text, ...details.split('\n')]
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => (/[.!?]$/.test(line) ? line : `${line}.`))
    .join(' ');
}
