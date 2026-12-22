let shortcutCaptureActive = false;
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
export function subscribeShortcutInputBoundary(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Marks that the keybindings settings page is recording a shortcut.
 * Global Escape/closing handlers must yield while this is true.
 */
export function setShortcutCaptureActive(active: boolean): void {
  if (shortcutCaptureActive === active) return;
  shortcutCaptureActive = active;
  changed();
}

export function isShortcutCaptureActive(): boolean {
  return shortcutCaptureActive;
}

let workbenchShortcutSuspensions = 0;

/** Skip workbench dispatch inside a shortcut editor without intercepting ordinary UI keys. */
export function suspendWorkbenchShortcutInput(): () => void {
  workbenchShortcutSuspensions++;
  if (workbenchShortcutSuspensions === 1) changed();
  let suspended = true;
  return () => {
    if (!suspended) return;
    suspended = false;
    workbenchShortcutSuspensions--;
    if (workbenchShortcutSuspensions === 0) changed();
  };
}

export function isWorkbenchShortcutInputSuspended(): boolean {
  return workbenchShortcutSuspensions > 0;
}
