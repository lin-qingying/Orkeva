import type { TranslationKey } from '../i18n';
import { FILE_PICKER_SCOPE, FILE_PICKER_SHORTCUT_DEFINITIONS, type FilePickerShortcut } from './file-picker-shortcut-definitions';

export type CommandId =
  | 'searchEverywhere'
  | 'toggleSidebar'
  | 'toggleAssistant'
  | 'newTask'
  | 'openSettings'
  | 'autoLayout'
  | 'undoCanvas'
  | 'redoCanvas'
  | 'deleteEdge'
  | 'closeOverlay'
  | FilePickerShortcut;

/** Context in which a shortcut is active. Same combo may be bound once per scope. */
export type KeybindingScope = 'global' | 'canvas' | 'settings' | typeof FILE_PICKER_SCOPE;

/**
 * Multi-tap gestures are encoded as combo tokens "Tap:<Count>:<Key>" — e.g.
 * "Tap:2:Shift", "Tap:3:F", "Tap:4:Space" — so ANY command can default to, be
 * rebound to, or move away from a 2/3/4/...-tap gesture on ANY key like an
 * ordinary shortcut.
 */
export const TAP_PREFIX = 'Tap:';

export function tapComboForCount(count: number, key: string): string {
  return `${TAP_PREFIX}${count}:${key}`;
}

export const DOUBLE_SHIFT_COMBO = tapComboForCount(2, 'Shift');

const TAP_COMBO_PATTERN = /^Tap:(\d+):(.+)$/i;

const NAMED_KEYS: Record<string, string> = {
  space: 'Space',
  shift: 'Shift',
  control: 'Control',
  meta: 'Meta',
  alt: 'Alt',
  escape: 'Escape',
  esc: 'Escape',
  enter: 'Enter',
  tab: 'Tab',
  delete: 'Delete',
  backspace: 'Backspace',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  capslock: 'CapsLock',
  numlock: 'NumLock',
  scrolllock: 'ScrollLock',
  printscreen: 'PrintScreen',
  pause: 'Pause',
  contextmenu: 'ContextMenu',
};

const NON_TAPPABLE_KEYS = new Set([
  'Control',
  'Meta',
  'Alt',
  'AltGraph',
  'OS',
  'Dead',
  'Process',
  'Unidentified',
]);

/** Canonical key token used inside a "Tap:<Count>:<Key>" gesture. */
export function canonicalTapKey(raw: string): string {
  if (raw === ' ') return 'Space';
  const key = raw.trim();
  if (!key) return '';
  if (key === '+') return 'Plus';
  if (key.length === 1) return key.toUpperCase();
  const named = NAMED_KEYS[key.toLowerCase()];
  if (named) return named;
  if (/^f([1-9]|1\d|2[0-4])$/i.test(key)) return key.toUpperCase();
  return key;
}

/** Canonical bare-key token for a tap gesture, or null when the key cannot start one. */
export function tapKeyToken(key: string): string | null {
  if (!key || NON_TAPPABLE_KEYS.has(key)) return null;
  const canonical = canonicalTapKey(key);
  return canonical || null;
}

/** True when the keydown is a bare, unmodified tap (Shift alone counts as bare). */
export function isBareTapKeyEvent(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
}): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.shiftKey && e.key !== 'Shift') return false;
  return tapKeyToken(e.key) !== null;
}

export interface TapComboParts {
  count: number;
  key: string;
}

export function parseTapCombo(combo: string): TapComboParts | null {
  const match = TAP_COMBO_PATTERN.exec(combo);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isInteger(count) || count < 1) return null;
  return { count, key: match[2]! };
}

export function isTapCombo(combo: string): boolean {
  return TAP_COMBO_PATTERN.test(combo);
}

/** Display parts of a tap gesture combo, or null for ordinary combos. */
export function tapComboParts(combo: string): TapComboParts | null {
  return parseTapCombo(combo);
}

/** Mouse buttons that can be bound, encoded as "Mouse:<Button>" combos. */
export type MouseButtonName = 'Middle' | 'Right' | 'Back' | 'Forward';

