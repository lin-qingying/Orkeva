import type { ModelPricing } from '@orkeva/shared';

/** Model pricing is denominated in its own reported currency.
 * This is formatting only: do not perform exchange conversion or apply rates here. */
export function formatModelPrice(value: number | undefined, currency?: ModelPricing['currency'], fractionDigits?: number): string {
  if (value === undefined) return '—';
  const symbol = currency === 'CNY' ? '¥' : '$';
  return symbol + (fractionDigits === undefined ? String(value) : value.toFixed(fractionDigits));
}
