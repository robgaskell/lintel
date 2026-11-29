import { afterEach, describe, expect, it } from 'vitest';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { createDoc, docs, isDirty, type DocState } from '../docs/store.svelte';
import type { Platform } from '../os/platform';
import { renderMarkdown } from '../render/markdown';
import { resolveTarget } from '../render/links';
import { closeFollower, followDoc } from './docState';
import { imageReference, insertImageReferences, isImagePath } from './imageDrop';
import { editorExtensions, runHistoryCommand } from './setup';
import { registerView } from './views';

const open: EditorView[] = [];
const forgets: (() => void)[] = [];

afterEach(() => {
  for (const forget of forgets.splice(0)) forget();
  for (const view of open.splice(0)) closeFollower(view);
  docs.clear();
});

function follower(doc: DocState): EditorView {
  const view = followDoc(doc, document.body, editorExtensions());
  open.push(view);
  forgets.push(registerView(`${doc.id}~${open.length}`, doc.id, view));
  return view;
}

describe('isImagePath', () => {
  it.each(['a.png', 'a.jpg', 'a.jpeg', 'a.gif', 'a.webp', 'a.svg', '/x/PHOTO.PNG', 'C:\\x\\b.JpEg'])(
    'takes %s',
    (path) => expect(isImagePath(path)).toBe(true),
  );

  it.each(['a.md', 'a.txt', 'a.bmp', 'a.tiff', 'png', 'a.png.md', 'a.pngx', '/x/svg/a'])('refuses %s', (path) =>
    expect(isImagePath(path)).toBe(false),
  );
});

describe('imageReference (spec: Image drops; Ruling 44)', () => {
  const cases: [string, string | null, string, Platform, string][] = [
    ['spec example', '/notes/doc.md', '/notes/images/photo.png', 'macos', '![photo](images/photo.png)'],
    ['same folder', '/notes/doc.md', '/notes/photo.png', 'linux', '![photo](photo.png)'],
    ['one ../', '/notes/sub/doc.md', '/notes/images/photo.png', 'macos', '![photo](../images/photo.png)'],
    ['two ../', '/a/b/c/doc.md', '/a/x.png', 'linux', '![x](../../x.png)'],
    ['folder names, not text prefixes', '/notes/doc.md', '/notes2/p.png', 'macos', '![p](../notes2/p.png)'],
    ['space', '/notes/doc.md', '/notes/images/my photo.png', 'macos', '![my photo](images/my%20photo.png)'],
    [
      'each of ( ) < > # ? %',
      '/n/doc.md',
      '/n/a (1)<2>#3?4%5.png',
      'linux',
      '![a (1)<2>#3?4%5](a%20%281%29%3C2%3E%233%3F4%255.png)',
    ],
    ['[ ] \\ escaped in the alt text', '/n/doc.md', '/n/[draft] a\\b.png', 'linux', '![\\[draft\\] a\\\\b]([draft]%20a\\b.png)'],
    ['[ ] alone', '/n/doc.md', '/n/img [1].png', 'macos', '![img \\[1\\]](img%20[1].png)'],
    ['only the last extension goes', '/n/doc.md', '/n/photo.final.PNG', 'macos', '![photo.final](photo.final.PNG)'],
    ['untitled: absolute', null, '/Users/me/pics/p.png', 'macos', '![p](/Users/me/pics/p.png)'],
    ['untitled on Windows: absolute', null, 'C:\\pics\\my photo.png', 'windows', '![my photo](C:/pics/my%20photo.png)'],
    ['Windows, same drive', 'C:\\notes\\doc.md', 'C:\\notes\\images\\photo.png', 'windows', '![photo](images/photo.png)'],
    ['Windows, ../', 'C:\\notes\\sub\\doc.md', 'C:\\notes\\photo.png', 'windows', '![photo](../photo.png)'],
    ['Windows letter case is one name', 'C:\\Notes\\doc.md', 'c:\\notes\\img\\p.png', 'windows', '![p](img/p.png)'],
    ['Windows, another drive: absolute', 'C:\\notes\\doc.md', 'D:\\pics\\p.png', 'windows', '![p](D:/pics/p.png)'],
    ['Windows, network share: absolute', 'C:\\notes\\doc.md', '\\\\server\\share\\p.png', 'windows', '![p](//server/share/p.png)'],
    ['Linux letter case is two names', '/notes/doc.md', '/Notes/p.png', 'linux', '![p](../Notes/p.png)'],
  ];

  it.each(cases)('%s', (_, docPath, imagePath, platform, expected) => {
    expect(imageReference(docPath, imagePath, platform)).toBe(expected);
  });

  // What the preview loads: Lintel's renderer, then the path the preview resolves. The
  // preview reads `\` as a separator everywhere (links.ts), so that name is left out.
  const roundTrips = cases.filter(([, doc, image, platform]) => platform !== 'windows' && doc && !image.includes('\\'));
  it.each(roundTrips)(
    'renders and resolves back to the image: %s',
    (_, docPath, imagePath, platform) => {
      const html = renderMarkdown(imageReference(docPath, imagePath, platform)).html;
      const img = new DOMParser().parseFromString(html, 'text/html').querySelector('img');
      expect(img).not.toBeNull();
      expect(img!.getAttribute('alt')).toBe(imagePath.split('/').pop()!.replace(/\.[^.]*$/, ''));
      expect(resolveTarget(docPath, img!.getAttribute('src')!)).toBe(imagePath);
    },
  );
});

