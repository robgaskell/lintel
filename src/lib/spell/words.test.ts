import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorState, Text } from '@codemirror/state';
import { afterEach, describe, expect, it } from 'vitest';
import { editorExtensions } from '../editor/setup';
import { frontMatterBlock, wordsToCheck } from './words';

// A fully parsed state. ensureSyntaxTree alone leaves syntaxTree(state) as it was, so a no-op
// transaction takes the finished tree.
function parsed(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: editorExtensions() });
  if (!ensureSyntaxTree(state, state.doc.length, 5000)) throw new Error('parse did not finish');
  const done = state.update({}).state;
  expect(syntaxTree(done).length).toBe(doc.length);
  return done;
}

function words(doc: string, from = 0, to = doc.length): string[] {
  return wordsToCheck(parsed(doc), from, to).words.map((w) => w.word);
}

describe('wordsToCheck: never checked', () => {
  it.each([
    ['code spans', 'code `inline kode` here', ['code', 'here']],
    ['fenced code and its info string', '```js\nconst wurd = 1;\n```', []],
    ['indented code', '    indented kode\n', []],
    ['math fences', '```math\nx + wurd\n```', []],
    ['inline maths', 'see $inline mth$ now', ['see', 'now']],
    ['display maths', '$$\nblock mth\n$$', []],
    [
      'URLs, autolinks and emails',
      'visit https://bare.io/pathh and www.bare.com and <http://autolnk.com> and user@exmple.com and <me@mail.com>',
      ['visit', 'and', 'and', 'and', 'and'],
    ],
    ['link destinations', 'see [link text](http://exmple.com/pathh) now', ['see', 'link', 'text', 'now']],
    [
      'full reference labels, in the link and the definition',
      'ref [link text][labbel] end\n\n[labbel]: http://x.com "ref titel"',
      ['ref', 'link', 'text', 'end', 'ref', 'titel'],
    ],
    ['HTML tags and attributes', 'html <span class="klass">inner text</span> end', ['html', 'inner', 'text', 'end']],
    ['HTML blocks', '<div>\nblock html wurd\n</div>', []],
    ['inline comments', 'before <!-- coment here --> after', ['before', 'after']],
    ['block comments', '<!--\nblock coment\n-->', []],
    ['processing instruction blocks', '<?php echo wurd ?>', []],
    ['inline processing instructions', 'run <?php echo ?> now', ['run', 'now']],
    ['entities', 'fish &amp; chips &copy;', ['fish', 'chips']],
    ['escapes, and an escaped underscore inside a word', 'snake\\_case', []],
    [
      'footnote labels, in the text and the definition',
      'Text with a footnote[^longnote] here.\n\n[^longnote]: Footnote texxt here.',
      ['Text', 'with', 'footnote', 'here', 'Footnote', 'texxt', 'here'],
    ],
    ['emoji and emoji shortcodes', 'happy :smile: face 😀 👍🏽 :thumbsup:', ['happy', 'face']],
    ['front matter', '---\ntitle: Hello wurld\nlang: en-GB\n---\n\nBody text', ['Body', 'text']],
    ['front matter after a byte order mark', '\uFEFF---\ntitle: wurld\n---\nBody text', ['Body', 'text']],
    ['front matter that is the whole document', '---\ntitle: Hello wurld\n---', []],
  ])('%s', (_name, doc, expected) => {
    expect(words(doc)).toEqual(expected);
  });
});

describe('wordsToCheck: checked prose', () => {
  it.each([
    ['headings', '# Heading wurd\n\nSetext titel\n---', ['Heading', 'wurd', 'Setext', 'titel']],
    ['lists and quotes', '- list itemm\n- [ ] task itemm\n\n> quote textt', ['list', 'itemm', 'task', 'itemm', 'quote', 'textt']],
    [
      'table cells',
      '| head | cell |\n| - | - |\n| tabel celll | bb |',
      ['head', 'cell', 'tabel', 'celll', 'bb'],
    ],
    ['link text and link titles', '[link text](http://x.com "link titel")', ['link', 'text', 'link', 'titel']],
    ['image alt text and titles', '![alt texxt](imgg.png "img titel")', ['alt', 'texxt', 'img', 'titel']],
    [
      'shortcut and collapsed reference text',
      '[collapsed][] and [shortcutt]\n\n[collapsed]: http://y.com\n[shortcutt]: http://z.com',
      ['collapsed', 'and', 'shortcutt'],
    ],
    ['emphasis with its marks cut out', '_important_ and __bold__ and *emph* ~~strk~~', ['important', 'and', 'bold', 'and', 'emph', 'strk']],
  ])('%s', (_name, doc, expected) => {
    expect(words(doc)).toEqual(expected);
  });
});

