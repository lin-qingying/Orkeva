import { z } from 'zod';
import { EdgePayloadModeSchema } from './graph.js';

export const LocalePreferenceSchema = z.enum(['system', 'zh-CN', 'en-US']);
export type LocalePreference = z.infer<typeof LocalePreferenceSchema>;

export const ThemePreferenceSchema = z.enum(['system', 'dark', 'light']);
export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

// ============================================================================
// Global Outbound Network & Proxy Subsystem
// ============================================================================

export const ProxyModeSchema = z.enum(['system', 'manual', 'direct']);
export type ProxyMode = z.infer<typeof ProxyModeSchema>;

export const NetworkSettingsSchema = z.object({
  proxyMode: ProxyModeSchema.default('system'),
  proxyUrl: z.string().default(''),
  noProxy: z.string().default('localhost,127.0.0.1,::1'),
  defaultTimeoutMs: z.number().int().min(5000).max(300000).default(60000),
  maxRetries: z.number().int().min(0).max(5).default(2),
  tlsSkipVerify: z.boolean().default(false),
});
export type NetworkSettings = z.infer<typeof NetworkSettingsSchema>;

export const NetworkProbeResultSchema = z.object({
  ok: z.boolean(),
  targetUrl: z.string(),
  effectiveProxy: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  statusCode: z.number().int().optional(),
  message: z.string(),
});
export type NetworkProbeResult = z.infer<typeof NetworkProbeResultSchema>;

// ============================================================================
// Standard LLM Model Taxonomy (Aligned with models.dev / OpenRouter / Magpie)
// ============================================================================

export const InputModalitySchema = z.enum(['text', 'image', 'audio', 'video', 'pdf']);
export type InputModality = z.infer<typeof InputModalitySchema>;

export const OutputModalitySchema = z.enum(['text', 'image', 'audio', 'video']);
export type OutputModality = z.infer<typeof OutputModalitySchema>;

export const ModelModalitiesSchema = z.object({
  input: z.array(InputModalitySchema).default(['text']),
  output: z.array(OutputModalitySchema).default(['text']),
});
export type ModelModalities = z.infer<typeof ModelModalitiesSchema>;

export const ModelCapabilitiesSchema = z.object({
  reasoning: z.boolean().default(false),
  toolCall: z.boolean().default(true),
  structuredOutput: z.boolean().default(false),
  attachment: z.boolean().default(false),
  promptCache: z.boolean().default(false),
  webSearch: z.boolean().default(false),
  temperature: z.boolean().default(true),
});
export type ModelCapabilities = z.infer<typeof ModelCapabilitiesSchema>;

export const ModelReasoningConfigSchema = z.object({
  supportedEfforts: z.array(z.string()).default([]),
  defaultEffort: z.string().default(''),
  budgetTokens: z.number().int().positive().optional(),
});
export type ModelReasoningConfig = z.infer<typeof ModelReasoningConfigSchema>;

export const ModelLimitsSchema = z.object({
  context: z.number().int().positive().optional(),
  input: z.number().int().positive().optional(),
  output: z.number().int().positive().optional(),
});
export type ModelLimits = z.infer<typeof ModelLimitsSchema>;

export const ModelPricingSchema = z.object({
  input: z.number().nonnegative().optional(),
  output: z.number().nonnegative().optional(),
  cacheRead: z.number().nonnegative().optional(),
  cacheWrite: z.number().nonnegative().optional(),
  reasoning: z.number().nonnegative().optional(),
  currency: z.enum(['USD', 'CNY']).default('USD'),
  source: z.enum(['catalog', 'upstream', 'manual']).default('catalog'),
  overridden: z.boolean().default(false),
});
export type ModelPricing = z.infer<typeof ModelPricingSchema>;

// ============================================================================
// Multi-Protocol Provider & Key Pool Domain Model
// (ZERO hardcoded models — all models are fetched live or added by user)
// ============================================================================

export const WireProtocolSchema = z.enum(['chat', 'responses', 'anthropic', 'gemini']);
export type WireProtocol = z.infer<typeof WireProtocolSchema>;

export const AuthHeaderStrategySchema = z.enum(['auto', 'bearer', 'x-api-key']);
export type AuthHeaderStrategy = z.infer<typeof AuthHeaderStrategySchema>;

