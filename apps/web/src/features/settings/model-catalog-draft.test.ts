import { ProviderModelEntrySchema } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { mergeCatalogModelDraft, type CatalogModelDraftFact } from './model-catalog-draft';

const opening = ProviderModelEntrySchema.parse({
  id: 'local-model', displayName: 'Configured alias', maker: 'Configured maker', family: 'Configured family',
  modalities: { input: ['text'], output: ['text'] },
  reasoningConfig: { supportedEfforts: ['low'], defaultEffort: 'low', budgetTokens: 5000 },
  limit: { context: 40000, input: 28000, output: 8000 },
  pricing: { input: 1, output: 2, currency: 'USD', source: 'manual', overridden: true },
});
const catalogSource = ProviderModelEntrySchema.parse({
  id: 'catalog/model', displayName: 'Catalog alias', releaseDate: '2026-06',
  modalities: { input: ['text', 'video'], output: ['text', 'image'] },
  capabilities: { reasoning: true, structuredOutput: true, webSearch: true },
  reasoningConfig: { supportedEfforts: ['low', 'high'], defaultEffort: 'high', budgetTokens: 6000 },
  limit: { context: 60000, output: 14000 },
});
const fact: CatalogModelDraftFact = catalogSource;

describe('delayed catalog updates in an open model editor', () => {
  it('merges untouched facts leaf-by-leaf without replacing newer edits or clearing omitted values', async () => {
    let reply!: (fact: CatalogModelDraftFact) => void;
    let current = opening;
    const update = new Promise<CatalogModelDraftFact>(resolve => { reply = resolve; })
      .then(response => { current = mergeCatalogModelDraft(current, opening, response); });
    current = {
      ...current, maker: 'New user maker', displayName: 'New user alias',
      modalities: { ...current.modalities, input: ['text', 'pdf'] },
      capabilities: { ...current.capabilities, toolCall: false },
      reasoningConfig: { ...current.reasoningConfig, budgetTokens: 9000 },
      limit: { ...current.limit, context: 50000 },
    };
    reply(fact);
    await update;
    expect(current).toMatchObject({
      id: 'local-model', maker: 'New user maker', displayName: 'New user alias', family: 'Configured family',
      releaseDate: '2026-06', metadataSource: 'catalog',
      modalities: { input: ['text', 'pdf'], output: ['text', 'image'] },
      capabilities: { reasoning: true, toolCall: false, structuredOutput: true, webSearch: true },
      reasoningConfig: { supportedEfforts: ['low', 'high'], defaultEffort: 'high', budgetTokens: 9000 },
      limit: { context: 50000, input: 28000, output: 14000 },
      pricing: { input: 1, output: 2, currency: 'USD', source: 'manual', overridden: true },
    });
    expect(opening.maker).toBe('Configured maker');
    expect(fact.id).toBe('catalog/model');
  });

  it('does not retarget another model and preserves a newer selection before applying related options', () => {
    const other = { ...opening, id: 'different-model' };
    expect(mergeCatalogModelDraft(other, opening, fact)).toBe(other);
    const current = { ...opening, reasoningConfig: { supportedEfforts: ['local'], defaultEffort: 'local' } };
    expect(mergeCatalogModelDraft(current, opening, fact).reasoningConfig)
      .toEqual({ supportedEfforts: ['local'], defaultEffort: 'local' });
  });

  it('keeps pricing currencies together, and never revives a user-cleared value', () => {
    const catalogPricing = { input: 7, currency: 'USD', source: 'catalog', overridden: false } as const;
    const initial = { ...opening, pricing: { ...opening.pricing!, currency: 'CNY' as const } };
    const current = { ...initial, limit: { ...opening.limit, output: undefined } };
    const response = { ...fact, pricing: catalogPricing };
    const result = mergeCatalogModelDraft(current, initial, response);
    expect(result.pricing).toBe(catalogPricing);
    expect(result.pricing?.output).toBeUndefined();
    expect(result.limit).toEqual({ context: 60000, input: 28000, output: undefined });

    const changed = { ...current, pricing: { ...current.pricing, output: 9 } };
    expect(mergeCatalogModelDraft(changed, initial, response).pricing).toBe(changed.pricing);
  });
});
