import { describe, expect, it } from 'vitest';
import {
  bindingConflictKeys,
  buildPresetOverrides,
  canonicalCombo,
  findBindingConflict,
  getEffectiveCombo,
  KEYBINDING_DEFINITIONS,
  KEYBINDING_PRESETS,
  mouseChordTokens,
  mouseComboForButton,
  normalizeBindingValue,
  parseMouseCombo,
  parseSequenceCombo,
  sequenceCombo,
} from './registry';
import { resolveKeybinding, resolveSequence } from './resolve';

describe('unbinding commands', () => {
  it('treats an empty override as unbound instead of falling back to the default', () => {
    expect(getEffectiveCombo('searchEverywhere', { searchEverywhere: '' })).toBe('');
    expect(getEffectiveCombo('searchEverywhere', undefined)).toBe('Tap:2:Shift');

    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: [],
        gesture: 'Tap:2:Shift',
        overrides: { searchEverywhere: '' },
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
  });
});

describe('keybinding presets', () => {
  it('default preset has no overrides; VS Code preset rebinds search everywhere to a combo', () => {
    const def = KEYBINDING_PRESETS.find((p) => p.id === 'default')!;
    const vscode = KEYBINDING_PRESETS.find((p) => p.id === 'vscode')!;
    const intellij = KEYBINDING_PRESETS.find((p) => p.id === 'intellij')!;
    expect(buildPresetOverrides(def)).toEqual({});
    expect(buildPresetOverrides(intellij).searchEverywhere).toBeUndefined();

    const overrides = buildPresetOverrides(vscode);
    expect(overrides.searchEverywhere).toBe('Mod+Shift+P');
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Mod', 'Shift', 'P'],
        overrides,
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id,
    ).toBe('searchEverywhere');
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: [],
        gesture: 'Tap:2:Shift',
        overrides,
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
  });
});

describe('binding value normalization', () => {
  it('accepts combos, tap gestures, mouse bindings, unbound, and legacy tokens', () => {
    expect(normalizeBindingValue('mod+k')).toBe('Mod+K');
    expect(normalizeBindingValue('tap:3:f')).toBe('Tap:3:F');
    expect(normalizeBindingValue('Double:Shift')).toBe('Tap:2:Shift');
    expect(normalizeBindingValue('Mouse:back')).toBe('Mouse:Back');
    expect(normalizeBindingValue('seq:mod+k>>mod+s')).toBe('Seq:Mod+K>>Mod+S');
    expect(normalizeBindingValue('')).toBe('');
    expect(normalizeBindingValue('Mod K')).toBeNull();
  });
});

describe('multi-step key sequences', () => {
  it('builds, parses and canonicalizes sequences', () => {
    const combo = sequenceCombo(['Mod+K', 'Mod+S']);
    expect(combo).toBe('Seq:Mod+K>>Mod+S');
    expect(parseSequenceCombo(combo)).toEqual(['Mod+K', 'Mod+S']);
    expect(canonicalCombo('seq:mod+k>>mod+s')).toBe('Seq:Mod+K>>Mod+S');
    expect(bindingConflictKeys('Seq:Mod+K>>Mod+S')).toEqual(['Mod+K', 'Mod+K>>Mod+S']);
  });

  it('resolves prefix then completion, and resets on mismatch', () => {
    const overrides = { toggleSidebar: 'Seq:Mod+K>>Mod+S', openSettings: 'Seq:Mod+K>>Mod+,' };
    const step = (stepCombo: string, pendingSteps: string[]) =>
      resolveSequence({
        activeScopes: ['global'],
        stepCombo,
        pendingSteps,
        overrides,
        definitions: KEYBINDING_DEFINITIONS,
      });

    const first = step('Mod+K', []);
    expect(first).toEqual({ kind: 'pending', steps: ['Mod+K'] });
    const done = step('Mod+S', ['Mod+K']);
    expect(done?.kind).toBe('fired');
    if (done?.kind === 'fired') expect(done.definition.id).toBe('toggleSidebar');
    expect(step('Mod+P', ['Mod+K'])).toBeNull();
    // Esc cancels without matching anything by itself.
    expect(step('Escape', ['Mod+K'])).toBeNull();
  });

  it('treats sequence prefixes as reserved for conflicts', () => {
    const map = { toggleSidebar: 'Seq:Mod+K>>Mod+S' };
    expect(findBindingConflict('openSettings', 'Mod+K', map)?.id).toBe('toggleSidebar');
    expect(findBindingConflict('openSettings', 'Seq:Mod+K>>Mod+O', map)?.id).toBe('toggleSidebar');
    expect(findBindingConflict('openSettings', 'Mod+O', map)).toBeNull();
  });
});

describe('mouse bindings with modifiers', () => {
  it('builds modifier + mouse tokens', () => {
    const none = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    expect(mouseChordTokens(3, none)).toEqual(['Mouse:Back']);
    expect(mouseChordTokens(3, { ...none, shiftKey: true })).toEqual(['Shift', 'Mouse:Back']);
    expect(mouseChordTokens(0, none)).toBeNull();
  });
});

describe('mouse bindings', () => {
  it('maps mouse buttons to combo tokens', () => {
    expect(mouseComboForButton(1)).toBe('Mouse:Middle');
    expect(mouseComboForButton(2)).toBe('Mouse:Right');
    expect(mouseComboForButton(3)).toBe('Mouse:Back');
    expect(mouseComboForButton(4)).toBe('Mouse:Forward');
    expect(mouseComboForButton(0)).toBeNull();
    expect(parseMouseCombo('mouse:back')).toBe('Back');
    expect(canonicalCombo('Mouse:forward')).toBe('Mouse:Forward');
  });

  it('resolves a command bound to a mouse button like any other combo', () => {
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Mouse:Back'],
        overrides: { toggleSidebar: 'Mouse:Back' },
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id,
    ).toBe('toggleSidebar');
  });
});
