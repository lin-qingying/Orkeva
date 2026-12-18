import { describe, expect, it } from 'vitest';
import { isNodeInspectionKey, nodeInspectionAriaLabels } from './node-inspection-key';

const enter = {
  key: 'Enter', repeat: false, isComposing: false, defaultPrevented: false,
  altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
};

describe('canvas keyboard node inspection', () => {
  it('accepts a plain Enter', () => {
    expect(isNodeInspectionKey(enter)).toBe(true);
  });

  it.each([' ', 'Escape', 'ArrowDown', 'Delete'])('does not claim %s', (key) => {
    expect(isNodeInspectionKey({ ...enter, key })).toBe(false);
  });

  it.each([
    'repeat', 'isComposing', 'defaultPrevented', 'altKey', 'ctrlKey', 'metaKey', 'shiftKey',
  ] as const)('leaves %s to native or existing handlers', (flag) => {
    expect(isNodeInspectionKey({ ...enter, [flag]: true })).toBe(false);
  });
});

describe('canvas node screen-reader help', () => {
  it.each([
    ['en-US', ['Press Enter to inspect this node.', 'Hold Space', 'arrow keys', 'When Escape closes the details']],
    ['zh-CN', ['按 Enter 查看节点详情。', '按住空格', '方向键', '若 Escape 关闭详情']],
  ] as const)('configures the keyboard-enabled React Flow description in %s', (locale, phrases) => {
    const description = nodeInspectionAriaLabels[locale]['node.a11yDescription.keyboardDisabled'];
    for (const phrase of phrases) expect(description).toContain(phrase);
    expect(description).not.toContain('enter or space to select');
  });
});
