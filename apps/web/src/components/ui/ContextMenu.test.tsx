import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { closeCurrentContextMenu, ContextMenuPanel, dismissContextMenu, listenForContextMenuDismissal,
  type ContextMenuOpening } from './ContextMenu';

function contextClick() {
  return new Event('contextmenu', { bubbles: true, cancelable: true });
}

function keyDown(key: string) {
  return Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key });
}

function menu(id: string) {
  return { x: 16, y: 24, openingEvent: contextClick(), id };
}

describe('native context menu opening and dismissal', () => {
  it('does not dismiss or consume the specific native event that just opened it', () => {
    const target = new EventTarget();
    const close = vi.fn();
    const current = menu('first');
    const remove = listenForContextMenuDismissal(target, current.openingEvent, close);
    expect(target.dispatchEvent(current.openingEvent)).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(target.dispatchEvent(contextClick())).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    remove();
  });

  it('preserves the native More button opener while an unrelated click still dismisses', () => {
    const target = new EventTarget();
    const openedByMore = new Event('click', { bubbles: true, cancelable: true });
    const close = vi.fn();
    const remove = listenForContextMenuDismissal(target, openedByMore, close);
    expect(target.dispatchEvent(openedByMore)).toBe(true);
    expect(close).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('click'));
    expect(close).toHaveBeenCalledOnce();
    remove();
  });

  it('a listener for the old opening cannot dismiss its replacement before React updates the listener', () => {
    const target = new EventTarget();
    const old = menu('old');
    const next = menu('next');
    let current: ContextMenuOpening | null = old;
    const removeOld = listenForContextMenuDismissal(target, old.openingEvent, () => {
      current = dismissContextMenu(current, old);
    });
    current = next;
    const removeNext = listenForContextMenuDismissal(target, next.openingEvent, () => {
      current = dismissContextMenu(current, next);
    });
    target.dispatchEvent(next.openingEvent);
    expect(current).toBe(next);
    removeOld();
    target.dispatchEvent(new Event('click'));
    expect(current).toBeNull();
    removeNext();
  });

  it('an opener on another surface still dismisses the previous menu', () => {
    const target = new EventTarget();
    const canvas = menu('node');
    const sidebar = menu('task');
    const closeOld = vi.fn();
    const closeNew = vi.fn();
    const removeOld = listenForContextMenuDismissal(target, canvas.openingEvent, closeOld);
    const removeNew = listenForContextMenuDismissal(target, sidebar.openingEvent, closeNew);
    target.dispatchEvent(sidebar.openingEvent);
    expect(closeOld).toHaveBeenCalledOnce();
    expect(closeNew).not.toHaveBeenCalled();
    removeOld();
    target.dispatchEvent(keyDown('Escape'));
    expect(closeNew).toHaveBeenCalledOnce();
    removeNew();
  });

  it('keeps a same-opening Escape subscription when an earlier Shell listener refreshes the close callback', () => {
    const target = new EventTarget();
    const openingEvent = contextClick();
    const beforeRender = vi.fn();
    const afterRender = vi.fn();
    let current = { openingEvent, onClose: beforeRender };
    const shellClearsSelection = vi.fn(() => { current = { openingEvent, onClose: afterRender }; });
    target.addEventListener('keydown', shellClearsSelection);
    const remove = listenForContextMenuDismissal(target, openingEvent, () => closeCurrentContextMenu(openingEvent, current));
    const escape = keyDown('Escape');
    expect(target.dispatchEvent(escape)).toBe(true);
    expect(shellClearsSelection).toHaveBeenCalledOnce();
    expect(shellClearsSelection).toHaveBeenCalledWith(escape);
    expect(beforeRender).not.toHaveBeenCalled();
    expect(afterRender).toHaveBeenCalledOnce();
    remove();
  });

  it('does not use a replacement close callback from a previous opening before cleanup', () => {
    const target = new EventTarget();
    const old = contextClick();
    const replacement = contextClick();
    const oldClose = vi.fn();
    const newClose = vi.fn();
    let current = { openingEvent: old, onClose: oldClose };
    const removeOld = listenForContextMenuDismissal(target, old, () => closeCurrentContextMenu(old, current));
    current = { openingEvent: replacement, onClose: newClose };
    target.dispatchEvent(replacement);
    expect(oldClose).not.toHaveBeenCalled();
    expect(newClose).not.toHaveBeenCalled();
    removeOld();
    const removeNew = listenForContextMenuDismissal(target, replacement,
      () => closeCurrentContextMenu(replacement, current));
    target.dispatchEvent(keyDown('Escape'));
    expect(newClose).toHaveBeenCalledOnce();
    removeNew();
  });

  it('keeps other keys native, and removes all listeners on cleanup', () => {
    const target = new EventTarget();
    const close = vi.fn();
    const remove = listenForContextMenuDismissal(target, contextClick(), close);
    for (const key of ['Tab', 'Enter', ' ', 'ArrowDown']) expect(target.dispatchEvent(keyDown(key))).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(target.dispatchEvent(keyDown('Escape'))).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    remove();
    target.dispatchEvent(keyDown('Escape'));
    target.dispatchEvent(new Event('click'));
    target.dispatchEvent(contextClick());
    expect(close).toHaveBeenCalledOnce();
  });

  it('renders the original positioned native action buttons without autofocus', () => {
    const markup = renderToStaticMarkup(<ContextMenuPanel x={16} y={24} onClose={vi.fn()} items={[
      { id: 'rerun', label: 'Rerun', onSelect: vi.fn() },
      { id: 'append', label: 'Append', onSelect: vi.fn() },
    ]} />);
    expect(markup).toContain('style="left:16px;top:24px"');
    expect(markup.match(/<button type="button"/g)).toHaveLength(2);
    expect(markup).toContain('Rerun');
    expect(markup).toContain('Append');
    expect(markup).not.toMatch(/autofocus|tabindex="-1"/i);
  });
});
