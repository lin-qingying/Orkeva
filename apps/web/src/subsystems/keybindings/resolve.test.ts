import { describe, expect, it } from 'vitest';
import {
  getActiveScopes,
  matchesAnyBinding,
  resolveKeybinding,
} from './resolve';
import {
  canonicalCombo,
  hasHigherTapBinding,
  KEYBINDING_DEFINITIONS,
  type KeybindingDefinition,
} from './registry';

const scopedDefinitions: KeybindingDefinition[] = [
  {
    id: 'toggleSidebar',
    scope: 'global',
    labelKey: 'keybinding.toggleSidebar',
    defaultCombo: 'Mod+K',
    allowWhileTyping: true,
    customizable: true,
  },
  {
    id: 'autoLayout',
    scope: 'canvas',
    labelKey: 'keybinding.autoLayout',
    defaultCombo: 'Mod+K',
    allowWhileTyping: false,
    customizable: true,
  },
];

describe('keybinding contexts', () => {
  it('resolves the most specific active scope for a combo reused across scopes', () => {
    const canvas = resolveKeybinding({
      activeScopes: ['canvas', 'global'],
      heldTokens: ['Mod', 'K'],
      definitions: scopedDefinitions,
    });
    expect(canvas?.definition.id).toBe('autoLayout');

    const globalOnly = resolveKeybinding({
      activeScopes: ['global'],
      heldTokens: ['Mod', 'K'],
      definitions: scopedDefinitions,
    });
    expect(globalOnly?.definition.id).toBe('toggleSidebar');
  });

  it('disables global and canvas shortcuts while settings is open', () => {
    expect(getActiveScopes({ settingsOpen: true, routeKind: 'task' })).toEqual(['settings']);
    expect(getActiveScopes({ settingsOpen: false, routeKind: 'task' })).toEqual(['canvas', 'global']);
    expect(getActiveScopes({ settingsOpen: false, routeKind: 'new_task' })).toEqual(['global']);

    expect(
      resolveKeybinding({
        activeScopes: ['settings'],
        heldTokens: ['Mod', 'K'],
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
    expect(
      resolveKeybinding({
        activeScopes: ['settings'],
        heldTokens: ['Mod', 'N'],
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
  });

  it('lets only modal-safe commands through while a dialog or popover is open', () => {
    const search = resolveKeybinding({
      activeScopes: ['global'],
      heldTokens: ['Shift'],
      gesture: 'Tap:2:Shift',
      modalBlocked: true,
      definitions: KEYBINDING_DEFINITIONS,
    });
    expect(search?.definition.id).toBe('searchEverywhere');

    const toggleSidebar = resolveKeybinding({
      activeScopes: ['global'],
      heldTokens: ['Mod', 'B'],
      modalBlocked: true,
      definitions: KEYBINDING_DEFINITIONS,
    });
    expect(toggleSidebar).toBeNull();
  });

  it('resolves search everywhere only via the double-Shift gesture, not Ctrl/Cmd+K', () => {
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Mod', 'K'],
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();

    const gesture = resolveKeybinding({
      activeScopes: ['global'],
      heldTokens: ['Shift'],
      gesture: 'Tap:2:Shift',
      isTyping: true,
      definitions: KEYBINDING_DEFINITIONS,
    });
    expect(gesture?.definition.id).toBe('searchEverywhere');

    // A gesture never fires from held combos alone, nor when its scope is inactive.
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Shift'],
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
    expect(
      resolveKeybinding({
        activeScopes: ['settings'],
        heldTokens: ['Shift'],
        gesture: 'Tap:2:Shift',
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
  });

  it('lets users rebind search everywhere away from double Shift and bind others to it', () => {
    // Move search everywhere to a normal combo.
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Shift'],
        gesture: 'Tap:2:Shift',
        overrides: { searchEverywhere: 'Mod+P' },
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Mod', 'P'],
        overrides: { searchEverywhere: 'Mod+P' },
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id,
    ).toBe('searchEverywhere');

    // Any other command can take the double-Shift gesture once search everywhere moves away.
    const swapped = { searchEverywhere: 'Mod+P', toggleSidebar: 'Tap:2:Shift' };
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Shift'],
        gesture: 'Tap:2:Shift',
        overrides: swapped,
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id,
    ).toBe('toggleSidebar');
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Mod', 'B'],
        overrides: swapped,
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
  });

  it('binds double, triple, quadruple… taps on any key independently', () => {
    const overrides = {
      searchEverywhere: 'Tap:2:Shift',
      openSettings: 'Tap:3:Shift',
      toggleSidebar: 'Tap:3:F',
      newTask: 'Tap:4:Space',
      toggleAssistant: 'Tap:5:G',
    };
    const fire = (gesture: string) =>
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: [],
        gesture,
        overrides,
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id;
    expect(fire('Tap:2:Shift')).toBe('searchEverywhere');
    expect(fire('Tap:3:Shift')).toBe('openSettings');
    expect(fire('Tap:3:F')).toBe('toggleSidebar');
    expect(fire('Tap:4:Space')).toBe('newTask');
    expect(fire('Tap:5:G')).toBe('toggleAssistant');
    // Unbound counts and mismatched keys do nothing.
    expect(fire('Tap:4:Shift')).toBeUndefined();
    expect(fire('Tap:2:F')).toBeUndefined();
    expect(fire('Tap:6:G')).toBeUndefined();
  });

  it('knows when a higher tap count on the same key is bound', () => {
    const overrides = { openSettings: 'Tap:3:Shift', newTask: 'Tap:4:F' };
    expect(hasHigherTapBinding('Shift', 1, overrides)).toBe(true);
    expect(hasHigherTapBinding('Shift', 2, overrides)).toBe(true);
    expect(hasHigherTapBinding('Shift', 3, overrides)).toBe(false);
    expect(hasHigherTapBinding('F', 2, overrides)).toBe(true);
    expect(hasHigherTapBinding('F', 4, overrides)).toBe(false);
    // Default bindings: only Tap:2:Shift exists, so a double Shift fires immediately.
    expect(hasHigherTapBinding('Shift', 2, undefined)).toBe(false);
    expect(hasHigherTapBinding('Shift', 1, undefined)).toBe(true);
  });

  it('binds any tapped key, not just Shift', () => {
    const overrides = { openSettings: 'Tap:2:F', autoLayout: 'Tap:2:Space' };
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['F'],
        gesture: 'Tap:2:F',
        overrides,
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id,
    ).toBe('openSettings');
    expect(
      resolveKeybinding({
        activeScopes: ['canvas', 'global'],
        heldTokens: ['Space'],
        gesture: 'Tap:2:Space',
        overrides,
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id,
    ).toBe('autoLayout');
    // The gesture only fires for the exact key it was recorded on.
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['G'],
        gesture: 'Double:G',
        overrides,
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
  });

  it('canonicalizes the gesture token like any other combo', () => {
    expect(canonicalCombo('tap:2:shift')).toBe('Tap:2:Shift');
    expect(canonicalCombo('tap:2:f')).toBe('Tap:2:F');
    expect(canonicalCombo('tap:2:space')).toBe('Tap:2:Space');
    // Legacy token from the first build still resolves to Double Shift.
    expect(canonicalCombo('doubleshift')).toBe('Tap:2:Shift');
  });

  it('filters commands that are not allowed while typing', () => {
    expect(
      resolveKeybinding({
        activeScopes: ['canvas', 'global'],
        heldTokens: ['Mod', 'L'],
        isTyping: true,
        definitions: KEYBINDING_DEFINITIONS,
      }),
    ).toBeNull();
    expect(
      resolveKeybinding({
        activeScopes: ['canvas', 'global'],
        heldTokens: ['Mod', 'N'],
        isTyping: true,
        definitions: KEYBINDING_DEFINITIONS,
      })?.definition.id,
    ).toBe('newTask');
  });

  it('matches multi-key chords exactly, in any modifier order', () => {
    const chord = { newTask: '1+2+3' };
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['1', '2'],
        overrides: chord,
      }),
    ).toBeNull();
    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['1', '2', '3'],
        overrides: chord,
      })?.definition.id,
    ).toBe('newTask');

    expect(
      resolveKeybinding({
        activeScopes: ['global'],
        heldTokens: ['Shift', 'Mod', 'N'],
        overrides: { newTask: 'Mod+Shift+N' },
      })?.definition.id,
    ).toBe('newTask');
  });

  it('detects combos owned by the app even when their scope is inactive', () => {
    expect(matchesAnyBinding(['Mod', 'K'], undefined, KEYBINDING_DEFINITIONS)).toBe(false);
    expect(matchesAnyBinding(['Mod', 'B'], undefined, KEYBINDING_DEFINITIONS)).toBe(true);
    expect(matchesAnyBinding(['Mod', 'Shift', 'X'], undefined, KEYBINDING_DEFINITIONS)).toBe(false);
  });
});
