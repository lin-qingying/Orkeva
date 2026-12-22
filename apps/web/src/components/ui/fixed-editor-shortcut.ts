const confirmationKey = 'Enter';
const commandModifiers = [['Control', 'ctrlKey'], ['Meta', 'metaKey']] as const;

type EditorKey = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode' | 'getModifierState'>;

/** A local editor gesture only; never resolves through or alters the workbench keymap. */
export interface FixedEditorShortcut {
  readonly combo: string;
  readonly ariaKeyshortcuts?: string;
}

/** These two editor actions accept the same fixed Ctrl/Command confirmation; not a keymap binding. */
export function matchesFixedEditorConfirmation(event: EditorKey): boolean {
  return !event.isComposing && event.keyCode !== 229 && !event.getModifierState('AltGraph') &&
    event.key === confirmationKey && commandModifiers.some(([, flag]) => event[flag]);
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
