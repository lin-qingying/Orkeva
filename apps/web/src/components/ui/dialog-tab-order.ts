/** Native tab navigation and programmatic recovery have different contracts.
 * An aria-disabled action may intentionally remain a native Tab stop so the
 * user can read its disabled reason. Native disabled/hidden/inert controls
 * do not take part, and positive tab indices precede ordinary DOM order. */
const focusable = [
  'button', 'a[href]', 'area[href]', 'input:not([type="hidden"])', 'select', 'textarea', 'iframe',
  'summary', '[tabindex]', '[contenteditable="true"]', '[contenteditable=""]', 'audio[controls]', 'video[controls]',
].join(', ');

export function isPresentDialogFocusTarget(node: HTMLElement) {
  return node.isConnected && !node.hasAttribute('data-dialog-tab-boundary') && !node.closest('[inert],[hidden]') && node.getClientRects().length > 0 &&
    node.ownerDocument.defaultView?.getComputedStyle(node).visibility === 'visible';
}

export function isActionableDialogFocusTarget(node: HTMLElement) {
  return isPresentDialogFocusTarget(node) && !node.matches(':disabled,[aria-disabled="true"]');
}

export function nativeDialogTabStops(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>(focusable)]
    .filter(node => node.tabIndex >= 0 && isPresentDialogFocusTarget(node) && !node.matches(':disabled'))
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
}

/** Auto-entry and focus recovery must choose a usable control, not a
 * transient disabled status. Only Tab traversal includes soft-disabled. */
export function actionableDialogTabStops(panel: HTMLElement) {
  return nativeDialogTabStops(panel).filter(isActionableDialogFocusTarget);
}

/** Native frame key events do not bubble to the parent document, even when
 * our dialog is foreground. Only an actual frame at a sequential boundary
 * needs a native focus guard at that boundary. */
export function dialogFrameBoundaries(panel: HTMLElement) {
  const tabs = nativeDialogTabStops(panel);
  return { before: tabs[0]?.tagName === 'IFRAME', after: tabs.at(-1)?.tagName === 'IFRAME' };
}
