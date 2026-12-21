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

let workbenchShortcutSuspensions = 0;

/** Skip workbench dispatch inside a shortcut editor without intercepting ordinary UI keys. */
export function suspendWorkbenchShortcutInput(): () => void {
  workbenchShortcutSuspensions++;
  let suspended = true;
  return () => {
    if (!suspended) return;
    suspended = false;
    workbenchShortcutSuspensions--;
  };
}

export function isWorkbenchShortcutInputSuspended(): boolean {
  return workbenchShortcutSuspensions > 0;
}