export const KeyRoutingStrategySchema = z.enum(['priority', 'round_robin', 'weighted']);
export type KeyRoutingStrategy = z.infer<typeof KeyRoutingStrategySchema>;

export const ProviderProxyModeSchema = z.enum(['inherit_global', 'direct', 'custom']);
export type ProviderProxyMode = z.infer<typeof ProviderProxyModeSchema>;

export const ProviderEndpointsSchema = z.object({
  chat: z.string().default(''),
  responses: z.string().default(''),
  anthropic: z.string().default(''),
  gemini: z.string().default(''),
});
export type ProviderEndpoints = z.infer<typeof ProviderEndpointsSchema>;

export const ProviderKeyAccountSchema = z.object({
  id: z.string().min(1),
  label: z.string().default('Primary'),
  apiKey: z.string().default(''),
  hasApiKey: z.boolean().optional(),
  enabled: z.boolean().default(true),
  weight: z.number().int().min(1).max(100).default(10),
  protocolOverride: WireProtocolSchema.optional(),
});
export type ProviderKeyAccount = z.infer<typeof ProviderKeyAccountSchema>;

export const ProviderModelEntrySchema = z.object({
  id: z.string().min(1),
  displayName: z.string().optional(),
  maker: z.string().optional(),
  family: z.string().optional(),
  releaseDate: z.string().optional(),
  modalities: ModelModalitiesSchema.default({ input: ['text'], output: ['text'] }),
  capabilities: ModelCapabilitiesSchema.default({}),
  reasoningConfig: ModelReasoningConfigSchema.default({}),
  limit: ModelLimitsSchema.default({}),
  pricing: ModelPricingSchema.optional(),
  protocolOverride: WireProtocolSchema.optional(),
  temperatureOverride: z.number().min(0).max(2).optional(),
  metadataSource: z.enum(['catalog', 'upstream', 'manual']).default('upstream'),
  userEdited: z.boolean().default(false),
  picked: z.boolean().default(true),
  source: z.enum(['fetched', 'manual']).default('fetched'),
});
export type ProviderModelEntry = z.infer<typeof ProviderModelEntrySchema>;

export const ProviderPriceRateSchema = z.number().finite().positive().max(1000);

export const ProviderConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  presetId: z.string().optional(),
  enabled: z.boolean().default(true),
  primaryProtocol: WireProtocolSchema.default('chat'),
  endpoints: ProviderEndpointsSchema.default({}),
  keys: z.array(ProviderKeyAccountSchema).default([]),
  keyRoutingStrategy: KeyRoutingStrategySchema.default('priority'),
  authHeader: AuthHeaderStrategySchema.default('auto'),
  customHeaders: z.record(z.string(), z.string()).default({}),
  extraBody: z.string().default(''),
  proxyMode: ProviderProxyModeSchema.default('inherit_global'),
  proxyUrl: z.string().default(''),
  timeoutMs: z.number().int().min(5000).max(300000).default(60000),
  maxConcurrency: z.number().int().min(1).max(64).default(4),
  maxRetries: z.number().int().min(0).max(5).default(2),
  streamEnabled: z.boolean().default(true),
  priceRate: ProviderPriceRateSchema.default(1),
  models: z.array(ProviderModelEntrySchema).default([]),
  lastFetchedAt: z.number().optional(),
  lastError: z.string().optional(),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const ProviderPresetRegionSchema = z.object({
  id: z.string(),
  name: z.string(),
  endpoints: ProviderEndpointsSchema,
});
export type ProviderPresetRegion = z.infer<typeof ProviderPresetRegionSchema>;

export const ProviderPresetSchema = z.object({
  id: z.string(),
  name: z.string(),
  note: z.string(),
  noteZh: z.string().optional(),
  primaryProtocol: WireProtocolSchema,
  endpoints: ProviderEndpointsSchema,
  noKeyRequired: z.boolean().default(false),
  regions: z.array(ProviderPresetRegionSchema).default([]),
});
export type ProviderPreset = z.infer<typeof ProviderPresetSchema>;

