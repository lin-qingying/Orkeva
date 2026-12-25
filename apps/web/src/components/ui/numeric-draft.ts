/** A native number input exposes incomplete edits (for example 2e) as an
 * empty value with badInput. An intentionally empty value is different. */
export type NumericDraft = Readonly<{ text: string; badInput: boolean }>;
export type IntegerRules = { min: number; max: number; optional?: boolean };
export type IntegerResult = { valid: false } | { valid: true; value: number | undefined };

export function numericDraft(value: number | undefined): NumericDraft {
  return { text: value === undefined ? '' : String(value), badInput: false };
}

export function parseIntegerDraft({ text, badInput }: NumericDraft, rules: IntegerRules): IntegerResult {
  if (badInput) return { valid: false };
  if (text === '') return rules.optional ? { valid: true, value: undefined } : { valid: false };
  // Match complete decimal/scientific notation accepted by native number
  // inputs; do not coerce whitespace, hexadecimal, or partial exponents.
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return { valid: false };
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < rules.min || number > rules.max) return { valid: false };
  return { valid: true, value: number };
}