const MOUSE_BUTTONS_BY_INDEX: Record<number, MouseButtonName> = {
  1: 'Middle',
  2: 'Right',
  3: 'Back',
  4: 'Forward',
};

export function mouseComboForButton(button: number): string | null {
  const name = MOUSE_BUTTONS_BY_INDEX[button];
  return name ? `Mouse:${name}` : null;
}

export function parseMouseCombo(combo: string): MouseButtonName | null {
  const match = /^Mouse:(Middle|Right|Back|Forward)$/i.exec(combo);
  if (!match) return null;
  const raw = match[1]!.toLowerCase();
  const name = (Object.values(MOUSE_BUTTONS_BY_INDEX) as MouseButtonName[]).find(
    (n) => n.toLowerCase() === raw,
  );
  return name ?? null;
}

export function isMouseCombo(combo: string): boolean {
  return parseMouseCombo(combo) !== null;
}

export const UNBOUND_COMBO = '';
export const SEQUENCE_PREFIX = 'Seq:';
export const SEQUENCE_STEP_SEPARATOR = '>>';

/** Builds a multi-step key sequence combo: "Seq:<step1>><step2>...". */
export function sequenceCombo(steps: readonly string[]): string {
  return `${SEQUENCE_PREFIX}${steps.map((s) => canonicalCombo(s)).join(SEQUENCE_STEP_SEPARATOR)}`;
}

/** Parses a sequence combo into its canonical steps, or null for non-sequences. */
export function parseSequenceCombo(combo: string): string[] | null {
  if (!/^seq:/i.test(combo)) return null;
  const steps = combo
    .slice(SEQUENCE_PREFIX.length)
    .split(SEQUENCE_STEP_SEPARATOR)
    .map((s) => canonicalCombo(s.trim()))
    .filter(Boolean);
  return steps.length > 0 ? steps : null;
}

export function isSequenceCombo(combo: string): boolean {
  return parseSequenceCombo(combo) !== null;
}

/**
 * Keys that make two bindings conflict: the combo itself, or every cumulative
 * prefix of a key sequence (so a sequence and a competing combo/sequence clash).
 */
export function bindingConflictKeys(combo: string): string[] {
  const steps = parseSequenceCombo(combo);
  if (steps) {
    return steps.map((_, i) => steps.slice(0, i + 1).join(SEQUENCE_STEP_SEPARATOR));
  }
  const canonical = canonicalCombo(combo);
  return canonical ? [canonical] : [];
}

/**
 * Finds a same-scope command whose binding conflicts with `targetCombo` for
 * `targetId`, treating sequence prefixes as reserved.
 */
export function findBindingConflict(
  targetId: CommandId,
  targetCombo: string,
  overrides?: Record<string, string>,
  definitions: readonly KeybindingDefinition[] = KEYBINDING_DEFINITIONS,
): KeybindingDefinition | null {
  const keys = new Set(bindingConflictKeys(targetCombo));
  if (keys.size === 0) return null;
  const scope = definitions.find((d) => d.id === targetId)?.scope ?? 'global';
  for (const definition of definitions) {
    if (definition.id === targetId || definition.scope !== scope) continue;
    const effective = canonicalCombo(getEffectiveCombo(definition.id, overrides));
    if (bindingConflictKeys(effective).some((key) => keys.has(key))) return definition;
  }
  return null;
}

/** Modifier + mouse-button tokens for a mouse event, in canonical order. */
export function mouseChordTokens(
  button: number,
  modifiers: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
): string[] | null {
  const combo = mouseComboForButton(button);
  if (!combo) return null;
  const tokens: string[] = [];
  if (isMacPlatform() ? modifiers.metaKey : modifiers.ctrlKey) tokens.push('Mod');
  if (modifiers.shiftKey) tokens.push('Shift');
  if (modifiers.altKey) tokens.push('Alt');
  tokens.push(combo);
  return tokens;
}

const COMBO_MAX_LENGTH = 64;

