import { describe, expect, it, onTestFinished } from 'vitest';
import { render } from '@testing-library/svelte';
import { setUiLanguage } from '../i18n/index.svelte';
import FilesPanel from './FilesPanel.svelte';

describe('FilesPanel with no folder (sidebar spec item 5)', () => {
  it.each([
    ['en', 'No folder open.'],
    ['de', 'Kein Ordner geöffnet.'],
  ])("says no folder is open, in '%s'", (tag, line) => {
    setUiLanguage(tag);
    onTestFinished(() => setUiLanguage('en'));
    const { container } = render(FilesPanel, { panelId: null });

    expect(container.textContent?.trim()).toBe(line);
  });

  // Until M2 adds Open Folder…, the sidebar makes the panel itself a tab stop.
  it('holds nothing to focus yet', () => {
    const { container } = render(FilesPanel, { panelId: 'a' });
    expect(container.querySelector('a[href], button, input, select, textarea, [tabindex]')).toBeNull();
  });
});
