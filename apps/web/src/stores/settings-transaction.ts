import { AppSettingsSchema, UpdateSettingsRequestSchema, applySettingsPatch, type AppSettings, type UpdateSettingsRequest } from '@orkeva/shared';

/** A deterministic operation, not a replacement copied from an optimistic
 * view. A missing target/scope may explicitly reject the intent with null. */
export type SettingsIntent = (base: AppSettings) => UpdateSettingsRequest | null;
export type QueuedSettingsIntent = (base: AppSettings | null) => UpdateSettingsRequest | null;

export function buildSettingsIntent(intent: QueuedSettingsIntent, base: AppSettings | null): UpdateSettingsRequest | null {
  try {
    const patch = intent(base);
    return patch && UpdateSettingsRequestSchema.safeParse(patch).success ? patch : null;
  } catch {
    return null;
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>) => Object.keys(value).filter(key => value[key] !== undefined).sort();

/** JSON-equivalent data equality, independent of object key insertion order.
 * Array order and optional-field presence after JSON serialization matter. */
export function settingsDataEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => settingsDataEqual(item, b[i]));
  if (!object(a) || !object(b)) return false;
  const ak = keys(a), bk = keys(b);
  return ak.length === bk.length && ak.every((key, i) => key === bk[i] && settingsDataEqual(a[key], b[key]));
}

/** Parsing defaulted schemas alone would turn omitted wire values into a
 * fictitious acknowledgement. Require the actual canonical fields from the
 * returned document (extra forward-compatible fields are immaterial). */
function carriesCanonicalValues(raw: unknown, canonical: unknown): boolean {
  if (Array.isArray(canonical)) return Array.isArray(raw) && raw.length === canonical.length &&
    canonical.every((value, i) => carriesCanonicalValues(raw[i], value));
  if (object(canonical)) return object(raw) && keys(canonical).every(key =>
    Object.hasOwn(raw, key) && carriesCanonicalValues(raw[key], canonical[key]));
  return Object.is(raw, canonical);
}

export function readSettingsReceipt(raw: unknown, patch?: UpdateSettingsRequest): AppSettings | null {
  const parsed = AppSettingsSchema.safeParse(raw);
  if (!parsed.success || !carriesCanonicalValues(raw, parsed.data)) return null;
  // Reject ambiguous replacement identities, but an older already-persisted
  // unrelated collection must not prevent reading or editing scalar settings.
  if (patch?.mcpServers !== undefined) {
    const ids = parsed.data.mcpServers.map(server => server.id);
    if (ids.some(id => !id.trim()) || new Set(ids).size !== ids.length) return null;
  }
  return parsed.data;
}

const mergedSections = new Set(['appearance', 'network', 'canvas', 'roleModels', 'assistantRouting', 'guardrails']);

/** Validate exactly requested leaves; replacement collections/maps are exact
 * in their entirety, not subset matches. */
export function settingsAcknowledgePatch(settings: AppSettings, patch: UpdateSettingsRequest): boolean {
  const parsed = UpdateSettingsRequestSchema.safeParse(patch);
  if (!parsed.success) return false;
  for (const [key, expected] of Object.entries(parsed.data)) {
    if (expected === undefined) continue;
    const actual = settings[key as keyof AppSettings];
    if (mergedSections.has(key) && object(expected)) {
      if (!object(actual)) return false;
      const actualFields: Record<string, unknown> = actual, expectedFields: Record<string, unknown> = expected;
      if (!keys(expectedFields).every(field => settingsDataEqual(actualFields[field], expectedFields[field]))) return false;
    } else if (!settingsDataEqual(actual, expected)) return false;
  }
  return true;
}

export function replaySettingsIntents(base: AppSettings | null, intents: readonly QueuedSettingsIntent[]): AppSettings | null {
  let visible = base;
  for (const intent of intents) {
    if (!visible) break;
    const patch = buildSettingsIntent(intent, visible);
    if (patch) visible = applySettingsPatch(visible, patch);
  }
  return visible;
}

export function resetPreferencesPatch(base: AppSettings): UpdateSettingsRequest {
  const defaults = AppSettingsSchema.parse({});
  return { locale: defaults.locale, filePickerProvider: defaults.filePickerProvider,
    appearance: defaults.appearance, network: defaults.network, keybindings: defaults.keybindings,
    keymap: base.keymap.macros === undefined ? defaults.keymap : { ...defaults.keymap, macros: base.keymap.macros },
    keybindingTapIntervalMs: defaults.keybindingTapIntervalMs };
}
