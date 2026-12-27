import {
  KeymapSettingsSchema,
  type AppSettings,
  type AppSettingsPatch,
  type KeymapBinding,
  type KeymapPatch,
  type KeymapSettings,
} from '@orkeva/shared';
import { compileWhen } from './context';
import { canonicalGestureExpression } from './gesture-expression';
import {
  findBindingConflict,
  KEYBINDING_DEFINITIONS,
  KEYBINDING_PRESETS,
  isMacPlatform,
  normalizeBindingValue,
  type CommandId,
} from './registry';

export type KeymapPlatform = 'mac' | 'windows' | 'linux';
const SOURCES = ['default', 'platform', 'preset', 'plugin', 'legacy', 'user', 'profile', 'workspace', 'temporary'] as const;
export type KeymapSource = typeof SOURCES[number];
export interface EffectiveKeybinding extends KeymapBinding {
  source: KeymapSource;
  sourceRank: number;
}

export const EMPTY_KEYMAP: KeymapSettings = { version: 1, user: [], profiles: [], workspaces: [] };
const FORMAT = 'orkeva-keybindings';
export const MAX_KEYMAP_IMPORT_BYTES = 256 * 1024;

export interface ResolveKeymapInput {
  settings?: KeymapSettings;
  legacy?: Readonly<Record<string, string>>;
  workspaceId?: string;
  platform?: KeymapPlatform;
  platformPatches?: readonly KeymapPatch[];
  pluginPatches?: readonly KeymapPatch[];
  temporaryPatches?: readonly KeymapPatch[];
}

function currentPlatform(): KeymapPlatform {
  if (isMacPlatform()) return 'mac';
  if (typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent)) return 'windows';
  return 'linux';
}

const baseline = new Map<string, KeymapBinding>(KEYBINDING_DEFINITIONS.map((def) => [
  def.id, {
    id: def.id,
    commandId: def.id,
    scope: def.scope,
    combo: def.defaultCombo,
    allowWhileTyping: def.allowWhileTyping,
    allowWithModal: def.allowWithModal,
  },
]));

function replaceCombos(combos?: Readonly<Partial<Record<string, string>>>): KeymapPatch[] {
  return Object.entries(combos ?? {}).flatMap(([id, combo]): KeymapPatch[] => {
    const definition = baseline.get(id);
    if (!definition || typeof combo !== 'string') return [];
    if (combo === '') return [{ op: 'disable', id }];
    return [{ op: 'bind', binding: { ...definition, combo } }];
  });
}

/** Read a platform's gesture without losing explicitly unbound overrides. */
export function bindingComboForPlatform(binding: KeymapBinding, platform: KeymapPlatform): string {
  return binding.platformCombos?.[platform] ?? binding.combo;
}

/**
 * Change the exact editable slot. A fallback is shared across platforms; a
 * platform entry (including an empty one) owns only that platform's gesture.
 */
export function editBindingCombo(binding: KeymapBinding, platform: KeymapPlatform, combo: string): KeymapBinding {
  if (binding.platformCombos?.[platform] !== undefined) {
    return { ...binding, platformCombos: { ...binding.platformCombos, [platform]: combo } };
  }
  return { ...binding, combo };
}

/** Resolve the winning layer while retaining the persisted fallback combo. */
export function resolveKeymapDefinitions(input: ResolveKeymapInput = {}): EffectiveKeybinding[] {
  const { legacy, workspaceId, settings = EMPTY_KEYMAP } = input;
  const profile = settings.profiles.find(({ id }) => id === settings.activeProfileId);
  const preset = KEYBINDING_PRESETS.find(({ id }) => id === (profile?.presetId ?? settings.presetId));
  const workspace = settings.workspaces.find((entry) => entry.workspaceId === workspaceId);
  const effective = new Map<string, EffectiveKeybinding>();
  const set = (binding: KeymapBinding, source: KeymapSource) => {
    effective.set(binding.id, { ...binding, source, sourceRank: SOURCES.indexOf(source) });
  };
  const apply = (patches: readonly KeymapPatch[] | undefined, source: KeymapSource) => {
    for (const patch of patches ?? []) {
      if (patch.op === 'disable') effective.delete(patch.id);
      else set(patch.binding, source);
    }
  };
  for (const binding of baseline.values()) set(binding, 'default');
  apply(input.platformPatches, 'platform');
  // A preset changes only explicitly named shortcuts. Unrelated platform defaults survive.
  if (preset) apply(replaceCombos(preset.combos), 'preset');
  apply(input.pluginPatches, 'plugin');
  apply(replaceCombos(legacy), 'legacy');
  apply(settings.user, 'user');
  apply(profile?.patches, 'profile');
  apply(workspace?.patches, 'workspace');
  apply(input.temporaryPatches, 'temporary');
  return [...effective.values()];
}

export function resolveKeymap(input: ResolveKeymapInput = {}): EffectiveKeybinding[] {
  const platform = input.platform ?? currentPlatform();
  return resolveKeymapDefinitions(input).map(binding => ({ ...binding, combo: bindingComboForPlatform(binding, platform) }));
}

