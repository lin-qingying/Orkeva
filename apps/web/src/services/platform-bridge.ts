/**
 * PlatformBridge abstracts desktop-shell capabilities (Clipboard, External IDE URI,
 * future Tauri 2 / Electron native window controls) so UI components stay platform-agnostic.
 */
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

  openInExternalIde: (absolutePath: string, editor: 'vscode' | 'cursor' = 'vscode') => {
    const normalized = absolutePath.replace(/\\/g, '/');
    const scheme = editor === 'cursor' ? 'cursor://file/' : 'vscode://file/';
    window.open(`${scheme}${encodeURI(normalized)}`, '_blank', 'noopener');
  },
};
