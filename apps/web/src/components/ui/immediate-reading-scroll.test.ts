import { describe, expect, it } from 'vitest';
import { immediateReadingScrollDestination } from './immediate-reading-scroll';

const geometry = { clientWidth: 340, clientHeight: 240, scrollWidth: 1300, scrollHeight: 820, scrollLeft: 100, scrollTop: 160 };
const key = (value: string, fields: Partial<Parameters<typeof immediateReadingScrollDestination>[0]> = {}) => ({
  key: value, keyCode: 0, isComposing: false, getModifierState: () => false,
  defaultPrevented: false, cancelable: true, repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...fields,
});
describe('explicit reading viewport keyboard ownership', () => {
  it('moves a symmetric CSS-pixel step and one overlapped page; Home/End are vertical', () => {
    const destination = (value: string) => immediateReadingScrollDestination(key(value), true, 'both', geometry);
    expect(destination('ArrowLeft')).toEqual({ left: 60, top: 160 });
    expect(destination('ArrowRight')).toEqual({ left: 140, top: 160 });
    expect(destination('ArrowUp')).toEqual({ left: 100, top: 120 });
    expect(destination('ArrowDown')).toEqual({ left: 100, top: 200 });
    expect(destination('PageUp')).toEqual({ left: 100, top: 0 });
    expect(destination('PageDown')).toEqual({ left: 100, top: 370 });
    expect(destination(' ')).toEqual({ left: 100, top: 370 });
    expect(destination('Home')).toEqual({ left: 100, top: 0 });
    expect(destination('End')).toEqual({ left: 100, top: 580 });
  });
  it('uses fresh geometry for every rapid key and clamps both physical ends without a later correction', () => {
    let position = { ...geometry, scrollLeft: 935, scrollTop: 565 };
    const press = (value: string, repeat = false) => {
      const next = immediateReadingScrollDestination(key(value, { repeat }), true, 'both', position)!;
      position = { ...position, scrollLeft: next.left, scrollTop: next.top };
      return next;
    };
    expect(press('ArrowRight')).toEqual({ left: 960, top: 565 });
    expect(press('ArrowRight', true)).toEqual({ left: 960, top: 565 });
    expect(press('ArrowLeft')).toEqual({ left: 920, top: 565 });
    expect(press('ArrowDown')).toEqual({ left: 920, top: 580 });
    expect(press('ArrowUp')).toEqual({ left: 920, top: 540 });
    expect(press('ArrowUp', true)).toEqual({ left: 920, top: 500 });
    expect(immediateReadingScrollDestination(key('ArrowLeft'), true, 'both', { ...position, scrollLeft: 1 })?.left).toBe(0);
    expect(immediateReadingScrollDestination(key('ArrowLeft'), true, 'horizontal', { ...position, scrollLeft: -940 }, 'rtl')?.left).toBe(-960);
    expect(immediateReadingScrollDestination(key('ArrowRight'), true, 'horizontal', { ...position, scrollLeft: -1 }, 'rtl')?.left).toBe(0);
  });
  it('passes descendant focus, modified, IME, already claimed, non-cancellable and unrelated keys through', () => {
    expect(immediateReadingScrollDestination(key('ArrowRight'), false, 'both', geometry)).toBeUndefined();
    expect(immediateReadingScrollDestination(key('ArrowRight'), true, 'vertical', geometry)).toBeUndefined();
    expect(immediateReadingScrollDestination(key('End'), true, 'horizontal', geometry)).toBeUndefined();
    expect(immediateReadingScrollDestination(key('ArrowRight'), true, undefined, geometry)).toBeUndefined();
    for (const k of ['Tab', 'Enter', 'Escape', 'a', 'F8', 'Backspace']) {
      expect(immediateReadingScrollDestination(key(k), true, 'both', geometry)).toBeUndefined();
    }
    for (const fields of [
      { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
      { isComposing: true }, { keyCode: 229 }, { getModifierState: () => true },
      { defaultPrevented: true }, { cancelable: false },
    ]) {
      expect(immediateReadingScrollDestination(key('ArrowRight', fields), true, 'both', geometry)).toBeUndefined();
    }
  });
});
