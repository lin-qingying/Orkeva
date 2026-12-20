let shortcutCaptureActive = false;

/**
 * Marks that the keybindings settings page is recording a shortcut.
 * Global Escape/closing handlers must yield while this is true.
 */
export function setShortcutCaptureActive(active: boolean): void {
  shortcutCaptureActive = active;
}

export function isShortcutCaptureActive(): boolean {
  return shortcutCaptureActive;
}