export const ProviderProbeResultSchema = z.object({
  ok: z.boolean(),
  protocol: WireProtocolSchema,
  endpointTested: z.string(),
  effectiveProxy: z.string().nullable().optional(),
  latencyMs: z.number().int().nonnegative(),
  message: z.string(),
  fetchedModels: z.array(ProviderModelEntrySchema).optional(),
});
export type ProviderProbeResult = z.infer<typeof ProviderProbeResultSchema>;

export const CatalogStatusSchema = z.object({
  sourceUrl: z.string(),
  syncedAt: z.number().nullable(),
  providerCount: z.number().int().nonnegative(),
  modelCount: z.number().int().nonnegative(),
  cacheBytes: z.number().int().nonnegative(),
});
export type CatalogStatus = z.infer<typeof CatalogStatusSchema>;

// ============================================================================
// Desktop App Preferences (Instant Auto-Save)
// ============================================================================

export const RoleModelMappingSchema = z.object({
  defaultModel: z.string().default(''),
  assistant: z.string().default(''),
  explore: z.string().default(''),
  code: z.string().default(''),
  verify: z.string().default(''),
  fix: z.string().default(''),
});
export type RoleModelMapping = z.infer<typeof RoleModelMappingSchema>;

export const AssistantModelPoolScopeSchema = z.enum([
  'defaults_only',
  'all_enabled_providers',
  'custom',
]);
export type AssistantModelPoolScope = z.infer<typeof AssistantModelPoolScopeSchema>;

export const AssistantRoutingSettingsSchema = z.object({
  allowAutoModelSelection: z.boolean().default(false),
  modelPoolScope: AssistantModelPoolScopeSchema.default('all_enabled_providers'),
  customModelPool: z.array(z.string()).default([]),
});
export type AssistantRoutingSettings = z.infer<typeof AssistantRoutingSettingsSchema>;

export const CanvasSettingsSchema = z.object({
  defaultEdgePayloadMode: EdgePayloadModeSchema.default('summary'),
  defaultNodeBudgetTokens: z.number().int().min(2000).max(200000).default(16000),
  autoFollowActive: z.boolean().default(true),
  layoutSpacing: z.enum(['compact', 'normal', 'spacious']).default('normal'),
  showMiniMap: z.boolean().default(true),
  executionMode: z.enum(['autopilot', 'plan_first']).default('autopilot'),
});
export type CanvasSettings = z.infer<typeof CanvasSettingsSchema>;

export const GuardrailSettingsSchema = z.object({
  autopilotDefault: z.boolean().default(true),
  autoGitCheckpoint: z.boolean().default(true),
  confirmDestructiveShell: z.boolean().default(true),
  confirmOutsideWorkspace: z.boolean().default(true),
  maxAutoFixRounds: z.number().int().min(1).max(6).default(3),
  blockedCommandPatterns: z
    .array(z.string())
    .default(['rm -rf /', 'git push --force', 'DROP TABLE']),
});
export type GuardrailSettings = z.infer<typeof GuardrailSettingsSchema>;

export const McpServerConfigSchema = z.object({
  id: z.string(),
  name: z.string(),
  command: z.string(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  enabled: z.boolean().default(true),
});
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const AppearanceSettingsSchema = z.object({
  theme: ThemePreferenceSchema.default('system'),
  density: z.enum(['comfortable', 'compact']).default('comfortable'),
  fontScale: z.enum(['sm', 'md', 'lg']).default('md'),
  monoFont: z.string().default('JetBrains Mono'),
  reduceMotion: z.boolean().default(false),
  startupBehavior: z.enum(['new_task', 'last_task']).default('new_task'),
});
export type AppearanceSettings = z.infer<typeof AppearanceSettingsSchema>;

// Keymap documents have their own version, independent of app settings.
export type KeymapJson = null | boolean | number | string | KeymapJson[] | { [key: string]: KeymapJson };
const unsafeKeymapKeys = new Set(['__proto__', 'prototype', 'constructor']);

export function isKeymapJson(value: unknown): value is KeymapJson {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let visited = 0;
  while (pending.length) {
    const { value: node, depth } = pending.pop()!;
    if (++visited > 1024 || depth > 12) return false;
    if (node === null || typeof node === 'boolean') continue;
    if (typeof node === 'number' && Number.isFinite(node)) continue;
    if (typeof node === 'string' && node.length <= 4096) continue;
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node) && node.length > 128) return false;
    if (!Array.isArray(node) && Object.getPrototypeOf(node) !== Object.prototype &&
        Object.getPrototypeOf(node) !== null) return false;
    const entries = Object.entries(node);
    if (entries.length > 128) return false;
    for (const [key, child] of entries) {
      if (key.length > 128 || unsafeKeymapKeys.has(key)) return false;
      pending.push({ value: child, depth: depth + 1 });
    }
  }
  return true;
}