export function keymapPatchId(patch: KeymapPatch): string {
  return patch.op === 'bind' ? patch.binding.id : patch.id;
}
export function resetKeymapPatch(patches: readonly KeymapPatch[], id: string): KeymapPatch[] {
  return patches.filter((patch) => keymapPatchId(patch) !== id);
}
export function upsertKeymapPatch(patches: readonly KeymapPatch[], patch: KeymapPatch): KeymapPatch[] {
  return [...resetKeymapPatch(patches, keymapPatchId(patch)), patch];
}

export interface KeymapImportValidators {
  normalizeCombo?(combo: string): string | null;
  validateWhen?(when: string): boolean;
}
export type KeymapImportPatch = Pick<AppSettingsPatch, 'keymap' | 'keybindings' | 'keybindingTapIntervalMs'>;
type KeymapExportSettings = Pick<AppSettings, 'keymap' | 'keybindings' | 'keybindingTapIntervalMs'>;

function validateLegacy(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid legacy keybindings');
  const legacy: Record<string, string> = {};
  for (const [id, combo] of Object.entries(raw)) {
    if (!baseline.has(id) || typeof combo !== 'string') throw new Error('Invalid legacy binding');
    const normalized = normalizeBindingValue(combo);
    if (normalized === null) throw new Error('Invalid legacy shortcut');
    legacy[id] = normalized;
  }
  return legacy;
}

function validateConfiguredBindings(settings: KeymapSettings, validators: KeymapImportValidators): KeymapSettings {
  const normalize = validators.normalizeCombo ?? canonicalGestureExpression;
  const validateWhen = (when: string | undefined) => {
    if (!when) return;
    if (validators.validateWhen) {
      if (!validators.validateWhen(when)) throw new Error('Invalid keybinding condition');
    } else {
      compileWhen(when);
    }
  };
  const validateCombo = (combo: string): string => {
    const normalized = normalize(combo);
    if (normalized === null || (normalized === '' && combo !== '')) throw new Error('Invalid shortcut');
    return normalized;
  };
  const patches = (list: KeymapPatch[]): KeymapPatch[] => list.map((patch) => {
    if (patch.op !== 'bind') return patch;
    const binding = patch.binding;
    validateWhen(binding.when);
    const platformCombos = binding.platformCombos
      ? Object.fromEntries(Object.entries(binding.platformCombos).map(([platform, combo]) => [platform, validateCombo(combo)]))
      : undefined;
    return {
      op: 'bind',
      binding: { ...binding, combo: validateCombo(binding.combo), ...(platformCombos && { platformCombos }) },
    };
  });
  for (const macro of settings.macros ?? []) {
    for (const step of macro.steps) validateWhen(step.when);
  }
  return {
    ...settings,
    user: patches(settings.user),
    profiles: settings.profiles.map((profile) => ({ ...profile, patches: patches(profile.patches) })),
    workspaces: settings.workspaces.map((workspace) => ({ ...workspace, patches: patches(workspace.patches) })),
  };
}

/** Validate the entire document before returning a single settings patch. */
export function importKeymap(raw: string, validators: KeymapImportValidators = {}): KeymapImportPatch {
  if (raw.length > MAX_KEYMAP_IMPORT_BYTES || new TextEncoder().encode(raw).length > MAX_KEYMAP_IMPORT_BYTES) {
    throw new Error('Keymap file is too large');
  }
  const parsed: unknown = JSON.parse(raw, (key, value: unknown) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error('Unsafe keymap key');
    return value;
  });
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid keymap document');
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== FORMAT || (doc.version !== 1 && doc.version !== 2)) throw new Error('Unknown keymap format');
  const keybindings = validateLegacy(doc.keybindings);
  const interval = doc.keybindingTapIntervalMs;
  if (interval !== undefined && (typeof interval !== 'number' || !Number.isFinite(interval))) {
    throw new Error('Invalid tap interval');
  }
  const keybindingTapIntervalMs = typeof interval === 'number'
    ? Math.min(1500, Math.max(150, Math.trunc(interval)))
    : undefined;
  if (doc.version === 1) {
    for (const [id, combo] of Object.entries(keybindings)) {
      if (combo && findBindingConflict(id as CommandId, combo, keybindings)) throw new Error('Conflicting legacy shortcuts');
    }
    return { keymap: KeymapSettingsSchema.parse({ version: 1 }), keybindings, keybindingTapIntervalMs };
  }
  return {
    keymap: validateConfiguredBindings(KeymapSettingsSchema.parse(doc.keymap), validators),
    keybindings,
    keybindingTapIntervalMs,
  };
}

export function exportKeymap(settings: KeymapExportSettings): string {
  return JSON.stringify({
    format: FORMAT,
    version: 2,
    keybindings: settings.keybindings,
    keybindingTapIntervalMs: settings.keybindingTapIntervalMs,
    keymap: settings.keymap,
  }, null, 2);
}
