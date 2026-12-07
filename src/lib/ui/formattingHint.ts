import type { EditorView } from '@codemirror/view';
import { formattingKeymap } from '../editor/commands';
import { tip } from './tip';

// From the editor's own binding, in WindowToolbar's form. The formatting keys use only Mod and Shift.
export function hint(name: string, command: (view: EditorView) => boolean, mac: boolean): string {
  const key = formattingKeymap.find((binding) => binding.run === command)?.key;
  if (!key) return name;
  const parts = key.split('-');
  const letter = parts.pop()!.toUpperCase();
  const shift = parts.includes('Shift');
  return tip(name, mac ? `${shift ? '⇧' : ''}⌘${letter}` : `Ctrl+${shift ? 'Shift+' : ''}${letter}`);
}