const keymapId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:/-]+$/)
  .refine((id) => !unsafeKeymapKeys.has(id), 'Invalid keymap identifier');
// An empty platform entry explicitly disables that platform; an empty fallback
// describes a platform-only binding. Do not treat either as a missing value.
const keymapCombo = z.string().max(256);
export const KeymapPresetIdSchema = z.enum(['default', 'intellij', 'vscode']);
export type KeymapPresetId = z.infer<typeof KeymapPresetIdSchema>;
export const KeymapBindingSchema = z.object({
  id: keymapId,
  commandId: keymapId,
  combo: keymapCombo,
  scope: keymapId,
  when: z.string().min(1).max(512).optional(),
  priority: z.number().int().min(-1000).max(1000).optional(),
  args: z.custom<KeymapJson>(isKeymapJson, 'Invalid keymap arguments').optional(),
  allowWhileTyping: z.boolean().optional(),
  allowWithModal: z.boolean().optional(),
  platformCombos: z.object({
    mac: keymapCombo.optional(),
    windows: keymapCombo.optional(),
    linux: keymapCombo.optional(),
  }).strict().optional(),
}).strict().refine(binding => Boolean(binding.combo) || Object.values(binding.platformCombos ?? {}).some(Boolean),
  { message: 'A binding needs a shortcut on at least one platform', path: ['combo'] });
export type KeymapBinding = z.infer<typeof KeymapBindingSchema>;

export const KeymapPatchSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('bind'), binding: KeymapBindingSchema }).strict(),
  z.object({ op: z.literal('disable'), id: keymapId }).strict(),
]);
export type KeymapPatch = z.infer<typeof KeymapPatchSchema>;
const keymapPatches = z.array(KeymapPatchSchema).max(512).default([]).refine((patches) => {
  const ids = patches.map((patch) => patch.op === 'bind' ? patch.binding.id : patch.id);
  return new Set(ids).size === ids.length;
}, 'Duplicate keymap binding');
export const KeymapProfileSchema = z.object({
  id: keymapId,
  name: z.string().trim().min(1).max(120),
  presetId: KeymapPresetIdSchema.optional(),
  patches: keymapPatches,
}).strict();
export type KeymapProfile = z.infer<typeof KeymapProfileSchema>;
export const RUN_KEYMAP_MACRO_COMMAND_ID = 'shortcut.runMacro';
export const KeymapMacroSchema = z.object({
  id: keymapId,
  name: z.string().trim().min(1).max(120),
  steps: z.array(z.object({
    id: keymapId.refine((id) => id !== RUN_KEYMAP_MACRO_COMMAND_ID, 'Macros cannot nest'),
    args: z.custom<KeymapJson>(isKeymapJson, 'Invalid macro arguments').optional(),
    when: z.string().min(1).max(512).optional(),
  }).strict()).min(1).max(100),
}).strict();
export type KeymapMacro = z.infer<typeof KeymapMacroSchema>;
export const KeymapSettingsSchema = z.object({
  version: z.literal(1),
  presetId: KeymapPresetIdSchema.optional(),
  activeProfileId: keymapId.optional(),
  user: keymapPatches,
  profiles: z.array(KeymapProfileSchema).max(24).default([]),
  macros: z.array(KeymapMacroSchema).max(24).optional(),
  workspaces: z.array(z.object({
    workspaceId: z.string().min(1).max(1024),
    patches: keymapPatches,
  }).strict()).max(64).default([]),
}).strict().superRefine((settings, ctx) => {
  const profileIds = new Set(settings.profiles.map((profile) => profile.id));
  const duplicate = (field: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: 'Duplicate keymap identifier' });
  if (settings.macros && new Set(settings.macros.map((macro) => macro.id)).size !== settings.macros.length) {
    duplicate('macros');
  }
  if (profileIds.size !== settings.profiles.length) duplicate('profiles');
  if (settings.activeProfileId && !profileIds.has(settings.activeProfileId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['activeProfileId'], message: 'Unknown profile' });
  }
  if (new Set(settings.workspaces.map((entry) => entry.workspaceId)).size !== settings.workspaces.length) {
    duplicate('workspaces');
  }
});
export type KeymapSettings = z.infer<typeof KeymapSettingsSchema>;

