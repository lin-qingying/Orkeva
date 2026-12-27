import { describe, expect, it } from 'vitest';
import { formatModelPrice } from './model-price-display';

describe('model price display', () => {
  it('formats the same raw value in its reported currency without conversion', () => {
    expect(formatModelPrice(2, 'CNY')).toBe('¥2');
    expect(formatModelPrice(8, 'USD')).toBe('$8');
    expect(formatModelPrice(0, 'CNY')).toBe('¥0');
    expect(formatModelPrice(0.0125, 'CNY')).toBe('¥0.0125');
    expect(formatModelPrice(0)).toBe('$0');
    expect(formatModelPrice(undefined, 'CNY')).toBe('—');
  });
  it('honors the caller’s existing display precision for provider-adjusted table prices', () => {
    expect(formatModelPrice(0, 'CNY', 3)).toBe('¥0.000');
    expect(formatModelPrice(6.25, 'USD', 2)).toBe('$6.25');
  });
});
