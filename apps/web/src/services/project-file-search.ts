/** Reject partial/malformed success receipts instead of presenting them as an
 * empty repository. Final file selection still uses the project chooser. */
export function readProjectFileSearch(value: unknown): string[] {
  const files = value && typeof value === 'object' && 'files' in value ? value.files : undefined;
  if (!Array.isArray(files) || files.some(file => typeof file !== 'string' || !file.trim())) {
    throw new Error('Invalid project file search receipt');
  }
  return [...new Set(files as string[])];
}
