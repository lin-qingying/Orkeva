import { describe, expect, it } from 'vitest';
import { nativeReadingScrollGesture, nativeReadingScrollKey, shouldFollowReadingEnd } from './native-reading-scroll';
import { selectShortcutBindings } from './candidate-selection';
import { shortcutPresentationIndex } from './shortcut-presentation';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';

const bind = (id: string, combo: string): EffectiveKeybinding => ({
  id, combo, commandId: id, source: 'user', sourceRank: 5, scope: 'global', allowWithModal: true,
});
const context: WorkbenchShortcutContext = {
  values: { platform: 'linux' }, scopes: ['global'], modal: true, preview: false,
  typing: false, protectedInput: false, via: 'shortcut', readingScrollAxes: 'vertical',
};

describe('native reading viewport ownership', () => {
  it('follows a streaming tail only at its previously measured end', () => {
    expect(shouldFollowReadingEnd(undefined, 0, 1200)).toBe(true);
    expect(shouldFollowReadingEnd(1000, 600, 1200)).toBe(false);
    expect(shouldFollowReadingEnd(1000, 999, 1200)).toBe(true);
    expect(shouldFollowReadingEnd(1000, 1000, 1200)).toBe(true);
    expect(shouldFollowReadingEnd(1000, 600, 600)).toBe(true);
    expect(shouldFollowReadingEnd(0, 0, 80)).toBe(true);
  });

  it('leaves only actual native scrolling keys with the matching overflow axis', () => {
    for (const key of ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']) {
      expect(nativeReadingScrollKey({ key }, 'vertical'), key).toBe(true);
      expect(nativeReadingScrollKey({ key }, 'both'), key).toBe(true);
      expect(nativeReadingScrollKey({ key }, 'horizontal'), key).toBe(false);
      expect(nativeReadingScrollKey({ key, ctrlKey: true }, 'vertical'), key).toBe(false);
    }
    for(const key of ['ArrowLeft','ArrowRight']) {
      expect(nativeReadingScrollKey({ key }, 'horizontal')).toBe(true);
      expect(nativeReadingScrollKey({ key }, 'vertical')).toBe(false);
      expect(nativeReadingScrollKey({ key, altKey: true }, 'horizontal')).toBe(false);
    }
    for(const key of ['Enter','Tab','Escape','F8','a','Backspace']) {
      expect(nativeReadingScrollKey({ key }, 'both')).toBe(false);
    }
    expect(nativeReadingScrollKey({ key: 'PageDown' }, undefined)).toBe(false);
  });

  it('reserves actual named physical scroll events and sequence strokes, not unrelated custom commands', () => {
    for (const combo of ['Code:ArrowDown','Repeat:PageDown','Code:Space','Shift+PageUp','Seq:Ctrl+K>>End']) {
      expect(nativeReadingScrollGesture(combo,'other','vertical'),combo).toBe(true);
    }
    for (const combo of ['Ctrl+PageDown','Alt+ArrowDown','Mod+K','Escape','F8','ArrowRight']) {
      expect(nativeReadingScrollGesture(combo,'other','vertical'),combo).toBe(false);
    }
    expect(nativeReadingScrollGesture('Code:ArrowRight','other','horizontal')).toBe(true);
  });

  it('uses the same focus-dependent native scroll reservation for dispatch and displayed hints', () => {
    const bindings = [bind('down','ArrowDown'),bind('physical','Code:PageDown'),bind('right','ArrowRight'),bind('modified','Ctrl+ArrowDown')];
    const enabled = () => true;
    const selected = selectShortcutBindings(bindings,context,enabled,true);
    expect(selected.active.map(binding=>binding.id).sort()).toEqual(['modified','right']);
    expect(selected.traces.slice(0,2).map(trace=>trace.reason)).toEqual(['native reading scroll','native reading scroll']);
    expect([...shortcutPresentationIndex({context,bindings},enabled).active.keys()].sort()).toEqual(['modified','right']);
    expect(selectShortcutBindings(bindings,{...context,readingScrollAxes:undefined},enabled).active).toHaveLength(4);
    expect(selectShortcutBindings(bindings,{...context,readingScrollAxes:'horizontal'},enabled).active.map(binding=>binding.id).sort())
      .toEqual(['down','modified','physical']);
  });
});
