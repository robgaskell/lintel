import { describe, expect, it } from 'vitest';
import { extractHeadings } from './headings';
import { renderMarkdown } from './markdown';

describe('extractHeadings', () => {
  it('lists headings with level, text, id and file line, after front matter', () => {
    const src = '---\ntitle: x\n---\n# Release checklist\n\ntext\n\n## Before you start\n';
    expect(extractHeadings(src)).toEqual([
      { level: 1, text: 'Release checklist', id: 'h-release-checklist', line: 4 },
      { level: 2, text: 'Before you start', id: 'h-before-you-start', line: 8 },
    ]);
  });

  it('gives the same headings and ids as the preview render (Ruling 107)', () => {
    const src = [
      '---',
      'a: 1',
      '---',
      '# Build matrix',
      'Setext heading',
      '==============',
      '## Build matrix',
      '### `code` and *emphasis* and [link](x) and ![alt](i.png)',
      '> ## Quoted heading',
      '- ### In a list',
      '#### see www.example.com',
      '##### [ref link][r]',
      '###### <b>html</b> heading',
      '```',
      '# not a heading',
      '```',
      '<div>',
      '# inside html',
      '</div>',
      '',
      '# !!!',
      '#',
      '',
      '[r]: https://example.com',
    ].join('\n');

    const extracted = extractHeadings(src);
    expect(extracted).toEqual(renderMarkdown(src).headings);
    expect(extracted.map((h) => h.text)).not.toContain('not a heading');
    expect(extracted.length).toBeGreaterThan(8);
  });

  it('guard: keeps a formula\'s source, $ signs included, in the outline text and id', () => {
    const src = '## Energy $E=mc^2$\n';
    const expected = [{ level: 2, text: 'Energy $E=mc^2$', id: 'h-energy-emc2', line: 1 }];
    expect(extractHeadings(src)).toEqual(expected);
    expect(renderMarkdown(src).headings).toEqual(expected);
  });

  // Ruling 14: these ids differ from 0.2.2's, which read the formula as markdown.
  it.each([
    ['## Under $a_1 _b_ c$', 'Under $a_1 _b_ c$', 'h-under-a_1-_b_-c'],
    ['## Rel $x<y>z$', 'Rel $x<y>z$', 'h-rel-xyz'],
    ['## Ent $&alpha;$', 'Ent $&alpha;$', 'h-ent-alpha'],
    ['## Link $[a](b)$', 'Link $[a](b)$', 'h-link-ab'],
  ])('takes the outline text and id of %s from the formula source', (src, text, id) => {
    const expected = [{ level: 2, text, id, line: 1 }];
    expect(extractHeadings(src)).toEqual(expected);
    expect(renderMarkdown(src).headings).toEqual(expected);
  });

  it('does not report a # line inside a $$ block as a heading', () => {
    const src = '# T\n\n$$\n# Title\n$$\n';
    const expected = [{ level: 1, text: 'T', id: 'h-t', line: 1 }];
    expect(extractHeadings(src)).toEqual(expected);
    expect(renderMarkdown(src).headings).toEqual(expected);
  });

  it('finds no headings in an empty document', () => {
    expect(extractHeadings('')).toEqual([]);
  });
});
