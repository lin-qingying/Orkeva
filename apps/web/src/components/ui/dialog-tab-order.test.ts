import { describe, expect, it } from 'vitest';
import { actionableDialogTabStops, dialogFrameBoundaries, isActionableDialogFocusTarget, nativeDialogTabStops } from './dialog-tab-order';

function fixture(name: string, options: { tab?: number; disabled?: boolean; ariaDisabled?: boolean; inert?: boolean; hidden?: boolean; gone?: boolean; visibility?: string; guard?: boolean; tag?: string } = {}) {
  const { tab = 0, disabled = false, ariaDisabled = false, inert = false, hidden = false, gone = false, visibility = 'visible', guard = false, tag = 'BUTTON' } = options;
  return {
    name, tabIndex: tab, isConnected: !gone, tagName: tag,
    hasAttribute: (attribute: string) => attribute === 'data-dialog-tab-boundary' && guard,
    closest: () => inert || hidden ? {} : null,
    getClientRects: () => hidden ? [] : [{}],
    matches: (selector: string) => disabled || (selector.includes('aria-disabled') && ariaDisabled),
    ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility }) } },
  } as unknown as HTMLElement;
}
const panel = (items: HTMLElement[]) => ({ querySelectorAll: () => items }) as unknown as HTMLElement;
describe('dialog native sequential order', () => {
  it('retains reachable soft-disabled controls in order but never chooses them for automatic recovery', () => {
    const first = fixture('first'), disabled = fixture('native-disabled', { disabled: true }),
      explained = fixture('soft-disabled', { ariaDisabled: true }), last = fixture('last');
    const root = panel([first, disabled, explained, last]);
    expect(nativeDialogTabStops(root)).toEqual([first, explained, last]);
    expect(actionableDialogTabStops(root)).toEqual([first, last]);
    expect(isActionableDialogFocusTarget(explained)).toBe(false);
  });
  it('excludes non-sequential, invisible, inert and disconnected DOM, including negative tab indices', () => {
    const first = fixture('first'), last = fixture('last');
    const root = panel([first, fixture('programmatic only', { tab: -1 }), fixture('hidden', { hidden: true }),
      fixture('inert', { inert: true }), fixture('gone', { gone: true }), fixture('visibility hidden', { visibility: 'hidden' }), last]);
    expect(nativeDialogTabStops(root)).toEqual([first, last]);
    expect(actionableDialogTabStops(root)).toEqual([first, last]);
  });
  it('adds a native guard only at actual iframe boundaries and never treats the guard as logical focus', () => {
    const button=fixture('close'), frame=fixture('frame',{tag:'IFRAME'}), last=fixture('last'), guard=fixture('guard',{guard:true});
    expect(dialogFrameBoundaries(panel([button,frame,guard]))).toEqual({before:false,after:true});
    expect(dialogFrameBoundaries(panel([guard,frame,button]))).toEqual({before:true,after:false});
    expect(dialogFrameBoundaries(panel([button,frame,last]))).toEqual({before:false,after:false});
    expect(dialogFrameBoundaries(panel([button,fixture('hidden frame',{tag:'IFRAME',hidden:true})]))).toEqual({before:false,after:false});
    expect(nativeDialogTabStops(panel([button,frame,guard]))).toEqual([button,frame]);
    expect(actionableDialogTabStops(panel([button,frame,guard]))).toEqual([button,frame]);
    expect(isActionableDialogFocusTarget(guard)).toBe(false);
  });
  it('keeps browser sequential priority for positive tab indices before normal DOM order', () => {
    const a = fixture('a'), b = fixture('b', { tab: 2 }), c = fixture('c', { tab: 1 }), d = fixture('d', { tab: 2 });
    expect(nativeDialogTabStops(panel([a, b, c, d]))).toEqual([c, b, d, a]);
  });
});
