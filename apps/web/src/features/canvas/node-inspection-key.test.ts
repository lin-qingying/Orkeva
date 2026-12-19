import { describe, expect, it } from 'vitest';
import { getNodeInspectionFocusStep, invalidatesInspectionOrigin, isNodeInspectionKey, isSameNodeInspectionGraph, nodeInspectionAriaLabels } from './node-inspection-key';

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


describe('node inspector focus readiness', () => {
  it('does not give up on a ready origin when rendering delays the first frame', () => {
    expect(getNodeInspectionFocusStep(16, true)).toBe('restore');
    expect(getNodeInspectionFocusStep(780, true)).toBe('restore');
  });

  it('waits for short structural measurement but never waits indefinitely for a hidden node', () => {
    expect(getNodeInspectionFocusStep(16, false)).toBe('wait');
    expect(getNodeInspectionFocusStep(649, false)).toBe('wait');
    expect(getNodeInspectionFocusStep(650, false)).toBe('expire');
    expect(getNodeInspectionFocusStep(780, false)).toBe('expire');
  });

  it('does not return to a ready origin after the hard expiry', () => {
    expect(getNodeInspectionFocusStep(1499, true)).toBe('restore');
    expect(getNodeInspectionFocusStep(1500, true)).toBe('expire');
    expect(getNodeInspectionFocusStep(2000, false)).toBe('expire');
  });
});


describe('node inspector graph identity', () => {
  const opened = { id: 'graph_A', createdAt: 12 };
  it('allows ordinary changes in the same graph generation', () => {
    const patched = { ...opened, updatedAt: 14 };
    expect(isSameNodeInspectionGraph(patched, opened)).toBe(true);
  });

  it('invalidates a graph reset even when the task and graph IDs are reused', () => {
    expect(isSameNodeInspectionGraph({ ...opened, createdAt: 15 }, opened)).toBe(false);
    expect(isSameNodeInspectionGraph({ ...opened, id: 'graph_B' }, opened)).toBe(false);
    expect(isSameNodeInspectionGraph(null, opened)).toBe(false);
  });
});

describe('ownership of the keyboard inspection origin', () => {
  it('allows opening from a different selection but retires the origin on unrelated dismissal or navigation', () => {
    expect(invalidatesInspectionOrigin('a', false, 'b', 'a')).toBe(false);
    expect(invalidatesInspectionOrigin('a', false, 'a', null)).toBe(true);
    expect(invalidatesInspectionOrigin('a', false, 'a', 'b')).toBe(true);
  });

  it('preserves a deliberate close only through deselection and unrelated store updates', () => {
    expect(invalidatesInspectionOrigin('a', true, 'a', null)).toBe(false);
    expect(invalidatesInspectionOrigin('a', true, null, null)).toBe(false);
    expect(invalidatesInspectionOrigin('a', true, null, 'a')).toBe(true);
    expect(invalidatesInspectionOrigin('a', true, 'a', 'b')).toBe(true);
  });
});
