import { describe, expect, it } from 'vitest';
import { beginRateCommit, changeRateDraft, finishRateCommit, recoverRateIssue, type RateFieldState } from './provider-rate-draft';

const empty: RateFieldState = { draft: null };
const type = (state: RateFieldState, text: string, badInput = false) => changeRateDraft(state, { text, badInput });

describe('provider rate field intent and feedback', () => {
  it('accepts a new explicit revert while an earlier commit is still pending', () => {
    expect(beginRateCommit(empty, 'blur')).toBe(empty);
    const first = beginRateCommit(type(empty, '2'), 'blur');
    expect(first.pending?.value).toBe(2);
    expect(beginRateCommit(first, 'enter')).toBe(first);
    const second = beginRateCommit(type(first, '1'), 'enter');
    expect(second.pending?.value).toBe(1);
    expect(finishRateCommit(second, first.pending!, { status: 'saved' })).toBe(second);
    expect(finishRateCommit(second, second.pending!, { status: 'saved' })).toEqual(empty);
  });

  it('keeps merely typed newer text and ignores an earlier failure or conflict', () => {
    const first = beginRateCommit(type(empty, '2'), 'enter');
    const writing = type(first, '3');
    const result = finishRateCommit(writing, first.pending!, { status: 'conflict', priceRate: 4 });
    expect(result.draft?.text).toBe('3');
    expect(result.pending).toBeUndefined();
    expect(result.feedback).toBeUndefined();
    expect(finishRateCommit(writing, first.pending!, { status: 'failed' })).toEqual(result);
    expect(finishRateCommit(first, first.pending!, { status: 'superseded' }).draft?.text).toBe('2');
  });

  it('retains the conflicted latest draft and requires an explicit Retry or Enter', () => {
    const pending = beginRateCommit(type(empty, '9'), 'blur');
    const conflict = finishRateCommit(pending, pending.pending!, { status: 'conflict', priceRate: 4 });
    expect(conflict.draft?.text).toBe('9');
    expect(conflict.feedback).toEqual({ kind: 'conflict', authoritative: 4 });
    expect(beginRateCommit(conflict, 'blur')).toBe(conflict);
    const retry = beginRateCommit(conflict, 'retry');
    expect(retry.pending?.value).toBe(9);
    expect(finishRateCommit(retry, retry.pending!, { status: 'unchanged' })).toEqual(empty);
    expect(beginRateCommit(conflict, 'enter').pending?.value).toBe(9);
    expect(beginRateCommit(type(conflict, '7'), 'blur').pending?.value).toBe(7);
  });

  it('uses the shared positive finite bounds and never submits an incomplete number', () => {
    for (const text of ['', '0', '-1', 'NaN', '1e309', '1000.001']) {
      const result = beginRateCommit(type(empty, text), 'enter');
      expect(result.pending).toBeUndefined();
      expect(result.feedback).toEqual({ kind: 'invalid' });
    }
    expect(beginRateCommit(type(empty, '3', true), 'enter').pending).toBeUndefined();
    expect(beginRateCommit(type(empty, '3'), 'blur', true).pending).toBeUndefined();
    expect(beginRateCommit(type(empty, '0.00001'), 'blur').pending?.value).toBe(0.00001);
    expect(beginRateCommit(type(empty, '1000'), 'enter').pending?.value).toBe(1000);
  });
});


describe('recovering only deliberately committed terminal rate issues', () => {
  it('restores rejected values and statuses on return without creating an attempt', () => {
    expect(recoverRateIssue(empty, undefined)).toBe(empty);
    const conflict = recoverRateIssue(empty, { value: 8, status: 'conflict', priceRate: 6 });
    expect(conflict.draft?.text).toBe('8');
    expect(conflict.feedback).toEqual({ kind: 'conflict', authoritative: 6 });
    expect(conflict.pending).toBeUndefined();
    expect(beginRateCommit(conflict, 'blur')).toBe(conflict);
    expect(beginRateCommit(conflict, 'retry').pending?.value).toBe(8);

    const failure = recoverRateIssue(empty, { value: 0.125, status: 'failed' });
    expect(failure.draft?.text).toBe('0.125');
    expect(failure.feedback).toEqual({ kind: 'failed' });
    expect(recoverRateIssue(failure, undefined)).toEqual(empty);
  });

  it('never replaces newer local typing or a deliberately started retry', () => {
    const issue = { value: 8, status: 'conflict', priceRate: 6 } as const;
    const recovered = recoverRateIssue(empty, issue);
    expect(recoverRateIssue(recovered, issue)).toBe(recovered);
    const typed = type(recovered, '9');
    expect(recoverRateIssue(typed, undefined)).toBe(typed);
    expect(recoverRateIssue(typed, { value: 7, status: 'failed' })).toBe(typed);
    const retry = beginRateCommit(recovered, 'retry');
    expect(recoverRateIssue(retry, undefined)).toBe(retry);
    expect(finishRateCommit(retry, retry.pending!, { status: 'saved' })).toEqual(empty);
  });
});
