import { describe, expect, it } from 'vitest';
import { scrollportResizeTarget, scrollportSnapshot } from './use-scrollport-end-follow';

describe('conversation scrollport resize ownership', () => {
  const bottom = scrollportSnapshot({ clientHeight: 600, scrollHeight: 1300, scrollTop: 700 });
  it('follows the true end on both shrinking and growing visible history', () => {
    expect(scrollportResizeTarget(bottom, { clientHeight: 470, scrollHeight: 1300, scrollTop: 700 })).toBe(830);
    expect(scrollportResizeTarget(bottom, { clientHeight: 660, scrollHeight: 1300, scrollTop: 640 })).toBe(640);
  });
  it('never requests a new scroll for readers even slightly above the end', () => {
    const reading = scrollportSnapshot({ clientHeight: 600, scrollHeight: 1300, scrollTop: 670 });
    expect(scrollportResizeTarget(reading, { clientHeight: 470, scrollHeight: 1300, scrollTop: 670 })).toBeUndefined();
    expect(scrollportResizeTarget(reading, { clientHeight: 660, scrollHeight: 1300, scrollTop: 640 })).toBeUndefined();
  });
  it('ignores a content or observer update with unchanged viewport height', () => {
    expect(scrollportResizeTarget(bottom, { clientHeight: 600, scrollHeight: 1600, scrollTop: 700 })).toBeUndefined();
  });
});
