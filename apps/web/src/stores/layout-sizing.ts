export const sidebarSize = { min: 216, max: 340, initial: 252, step: 8 };
export const dockedChatPercent = { min: 24, max: 76, initial: 50, step: 1 };

export interface PaneRange { min: number; max: number; initial: number }

export function boundedPaneSize(value: number, range: PaneRange): number {
  return Math.max(range.min, Math.min(range.max, Number.isFinite(value) ? value : range.initial));
}
