import { describe, expect, it } from 'vitest';
import { cssRule, readSource } from '../../test/source';

const css = readSource('src/lib/ui/PreviewFind.svelte');

describe('PreviewFind (Ruling 88)', () => {
  it('gives the × a 24 by 24 px target at the right edge, inside room the bar keeps for it', () => {
    const close = cssRule(css, '.close');
    expect(close).toMatch(/min-width: 24px;/);
    expect(close).toMatch(/min-height: 24px;/);
    expect(close).toMatch(/right: 0;/);
    expect(cssRule(css, '.find-bar')).toMatch(/padding-right: 24px;/);
  });
});