/** Validates and canonicalizes a user-supplied combo; "" stays unbound. */
export function normalizeBindingValue(raw: string): string | null {
  if (raw === '') return UNBOUND_COMBO;
  if (typeof raw !== 'string' || raw.length > COMBO_MAX_LENGTH) return null;
  const canonical = canonicalCombo(raw);
  if (!canonical) return null;
  if (isTapCombo(canonical) || isMouseCombo(canonical) || isSequenceCombo(canonical)) return canonical;
  // Ordinary chords: tokens split by "+", each token has no whitespace.
  const parts = canonical.split('+');
  if (parts.some((p) => p === '' || /\s/.test(p))) return null;
  return canonical;
}

export interface KeybindingDefinition {
  id: CommandId;
  scope: KeybindingScope;
  labelKey: TranslationKey;
  /** Combo string (may be a tap gesture token like "Tap:2:Shift"). */
  defaultCombo: string;
  allowWhileTyping?: boolean;
  /** Keep working while a non-settings modal/popover is open. */
  allowWithModal?: boolean;
  customizable?: boolean;
}

export const KEYBINDING_DEFINITIONS: KeybindingDefinition[] = [
  { id: 'searchEverywhere', scope: 'global', labelKey: 'keybinding.searchEverywhere', defaultCombo: DOUBLE_SHIFT_COMBO, allowWhileTyping: true, allowWithModal: true, customizable: true },
  { id: 'toggleSidebar', scope: 'global', labelKey: 'keybinding.toggleSidebar', defaultCombo: 'Mod+B', allowWhileTyping: true, customizable: true },
  { id: 'toggleAssistant', scope: 'global', labelKey: 'keybinding.toggleAssistant', defaultCombo: 'Mod+/', allowWhileTyping: true, customizable: true },
  { id: 'newTask', scope: 'global', labelKey: 'keybinding.newTask', defaultCombo: 'Mod+N', allowWhileTyping: true, customizable: true },
  { id: 'openSettings', scope: 'global', labelKey: 'keybinding.openSettings', defaultCombo: 'Mod+,', allowWhileTyping: true, customizable: true },
  { id: 'autoLayout', scope: 'canvas', labelKey: 'keybinding.autoLayout', defaultCombo: 'Mod+L', allowWhileTyping: false, customizable: true },
  { id: 'undoCanvas', scope: 'canvas', labelKey: 'canvas.undo', defaultCombo: 'Mod+Z', customizable: true },
  { id: 'redoCanvas', scope: 'canvas', labelKey: 'canvas.redo', defaultCombo: 'Mod+Shift+Z', customizable: true },
  { id: 'deleteEdge', scope: 'canvas', labelKey: 'keybinding.deleteEdge', defaultCombo: 'Delete', allowWhileTyping: false, customizable: false },
  { id: 'closeOverlay', scope: 'canvas', labelKey: 'keybinding.closeOverlay', defaultCombo: 'Escape', allowWhileTyping: true, allowWithModal: true, customizable: false },
  ...FILE_PICKER_SHORTCUT_DEFINITIONS.map<KeybindingDefinition>(def => ({ ...def, scope: FILE_PICKER_SCOPE, allowWithModal: true, customizable: true })),
];

export interface KeybindingPreset {
  id: 'default' | 'intellij' | 'vscode';
  labelKey: TranslationKey;
  /** Combos that differ from the Orkeva defaults for this preset. */
  combos: Partial<Record<CommandId, string>>;
}

export const KEYBINDING_PRESETS: KeybindingPreset[] = [
  { id: 'default', labelKey: 'settings.keybindings.preset.default', combos: {} },
  {
    id: 'intellij',
    labelKey: 'settings.keybindings.preset.intellij',
    combos: {
      searchEverywhere: 'Tap:2:Shift',
      newTask: 'Mod+Shift+N',
      openSettings: 'Mod+Alt+S',
      autoLayout: 'Mod+Shift+L',
      toggleAssistant: 'Mod+Alt+B',
    },
  },
  {
    id: 'vscode',
    labelKey: 'settings.keybindings.preset.vscode',
    combos: {
      searchEverywhere: 'Mod+Shift+P',
      toggleSidebar: 'Mod+B',
      toggleAssistant: 'Mod+Alt+B',
      newTask: 'Mod+Shift+N',
      openSettings: 'Mod+,',
      autoLayout: 'Mod+Shift+L',
    },
  },
];

