import { z } from 'zod';
import { ModelPricingSchema, type ModelPricing } from '../domain/settings.js';

export const editableModelPricingFields = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
const numericPricingFields = [...editableModelPricingFields, 'reasoning'] as const;
const safePrice = z.number().finite().nonnegative();
const priceChange = z.object({ expected: safePrice.nullable(), value: safePrice.nullable() }).strict();
const changes = z.object({
  input: priceChange.optional(),
  output: priceChange.optional(),
  cacheRead: priceChange.optional(),
  cacheWrite: priceChange.optional(),
}).strict().refine(value => editableModelPricingFields.some(field => value[field] !== undefined), 'No price changes submitted');

// Require the currency and source of a reset snapshot rather than defaulting an
// incomplete request to a different billing unit or origin.
const pricingSnapshot = ModelPricingSchema.extend({
  input: safePrice.optional(),
  output: safePrice.optional(),
  cacheRead: safePrice.optional(),
  cacheWrite: safePrice.optional(),
  reasoning: safePrice.optional(),
  currency: ModelPricingSchema.shape.currency.removeDefault(),
  source: ModelPricingSchema.shape.source.removeDefault(),
  overridden: z.boolean(),
}).strict();
const modelId = z.string().min(1).max(1024).refine(value => value.trim().length > 0);

export const ModelPricingMutationRequestSchema = z.object({
  modelId,
  operation: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('manual'), expectedCurrency: pricingSnapshot.shape.currency, changes }).strict(),
    z.object({ kind: z.literal('reset'), expectedPricing: pricingSnapshot.nullable() }).strict(),
  ]),
}).strict();
export type ModelPricingMutationRequest = z.infer<typeof ModelPricingMutationRequestSchema>;

export const ModelPricingMutationResponseSchema = z.object({ modelId, pricing: pricingSnapshot.nullable() }).strict();
export type ModelPricingMutationResponse = z.infer<typeof ModelPricingMutationResponseSchema>;

/** Equality for optimistic concurrency and response merges, independent of object property order. */
export function sameModelPricing(a: ModelPricing | null | undefined, b: ModelPricing | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  return a.currency === b.currency && a.source === b.source && a.overridden === b.overridden &&
    numericPricingFields.every(field => a[field] === b[field]);
}

export function hasNumericModelPricing(pricing: ModelPricing): boolean {
  return numericPricingFields.some(field => safePrice.safeParse(pricing[field]).success);
}
