import { StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { untrack } from 'svelte';
import { docs } from '../docs/store.svelte';
import {
  onSpellingWordsChanged,
  spellAddWord,
  spellCheck,
  spellSuggest,
  type SpellLang,
  type SpellingWordsChange,
} from '../ipc';
import { settings } from '../settings/settings.svelte';
import { NO_WORDS, refreshSpelling, spellExtension, type SpellLookup } from './spellExtension';

/** Answers kept per language; the oldest go first. About 2 MB at the limit. */
export const SPELL_CACHE_LIMIT = 50_000;

/**
 * Checks the spelling in `view`, the editor of `docId`, and follows the spelling setting and
 * the personal word list. Returns the undo. Same trap as attachLint: replacing the editor's
 * state drops the appended extension.
 */
export function attachSpelling(docId: string, view: EditorView): () => void {
  listenForWordList();
  if (attached.size === 0) stopFollowing = followSetting();
  let views = attached.get(docId);
  if (!views) attached.set(docId, (views = new Set()));
  views.add(view);
  const extension = spellExtension({
    enabled: () => settings.spelling.enabled,
    language: () => settings.spelling.language,
    lookup: cachedLookup,
    ignored: () => ignoredByDoc.get(docId) ?? NO_WORDS,
    onError: warnOnce,
    // Looked up at call time: many tests mock ipc without these, yet mount an editor.
    suggest: (lang, word) => spellSuggest(lang, word),
    addWord: (word) => spellAddWord(word),
    ignore: (word) => ignoreWordInDoc(docId, word),
  });
  view.dispatch({ effects: StateEffect.appendConfig.of(extension) });
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    views.delete(view);
    if (views.size === 0 && attached.get(docId) === views) {
      attached.delete(docId);
      // A pane move takes the last view away while the document stays open.
      if (!docs.has(docId)) ignoredByDoc.delete(docId);
    }
    if (attached.size === 0) {
      stopFollowing?.();
      stopFollowing = null;
    }
  };
}

/** Stops marking `word` in every view of the document, until it closes (spec item 10). */
export function ignoreWordInDoc(docId: string, word: string): void {
  let words = ignoredByDoc.get(docId);
  if (!words) ignoredByDoc.set(docId, (words = new Set()));
  words.add(word);
  for (const view of attached.get(docId) ?? []) refresh(view);
}

/** The words ignored in the document, for a move to another window. */
export function ignoredWordsOf(docId: string): string[] {
  return [...(ignoredByDoc.get(docId) ?? [])];
}

/** Asks the engine in one call for only the words with no answer yet. */
export function cachedLookup(lang: SpellLang): SpellLookup {
  return async (words) => {
    let known = answers.get(lang);
    if (!known) answers.set(lang, (known = new Map()));
    const result = words.map((word) => known.get(word));
    const missing = [...new Set(words.filter((_, i) => result[i] === undefined))];
    if (missing.length === 0) return result as boolean[];
    const version = listVersion;
    const fresh = await spellCheck(lang, missing);
    if (!Array.isArray(fresh) || fresh.length !== missing.length) {
      throw new Error(`spell_check answered for ${fresh?.length} of ${missing.length} words`);
    }
    const asked = new Map(missing.map((word, i) => [word, fresh[i] === true]));
    if (version === listVersion) remember(known, asked);
    return words.map((word, i) => result[i] ?? asked.get(word)!);
  };
}

const attached = new Map<string, Set<EditorView>>();
const ignoredByDoc = new Map<string, Set<string>>();
// The engine's answers by language, for every view in this window.
const answers = new Map<SpellLang, Map<string, boolean>>();
// Bumped when the word list changes, so an answer asked for before then is not kept.
let listVersion = 0;
let listening: Promise<unknown> | null = null;
let stopFollowing: (() => void) | null = null;
let warned = false;

// A Map keeps insertion order, so its first keys are the oldest.
function remember(known: Map<string, boolean>, asked: Map<string, boolean>): void {
  for (const [word, right] of asked) known.set(word, right);
  for (const word of known.keys()) {
    if (known.size <= SPELL_CACHE_LIMIT) break;
    known.delete(word);
  }
}

// Heard for the window's life, so the cache follows word list changes (Ruling 53).
// After a failed listen, cached answers can miss them until the next editor tries again.
function listenForWordList(): void {
  listening ??= new Promise((resolve) => resolve(onSpellingWordsChanged(wordsChanged))).catch((err) => {
    listening = null;
    warnOnce(err);
  });
}

function followSetting(): () => void {
  let last = settingKey();
  return $effect.root(() => {
    $effect(() => {
      const key = settingKey();
      if (key === last) return;
      last = key;
      untrack(refreshAll);
    });
  });
}

function settingKey(): string {
  return `${settings.spelling.enabled} ${settings.spelling.language}`;
}

// Saved words also match their Title and ALL-CAPS forms, so every case is asked again.
function wordsChanged({ added, removed }: SpellingWordsChange): void {
  listVersion++;
  const changed = new Set([...added, ...removed].map((word) => word.toLowerCase()));
  for (const known of answers.values()) {
    for (const word of known.keys()) if (changed.has(word.toLowerCase())) known.delete(word);
  }
  refreshAll();
}

function refreshAll(): void {
  for (const views of attached.values()) for (const view of views) refresh(view);
}

function refresh(view: EditorView): void {
  view.dispatch({ effects: refreshSpelling.of(null) });
}

// Ruling 40: no marks and nothing thrown when the engine fails; one warning per window.
function warnOnce(err: unknown): void {
  if (warned) return;
  warned = true;
  console.warn('Spelling is not checked: the spell checker did not answer.', err);
}
