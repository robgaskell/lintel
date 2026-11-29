import { isolateHistory } from '@codemirror/commands';
import { Prec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { Platform } from '../os/platform';

export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(path);
}

/**
 * `![name](path)` for an image dropped on a document: the path is relative to the
 * document's folder, or absolute for an untitled document or an image on another drive.
 * Both paths should be normalised first, so /tmp and /private/tmp meet (Ruling 44).
 */
export function imageReference(docPath: string | null, imagePath: string, platform: Platform): string {
  const image = splitPath(imagePath, platform);
  const alt = image.parts.at(-1)!.replace(/\.[^.]*$/, '').replace(/[[\]\\]/g, '\\$&');
  return `![${alt}](${encodeDestination(linkPath(docPath, image, platform))})`;
}

/**
 * One reference per line, as one edit. Sent through the view's own dispatch, so every view
 * of the document shows it and one Undo removes it.
 */
export function insertImageReferences(view: EditorView, refs: string[], at: number): void {
  if (refs.length === 0) return;
  const line = view.state.doc.lineAt(at);
  const before = at > line.from ? '\n' : '';
  const after = at < line.to ? '\n' : '';
  const body = refs.join('\n');
  view.dispatch({
    changes: { from: at, insert: before + body + after },
    selection: { anchor: at + before.length + body.length },
    userEvent: 'input.drop',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
}

/**
 * Stops CodeMirror inserting a dropped file's text or its file:// URL. Only Windows and
 * Linux let such a drop reach the page; on macOS Tauri takes every drag (Ruling 44 f).
 */
export const blockFileDrops = Prec.highest(
  EditorView.domEventHandlers({
    drop: (event) => {
      if (!carriesFiles(event.dataTransfer)) return false;
      event.preventDefault();
      return true;
    },
  }),
);

function carriesFiles(data: DataTransfer | null): boolean {
  if (!data) return false;
  if (Array.from(data.types).includes('Files')) return true;
  // 'Text' is what CodeMirror's own drop handler reads.
  return ['text/uri-list', 'Text'].some((type) => /^\s*file:/im.test(data.getData(type)));
}

interface SplitPath {
  // "/", "C:/" or "//server/share/", always with forward slashes.
  root: string;
  parts: string[];
}

// Only Windows treats `\` as a separator; elsewhere it can be part of a name.
function splitPath(path: string, platform: Platform): SplitPath {
  const windows = platform === 'windows';
  const rootPattern = windows ? /^([a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]|[\\/])/i : /^\//;
  const root = rootPattern.exec(path)?.[0] ?? '';
  const parts = path.slice(root.length).split(windows ? /[\\/]/ : '/').filter((part) => part !== '');
  return { root: root.replace(/\\/g, '/'), parts };
}

function linkPath(docPath: string | null, image: SplitPath, platform: Platform): string {
  const absolute = image.root + image.parts.join('/');
  if (docPath === null) return absolute;
  const doc = splitPath(docPath, platform);
  // Windows names ignore letter case, so C: and c: are one drive.
  const same = (a: string, b: string) => (platform === 'windows' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!same(doc.root, image.root)) return absolute;
  const folder = doc.parts.slice(0, -1);
  let shared = 0;
  while (shared < folder.length && shared < image.parts.length - 1 && same(folder[shared], image.parts[shared])) {
    shared++;
  }
  return [...folder.slice(shared).map(() => '..'), ...image.parts.slice(shared)].join('/');
}

// Angle brackets would not fix # ? % < >, so these are percent-encoded (Ruling 44 d).
function encodeDestination(path: string): string {
  return path.replace(/[ ()<>#?%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
