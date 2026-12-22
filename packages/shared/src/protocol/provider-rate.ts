import { z } from 'zod';
import { ProviderPriceRateSchema } from '../domain/settings.js';

export const ProviderRateMutationRequestSchema = z.object({
  expected: ProviderPriceRateSchema,
  value: ProviderPriceRateSchema,
}).strict();
export type ProviderRateMutationRequest = z.infer<typeof ProviderRateMutationRequestSchema>;

export const ProviderRateMutationResponseSchema = z.object({ priceRate: ProviderPriceRateSchema }).strict();
export type ProviderRateMutationResponse = z.infer<typeof ProviderRateMutationResponseSchema>;
