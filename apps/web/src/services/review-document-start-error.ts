import { ReviewDocumentIssueSchema, type ReviewDocumentIssue } from '@orkeva/shared';

const code = 'review-document-input-unavailable';

export class ReviewDocumentStartError extends Error {
  constructor(readonly reason: ReviewDocumentIssue, readonly nodeId: string) {
    super('Review did not start: the fixed document input is unavailable.');
    this.name = 'ReviewDocumentStartError';
  }
}

/** Decode only the existing rejection from an execution-start request. */
export function reviewDocumentStartError(status: number, data: unknown): Error | undefined {
  if (status !== 409 || !data || typeof data !== 'object' || !('code' in data) || data.code !== code) return;
  const reason = ReviewDocumentIssueSchema.safeParse('reason' in data ? data.reason : undefined);
  const nodeId = 'nodeId' in data ? data.nodeId : undefined;
  if (!reason.success || typeof nodeId !== 'string' || !nodeId.trim()) {
    return new Error('Review did not start: the fixed input could not be identified.');
  }
  return new ReviewDocumentStartError(reason.data, nodeId);
}
