/** A malformed or mismatched receipt is a failed read, not an empty file. */
export function readProjectFilePreview(value: unknown, path: string) {
  if (value === null || typeof value !== 'object') throw new Error('Invalid file preview response');
  const receipt = value as { path?: unknown; content?: unknown; truncated?: unknown };
  if (receipt.path !== path || typeof receipt.content !== 'string' ||
      (receipt.truncated !== undefined && typeof receipt.truncated !== 'boolean')) throw new Error('Invalid file preview response');
  return {content: receipt.content, truncated: receipt.truncated === true};
}
