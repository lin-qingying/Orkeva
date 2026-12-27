// Included in the web tsconfig's noEmit check. This function is never called:
// it exercises the real store signature, not a duplicated approximation.
import type { AppSettings, UpdateSettingsRequest } from '@orkeva/shared';
import type { useSettingsStore } from './settingsStore';

type Store = ReturnType<typeof useSettingsStore.getState>;
export function checkSettingsPatchBoundary(
  { patchSettings, patchSettingsIntent }: Pick<Store, 'patchSettings' | 'patchSettingsIntent'>,
  settings: AppSettings,
  unknownFullPatch: UpdateSettingsRequest,
  arbitraryFields: Record<string, unknown>,
  arbitraryNested: { assistantRouting?: Record<string, unknown> },
): void {
  // Scalar/independently acknowledged leaves (including the existing
  // confirmed guardrail list) are still allowed.
  void patchSettings({ locale: 'zh-CN', filePickerProvider: 'orkeva', keybindingTapIntervalMs: 450 });
  void patchSettings({ appearance: { reduceMotion: true }, canvas: { executionMode: 'plan_first' } });
  void patchSettings({ network: { proxyMode: 'direct' }, roleModels: { assistant: 'fixture/model' } });
  void patchSettings({ guardrails: { maxAutoFixRounds: 3, blockedCommandPatterns: ['fixture-never-execute'] } });
  const routingValue = { allowAutoModelSelection: true, modelPoolScope: 'custom' as const };
  const scalarVariable = { assistantRouting: routingValue };
  void patchSettings(scalarVariable);

  // Literal replacement calls must not go through the static write entry.
  // @ts-expect-error keymap is a confirmed-base collection intent
  void patchSettings({ keymap: settings.keymap });
  // @ts-expect-error legacy keybindings is also a replacement map
  void patchSettings({ keybindings: settings.keybindings });
  // @ts-expect-error MCP list must be replayed against confirmation
  void patchSettings({ mcpServers: settings.mcpServers });
  // @ts-expect-error only the two independent routing scalars are allowed
  void patchSettings({ assistantRouting: { customModelPool: [] } });

  // Excess-property checking alone misses variables/spreads. A valid scalar
  // alongside each disallowed key deliberately gives structural overlap.
  const keymapVariable = { locale: 'en-US' as const, keymap: settings.keymap };
  const keybindingsVariable = { locale: 'en-US' as const, keybindings: settings.keybindings };
  const mcpVariable = { locale: 'en-US' as const, mcpServers: settings.mcpServers };
  const routingVariable = { allowAutoModelSelection: false, customModelPool: settings.assistantRouting.customModelPool };
  const nestedRoutingVariable = { assistantRouting: routingVariable, locale: 'en-US' as const };
  // @ts-expect-error structural variable still carries keymap
  void patchSettings(keymapVariable);
  // @ts-expect-error structural variable still carries keybindings
  void patchSettings(keybindingsVariable);
  // @ts-expect-error structural variable still carries mcpServers
  void patchSettings({ ...mcpVariable });
  // @ts-expect-error structural nested variable still carries customModelPool
  void patchSettings(nestedRoutingVariable);
  // @ts-expect-error a broad patch variable may carry any replacement collection
  void patchSettings(unknownFullPatch);
  // @ts-expect-error an unbounded dictionary can conceal a replacement key
  void patchSettings(arbitraryFields);
  // @ts-expect-error the same applies to a nested dictionary
  void patchSettings({ assistantRouting: arbitraryFields });
  // @ts-expect-error optional nested dictionaries do not make this safe
  void patchSettings(arbitraryNested);
  // @ts-expect-error spreading a whole routing settings object carries its pool
  void patchSettings({ assistantRouting: { ...settings.assistantRouting, modelPoolScope: 'defaults_only' } });

  // Whole replacements remain legal through the intent API, including an
  // intentional import/replacement rather than a derived incremental edit.
  void patchSettingsIntent(base => ({ keymap: { ...base.keymap, presetId: 'vscode' } }));
  void patchSettingsIntent(base => ({ keybindings: { ...base.keybindings, openSettings: 'F9' } }));
  void patchSettingsIntent(base => ({ mcpServers: base.mcpServers.filter(server => server.id !== 'fixture') }));
  void patchSettingsIntent(base => ({
    assistantRouting: { customModelPool: [...base.assistantRouting.customModelPool, 'fixture/model'] },
  }));
  void patchSettingsIntent(() => unknownFullPatch);
}
