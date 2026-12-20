import {
  canonicalCombo,
  isTapCombo,
  KEYBINDING_DEFINITIONS,
  parseSequenceCombo,
  type KeybindingDefinition,
  type KeybindingScope,
} from './registry';
import { comboMatchesHeldTokens } from './reveal';

export interface ActiveScopesInput {
  settingsOpen: boolean;
  routeKind: 'new_task' | 'task';
}

/**
 * Contexts active for the current screen, most specific first.
 * The settings dialog owns keyboard focus: global/canvas bindings are disabled.
 */
export function getActiveScopes(input: ActiveScopesInput): KeybindingScope[] {
  if (input.settingsOpen) return ['settings'];
  if (input.routeKind === 'task') return ['canvas', 'global'];
  return ['global'];
}

export interface ResolveKeybindingInput {
  activeScopes: readonly KeybindingScope[];
  heldTokens: readonly string[];
  /** Gesture combo recognized on this keydown (e.g. "Tap:2:Shift"), if any. */
  gesture?: string | null;
  overrides?: Record<string, string>;
  isTyping?: boolean;
  modalBlocked?: boolean;
  definitions?: readonly KeybindingDefinition[];
}

export interface ResolvedKeybinding {
  definition: KeybindingDefinition;
  combo: string;
}

function effectiveCombo(def: KeybindingDefinition, overrides?: Record<string, string>): string {
  const override = overrides?.[def.id];
  // An explicit empty string means the command is unbound; only missing keys fall back.
  return override !== undefined ? override : def.defaultCombo;
}

/**
 * Finds the binding for the currently held keys, preferring the most specific
 * active scope. A combo bound in two scopes only fires the active one.
 */
export function resolveKeybinding(input: ResolveKeybindingInput): ResolvedKeybinding | null {
  const {
    activeScopes,
    heldTokens,
    gesture = null,
    overrides,
    isTyping = false,
    modalBlocked = false,
    definitions = KEYBINDING_DEFINITIONS,
  } = input;
  if ((heldTokens.length === 0 && !gesture) || activeScopes.length === 0) return null;

  for (const scope of activeScopes) {
    for (const definition of definitions) {
      if (definition.scope !== scope) continue;
      if (isTyping && !definition.allowWhileTyping) continue;
      if (modalBlocked && !definition.allowWithModal) continue;
      const combo = canonicalCombo(effectiveCombo(definition, overrides));
      if (isTapCombo(combo)) {
        // Tap gestures only fire from the matching recognized gesture, never from held keys.
        if (gesture && combo === gesture) return { definition, combo };
        continue;
      }
      if (heldTokens.length > 0 && comboMatchesHeldTokens(combo, heldTokens)) {
        return { definition, combo };
      }
    }
  }
  return null;
}

export interface ResolveSequenceInput {
  activeScopes: readonly KeybindingScope[];
  /** Canonical combo of the step pressed now. */
  stepCombo: string;
  /** Steps already consumed for the in-progress sequence. */
  pendingSteps: readonly string[];
  overrides?: Record<string, string>;
  isTyping?: boolean;
  modalBlocked?: boolean;
  definitions?: readonly KeybindingDefinition[];
}

export type SequenceResolution =
  | { kind: 'pending'; steps: string[] }
  | { kind: 'fired'; definition: KeybindingDefinition; combo: string; steps: string[] };

/**
 * Advances a multi-step key sequence ("Ctrl+K then Ctrl+S"). Returns the new
 * pending prefix, the completed binding, or null when nothing matches.
 */
export function resolveSequence(input: ResolveSequenceInput): SequenceResolution | null {
  const {
    activeScopes,
    stepCombo,
    pendingSteps,
    overrides,
    isTyping = false,
    modalBlocked = false,
    definitions = KEYBINDING_DEFINITIONS,
  } = input;
  const step = canonicalCombo(stepCombo);
  if (!step || activeScopes.length === 0) return null;
  const candidate = [...pendingSteps, step];

  type SeqBinding = { definition: KeybindingDefinition; combo: string; steps: string[] };
  const bindings: SeqBinding[] = [];
  for (const scope of activeScopes) {
    for (const definition of definitions) {
      if (definition.scope !== scope) continue;
      if (isTyping && !definition.allowWhileTyping) continue;
      if (modalBlocked && !definition.allowWithModal) continue;
      const combo = canonicalCombo(effectiveCombo(definition, overrides));
      const steps = parseSequenceCombo(combo);
      if (steps) bindings.push({ definition, combo, steps });
    }
  }

  const exact = bindings.find(
    (b) => b.steps.length === candidate.length && b.steps.every((s, i) => s === candidate[i]),
  );
  if (exact) {
    return { kind: 'fired', definition: exact.definition, combo: exact.combo, steps: candidate };
  }
  const prefix = bindings.some(
    (b) => b.steps.length > candidate.length && candidate.every((s, i) => b.steps[i] === s),
  );
  return prefix ? { kind: 'pending', steps: candidate } : null;
}

/**
 * True when the held keys match any known binding, regardless of context.
 * Used to detect combos that are registered but currently inactive.
 */
export function matchesAnyBinding(
  heldTokens: readonly string[],
  overrides?: Record<string, string>,
  definitions: readonly KeybindingDefinition[] = KEYBINDING_DEFINITIONS,
): boolean {
  return definitions.some((definition) =>
    comboMatchesHeldTokens(effectiveCombo(definition, overrides), heldTokens),
  );
}
