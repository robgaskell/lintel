import { describe, expect, it } from 'vitest';
import { a11yStrings } from './strings';

describe('a11yStrings.noticeWithDetails (Ruling 56)', () => {
  it('adds no full stop to a line that already ends in "?" or "!"', () => {
    expect(a11yStrings.noticeWithDetails('Reload a.md?', 'Disk changed!\nKeep edits?')).toBe(
      'Reload a.md? Disk changed! Keep edits?',
    );
  });
});
