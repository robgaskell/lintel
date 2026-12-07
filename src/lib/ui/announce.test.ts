import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import { render } from '@testing-library/svelte';
import { announce, announced, withdraw } from './announce';
import Announcer from './Announcer.svelte';

afterEach(() => vi.useRealTimers());

function announcer() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { container } = render(Announcer);
  const status = () => container.querySelector<HTMLElement>('[role="status"]');
  const alert = () => container.querySelector<HTMLElement>('[role="alert"]');
  const next = () => {
    vi.advanceTimersByTime(0);
    flushSync();
  };
  return { container, status, alert, next };
}

describe('Announcer (spec item 5)', () => {
  it('has a status region and an alert region in the page, empty before any text', () => {
    const { container, status, alert } = announcer();

    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(status()?.textContent).toBe('');
    expect(alert()?.textContent).toBe('');
    expect(status()!.closest('[aria-hidden="true"], [hidden]')).toBeNull();
  });

  it('puts the text in one task later', () => {
    const { status, next } = announcer();

    announce('a.md reloaded from disk');
    flushSync();
    expect(status()?.textContent).toBe('');
    next();
    expect(status()?.textContent).toBe('a.md reloaded from disk');
  });

  it('empties between two of the same text, so it is read twice', () => {
    const { status, next } = announcer();
    announce('Saved.');
    next();

    announce('Saved.');
    flushSync();
    expect(status()?.textContent).toBe('');
    next();
    expect(status()?.textContent).toBe('Saved.');
  });

  it('puts assertive text in the alert region only', () => {
    const { status, alert, next } = announcer();

    announce('a.md changed on disk while you have unsaved edits.', 'assertive');
    next();
    expect(alert()?.textContent).toBe('a.md changed on disk while you have unsaved edits.');
    expect(status()?.textContent).toBe('');
  });

  // Two panes on one doc each announce its banner in the same task.
  it('reads texts sent in one task together, each once', () => {
    const { status, next } = announcer();

    announce('Lintel 0.3.0 is ready to install.');
    announce('a.md reloaded from disk');
    announce('a.md reloaded from disk');
    next();
    expect(status()?.textContent).toBe('Lintel 0.3.0 is ready to install. a.md reloaded from disk');
  });

  // A conflict banner and a notice can land in one task (Ruling 66).
  it('keeps both an alert and a status sent in one task', () => {
    const { status, alert, next } = announcer();

    announce('a.md changed on disk while you have unsaved edits.', 'assertive');
    announce('b.md reloaded from disk');
    next();
    expect(alert()?.textContent).toBe('a.md changed on disk while you have unsaved edits.');
    expect(status()?.textContent).toBe('b.md reloaded from disk');
  });

  it('leaves a waiting or a present alert alone for a status or an empty status (Ruling 66)', () => {
    const { alert, next } = announcer();

    announce('Could not save: disk full', 'assertive');
    announce('');
    announce('a.md reloaded from disk');
    next();
    expect(alert()?.textContent).toBe('Could not save: disk full');

    announce('b.md reloaded from disk');
    flushSync();
    expect(alert()?.textContent).toBe('Could not save: disk full');
    announce('');
    flushSync();
    expect(alert()?.textContent).toBe('Could not save: disk full');
  });

  it('withdraws only its own waiting text (Ruling 67)', () => {
    const { status, next } = announcer();

    announce('Lintel 0.3.0 is ready to install.');
    announce('a.md reloaded from disk');
    withdraw('a.md reloaded from disk');
    next();
    expect(status()?.textContent).toBe('Lintel 0.3.0 is ready to install.');
  });

  it('reads nothing when every waiting text is taken back', () => {
    const { status, next } = announcer();
    announce('First.');
    next();

    announce('a.md reloaded from disk');
    withdraw('a.md reloaded from disk');
    next();
    expect(status()?.textContent).toBe('');
  });

  it('empties the region when the text it shows is withdrawn, and leaves another text there (Ruling 67)', () => {
    const { status, next } = announcer();
    announce('Lintel 0.3.0 is ready to install.');
    next();

    withdraw('a.md reloaded from disk');
    flushSync();
    expect(status()?.textContent).toBe('Lintel 0.3.0 is ready to install.');
    withdraw('Lintel 0.3.0 is ready to install.');
    flushSync();
    expect(status()?.textContent).toBe('');
  });

  // Two panes on one doc: one going away must not take back the other's text.
  it('keeps a text two callers sent until both withdraw it', () => {
    const { status, next } = announcer();
    announce('a.md changed on disk while you have unsaved edits.');
    announce('a.md changed on disk while you have unsaved edits.');
    withdraw('a.md changed on disk while you have unsaved edits.');
    next();
    expect(status()?.textContent).toBe('a.md changed on disk while you have unsaved edits.');

    withdraw('a.md changed on disk while you have unsaved edits.');
    flushSync();
    expect(status()?.textContent).toBe('');
  });

  it('withdraws waiting text and empties the region for empty text', () => {
    const { status, next } = announcer();
    announce('First.');
    next();

    announce('Second.');
    announce('');
    next();
    expect(status()?.textContent).toBe('');
    expect(get(announced).polite).toBe('');
  });
});
