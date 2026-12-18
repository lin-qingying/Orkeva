type CanvasKey = Pick<KeyboardEvent,
  'key' | 'repeat' | 'isComposing' | 'defaultPrevented' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>;

export function isNodeInspectionKey(event: CanvasKey): boolean {
  return event.key === 'Enter' && !event.repeat && !event.isComposing && !event.defaultPrevented &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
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
