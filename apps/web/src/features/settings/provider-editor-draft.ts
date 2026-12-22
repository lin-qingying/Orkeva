import type { ProviderConfig } from '@orkeva/shared';

export type ProviderRawNumbers = {
  timeoutInput: string;
  concurrencyInput: string;
  retriesInput: string;
  weightInputs: Record<string, string>;
};

export function equalProviderDraft(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => equalProviderDraft(value, right[index]));
  }
  if (left === null || typeof left !== 'object' || right === null || typeof right !== 'object') return false;
  const l = left as Record<string, unknown>;
  const r = right as Record<string, unknown>;
  return [...new Set([...Object.keys(l), ...Object.keys(r)])].every(key =>
    equalProviderDraft(Object.hasOwn(l, key) ? l[key] : undefined, Object.hasOwn(r, key) ? r[key] : undefined));
}

export function isCompleteProviderNumber(raw: string): boolean {
  return raw.trim() !== '' && Number.isFinite(Number(raw));
}

export function hasInvalidProviderNumbers(draft: ProviderConfig, raw: ProviderRawNumbers): boolean {
  return [raw.timeoutInput, raw.concurrencyInput, raw.retriesInput, ...draft.keys.flatMap(key =>
    raw.weightInputs[key.id] === undefined ? [] : [raw.weightInputs[key.id]!])]
    .some(value => !isCompleteProviderNumber(value));
}

export function boundedProviderInt(raw: string, fallback: number, minimum: number, maximum: number) {
  const parsed = isCompleteProviderNumber(raw) ? Number(raw) : NaN;
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, Math.round(parsed))) : fallback;
}

export function prepareProviderDraft(draft: ProviderConfig, raw: ProviderRawNumbers): ProviderConfig {
  return {
    ...draft,
    timeoutMs: boundedProviderInt(raw.timeoutInput, draft.timeoutMs, 5000, 300000),
    maxConcurrency: boundedProviderInt(raw.concurrencyInput, draft.maxConcurrency, 1, 64),
    maxRetries: boundedProviderInt(raw.retriesInput, draft.maxRetries, 0, 5),
    keys: draft.keys.map(key => raw.weightInputs[key.id] === undefined ? key
      : { ...key, weight: boundedProviderInt(raw.weightInputs[key.id]!, key.weight, 1, 100) }),
  };
}

function rebaseValue(before: unknown, latest: unknown, saved: unknown): unknown {
  if (equalProviderDraft(before, latest)) return saved;
  if (before !== null && latest !== null && saved !== null && typeof before === 'object' &&
      typeof latest === 'object' && typeof saved === 'object' &&
      !Array.isArray(before) && !Array.isArray(latest) && !Array.isArray(saved)) {
    const b = before as Record<string, unknown>, l = latest as Record<string, unknown>, s = saved as Record<string, unknown>;
    return Object.fromEntries([...new Set([...Object.keys(l), ...Object.keys(s)])].flatMap(key => {
      // Use own properties only: custom headers are author-provided names.
      const value = rebaseValue(Object.hasOwn(b, key) ? b[key] : undefined,
        Object.hasOwn(l, key) ? l[key] : undefined, Object.hasOwn(s, key) ? s[key] : undefined);
      return value === undefined ? [] : [[key, value]];
    }));
  }
  return latest;
}

function rebaseRows<T extends { id: string }>(before: T[], latest: T[], saved: T[]): T[] {
  const originals = new Map(before.map(row => [row.id, row]));
  const acknowledgements = new Map(saved.map(row => [row.id, row]));
  const surviving = latest.flatMap(row => {
    const original = originals.get(row.id);
    if (!original) return [row];
    const acknowledged = acknowledgements.get(row.id);
    if (!acknowledged) return equalProviderDraft(original, row) ? [] : [row];
    return [rebaseValue(original, row, acknowledged) as T];
  });
  const currentIds = new Set(latest.map(row => row.id));
  return [...surviving, ...saved.filter(row => !originals.has(row.id) && !currentIds.has(row.id))];
}

export function rebaseProviderDraft(before: ProviderConfig, latest: ProviderConfig, saved: ProviderConfig): ProviderConfig {
  return {
    ...rebaseValue(before, latest, saved) as ProviderConfig,
    id: saved.id,
    priceRate: saved.priceRate,
    keys: rebaseRows(before.keys, latest.keys, saved.keys),
    models: rebaseRows(before.models, latest.models, saved.models),
  };
}
