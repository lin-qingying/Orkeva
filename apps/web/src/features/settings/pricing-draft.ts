import { editableModelPricingFields as editablePriceFields, type ModelPricing, type ModelPricingMutationRequest } from '@orkeva/shared';

export { editablePriceFields };
export type EditablePriceField = typeof editablePriceFields[number];
type PriceCell = { text: string; badInput: boolean };
export type PriceCells = Record<EditablePriceField, PriceCell>;

export function createPriceCells(pricing: ModelPricing | null): PriceCells {
  const cell = (value?: number): PriceCell => ({ text: value === undefined ? '' : String(value), badInput: false });
  return { input: cell(pricing?.input), output: cell(pricing?.output), cacheRead: cell(pricing?.cacheRead), cacheWrite: cell(pricing?.cacheWrite) };
}

export type PricingDraftResult =
  | { kind: 'invalid'; field: EditablePriceField }
  | { kind: 'unchanged' }
  | { kind: 'manual'; expectedCurrency: ModelPricing['currency']; changes: Partial<Record<EditablePriceField, { expected: number | null; value: number | null }>> };

export function preparePricingDraft(opening: ModelPricing | null, cells: PriceCells): PricingDraftResult {
  const changes: Extract<PricingDraftResult, { kind: 'manual' }>['changes'] = {};
  for (const field of editablePriceFields) {
    const { text, badInput } = cells[field];
    const raw = text.trim();
    const value = raw === '' ? null : Number(raw);
    // Browsers expose incomplete number edits as a blank value with badInput.
    // That is not the deliberate clear action represented by null.
    if (badInput || (value !== null && (!/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(value) || value < 0))) {
      return { kind: 'invalid', field };
    }
    const expected = opening?.[field] ?? null;
    if (expected !== value) changes[field] = { expected, value };
  }
  return Object.keys(changes).length
    ? { kind: 'manual', expectedCurrency: opening?.currency ?? 'USD', changes }
    : { kind: 'unchanged' };
}

/** Keep fields changed after Submit; only rebase their opening values and untouched controls. */
export function rebasePriceCells(submitted: PriceCells, latest: PriceCells, saved: ModelPricing | null): PriceCells {
  const next = createPriceCells(saved);
  for (const field of editablePriceFields) {
    if (latest[field].text !== submitted[field].text || latest[field].badInput !== submitted[field].badInput) {
      next[field] = latest[field];
    }
  }
  return next;
}


/** Restore only validated fields actually sent, never a later raw editor buffer. */
export function restoreSubmittedPriceCells(
  authority: ModelPricing | null, operation: Extract<ModelPricingMutationRequest['operation'], { kind: 'manual' }>,
): PriceCells {
  const cells = createPriceCells(authority);
  if ((authority?.currency ?? 'USD') !== operation.expectedCurrency) return cells;
  for (const field of editablePriceFields) {
    const submitted = operation.changes[field];
    if (submitted) cells[field] = { text: submitted.value === null ? '' : String(submitted.value), badInput: false };
  }
  return cells;
}
