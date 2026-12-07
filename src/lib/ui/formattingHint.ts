import type { EditorView } from '@codemirror/view';
import { formattingKeymap } from '../editor/commands';
import { shortcut } from './shortcut';
import { tip } from './tip';

// From the editor's own binding, in WindowToolbar's form. The formatting keys use only Mod and Shift.
export function hint(name: string, command: (view: EditorView) => boolean, mac: boolean): string {
  const key = formattingKeymap.find((binding) => binding.run === command)?.key;
  if (!key) return name;
  const parts = key.split('-');
  const letter = parts.pop()!.toUpperCase();
  return tip(name, shortcut(letter, { shift: parts.includes('Shift'), mac }));
}
