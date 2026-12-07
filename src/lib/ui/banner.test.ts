import { describe, expect, it } from 'vitest';
import { cssRule, readSource } from '../../test/source';

// The shared rules live once, in app.css, as classes only.
const css = readSource('src/app.css');
const bars = ['src/lib/ui/ConflictBanner.svelte', 'src/lib/ui/UpdateBanner.svelte'];

describe('shared banner rules', () => {
  it('keeps the buttons on one line and lets the message wrap (Ruling 265)', () => {
    expect(cssRule(css, '.banner')).toMatch(/flex-wrap: nowrap/);
    expect(cssRule(css, '.banner')).toMatch(/padding: 10px 16px/);
    expect(cssRule(css, '.banner')).toMatch(/flex: none;/);
    expect(cssRule(css, '.banner-message')).toMatch(/min-width: 0/);
    expect(cssRule(css, '.banner-actions')).toMatch(/flex: none[^}]*flex-wrap: nowrap/);
    expect(css).toMatch(/\.banner-button,\s*\.banner-primary \{[^}]*white-space: nowrap[^}]*height: 30px/);
  });

  it('gives both button kinds the pointer cursor and the accent focus ring', () => {
    expect(css).toMatch(/\.banner-button,\s*\.banner-primary \{[^}]*cursor: pointer/);
    expect(css).toMatch(
      /\.banner-button:focus-visible,\s*\.banner-primary:focus-visible \{[^}]*outline: 2px solid var\(--accent\)/,
    );
  });

  it('shows the default cursor on a disabled or busy button of either kind (Ruling 36)', () => {
    expect(css).toMatch(
      /\.banner-button:disabled,\s*\.banner-primary:disabled,\s*\.banner-button\[aria-disabled='true'\],\s*\.banner-primary\[aria-disabled='true'\] \{[^}]*cursor: default/,
    );
  });

  it('uses classes only, never a bare element selector', () => {
    expect(css).not.toMatch(/^button\b/m);
  });

  it('is not carried again by either bar', () => {
    for (const file of bars) {
      const source = readSource(file);
      expect(source, file).not.toMatch(/\.(?:message|actions)\s*\{/);
      expect(source, file).not.toMatch(/(?:^|\s)button\s*[{:]/m);
      expect(source, file).not.toMatch(/flex-wrap|white-space/);
    }
  });

  it('is used by the Settings restart button too', () => {
    const section = readSource('src/settings/UpdatesSection.svelte');
    expect(section).toMatch(/class="banner-primary restart"/);
    expect(section).toMatch(/class="choice banner-button"/);
  });
});
