import {
  Annotation,
  EditorState,
  Transaction,
  type AnnotationType,
  type ChangeSet,
  type Extension,
  type StateCommand,
  type Text,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, isolateHistory } from '@codemirror/commands';
import { docs, setEditorText, textSource, type DocState } from '../docs/store.svelte';
import { editorsLocked, historyRoute, lockExempt } from './setup';

/**
 * A document's main editor state, which holds its text and its one undo history, and the
 * views that follow it. No view owns it, so closing any view loses nothing (spec: Two views,
 * one buffer). Views send their edits here and take each other's.
 */
interface Shared {
  doc: DocState | undefined;
  main: EditorState;
  views: Set<EditorView>;
}

// By doc id.
const shared = new Map<string, Shared>();
const docIdOfView = new WeakMap<EditorView, string>();

// Marks a change the document sends into a view, so the view does not send it back.
const fromDoc = Annotation.define<boolean>();

// Carried from a view's change to the main state, so history groups it as one view would.
const CARRIED: AnnotationType<unknown>[] = [
  Transaction.userEvent,
  Transaction.addToHistory,
  isolateHistory,
  lockExempt,
] as AnnotationType<unknown>[];

/** The document's main state, made from `doc.text` if it has none yet. Throws for a doc not open here. */
export function mainStateFor(docId: string): EditorState {
  return entry(docId).main;
}

/**
 * A new editor in `parent` for `doc`, following the document's main state. Close it with
 * closeFollower. Never replace its state: that drops what DocPane appends (Ruling 31 f).
 */
export function followDoc(doc: DocState, parent: HTMLElement, extensions: Extension): EditorView {
  const found = entry(doc.id, doc);
  found.doc = doc;
  // Text set while no view was open, which no path does today.
  if (found.views.size === 0 && !sameText(found.main.doc, textSource(doc))) found.main = mainState(doc.text);
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc: found.main.doc, extensions: [extensions, historyRoute.of(runOnDoc)] }),
    dispatchTransactions: (trs, target) => receive(found, trs, target),
  });
  found.views.add(view);
  docIdOfView.set(view, doc.id);
  return view;
}

/** Destroys a view made by followDoc. The document keeps its state while it stays open. */
export function closeFollower(view: EditorView): void {
  view.destroy();
  const docId = docIdOfView.get(view);
  const found = docId === undefined ? undefined : shared.get(docId);
  if (docId === undefined || !found) return;
  docIdOfView.delete(view);
  found.views.delete(view);
  if (found.views.size === 0 && docs.get(docId) !== found.doc) shared.delete(docId);
}

/**
 * Applies `spec` to the document once and shows the change in every view. Only `from`, the
 * view acting, takes the spec's selection and scroll. Refused while editors are locked
 * unless marked lockExempt, as the file's own text is.
 */
export function dispatchToDoc(docId: string, spec: TransactionSpec, from?: EditorView): void {
  let found: Shared;
  try {
    found = entry(docId);
  } catch (err) {
    console.error(err);
    return;
  }
  if (from && found.views.has(from)) syncSelection(found, from.state);
  const tr = found.main.update(spec);
  if (tr.docChanged) apply(found, tr, from);
}

function entry(docId: string, doc = docs.get(docId)): Shared {
  let found = shared.get(docId);
  if (found) return found;
  // An empty document here would take edits meant for one that has gone.
  if (!doc) throw new Error(`Document ${docId} is not open in this window`);
  found = { doc, main: mainState(doc.text), views: new Set() };
  shared.set(docId, found);
  return found;
}

// Length first, so a large text is seldom copied to compare it.
function sameText(main: Text, other: string | Text): boolean {
  if (main.length !== other.length) return false;
  return typeof other === 'string' ? main.toString() === other : main.eq(other);
}

function mainState(text: string): EditorState {
  return EditorState.create({ doc: text, extensions: [history(), lockFilter] });
}

// The update lock covers the document as well as its views (Ruling 31 d).
const lockFilter = EditorState.transactionFilter.of((tr) =>
  tr.docChanged && editorsLocked() && !tr.annotation(lockExempt) ? [] : tr,
);

function receive(found: Shared, trs: readonly Transaction[], view: EditorView): void {
  view.update(trs);
  let changed = false;
  for (const tr of trs) {
    if (tr.annotation(fromDoc) || (!tr.docChanged && !tr.selection)) continue;
    if (tr.docChanged) syncSelection(found, tr.startState);
    const next = found.main.update({
      changes: tr.changes,
      // The view's own selection, so Undo puts back this view's cursor (Ruling 31 a).
      selection: tr.newSelection,
      annotations: CARRIED.flatMap((type) => {
        const value = tr.annotation(type);
        return value === undefined ? [] : [type.of(value)];
      }),
    });
    if (tr.docChanged && !next.docChanged) {
      // Past the view's filter with filter: false while locked: the view gives it back.
      view.dispatch({ changes: tr.changes.invert(tr.startState.doc), annotations: fromDoc.of(true), filter: false });
      continue;
    }
    found.main = next.state;
    if (!tr.docChanged) continue;
    changed = true;
    sendChanges(found, tr.changes, view);
  }
  if (changed) writeText(found);
}

// History records the main state's selection before each change, and Undo restores it.
function syncSelection(found: Shared, state: EditorState): void {
  if (!found.main.selection.eq(state.selection)) {
    found.main = found.main.update({ selection: state.selection }).state;
  }
}

function sendChanges(found: Shared, changes: ChangeSet, except: EditorView): void {
  for (const view of found.views) {
    // filter: false, so a locked view keeps in step with the file's own text (Ruling 31 c).
    if (view !== except) view.dispatch({ changes, annotations: fromDoc.of(true), filter: false });
  }
}

function apply(found: Shared, tr: Transaction, from: EditorView | undefined): void {
  found.main = tr.state;
  for (const view of found.views) {
    const acting = view === from;
    view.dispatch({
      changes: tr.changes,
      selection: acting ? tr.selection : undefined,
      scrollIntoView: acting && tr.scrollIntoView,
      annotations: fromDoc.of(true),
      filter: false,
    });
  }
  if (tr.docChanged) writeText(found);
}

function writeText(found: Shared): void {
  if (found.doc) setEditorText(found.doc, found.main.doc);
}

// History changes skip change filters, so the lock is checked here (Ruling 31 d).
function runOnDoc(command: StateCommand, view: EditorView): boolean {
  const docId = docIdOfView.get(view);
  const found = docId === undefined ? undefined : shared.get(docId);
  if (!found || view.state.readOnly || editorsLocked()) return false;
  return command({ state: found.main, dispatch: (tr) => apply(found, tr, view) });
}
