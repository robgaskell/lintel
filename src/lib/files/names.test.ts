import { describe, expect, it, onTestFinished } from 'vitest';
import cases from '../../test/name-cases.json';
import { setUiLanguage } from '../i18n/index.svelte';
import { nameProblem, nameProblemText, selectionEnd, withMarkdownExtension, type NameProblem } from './names';
import { isAtOrUnder } from './paths';

interface Case {
  name: string;
  kind: 'file' | 'folder';
  problem: NameProblem | null;
}

// Rust's name_problem runs the same cases, so the two cannot drift (spec item 11).
describe('nameProblem and the shared name cases', () => {
  it('has at least one case for each problem but exists', () => {
    const problems = new Set((cases as Case[]).map((c) => c.problem));
    for (const problem of ['empty', 'dots', 'separator', 'badChar', 'reserved', 'trailing', 'notMarkdown', 'tooLong', 'hidden', null]) {
      expect(problems.has(problem as NameProblem | null), String(problem)).toBe(true);
    }
  });

  for (const c of cases as Case[]) {
    it(`${JSON.stringify(c.name).slice(0, 40)} as a ${c.kind} is ${String(c.problem)}`, () => {
      expect(nameProblem(c.name, c.kind, [], null, 'linux')).toBe(c.problem);
    });
  }
});

// A lone surrogate cannot cross to Rust as text, so the front end refuses it.
describe('a lone surrogate', () => {
  it.each(['a\ud800b', 'a\udfff', '\ud83d'])('is a bad character in %j', (name) => {
    expect(nameProblem(name, 'folder', [], null, 'linux')).toBe('badChar');
  });

  it('leaves a whole emoji alone', () => {
    expect(nameProblem('notes \u{1f600}', 'folder', [], null, 'linux')).toBeNull();
  });
});

describe('withMarkdownExtension', () => {
  it('adds .md to a name with no extension', () => {
    expect(withMarkdownExtension('notes')).toBe('notes.md');
  });

  it.each(['notes.markdown', 'Notes.MD', 'notes.txt'])('leaves %s as it is', (name) => {
    expect(withMarkdownExtension(name)).toBe(name);
  });
});

describe('the exists rule', () => {
  const siblings = ['notes.md', 'drafts'];

  it.each(['macos', 'windows'] as const)('ignores case on %s', (platform) => {
    expect(nameProblem('NOTES', 'file', siblings, null, platform)).toBe('exists');
    expect(nameProblem('Drafts', 'folder', siblings, null, platform)).toBe('exists');
  });

  it('matches exactly on Linux', () => {
    expect(nameProblem('NOTES', 'file', siblings, null, 'linux')).toBeNull();
    expect(nameProblem('notes', 'file', siblings, null, 'linux')).toBe('exists');
  });

  it('skips the entry being renamed, so a case-only rename is allowed', () => {
    expect(nameProblem('Notes.md', 'file', siblings, 'notes.md', 'macos')).toBeNull();
    expect(nameProblem('drafts.md', 'file', siblings, 'notes.md', 'macos')).toBeNull();
  });

  it('compares names in one Unicode form on macOS and Windows', () => {
    expect(nameProblem('cafe\u0301', 'file', ['caf\u00e9.md'], null, 'macos')).toBe('exists');
    expect(nameProblem('caf\u00e9', 'folder', ['cafe\u0301'], null, 'windows')).toBe('exists');
  });

  it('comes after every other rule', () => {
    expect(nameProblem('.notes', 'folder', ['.notes'], null, 'linux')).toBe('hidden');
  });
});

describe('nameProblemText', () => {
  it('reads the extension rule as the spec words it', () => {
    expect(nameProblemText('notMarkdown', 'notes.txt')).toBe('A Markdown file name ends in .md or .markdown.');
  });

  it('names the item that is already there', () => {
    expect(nameProblemText('exists', 'notes.md')).toBe('There is already an item called notes.md here.');
  });

  it('names the reserved word, without its extension', () => {
    expect(nameProblemText('reserved', 'com1.md')).toContain('com1');
    expect(nameProblemText('reserved', 'com1.md')).not.toContain('com1.md');
  });

  it('reads in German', () => {
    setUiLanguage('de');
    onTestFinished(() => setUiLanguage('en'));
    expect(nameProblemText('notMarkdown', 'notes.txt')).toBe('Ein Markdown-Dateiname endet auf .md oder .markdown.');
  });
});

describe('selectionEnd', () => {
  it('is the length without the extension', () => {
    expect(selectionEnd('chapter-2.md')).toBe('chapter-2'.length);
    expect(selectionEnd('drafts')).toBe('drafts'.length);
    expect(selectionEnd('.hidden')).toBe('.hidden'.length);
  });
});

describe('isAtOrUnder (Ruling 135)', () => {
  it('takes the path itself and paths under it, but not a name that only starts the same', () => {
    expect(isAtOrUnder('/notes/drafts', '/notes/drafts', 'macos')).toBe(true);
    expect(isAtOrUnder('/notes/drafts/a.md', '/notes/drafts', 'linux')).toBe(true);
    expect(isAtOrUnder('/notes/drafts2/a.md', '/notes/drafts', 'macos')).toBe(false);
    expect(isAtOrUnder('/notes', '/notes/drafts', 'macos')).toBe(false);
  });

  it('reads a backslash as a separator on Windows only', () => {
    expect(isAtOrUnder('C:\\notes\\drafts\\a.md', 'C:\\notes\\drafts', 'windows')).toBe(true);
    expect(isAtOrUnder('C:\\notes\\drafts/a.md', 'C:\\notes\\drafts', 'windows')).toBe(true);
    expect(isAtOrUnder('/notes/drafts\\a.md', '/notes/drafts', 'macos')).toBe(false);
  });
});
