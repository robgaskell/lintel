import { StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { SvelteMap } from 'svelte/reactivity';
import { allViews } from '../editor/views';
import { docs } from '../docs/store.svelte';
import { onSettingsChanged, settings, type Settings } from '../settings/settings.svelte';
import { configSource, currentConfig } from './config';
import type { LintIssue } from './lint';
import { lintExtension, relint, type SharedLint } from './lintExtension';

export { settingsLintConfig } from './config';

/** Each open doc's latest lint issues, by doc id, for the status bar; null when not linted. */
export const lintIssues: ReadonlyMap<string, LintIssue[] | null> = new SvelteMap<string, LintIssue[] | null>();

/**
 * Lints `view`, the editor of `docId`, and keeps `lintIssues` up to date. Returns the undo.
 * The doc's views share one result, and its issues stay until its last view goes (Ruling 31 e).
 * Same trap as trackCursor: replacing the editor's state drops the appended extension.
 */
export function attachLint(docId: string, view: EditorView): () => void {
  const map = lintIssues as SvelteMap<string, LintIssue[] | null>;
  let doc = linted.get(docId);
  if (!doc) linted.set(docId, (doc = { views: 0, shared: { last: null } }));
  doc.views++;
  let stopped = false;
  const report = (issues: LintIssue[] | null) => {
    if (!stopped) map.set(docId, issues);
  };
  const extension = lintExtension(
    () => currentConfig(docs.get(docId)),
    report,
    () => configSource(docs.get(docId)),
    doc.shared,
  );
  view.dispatch({ effects: StateEffect.appendConfig.of(extension) });
  return () => {
    if (stopped) return;
    stopped = true;
    if (--doc.views > 0) return;
    linted.delete(docId);
    map.delete(docId);
  };
}

// The views linting each doc, and the result they share.
const linted = new Map<string, { views: number; shared: SharedLint }>();

/**
 * Lints every editor again now, then after each change to the lint settings in any
 * window, as the linter itself only reacts to edits (Ruling 268). Returns a stop function.
 * A Language change counts too: CodeMirror keeps each problem's text from the last lint.
 */
export function followLintSettings(): () => void {
  let last = lintKey(settings);
  for (const view of allViews()) relint(view);
  return onSettingsChanged((next) => {
    const key = lintKey(next);
    if (key === last) return;
    last = key;
    for (const view of allViews()) relint(view);
  });
}

function lintKey(s: Settings): string {
  return JSON.stringify([s.lint, s.ui.language]);
}