describe('wordsToCheck: token rules', () => {
  it('skips tokens with a digit, a dot or an underscore', () => {
    expect(words('ok x2y 2nd 2024 e.g. foo.bar snake_case end.')).toEqual(['ok', 'end']);
  });

  it('skips a word joined to @ on either side', () => {
    expect(words('mail foo@bar or @username now')).toEqual(['mail', 'or', 'now']);
  });

  it('skips one-letter, CamelCase and ALL-CAPS tokens', () => {
    expect(words('a I iPhone JavaScript HTMLParser IOStream PhD NASA OK fine')).toEqual(['fine']);
  });

  it('checks a word typed with two capitals by mistake', () => {
    expect(words('THe WHen TOday')).toEqual(['THe', 'WHen', 'TOday']);
  });

  // Splitting these would check fragments such as "caf" or "isn" (Ruling 32).
  it.each([
    ['an entity', 'caf&eacute;'],
    ['an apostrophe entity', 'isn&rsquo;t'],
    ['an escaped apostrophe', "isn\\'t"],
    ['emphasis marks', 'un*believ*able'],
    ['HTML tags', 'wor<b>dd</b>s'],
    ['an escaped underscore', 'usr\\_cfg'],
  ])('drops a word split by %s', (_name, doc) => {
    expect(words(doc)).toEqual([]);
  });

  it('guard: keeps a word whose marks or entity sit next to a space', () => {
    expect(words('*word* cats &amp; dogs')).toEqual(['word', 'cats', 'dogs']);
  });

  it('guard: keeps a word next to a link destination or a code span', () => {
    expect(words('[link](u)word pre`code`after')).toEqual(['link', 'word', 'pre', 'after']);
  });

  it.each([
    ['a digit', 'abc\\_1'],
    ['a letter outside the Basic Multilingual Plane', 'xy\u{1D49C}\\_cfg'],
  ])('guard: drops a word an escape joins to %s', (_name, doc) => {
    expect(words(doc)).toEqual([]);
  });

  it('drops a word joined to inline maths', () => {
    expect(words('the $n$th term')).toEqual(['the', 'term']);
  });

  it("keeps apostrophes inside a word and splits at a hyphen", () => {
    expect(words("don't don’t O'Neil's well-known")).toEqual(["don't", 'don’t', "O'Neil's", 'well', 'known']);
  });

  it('gives each word its offsets in the document', () => {
    const doc = '# Tittle\n\nSome _wurds_ [here](http://x.com).';
    const state = parsed(doc);
    const found = wordsToCheck(state, 0, doc.length).words;
    expect(found.map((w) => [w.word, w.from])).toEqual([
      ['Tittle', 2],
      ['Some', 10],
      ['wurds', 16],
      ['here', 24],
    ]);
    for (const w of found) expect(state.sliceDoc(w.from, w.to)).toBe(w.word);
  });
});

describe('wordsToCheck: ranges', () => {
  it('returns only words in the range, whole when the range cuts them', () => {
    const doc = 'first line\nsecond lyne here\nthird line';
    const from = doc.indexOf('lyne') + 2;
    const to = doc.indexOf('here') + 1;
    expect(words(doc, from, to)).toEqual(['lyne', 'here']);
  });

  it('reports parsedTo as the range end when the tree covers it', () => {
    const doc = 'some words here';
    expect(wordsToCheck(parsed(doc), 0, 4).parsedTo).toBe(4);
  });

  it('stops at the end of a partial tree, so code past it is never prose', () => {
    const para = 'Some prose words here in a paragraph.\n\n';
    const doc = para.repeat(80) + '```\nkodeword inside fence\n```\n' + para.repeat(5);
    const state = EditorState.create({ doc, extensions: editorExtensions() });
    const treeEnd = syntaxTree(state).length;
    expect(treeEnd).toBeLessThan(doc.indexOf('```'));

    const { words: found, parsedTo } = wordsToCheck(state, 0, doc.length);
    expect(parsedTo).toBe(treeEnd);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((w) => w.to <= treeEnd)).toBe(true);
    expect(found.map((w) => w.word)).not.toContain('kodeword');
  });
});

describe('wordsToCheck without Intl.Segmenter', () => {
  const intl = Intl as { Segmenter?: unknown };
  const original = intl.Segmenter;
  afterEach(() => {
    intl.Segmenter = original;
  });

  it('falls back to a letter split with the same token rules', () => {
    // Old WebKitGTK has no Intl.Segmenter (Ruling 31).
    intl.Segmenter = undefined;
    expect(words("don't don’t O'Neil's well-known _emph_ x2y foo.bar snake_case @user a NASA naïve 😀")).toEqual([
      "don't",
      'don’t',
      "O'Neil's",
      'well',
      'known',
      'emph',
      'naïve',
    ]);
  });
});

describe('frontMatterBlock', () => {
  it.each([
    ['no front matter', 'Body', 0],
    ['an unclosed fence', '---\ntitle: x', 0],
    ['front matter then body', '---\na: b\n---\nBody', 13],
    ['front matter that is the whole document', '---\na: b\n---', 12],
    ['a byte order mark', '\uFEFF---\na: b\n---\nBody', 14],
  ])('%s', (_name, doc, end) => {
    expect(frontMatterBlock(Text.of(doc.split('\n')))?.bodyFrom ?? 0).toBe(end);
  });

  it('gives the YAML between the fences and the closing line', () => {
    const doc = Text.of('---\na: b\nc: d\n--- \t\nBody'.split('\n'));
    const block = frontMatterBlock(doc)!;
    expect(doc.sliceString(block.yamlFrom, block.yamlTo)).toBe('a: b\nc: d');
    expect(block.close).toBe(4);
  });

  it('gives empty YAML for a block with nothing in it', () => {
    const doc = Text.of(['---', '---', 'Body']);
    const block = frontMatterBlock(doc)!;
    expect(doc.sliceString(block.yamlFrom, block.yamlTo)).toBe('');
    expect(block).toMatchObject({ close: 2, bodyFrom: 8 });
  });
});
