/**
 * PlatformBridge abstracts desktop-shell capabilities (Clipboard, External IDE URI,
 * future Tauri 2 / Electron native window controls) so UI components stay platform-agnostic.
 */
type ExternalEditor = 'vscode' | 'cursor';

/**
 * Both supported editors use <scheme>://file/<absolute path>.
 * The authority is always "file", including for network shares; only the
 * path's separators and an absolute Windows drive designator are URI syntax.
 * Do not infer a line/column from filename data or normalize POSIX backslashes.
 */
export function externalIdeUri(absolutePath: string, editor: ExternalEditor = 'vscode'): string | null {
  if (editor !== 'vscode' && editor !== 'cursor') return null;
  if (absolutePath.includes('\0')) return null;

  const drive = /^[A-Za-z]:[\\/]/.test(absolutePath);
  const unc = absolutePath.startsWith('\\\\');
  if (!drive && !unc && !absolutePath.startsWith('/')) return null;

  const path = drive
    ? '/' + absolutePath.replace(/\\/g, '/')
    : unc ? absolutePath.replace(/\\/g, '/') : absolutePath;
  try {
    const encoded = path.split('/').map((segment, index) =>
      drive && index === 1 ? segment : encodeURIComponent(segment)).join('/');
    return `${editor}://file${encoded}`;
  } catch {
    // A malformed Unicode string is not a usable filesystem path.
    return null;
  }
}

export const platformBridge = {
  isNativeDesktop: () =>
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI__?: unknown; electronAPI?: unknown }).__TAURI__ ||
      (window as unknown as { electronAPI?: unknown }).electronAPI),

  copyText: async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },

  openInExternalIde: (absolutePath: string, editor: ExternalEditor = 'vscode') => {
    const uri = externalIdeUri(absolutePath, editor);
    if (uri !== null) window.open(uri, '_blank', 'noopener');
  },
};
