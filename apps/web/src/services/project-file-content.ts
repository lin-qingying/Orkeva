/** A malformed or mismatched receipt is a failed read, not an empty file. */
export function readProjectFileContent(value: unknown, path: string): string {
  if (value === null || typeof value !== 'object') throw new Error('Invalid file preview response');
  const receipt = value as { path?: unknown; content?: unknown };
  if (receipt.path !== path || typeof receipt.content !== 'string') throw new Error('Invalid file preview response');
  return receipt.content;
}
