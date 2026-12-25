import { describe, expect, it } from 'vitest';
import { boundedPaneSize, dockedChatPercent, sidebarSize } from './layout-sizing';
import { useLayoutStore } from './layoutStore';

describe('persisted pane dimensions', () => {
  it('preserves a valid edge chosen by drag or keyboard on decode, using the same range as its control', () => {
    for (const range of [sidebarSize, dockedChatPercent]) {
      expect(boundedPaneSize(range.min, range)).toBe(range.min);
      expect(boundedPaneSize(range.max, range)).toBe(range.max);
      expect(boundedPaneSize(range.min - 1, range)).toBe(range.min);
      expect(boundedPaneSize(range.max + 1, range)).toBe(range.max);
      expect(boundedPaneSize(NaN, range)).toBe(range.initial);
    }
  });
  it('uses the same width for pointer deltas and explicit keyboard settings', () => {
    const before = useLayoutStore.getState();
    try {
      before.setAssistantDockedPercent(55);
      before.adjustAssistantDockedRatio(-50, 1000);
      expect(useLayoutStore.getState().assistantDockedRatio).toBe(0.5);
      before.setAssistantDockedPercent(100);
      expect(useLayoutStore.getState().assistantDockedRatio).toBe(dockedChatPercent.max / 100);
      before.setSidebarWidth(sidebarSize.min);
      before.adjustSidebarWidth(sidebarSize.step);
      expect(useLayoutStore.getState().sidebarWidth).toBe(sidebarSize.min + sidebarSize.step);
    } finally {
      useLayoutStore.setState({ sidebarWidth: before.sidebarWidth, assistantDockedRatio: before.assistantDockedRatio });
    }
  });
});
