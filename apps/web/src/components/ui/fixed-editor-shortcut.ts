import { isProtectedEditorKey } from './editor-composition';

const confirmationKey = 'Enter';
const commandModifiers = [['Control', 'ctrlKey'], ['Meta', 'metaKey']] as const;

type EditorKey = Pick<KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing' | 'keyCode' | 'getModifierState'>;

/** A local editor gesture only; never resolves through or alters the workbench keymap. */
export interface FixedEditorShortcut {
  readonly combo: string;
  readonly ariaKeyshortcuts?: string;
}

/**
 * The same exact Ctrl+Enter or Meta+Enter that we advertise. Continued physical
 * repeats belong to the shortcut, but must not run (or inject a native newline).
 */
export function fixedEditorConfirmationDecision(event: EditorKey): 'pass' | 'repeat' | 'activate' {
  if (isProtectedEditorKey(event) || event.key !== confirmationKey || event.altKey || event.shiftKey ||
      event.ctrlKey === event.metaKey) return 'pass';
  return event.repeat ? 'repeat' : 'activate';
}

export function matchesFixedEditorConfirmation(event: EditorKey): boolean {
  return fixedEditorConfirmationDecision(event) === 'activate';
}

export const fixedEditorConfirmation = {
  combo: 'Mod+' + confirmationKey,
  ariaKeyshortcuts: commandModifiers.map(([key]) => key + '+' + confirmationKey).join(' '),
  matches: matchesFixedEditorConfirmation,
} as const satisfies FixedEditorShortcut & { matches: typeof matchesFixedEditorConfirmation };

/** The recorder's state controls when bare Enter accepts; don't advertise a global ARIA shortcut. */
export const fixedBindingEditorConfirmation = {
  combo: confirmationKey,
} as const satisfies FixedEditorShortcut;
