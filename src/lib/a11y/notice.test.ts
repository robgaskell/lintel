import { describe, expect, it } from 'vitest';
import { noticeWithDetails } from './notice';

describe('noticeWithDetails (Ruling 56)', () => {
  it('adds no full stop to a line that already ends in "?" or "!"', () => {
    expect(noticeWithDetails('Reload a.md?', 'Disk changed!\nKeep edits?')).toBe('Reload a.md? Disk changed! Keep edits?');
  });
});
