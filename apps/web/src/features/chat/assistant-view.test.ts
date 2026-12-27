import { describe, expect, it } from 'vitest';
import { assistantFocusDestination, assistantHandoffMatches } from './assistant-view';

const floating = { open: true, docked: false };
const docked = { open: true, docked: true };
const closed = { open: false, docked: false };
describe('assistant view focus ownership', () => {
  it('moves focus only when a transition removes the owning control', () => {
    expect(assistantFocusDestination('dock', floating, docked)).toBe('dock');
    expect(assistantFocusDestination('dock', docked, floating)).toBe('dock');
    expect(assistantFocusDestination('drawer', floating, closed)).toBe('titlebar');
    expect(assistantFocusDestination('dock', floating, closed)).toBe('titlebar');
    expect(assistantFocusDestination('open-action', closed, floating)).toBe('dock');
    for (const [before, after] of [[closed, floating], [floating, docked], [docked, floating], [floating, closed]]) {
      expect(assistantFocusDestination('other', before!, after!)).toBeUndefined();
    }
    expect(assistantFocusDestination('drawer', floating, docked)).toBeUndefined();
    expect(assistantFocusDestination('dock', floating, floating)).toBeUndefined();
  });

  it('discards previous task visits and superseded placements', () => {
    const owner = { taskId: 'task-a', visit: 7 };
    expect(assistantHandoffMatches(owner, docked, { ...owner }, docked)).toBe(true);
    expect(assistantHandoffMatches(owner, docked, { taskId: 'task-b', visit: 7 }, docked)).toBe(false);
    expect(assistantHandoffMatches(owner, docked, { taskId: 'task-a', visit: 8 }, docked)).toBe(false);
    expect(assistantHandoffMatches(owner, docked, owner, floating)).toBe(false);
    expect(assistantHandoffMatches(owner, docked, owner, closed)).toBe(false);
    expect(assistantHandoffMatches(owner, docked, undefined, docked)).toBe(false);
  });
});
