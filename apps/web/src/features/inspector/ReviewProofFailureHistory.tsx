import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { useMemo } from 'react';
import { ReviewProofFailureSchema, type Graph, type GraphNode, type ReviewProofFailure, type Run } from '@orkeva/shared';

const reasons: Record<ReviewProofFailure['reason'], [string, string]> = {
  'no-command-result': ['此次验证未记录验证命令结果。', 'No verification command result was recorded for this attempt.'],
  'command-unsuccessful': ['此次验证的命令检查未通过。', 'A command check in this verification attempt was unsuccessful.'],
  'execution-failed': ['此次验证执行失败，未发布结果。', 'Verification execution failed without publishing a result.'],
};

/** History belongs to the recorded graph and Review ID; never join on a title, live edge or latestRunId. */
export function ReviewProofFailureHistory({graph, node, runs, isZh}: {
  graph: Graph; node: GraphNode; runs: Record<string, Run>; isZh: boolean;
}) {
  const rows = useMemo(() => {
    if (node.type !== 'review' || graph.nodes.filter(n => n.id === node.id).length !== 1) return [];
    return Object.entries(runs).flatMap(([key, run]) => {
      if (!run?.reviewProofFailure || run.verificationPublication || key !== run.id || run.status !== 'failed' ||
          typeof run.endedAt !== 'number' || !Number.isFinite(new Date(run.endedAt).getTime())) return [];
      // Older archives may be loaded as unchecked JSON. An invalid receipt is unknown, not a failure to render the inspector.
      const parsed = ReviewProofFailureSchema.safeParse(run.reviewProofFailure);
      if (!parsed.success) return [];
      const receipt = parsed.data;
      if (run.id !== receipt.sourceRunId || run.nodeId !== receipt.sourceNodeId || receipt.taskId !== graph.taskId ||
          receipt.graphId !== graph.id || receipt.graphCreatedAt !== graph.createdAt) return [];
      const targets = receipt.waiting.filter(t => t.reviewNodeId === node.id);
      if (targets.length !== 1) return [];
      return [{receipt, target: targets[0]!, ended: run.endedAt}];
    }).sort((a, b) => b.ended - a.ended || a.receipt.sourceRunId.localeCompare(b.receipt.sourceRunId));
  }, [graph, node, runs]);
  if (!rows.length) return null;
  return <details data-canvas-read-only-preview className="nokey nodrag nowheel space-y-2 rounded-lg border border-[var(--border-subtle)] p-3 text-xs">
    <summary className="cursor-pointer font-medium">{isZh ? '曾未取得的验证结果' : 'Verification results not received in past batches'} ({rows.length})</summary>
    <p>{isZh ? '这些批次中，此审查节点当时仍在等待指定的验证结果。这是来源执行的历史记录，不是当前状态或审查执行记录。' :
      'In these batches this Review was waiting for a result from the specified Verify. These are source attempt records, not current status or Review runs.'}</p>
    <ScrollableReadingRegion label={isZh ? '未取得的验证结果记录' : 'Missing verification result records'}
      resetKey={JSON.stringify([graph.id, graph.createdAt, node.id])} className="max-h-64">
      <ul className="space-y-2">{rows.map(({receipt:r, target, ended}) =>
      <li key={r.sourceRunId} className="space-y-1 break-words border-t border-[var(--border-subtle)] pt-2">
        <p>{reasons[r.reason][isZh ? 0 : 1]}</p>
        <p className="text-[var(--text-secondary)]">{new Date(ended).toLocaleString(isZh ? 'zh-CN' : 'en')}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2">
          <dt>{isZh ? '验证节点' : 'Verify node'}</dt><dd className="break-all">{r.sourceNodeId}</dd>
          <dt>{isZh ? '验证执行' : 'Verify attempt'}</dt><dd className="break-all">{r.sourceRunId}</dd>
          <dt>{isZh ? '批次' : 'Batch'}</dt><dd className="break-all">{r.batchId}</dd>
          <dt>{isZh ? '当时的连线' : 'Recorded connection'}</dt><dd className="break-all">{target.edgeId} · verification → proof</dd>
        </dl>
      </li>)}</ul>
    </ScrollableReadingRegion>
  </details>;
}
