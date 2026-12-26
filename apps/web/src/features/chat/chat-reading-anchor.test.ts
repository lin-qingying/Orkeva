import { describe, expect, it } from 'vitest';
import { captureReadingAnchor, readingAnchorTarget } from './chat-reading-anchor';
import { assistantReadingHandoffMatches } from './assistant-view';

const row = (id: string, top: number, height = 100) => ({ id, top, height });

describe('one-shot assistant reading position', () => {
  it('captures true end, not merely the near-end threshold', () => {
    expect(captureReadingAnchor({ top: 499, max: 500, height: 120, rows: [] })).toEqual({ kind: 'end' });
    expect(captureReadingAnchor({ top: 450, max: 500, height: 120, rows: [] }).kind).toBe('reading');
    expect(readingAnchorTarget({ kind: 'end' }, { top: 0, max: 900, height: 120, rows: [] })).toBe(900);
  });

  it('preserves a partially read message after it wraps to another height', () => {
    const anchor = captureReadingAnchor({ top: 340, max: 900, height: 200, rows: [
      row('old', -150), row('kept', -40, 160), row('new', 140),
    ] });
    expect(anchor).toEqual({ kind: 'reading', progress: 340 / 900,
      message: { id: 'kept', offset: 0, clipped: .25 }, neighbours: ['new', 'old'] });
    expect(readingAnchorTarget(anchor, { top: 0, height: 180, max: 1500, rows: [
      row('old', 310), row('kept', 430, 240), row('new', 690),
    ] })).toBe(490);
  });

  it('preserves the viewport-relative gap before the first fully visible message', () => {
    const anchor = captureReadingAnchor({ top: 200, max: 1000, height: 120, rows: [
      row('old', -108), row('kept', 12, 100), row('new', 132),
    ] });
    expect(readingAnchorTarget(anchor, { top: 75, height: 120, max: 1000,
      rows: [row('kept', 233, 300)] })).toBe(296);
  });

  it('prefers a surviving adjacent message if the old one was removed, then proportional fallback', () => {
    const anchor = captureReadingAnchor({ top: 200, max: 1000, height: 120, rows: [
      row('older', -110), row('deleted', 10), row('newer', 120),
    ] });
    expect(readingAnchorTarget(anchor, { top: 0, max: 2000, height: 180,
      rows: [row('older', 250), row('newer', 400)] })).toBe(400);
    expect(readingAnchorTarget(anchor, { top: 0, max: 2000, height: 180,
      rows: [row('unrelated', 500)] })).toBe(400);
    expect(readingAnchorTarget(anchor, { top: 0, max: 0, height: 180, rows: [] })).toBe(0);
  });

  it('never crosses task visit, incarnation or superseded placement', () => {
    const owner = { taskId: 'a', createdAt: 11, visit: 3 };
    const after = { open: true, docked: true };
    expect(assistantReadingHandoffMatches(owner, after, { ...owner }, { ...after })).toBe(true);
    expect(assistantReadingHandoffMatches(owner, after, { ...owner, taskId: 'b' }, after)).toBe(false);
    expect(assistantReadingHandoffMatches(owner, after, { ...owner, createdAt: 12 }, after)).toBe(false);
    expect(assistantReadingHandoffMatches(owner, after, { ...owner, visit: 4 }, after)).toBe(false);
    expect(assistantReadingHandoffMatches(owner, after, owner, { ...after, open: false })).toBe(false);
    expect(assistantReadingHandoffMatches(owner, after, owner, { ...after, docked: false })).toBe(false);
    expect(assistantReadingHandoffMatches(owner, after, undefined, after)).toBe(false);
  });
});
