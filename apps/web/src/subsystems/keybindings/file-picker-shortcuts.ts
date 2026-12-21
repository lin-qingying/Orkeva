import { useI18n } from '../i18n';
import { FILE_PICKER_SCOPE, type FilePickerShortcut } from './file-picker-shortcut-definitions';
import { formatComboLabel } from './label';
import { useEffectiveShortcutCombos } from './runtime';

export type { FilePickerShortcut } from './file-picker-shortcut-definitions';

type Session = {
  id: number;
  root: HTMLElement;
  isEnabled(action: FilePickerShortcut): boolean;
  execute(action: FilePickerShortcut): void;
  ownsKeyboard(): boolean;
};

const sessions: Session[] = [];
const listeners = new Set<() => void>();
let serial = 0;
const changed = () => { for (const notify of listeners) notify(); };

export function subscribeFilePickerShortcutSessions(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/** The mounted picker owns its local command handlers, not its keymap. */
export function installFilePickerShortcutSession(
  root: HTMLElement,
  isEnabled: Session['isEnabled'],
  execute: Session['execute'],
  ownsKeyboard: Session['ownsKeyboard'],
): () => void {
  const session = { id: ++serial, root, isEnabled, execute, ownsKeyboard };
  sessions.push(session);
  changed();
  return () => {
    const index = sessions.indexOf(session);
    if (index === -1) return;
    sessions.splice(index, 1);
    changed();
  };
}

/** While a picker lives, even temporarily escaped focus must not trigger ambient shortcuts. */
export function filePickerShortcutFrame(element: Element | null): { active: boolean; focusedSession?: number } {
  const latest = sessions.at(-1);
  if (!latest) return { active: false };
  const ownsFocus = Boolean(element && latest.root.contains(element) && latest.ownsKeyboard());
  return { active: true, ...(ownsFocus ? { focusedSession: latest.id } : {}) };
}

function enabledFilePickerSession(id: number | undefined, action: FilePickerShortcut): Session | undefined {
  const latest = sessions.at(-1);
  return latest && latest.id === id && latest.ownsKeyboard() && latest.isEnabled(action) ? latest : undefined;
}

export function canRunFilePickerShortcut(id: number | undefined, action: FilePickerShortcut): boolean {
  return Boolean(enabledFilePickerSession(id, action));
}

export function runFilePickerShortcut(id: number | undefined, action: FilePickerShortcut): void {
  enabledFilePickerSession(id, action)?.execute(action);
}

/** Hints reflect the current scope/layer, and disappear rather than showing the old default. */
export function useFilePickerShortcutLabels(): (action: FilePickerShortcut) => string | undefined {
  const { t } = useI18n();
  const combos = useEffectiveShortcutCombos(FILE_PICKER_SCOPE);
  return id => {
    const combo = combos.get(id);
    return combo ? formatComboLabel(combo, t) : undefined;
  };
}