export const FilePickerProviderSchema = z.enum(['orkeva', 'system']);
export type FilePickerProvider = z.infer<typeof FilePickerProviderSchema>;

export const AppSettingsSchema = z.object({
  locale: LocalePreferenceSchema.default('system'),
  filePickerProvider: FilePickerProviderSchema.default('orkeva'),
  appearance: AppearanceSettingsSchema.default({}),
  network: NetworkSettingsSchema.default({}),
  canvas: CanvasSettingsSchema.default({}),
  roleModels: RoleModelMappingSchema.default({}),
  assistantRouting: AssistantRoutingSettingsSchema.default({}),
  guardrails: GuardrailSettingsSchema.default({}),
  mcpServers: z.array(McpServerConfigSchema).default([]),
  keybindings: z.record(z.string(), z.string()).default({}),
  keymap: KeymapSettingsSchema.default({ version: 1 }),
  keybindingTapIntervalMs: z.number().int().min(150).max(1500).default(400),
  dataDir: z.string().optional(),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

// Settings writes accept field-level edits, not defaulted settings documents.
// Maps and lists are replaced when supplied (including {} and []).
export const AppSettingsPatchSchema = AppSettingsSchema.omit({ dataDir: true }).partial().extend({
  appearance: AppearanceSettingsSchema.partial().optional(),
  network: NetworkSettingsSchema.partial().optional(),
  canvas: CanvasSettingsSchema.partial().optional(),
  roleModels: RoleModelMappingSchema.partial().optional(),
  assistantRouting: AssistantRoutingSettingsSchema.partial().optional(),
  guardrails: GuardrailSettingsSchema.partial().optional(),
});
export type AppSettingsPatch = z.infer<typeof AppSettingsPatchSchema>;

export function applySettingsPatch(current: AppSettings, patch: AppSettingsPatch): AppSettings {
  return {
    ...current,
    locale: patch.locale ?? current.locale,
    filePickerProvider: patch.filePickerProvider ?? current.filePickerProvider,
    appearance: { ...current.appearance, ...patch.appearance },
    network: { ...current.network, ...patch.network },
    canvas: { ...current.canvas, ...patch.canvas },
    roleModels: { ...current.roleModels, ...patch.roleModels },
    assistantRouting: { ...current.assistantRouting, ...patch.assistantRouting },
    guardrails: { ...current.guardrails, ...patch.guardrails },
    keybindings: patch.keybindings ?? current.keybindings,
    keymap: patch.keymap ?? current.keymap,
    keybindingTapIntervalMs: patch.keybindingTapIntervalMs ?? current.keybindingTapIntervalMs,
    mcpServers: patch.mcpServers ?? current.mcpServers,
  };
}

// ============================================================================
// Real Disk Storage Footprint & Cleanup Domain Model
// ============================================================================

export const StorageCategoryIdSchema = z.enum([
  'tasks_data',
  'cache',
  'checkpoints',
  'logs',
  'config',
]);
export type StorageCategoryId = z.infer<typeof StorageCategoryIdSchema>;

export const StorageCategoryUsageSchema = z.object({
  id: StorageCategoryIdSchema,
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  cleanable: z.boolean(),
});
export type StorageCategoryUsage = z.infer<typeof StorageCategoryUsageSchema>;

export const DiskStorageOverviewSchema = z.object({
  rootPath: z.string(),
  totalBytes: z.number().int().nonnegative(),
  categories: z.array(StorageCategoryUsageSchema),
  scannedAt: z.number(),
});
export type DiskStorageOverview = z.infer<typeof DiskStorageOverviewSchema>;
