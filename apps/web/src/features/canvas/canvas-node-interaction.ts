import { focusedReadingScrollAxes, nativeReadingScrollKey } from '../../subsystems/keybindings/native-reading-scroll';

const nodeShell = '.react-flow__node[data-id]';
const canvasBoundary = '[data-canvas-node-interaction]';
const semanticControl = [
  'button', 'a[href]', 'input', 'textarea', 'select', 'summary', 'label',
  'audio[controls]', 'video[controls]', '[contenteditable]:not([contenteditable="false"])',
  '[role~="button"]', '[role~="link"]', '[role~="textbox"]', '[role~="searchbox"]', '[role~="switch"]',
  '[role~="checkbox"]', '[role~="radio"]', '[role~="combobox"]', '[role~="listbox"]', '[role~="option"]',
  '[role~="tab"]', '[role~="tablist"]', '[role~="menu"]', '[role~="menubar"]', '[role~="menuitem"]',
  '[role~="menuitemcheckbox"]', '[role~="menuitemradio"]', '[role~="tree"]', '[role~="treeitem"]',
  '[role~="slider"]', '[role~="spinbutton"]', '[role~="scrollbar"]', '[role~="grid"]', '[role~="gridcell"]',
].join(',');

// A plain node title/card is still a Canvas hit target. The closest control
// also handles SVG icons and descendants of a semantic custom widget.
export function isCanvasNodeControlTarget(target: EventTarget | null): target is Element {
  if (!(target instanceof Element)) return false;
  const shell = target.closest(nodeShell);
  if (!shell || target === shell) return false;
  const control = target.closest(semanticControl);
  return Boolean(control && control !== shell && shell.contains(control));
}

const canvasNodeKeys = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ', 'Escape',
]);
const temporaryMarkers = new WeakSet<Element>();

/**
 * XYFlow treats `.nokey` ancestors as native keyboard owners, but also uses
 * that class on pointer-down to exclude Shift-marquee origins. Don't put it
 * on the whole node (or on a lasting wrapper). Protect only the original
 * control target during the keys XYFlow otherwise uses for node movement or
 * selection, and do not prevent default or stop propagation.
 */
export function protectCanvasNodeControlKey(root: HTMLElement, target: EventTarget | null, key: string): boolean {
  if (!canvasNodeKeys.has(key) || !(target instanceof Element) || target.closest(canvasBoundary) !== root) return false;
  // A focused passive reading viewport is also a native key owner, but
  // only for a real overflow axis. Do not change the pointer hit/drag
  // policy or give its nested controls the viewport's scroll ownership.
  const ownsReadingKey = Boolean(target.closest(nodeShell) && target.ownerDocument.activeElement === target &&
    nativeReadingScrollKey({ key }, focusedReadingScrollAxes(target)));
  if (!isCanvasNodeControlTarget(target) && !ownsReadingKey) return false;
  const view = root.ownerDocument.defaultView;
  if (!view || target.closest('.nokey')) return true;

  target.classList.add('nokey');
  temporaryMarkers.add(target);
  // A capture microtask runs before trusted keyboard bubble listeners in
  // Chromium. Keep this operation's marker until the next browser task so
  // both React Flow's wrapper and its document keyboard listeners can see it.
  view.setTimeout(() => {
    if (temporaryMarkers.delete(target)) target.classList.remove('nokey');
  }, 0);
  return true;
}
