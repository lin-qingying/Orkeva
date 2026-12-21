import type { TranslationKey } from '../i18n';

export const FILE_PICKER_SCOPE = 'file-picker';
export const FILE_PICKER_SHORTCUT_DEFINITIONS = [
  { id: 'filePicker.focusLocation', labelKey: 'keybinding.filePicker.focusLocation', defaultCombo: 'F2', allowWhileTyping: true },
  { id: 'filePicker.focusFilter', labelKey: 'keybinding.filePicker.focusFilter', defaultCombo: '/' },
  { id: 'filePicker.back', labelKey: 'keybinding.filePicker.back', defaultCombo: 'Alt+Shift+ArrowLeft' },
  { id: 'filePicker.forward', labelKey: 'keybinding.filePicker.forward', defaultCombo: 'Alt+Shift+ArrowRight' },
  { id: 'filePicker.up', labelKey: 'keybinding.filePicker.up', defaultCombo: 'Alt+ArrowUp' },
  { id: 'filePicker.upFromList', labelKey: 'keybinding.filePicker.upFromList', defaultCombo: 'Backspace' },
  { id: 'filePicker.moveUp', labelKey: 'keybinding.filePicker.moveUp', defaultCombo: 'ArrowUp' },
  { id: 'filePicker.moveDown', labelKey: 'keybinding.filePicker.moveDown', defaultCombo: 'ArrowDown' },
  { id: 'filePicker.moveFirst', labelKey: 'keybinding.filePicker.moveFirst', defaultCombo: 'Home' },
  { id: 'filePicker.moveLast', labelKey: 'keybinding.filePicker.moveLast', defaultCombo: 'End' },
  { id: 'filePicker.extendUp', labelKey: 'keybinding.filePicker.extendUp', defaultCombo: 'Shift+ArrowUp' },
  { id: 'filePicker.extendDown', labelKey: 'keybinding.filePicker.extendDown', defaultCombo: 'Shift+ArrowDown' },
  { id: 'filePicker.extendFirst', labelKey: 'keybinding.filePicker.extendFirst', defaultCombo: 'Shift+Home' },
  { id: 'filePicker.extendLast', labelKey: 'keybinding.filePicker.extendLast', defaultCombo: 'Shift+End' },
  { id: 'filePicker.activate', labelKey: 'keybinding.filePicker.activate', defaultCombo: 'Enter' },
  { id: 'filePicker.toggleSelection', labelKey: 'keybinding.filePicker.toggleSelection', defaultCombo: 'Space' },
  { id: 'filePicker.extendSelection', labelKey: 'keybinding.filePicker.extendSelection', defaultCombo: 'Shift+Space' },
  { id: 'filePicker.confirm', labelKey: 'keybinding.filePicker.confirm', defaultCombo: 'Mod+Enter', allowWhileTyping: true },
  { id: 'filePicker.cancel', labelKey: 'keybinding.filePicker.cancel', defaultCombo: 'Escape', allowWhileTyping: true },
  { id: 'filePicker.refresh', labelKey: 'keybinding.filePicker.refresh', defaultCombo: 'F8', allowWhileTyping: true },
] as const satisfies readonly {
  id: `filePicker.${string}`; labelKey: TranslationKey; defaultCombo: string; allowWhileTyping?: boolean;
}[];

export type FilePickerShortcut = (typeof FILE_PICKER_SHORTCUT_DEFINITIONS)[number]['id'];

const commands = new Set<string>(FILE_PICKER_SHORTCUT_DEFINITIONS.map(def => def.id));
export function isFilePickerShortcut(id: string): id is FilePickerShortcut {
  return commands.has(id);
}
