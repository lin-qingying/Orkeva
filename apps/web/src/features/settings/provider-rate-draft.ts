import { ProviderPriceRateSchema } from '@orkeva/shared';
import type { ProviderRateCommitResult, ProviderRateIssue } from '../../stores/providerStore';

export type RateInputDraft = Readonly<{ text: string; badInput: boolean }>;
type RateAttempt = Readonly<{ draft: RateInputDraft; value: number }>;
type RateFeedback = { kind: 'invalid' | 'failed' } | { kind: 'conflict'; authoritative: number };
export type RateFieldState = {
  draft: RateInputDraft | null;
  pending?: RateAttempt;
  feedback?: RateFeedback;
  restoredIssue?: ProviderRateIssue;
};

export function recoverRateIssue(state: RateFieldState, issue: ProviderRateIssue | undefined): RateFieldState {
  // A global terminal issue is only a recovery source for a pristine or
  // previously recovered field; neither raw typing nor a live commit is replaced.
  if (state.pending || (state.draft && !state.restoredIssue) || state.restoredIssue === issue) return state;
  if (!issue) return { draft: null };
  return {
    draft: { text: String(issue.value), badInput: false },
    feedback: issue.status === 'conflict' ? { kind: 'conflict', authoritative: issue.priceRate } : { kind: 'failed' },
    restoredIssue: issue,
  };
}

export function changeRateDraft(state: RateFieldState, draft: RateInputDraft): RateFieldState {
  if (state.draft?.text === draft.text && state.draft.badInput === draft.badInput) return state;
  return { ...state, draft, feedback: undefined, restoredIssue: undefined };
}

/**
 * Only a field action calls this function. While a number is merely being
 * typed, finishing another commit can never start a new one.
 */
export function beginRateCommit(
  state: RateFieldState, source: 'blur' | 'enter' | 'retry', nativeBadInput = false,
): RateFieldState {
  const draft = state.draft;
  if (!draft || state.pending?.draft === draft) return state;
  if (source === 'blur' && (state.feedback?.kind === 'conflict' || state.feedback?.kind === 'failed')) return state;
  const rate = ProviderPriceRateSchema.safeParse(Number(draft.text));
  if (nativeBadInput || draft.badInput || !draft.text.trim() || !rate.success) {
    return state.feedback?.kind === 'invalid' ? state : { ...state, feedback: { kind: 'invalid' } };
  }
  // The queue compares with the confirmed value at execution time. Comparing
  // here against the last painted rate would lose an intentional 1→2→1.
  return { ...state, pending: { draft, value: rate.data }, feedback: undefined, restoredIssue: undefined };
}

export function finishRateCommit(state: RateFieldState, attempt: RateAttempt, result: ProviderRateCommitResult): RateFieldState {
  if (state.pending !== attempt) return state;
  const current = { ...state, pending: undefined };
  if (state.draft !== attempt.draft || result.status === 'superseded') return current;
  switch (result.status) {
    case 'saved':
    case 'unchanged':
      return { draft: null };
    case 'conflict':
      return { ...current, feedback: { kind: 'conflict', authoritative: result.priceRate } };
    case 'failed':
      return { ...current, feedback: { kind: 'failed' } };
  }
}
