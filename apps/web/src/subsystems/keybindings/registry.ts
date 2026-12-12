import type { TranslationKey } from '../i18n';

export type CommandId =
  | 'commandPalette'
  | 'toggleSidebar'
  | 'toggleAssistant'
  | 'newTask'
  | 'openSettings'
  | 'autoLayout'
  | 'deleteEdge'
  | 'closeOverlay';

export interface KeybindingDefinition {
  id: CommandId;
  labelKey: TranslationKey;
  defaultCombo: string;
  allowWhileTyping?: boolean;
  customizable?: boolean;
}

export const KEYBINDING_DEFINITIONS: KeybindingDefinition[] = [
  { id: 'commandPalette', labelKey: 'keybinding.commandPalette', defaultCombo: 'Mod+K', allowWhileTyping: true, customizable: true },
  { id: 'toggleSidebar', labelKey: 'keybinding.toggleSidebar', defaultCombo: 'Mod+B', allowWhileTyping: true, customizable: true },
  { id: 'toggleAssistant', labelKey: 'keybinding.toggleAssistant', defaultCombo: 'Mod+/', allowWhileTyping: true, customizable: true },
  { id: 'newTask', labelKey: 'keybinding.newTask', defaultCombo: 'Mod+N', allowWhileTyping: true, customizable: true },
  { id: 'openSettings', labelKey: 'keybinding.openSettings', defaultCombo: 'Mod+,', allowWhileTyping: true, customizable: true },
  { id: 'autoLayout', labelKey: 'keybinding.autoLayout', defaultCombo: 'Mod+L', allowWhileTyping: false, customizable: true },
  { id: 'deleteEdge', labelKey: 'keybinding.deleteEdge', defaultCombo: 'Delete', allowWhileTyping: false, customizable: false },
  { id: 'closeOverlay', labelKey: 'keybinding.closeOverlay', defaultCombo: 'Escape', allowWhileTyping: true, customizable: false },
];

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

export function getEffectiveCombo(
  id: CommandId,
  overrides?: Record<string, string>,
): string {
  const override = overrides?.[id];
  if (override) return override;
  return KEYBINDING_DEFINITIONS.find((d) => d.id === id)?.defaultCombo ?? '';
}

/**
 * Formats a normalized combo string ("Mod+Shift+K") for the user's current OS.
 */
export function formatCombo(combo: string): string {
  if (!combo) return '';
  const mac = isMacPlatform();
  const parts = combo.split('+');
  const formatted = parts.map((p) => {
    switch (p) {
      case 'Mod':
        return mac ? '⌘' : 'Ctrl';
      case 'Shift':
        return mac ? '⇧' : 'Shift';
      case 'Alt':
        return mac ? '⌥' : 'Alt';
      case 'Escape':
        return 'Esc';
      case 'Delete':
        return mac ? '⌫' : 'Del';
      default:
        return p.length === 1 ? p.toUpperCase() : p;
    }
  });
  return mac ? formatted.join('') : formatted.join('+');
}

export function matchesKeyEvent(e: KeyboardEvent, combo: string): boolean {
  if (!combo) return false;
  const parts = combo.split('+');
  const keyPart = parts[parts.length - 1]!.toLowerCase();
  const wantMod = parts.includes('Mod');
  const wantShift = parts.includes('Shift');
  const wantAlt = parts.includes('Alt');

  const hasMod = isMacPlatform() ? e.metaKey : e.ctrlKey;
  if (hasMod !== wantMod) return false;
  if (e.shiftKey !== wantShift) return false;
  if (e.altKey !== wantAlt) return false;

  const actualKey = e.key.toLowerCase();
  if (keyPart === 'delete') return actualKey === 'delete' || actualKey === 'backspace';
  return actualKey === keyPart;
}

export function keyEventToCombo(e: KeyboardEvent): string | null {
  const ignored = new Set(['Control', 'Meta', 'Shift', 'Alt']);
  if (ignored.has(e.key)) return null;

  const parts: string[] = [];
  if (isMacPlatform() ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');

  const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  parts.push(key);
  return parts.join('+');
}
