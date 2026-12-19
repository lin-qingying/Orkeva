import type { Graph } from '@orkeva/shared';

type CanvasKey = Pick<KeyboardEvent,
  'key' | 'repeat' | 'isComposing' | 'defaultPrevented' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>;

export function isNodeInspectionKey(event: CanvasKey): boolean {
  return event.key === 'Enter' && !event.repeat && !event.isComposing && !event.defaultPrevented &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export type NodeInspectionGraphIdentity = Pick<Graph, 'id' | 'createdAt'>;

export function isSameNodeInspectionGraph(
  current: NodeInspectionGraphIdentity | null,
  opened: NodeInspectionGraphIdentity,
): boolean {
  return current?.id === opened.id && current.createdAt === opened.createdAt;
}

// An explicit dismissal briefly owns the transition to no selection. Never carry
// its pending focus return through a later selection (even of the same node).
export function invalidatesInspectionOrigin(nodeId: string, returning: boolean, before: string | null, after: string | null) {
  return before !== after && (returning ? after !== null : after !== nodeId);
}

// Briefly wait for React Flow to remeasure. If the first usable frame is delayed by work,
// a ready origin can still receive focus, but never after the hard expiry.
export function getNodeInspectionFocusStep(elapsedMs: number, isReady: boolean): 'restore' | 'wait' | 'expire' {
  if (elapsedMs >= 1500) return 'expire';
  if (isReady) return 'restore';
  return elapsedMs < 650 ? 'wait' : 'expire';
}

// In the pinned React Flow version the keyboard-enabled description uses this key.
const enabledDescription = 'node.a11yDescription.keyboardDisabled';

export const nodeInspectionAriaLabels = {
  'zh-CN': {
    [enabledDescription]: '按 Enter 查看节点详情。按住空格并拖动可平移画布。若已选节点有焦点，可用方向键移动它。若 Escape 关闭详情，焦点可返回原节点。',
  },
  'en-US': {
    [enabledDescription]: 'Press Enter to inspect this node. Hold Space while dragging to pan the canvas. Use the arrow keys to move a selected node while it has focus. When Escape closes the details, focus can return to the node.',
  },
};