describe('insertImageReferences', () => {
  function setUp(text: string) {
    const doc = createDoc({ path: '/n/doc.md', raw: text, hash: '', mode: 'edit' });
    return { doc, a: follower(doc), b: follower(doc) };
  }

  it('puts each reference on its own line at a line end, and the cursor after the last', () => {
    const { doc, a, b } = setUp('first\nsecond');
    expect(isDirty(doc)).toBe(false);

    insertImageReferences(a, ['![x](x.png)', '![y](y.png)'], 5);

    expect(isDirty(doc)).toBe(true);
    expect(doc.text).toBe('first\n![x](x.png)\n![y](y.png)\nsecond');
    expect(b.state.doc.toString()).toBe(doc.text);
    expect(a.state.selection.main.head).toBe('first\n![x](x.png)\n![y](y.png)'.length);
  });

  it('breaks the line at a point inside it', () => {
    const { doc, a } = setUp('ab');
    insertImageReferences(a, ['![x](x.png)'], 1);
    expect(doc.text).toBe('a\n![x](x.png)\nb');
  });

  it('adds no blank line at the start of a line or of an empty document', () => {
    const { doc, a } = setUp('ab');
    insertImageReferences(a, ['![x](x.png)'], 0);
    expect(doc.text).toBe('![x](x.png)\nab');

    const empty = setUp('');
    insertImageReferences(empty.a, ['![x](x.png)'], 0);
    expect(empty.doc.text).toBe('![x](x.png)');
  });

  it('is one edit: one Undo removes every reference, from either view', () => {
    const { doc, a, b } = setUp('one\n');
    a.dispatch({ changes: { from: 4, insert: 'z' }, userEvent: 'input.type' });

    insertImageReferences(a, ['![x](x.png)', '![y](y.png)'], 5);

    runHistoryCommand(b, undo);
    expect(doc.text).toBe('one\nz');
  });

  it('keeps typing straight after the insert out of its Undo', () => {
    const { doc, a } = setUp('');
    insertImageReferences(a, ['![x](x.png)'], 0);
    const end = a.state.selection.main.head;
    a.dispatch({ changes: { from: end, insert: ' ok' }, selection: { anchor: end + 3 }, userEvent: 'input.type' });

    runHistoryCommand(a, undo);
    expect(doc.text).toBe('![x](x.png)');
  });
});

describe("CodeMirror's own drop (spec item 3; Ruling 44 f)", () => {
  // jsdom has no DragEvent or DataTransfer.
  function dropOn(view: EditorView, data: Record<string, string>, files: File[] = []): Event {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    const types = [...Object.keys(data), ...(files.length > 0 ? ['Files'] : [])];
    const getData = (type: string) => data[type === 'Text' ? 'text/plain' : type] ?? '';
    Object.defineProperty(event, 'dataTransfer', { value: { types, files, getData } });
    Object.defineProperty(event, 'clientX', { value: 0 });
    Object.defineProperty(event, 'clientY', { value: 0 });
    view.contentDOM.dispatchEvent(event);
    return event;
  }

  function editor() {
    const doc = createDoc({ path: '/n/doc.md', raw: 'abc', hash: '', mode: 'edit' });
    return { doc, view: follower(doc) };
  }

  it.each([
    ['a file URL as text', { 'text/plain': 'file:///Users/me/a.png' }],
    ['a file URL in a URI list', { 'text/uri-list': 'file:///Users/me/a.png', 'text/plain': '/Users/me/a.png' }],
    ['a URI list that starts with a comment', { 'text/uri-list': '# dragged\r\nfile:///a.png\r\nfile:///b.png' }],
  ])('inserts nothing for %s', (_, data) => {
    const { doc, view } = editor();
    const event = dropOn(view, data);
    expect(doc.text).toBe('abc');
    expect(event.defaultPrevented).toBe(true);
  });

  it("inserts nothing for a dropped file, neither its name nor its text", async () => {
    const { doc, view } = editor();
    dropOn(view, {}, [new File(['FILE TEXT'], 'notes.md', { type: 'text/markdown' })]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(doc.text).toBe('abc');
  });

  it.each(['hello', 'https://example.com/a.png'])('still inserts dragged text: %s', (text) => {
    const { doc, view } = editor();
    dropOn(view, { 'text/plain': text });
    expect(doc.text).toContain(text);
  });
});
