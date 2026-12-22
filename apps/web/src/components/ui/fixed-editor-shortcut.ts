import { useI18n } from '../../subsystems/i18n';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { describeShortcutTrigger } from './shortcut-trigger-props';

const confirmationKey = 'Enter';
const commandModifiers = [['Control', 'ctrlKey'], ['Meta', 'metaKey']] as const;

type EditorKey = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode' | 'getModifierState'>;

/** These two editor actions accept the same fixed Ctrl/Command confirmation; not a keymap binding. */
export function matchesFixedEditorConfirmation(event: EditorKey): boolean {
  return !event.isComposing && event.keyCode !== 229 && !event.getModifierState('AltGraph') &&
    event.key === confirmationKey && commandModifiers.some(([, flag]) => event[flag]);
}

export function useFixedEditorConfirmation(label: string) {
  const { t } = useI18n();
  const title = formatComboLabel('Mod+' + confirmationKey, t);
  const aria = commandModifiers.map(([key]) => key + '+' + confirmationKey).join(' ');
  return { triggerProps: describeShortcutTrigger(label, title, aria), matches: matchesFixedEditorConfirmation };
}
