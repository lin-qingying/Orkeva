import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { anchoredContextMenuOpening, contextMenuOpening, ContextMenuPanel, dismissContextMenu, isContextMenuKey } from './ContextMenu';
import { listenForOutsideMenu, menuAnchorPlacement, menuPlacement, MenuSurface, nextMenuItemIndex } from './MenuSurface';
import { hasVisibleBounds } from './focus-visibility';

function menuKey(key: string, extra: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return { key, type: 'keydown', shiftKey: false, getModifierState: () => false, ...extra } as KeyboardEvent;
}

describe('context opener and dismissal', () => {
  it('does not dismiss a menu for the native event that just opened it', () => {
    const window = new EventTarget();
    const opener = new Event('contextmenu');
    const onDismiss = vi.fn();
    const remove = listenForOutsideMenu(window, opener, () => false, onDismiss);
    window.dispatchEvent(opener);
    expect(onDismiss).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('contextmenu'));
    expect(onDismiss).toHaveBeenCalledOnce();
    remove();
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(new Event('keydown'));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('ignores portal/trigger descendants and dismisses on genuine outside focus or click', () => {
    const window = new EventTarget();
    const inside = vi.fn(() => true);
    const onDismiss = vi.fn();
    const remove = listenForOutsideMenu(window, undefined, inside, onDismiss);
    for (const type of ['click', 'pointerdown', 'contextmenu', 'focusin']) window.dispatchEvent(new Event(type));
    expect(onDismiss).not.toHaveBeenCalled();
    inside.mockReturnValue(false);
    window.dispatchEvent(new Event('focusin'));
    expect(onDismiss).toHaveBeenCalledOnce();
    remove();
  });

  it('cannot dismiss a replacement with the stale opening closure', () => {
    const before = { x: 10, y: 20, openingEvent: new Event('contextmenu') };
    const after = { x: 12, y: 22, openingEvent: new Event('contextmenu') };
    expect(dismissContextMenu(after, before)).toBe(after);
    expect(dismissContextMenu(after, after)).toBeNull();
  });

  it('recognizes only actual unmodified menu-key or Shift+F10 gestures, never IME/AltGraph', () => {
    expect(isContextMenuKey(menuKey('ContextMenu'))).toBe(true);
    expect(isContextMenuKey(menuKey('F10', { shiftKey: true }))).toBe(true);
    for (const input of [
      menuKey('F10'), menuKey('ContextMenu', { shiftKey: true }), menuKey('F10', { shiftKey: true, altKey: true }),
      menuKey('ContextMenu', { defaultPrevented: true }), menuKey('ContextMenu', { repeat: true }),
      menuKey('ContextMenu', { isComposing: true }), menuKey('ContextMenu', { keyCode: 229 }),
      menuKey('ContextMenu', { getModifierState: k => k === 'AltGraph' }),
    ]) expect(isContextMenuKey(input)).toBe(false);
  });

  it('retains the real button for a toggleable menu rather than snapshotting coordinates', () => {
    const trigger = { getBoundingClientRect: vi.fn() } as unknown as HTMLElement;
    const openingEvent = new Event('click');
    const opening = anchoredContextMenuOpening(openingEvent, trigger);
    expect(opening).toEqual({ anchor: trigger, alignEnd: true, openingEvent, returnFocus: trigger });
    expect(trigger.getBoundingClientRect).not.toHaveBeenCalled();
    expect(opening.x).toBeUndefined();
    expect(opening.y).toBeUndefined();
    const markup = renderToStaticMarkup(<ContextMenuPanel {...opening} id="row-actions" label="Task actions"
      onClose={vi.fn()} items={[{ id: 'rename', label: 'Rename', onSelect: vi.fn() }]} />);
    expect(markup).toContain('id="row-actions" role="menu" aria-label="Task actions"');
  });

  it('anchors keyboard open to the actual trigger and preserves pointer coordinates and event identity', () => {
    const trigger = { getBoundingClientRect: () => ({ left: 40, bottom: 60 }) } as HTMLElement;
    const keyboard = menuKey('ContextMenu');
    expect(contextMenuOpening(keyboard, trigger)).toEqual({ x: 48, y: 64, openingEvent: keyboard, returnFocus: trigger });
    const pointer = { type: 'contextmenu', clientX: 105, clientY: 120 } as MouseEvent;
    expect(contextMenuOpening(pointer, trigger)).toEqual({ x: 105, y: 120, openingEvent: pointer, returnFocus: trigger });
    expect(contextMenuOpening({ ...pointer, clientX: 0, clientY: 0 }, trigger)).toMatchObject({ x: 48, y: 64 });
  });
});

describe('shared command-menu surface', () => {
  it('wraps arrow navigation, handles Home and End, and tolerates no enabled entries', () => {
    expect(nextMenuItemIndex(3, 2, 'ArrowDown')).toBe(0);
    expect(nextMenuItemIndex(3, 0, 'ArrowUp')).toBe(2);
    expect(nextMenuItemIndex(3, -1, 'ArrowDown')).toBe(0);
    expect(nextMenuItemIndex(3, -1, 'ArrowUp')).toBe(2);
    expect(nextMenuItemIndex(3, 1, 'Home')).toBe(0);
    expect(nextMenuItemIndex(3, 1, 'End')).toBe(2);
    expect(nextMenuItemIndex(0, -1, 'Home')).toBe(-1);
    expect(nextMenuItemIndex(3, 1, 'Tab')).toBe(-1);
  });

  it('positions by actual measured dimensions without overflowing the viewport edge', () => {
    expect(menuPlacement(20, 30, 160, 85, 900, 540, false)).toEqual({ x: 20, y: 30 });
    expect(menuPlacement(850, 520, 230, 100, 900, 540, false)).toEqual({ x: 662, y: 432 });
    expect(menuPlacement(500, 45, 200, 100, 900, 540, true)).toEqual({ x: 300, y: 45 });
    expect(menuPlacement(0, 0, 320, 540, 240, 300, true)).toEqual({ x: 8, y: 8 });
  });

  it('recognizes real anchor clipping even while the layout box is still inside the viewport', () => {
    const viewport = { left: 0, top: 0, right: 900, bottom: 515 };
    const pane = { rect: { left: 80, top: 142, right: 620, bottom: 478 }, x: true, y: true };
    const button = (top: number) => ({ left: 580, right: 608, top, bottom: top + 24 });
    expect(hasVisibleBounds(button(435), viewport, [pane])).toBe(true);
    expect(hasVisibleBounds(button(470), viewport, [pane])).toBe(true);
    expect(hasVisibleBounds(button(485), viewport, [pane])).toBe(false);
    expect(hasVisibleBounds(button(0), viewport, [pane])).toBe(false);
    expect(hasVisibleBounds(button(536), viewport, [pane])).toBe(false);
    expect(hasVisibleBounds(button(485), viewport, [{ ...pane, y: false }])).toBe(true);
  });

  it('anchors a choice menu below its trigger or flips above when the measured surface fits there', () => {
    expect(menuAnchorPlacement({ left: 20, right: 100, top: 28, bottom: 54 }, 160, 80, 360, 540, false))
      .toEqual({ x: 20, y: 58 });
    expect(menuAnchorPlacement({ left: 260, right: 348, top: 470, bottom: 498 }, 160, 80, 360, 540, true))
      .toEqual({ x: 188, y: 386 });
    expect(menuAnchorPlacement({ left: 300, right: 354, top: 480, bottom: 510 }, 320, 120, 360, 540, false))
      .toEqual({ x: 32, y: 356 });
  });

  it('preserves radio state and exposes help text separately from the option name', () => {
    const markup = renderToStaticMarkup(<MenuSurface id="mode-menu" label="Execution mode" onDismiss={vi.fn()} items={[
      { id: 'auto', label: 'Autopilot', description: 'Build the graph automatically', checked: true, onSelect: vi.fn() },
      { id: 'plan', label: 'Plan first', description: 'Wait for your approval', checked: false, onSelect: vi.fn() },
    ]} />);
    expect(markup).toContain('id="mode-menu" role="menu" aria-label="Execution mode"');
    expect(markup).toContain('role="menuitemradio" aria-checked="true"');
    expect(markup).toContain('role="menuitemradio" aria-checked="false"');
    const relations = [...markup.matchAll(/aria-labelledby="([^"]+)" aria-describedby="([^"]+)"/g)];
    expect(relations).toHaveLength(2);
    expect(markup).toContain('id="' + relations[0]![1] + '" class="block font-medium">Autopilot');
    expect(markup).toContain('id="' + relations[1]![2] + '" class="mt-0.5 block text-ui-11px leading-snug text-[var(--text-muted)]">Wait for your approval');
  });

  it('keeps typed context actions in accessible ordered groups without adding tab stops', () => {
    const markup = renderToStaticMarkup(<ContextMenuPanel x={16} y={24} label="Create node here" onClose={vi.fn()} groups={[
      { id: 'engineering', label: 'Engineering & Code', items: [
        { id: 'code', label: 'Code', icon: <svg />, onSelect: vi.fn() },
        { id: 'verify', label: 'Verify', description: 'Check the result', dividerAbove: true, onSelect: vi.fn() },
      ] },
      { id: 'creative', label: 'Creative & Media', items: [
        { id: 'write', label: 'Write', onSelect: vi.fn() },
      ] },
    ]} />);
    expect(markup).toContain('role="menu" aria-label="Create node here"');
    const groupNameIds = [...markup.matchAll(/role="group" aria-labelledby="([^"]+)"/g)];
    expect(groupNameIds).toHaveLength(2);
    expect(markup).toContain('id="' + groupNameIds[0]![1] + '"');
    expect(markup).toContain('Engineering &amp; Code');
    expect(markup).toContain('Creative &amp; Media');
    expect(markup.match(/role="menuitem"/g)).toHaveLength(3);
    expect(markup.match(/tabindex="-1"/g)).toHaveLength(4);
    expect(markup.indexOf('>Code<')).toBeLessThan(markup.indexOf('>Verify<'));
    expect(markup.indexOf('>Verify<')).toBeLessThan(markup.indexOf('>Write<'));
    expect(markup).toMatch(/role="separator".*aria-describedby/);
  });

  it('renders named menu, native out-of-tab-order actions, separators and disabled states', () => {
    const markup = renderToStaticMarkup(<ContextMenuPanel x={16} y={24} label="Node actions" onClose={vi.fn()} items={[
      { id: 'rerun', label: 'Rerun', onSelect: vi.fn() },
      { id: 'append', label: 'Append', disabled: true, dividerAbove: true, onSelect: vi.fn() },
    ]} />);
    expect(markup).toContain('style="left:16px;top:24px"');
    expect(markup).toContain('role="menu" aria-label="Node actions"');
    expect(markup.match(/role="menuitem"/g)).toHaveLength(2);
    expect(markup.match(/tabindex="-1"/g)).toHaveLength(3);
    expect(markup).toContain('role="separator"');
    expect(markup).toContain('disabled=""');
    expect(markup).not.toMatch(/autofocus/i);
  });
});