/** Builds the stored overrides that make every command match the given preset. */
export function buildPresetOverrides(preset: KeybindingPreset): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const definition of KEYBINDING_DEFINITIONS) {
    const presetCombo = preset.combos[definition.id] ?? definition.defaultCombo;
    if (canonicalCombo(presetCombo) !== canonicalCombo(definition.defaultCombo)) {
      overrides[definition.id] = canonicalCombo(presetCombo);
    }
  }
  return overrides;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

export function getKeybindingDefinition(id: CommandId): KeybindingDefinition | undefined {
  return KEYBINDING_DEFINITIONS.find((d) => d.id === id);
}

export function getEffectiveCombo(
  id: CommandId,
  overrides?: Record<string, string>,
): string {
  const override = overrides?.[id];
  // An explicit empty override ("") means the command is unbound.
  if (override !== undefined) return override;
  return getKeybindingDefinition(id)?.defaultCombo ?? '';
}

/**
 * True when any command (in any scope) is bound to a higher tap count on the
 * same key — the live detector then waits instead of firing the lower gesture.
 */
export function hasHigherTapBinding(
  keyToken: string,
  count: number,
  overrides?: Record<string, string>,
  definitions: readonly KeybindingDefinition[] = KEYBINDING_DEFINITIONS,
): boolean {
  return definitions.some((definition) => {
    const tap = parseTapCombo(canonicalCombo(getEffectiveCombo(definition.id, overrides)));
    return tap !== null && tap.key === keyToken && tap.count > count;
  });
}

/**
 * Formats a single combo part ("Mod", "Shift", "K") for the user's current OS.
 */
export function formatComboPart(part: string): string {
  const mac = isMacPlatform();
  switch (part) {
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
    default: {
      const tap = parseTapCombo(part);
      if (tap) {
        const label = formatComboPart(tap.key);
        return `${label} ×${tap.count}`;
      }
      return part.length === 1 ? part.toUpperCase() : part;
    }
  }
}

export function formatComboParts(combo: string): string[] {
  if (!combo) return [];
  return combo.split('+').map(formatComboPart);
}

export function getComboSeparator(): string {
  return isMacPlatform() ? '' : '+';
}

/**
 * Formats a normalized combo string ("Mod+Shift+K") for the user's current OS.
 */
export function formatCombo(combo: string): string {
  if (!combo) return '';
  const sequence = parseSequenceCombo(combo);
  if (sequence) return sequence.map((step) => formatCombo(step)).join(' → ');
  return formatComboParts(combo).join(getComboSeparator());
}

/**
 * Canonicalizes a combo string (ordering modifiers, uppercasing single keys)
 * so equivalent bindings compare equal.
 */
export function canonicalCombo(combo: string): string {
  if (/^seq:/i.test(combo.trim())) {
    const steps = parseSequenceCombo(combo);
    return steps ? sequenceCombo(steps) : '';
  }
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  const mods = new Set<string>();
  const rest: string[] = [];
  for (const part of parts) {
    switch (part.toLowerCase()) {
      case 'mod':
        mods.add('Mod');
        break;
      case 'shift':
        mods.add('Shift');
        break;
      case 'alt':
        mods.add('Alt');
        break;
      default: {
        const mouse = parseMouseCombo(part);
        if (mouse) {
          rest.push(`Mouse:${mouse}`);
          break;
        }
        if (part.toLowerCase().startsWith('tap:')) {
          const tap = parseTapCombo(part);
          if (tap) {
            const key = canonicalTapKey(tap.key);
            if (key) {
              rest.push(tapComboForCount(tap.count, key));
              break;
            }
          }
        }
        // Legacy tokens from the earlier single-gesture builds.
        if (part.toLowerCase().startsWith('double:')) {
          const key = canonicalTapKey(part.slice('double:'.length));
          if (key) {
            rest.push(tapComboForCount(2, key));
            break;
          }
        }
        if (part.toLowerCase() === 'doubleshift') {
          rest.push(DOUBLE_SHIFT_COMBO);
          break;
        }
        rest.push(part.length === 1 ? part.toUpperCase() : part);
      }
    }
  }
  return [...['Mod', 'Shift', 'Alt'].filter((m) => mods.has(m)), ...rest].join('+');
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
