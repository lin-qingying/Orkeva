import type { ProviderModelEntry } from '@orkeva/shared';
import type { apiClient } from '../../services/api-client';

export type CatalogModelDraftFact = NonNullable<
  Awaited<ReturnType<typeof apiClient.lookupCatalogModel>>['fact']
>;

function equalValue(left: unknown, right: unknown): boolean {
  return Object.is(left, right) || (Array.isArray(left) && Array.isArray(right) &&
    left.length === right.length && left.every((value, index) => Object.is(value, right[index])));
}

function mergeUnchanged<T extends object>(
  current: T, opening: T, supplied: Partial<T>, keys: readonly (keyof T)[],
): T {
  let result = current;
  for (const key of keys) {
    if (supplied[key] == null || !equalValue(current[key], opening[key]) || equalValue(current[key], supplied[key])) continue;
    result = { ...result, [key]: supplied[key] };
  }
  return result;
}

/** A catalog response may fill untouched facts, never restore the draft from before the request. */
export function mergeCatalogModelDraft(
  current: ProviderModelEntry, opening: ProviderModelEntry, fact: CatalogModelDraftFact,
): ProviderModelEntry {
  if (current.id !== opening.id) return current;
  const identity = mergeUnchanged(current, opening, {
    displayName: fact.displayName || undefined,
    family: fact.family || undefined,
    releaseDate: fact.releaseDate || undefined,
  }, ['displayName', 'family', 'releaseDate']);
  const modalities = mergeUnchanged(current.modalities, opening.modalities, fact.modalities, ['input', 'output']);
  const capabilities = mergeUnchanged(current.capabilities, opening.capabilities, fact.capabilities, [
    'reasoning', 'toolCall', 'structuredOutput', 'attachment', 'promptCache', 'webSearch', 'temperature',
  ]);
  let reasoningConfig = mergeUnchanged(current.reasoningConfig, opening.reasoningConfig, fact.reasoningConfig, [
    'supportedEfforts', 'defaultEffort', 'budgetTokens',
  ]);
  if (reasoningConfig.defaultEffort && !reasoningConfig.supportedEfforts.includes(reasoningConfig.defaultEffort)) {
    const localDefault = current.reasoningConfig.defaultEffort;
    if (localDefault && reasoningConfig.defaultEffort === localDefault) {
      // Do not orphan an untouched/edited local default when refreshing the options.
      reasoningConfig = { ...reasoningConfig, supportedEfforts: [...reasoningConfig.supportedEfforts, localDefault] };
    } else {
      // The incoming default may not be available in the user's newer options.
      reasoningConfig = { ...reasoningConfig, defaultEffort: reasoningConfig.supportedEfforts.includes(localDefault) ? localDefault : '' };
    }
  }
  const limit = mergeUnchanged(current.limit, opening.limit, fact.limit, ['context', 'input', 'output']);

  let pricing = current.pricing;
  if (fact.pricing) {
    if (!current.pricing && !opening.pricing) pricing = fact.pricing;
    else if (current.pricing && opening.pricing) {
      const amounts = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const;
      if (current.pricing.currency === fact.pricing.currency) {
        pricing = mergeUnchanged(current.pricing, opening.pricing, fact.pricing, amounts);
      } else {
        const [latest, before] = [current.pricing, opening.pricing];
        // Exchange the whole unchanged price together, never combine amounts
        // across currencies when the user edited any of the old price.
        if (([...amounts, 'currency', 'source', 'overridden'] as const).every(key =>
          equalValue(latest[key], before[key]))) pricing = fact.pricing;
      }
    }
  }
  if (identity === current && modalities === current.modalities && capabilities === current.capabilities &&
      reasoningConfig === current.reasoningConfig && limit === current.limit && pricing === current.pricing) return current;
  return { ...identity, modalities, capabilities, reasoningConfig, limit, pricing, metadataSource: 'catalog' };
}
