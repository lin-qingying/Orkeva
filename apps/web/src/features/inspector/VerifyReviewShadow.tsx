import { useState } from 'react';
import type { Graph } from '@orkeva/shared';
import type { PreviewCondition } from './edge-binding-preview';
import { createVerifyReviewShadow, shadowDocuments } from './verify-review-shadow';
import { ShadowCompatibilityCheck } from './ShadowCompatibilityCheck';

const selectClass = 'w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-ui-11px text-[var(--text-primary)]';
const conditionText: Record<PreviewCondition, [string, string]> = {
  success: ['成功结束后', 'After success'],
  failure: ['失败结束后', 'After failure'],
  settled: ['成功或失败结束后', 'After success or failure'],
};

export function VerifyReviewShadow({ graph, edgeId, isZh }: { graph: Graph; edgeId: string; isZh: boolean }) {
  const [documentId, setDocumentId] = useState('');
  const [revisionId, setRevisionId] = useState('');
  const [condition, setCondition] = useState<PreviewCondition | ''>('');
  const text = (zh: string, en: string) => isZh ? zh : en;
  const documents = shadowDocuments(graph);
  const document = documents.find((item) => item.id === documentId);
  const result = createVerifyReviewShadow(graph, edgeId, { documentId, revisionId, condition: condition || undefined });
  // This view is still safe if an async update replaces the selected object.
  if (result.state === 'unsupported-pair') return null;
  return (
    <details data-canvas-read-only-preview className="nokey space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-ui-11px text-[var(--text-secondary)]">
      <summary className="cursor-pointer font-medium text-[var(--text-primary)]">
        {text('验证与审查 · 影子配方（只读）', 'Verify and review · Shadow recipe (read-only)')}
      </summary>
      <p>{text('这里分三个步骤描述未来批次，不转换现有连线，不保存、不启动。只复用图上的节点和已选版本标识。',
        'Try a three-part future recipe here. Nothing is saved, started, or converted. Only canvas node identities and the chosen version reference are reused.')}</p>
      <label className="block space-y-1">
        <span>{text('已有文档', 'Existing document')}</span>
        <select className={selectClass} value={documentId} onChange={(event) => { setDocumentId(event.target.value); setRevisionId(''); }}>
          <option value="">{text('选择文档', 'Choose a document')}</option>
          {documentId && !document && <option value={documentId}>{text('原文档已不可用', 'Selected document unavailable')}</option>}
          {documents.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>
      <label className="block space-y-1">
        <span>{text('固定文档版本', 'Pin a document revision')}</span>
        <select className={selectClass} value={revisionId} onChange={(event) => setRevisionId(event.target.value)} disabled={!document}>
          <option value="">{text('不自动使用活动版本', 'Do not use the active version automatically')}</option>
          {revisionId && !document?.revisions.some((revision) => revision.id === revisionId) && (
            <option value={revisionId}>{text('原版本已不可用', 'Selected revision unavailable')}</option>
          )}
          {document?.revisions.map((revision) => (
            <option key={revision.id} value={revision.id} disabled={revision.body === 'unrecorded'}>
              v{revision.version}{revision.body === 'empty' ? text('（已存空正文）', ' (saved empty)')
                : revision.body === 'unrecorded' ? text('（正文未记录）', ' (body unrecorded)') : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        <span>{text('何时解除顺序等待', 'When to release the order gate')}</span>
        <select className={selectClass} value={condition} onChange={(event) => setCondition(event.target.value as PreviewCondition | '')}>
          <option value="">{text('显式选择等待条件', 'Choose a condition explicitly')}</option>
          {Object.entries(conditionText).map(([id, labels]) => <option key={id} value={id}>{labels[isZh ? 0 : 1]}</option>)}
        </select>
      </label>
      <div role="status" className="space-y-1">
        {result.state === 'choose-document' && <p>{text('先选择一份已保存的图上文档。', 'Choose a document already on the canvas.')}</p>}
        {result.state === 'choose-revision' && <p>{text('选择一个已有修订；仅在这个草稿内固定。', 'Choose a revision for this read-only draft.')}</p>}
        {result.state === 'document-unavailable' && <p>{text('所选文档已不可用；未换用其他文档。', 'The selected document is unavailable. No other document was substituted.')}</p>}
        {result.state === 'no-revisions' && <p>{text('这份文档还没有已保存的修订。', 'This document has no saved revisions.')}</p>}
        {result.state === 'body-unrecorded' && <p>{text('这个版本没有已记录的正文，未改用活动版本或其他内容。', 'This revision has no recorded body. No active version or other content was substituted.')}</p>}
        {result.state === 'revision-unavailable' && <p>{text('所选修订不可用，未改用活动版本。', 'The selected revision is unavailable. The active version was not substituted.')}</p>}
        {result.state === 'choose-condition' && <p>{text('还没有明确的顺序条件。', 'No order condition has been chosen.')}</p>}
        {result.state === 'draft' && (
          <ul className="list-disc space-y-1 pl-4">
            <li>{text('文档固定版本', 'Fixed document revision')}: v{result.contract.inputs[0].source.version}</li>
            <li>{text('预约本批验证输出：尚未产生；不引用此前运行。', 'Reserved a result from this hypothetical verification: not available. No past run result is reused.')}</li>
            <li>{text('只等顺序，不传正文', 'Order only, no content transferred')}: {conditionText[result.contract.waitingCondition.condition][isZh ? 0 : 1]}</li>
          </ul>
        )}
      </div>
      {result.state === 'draft' && <ShadowCompatibilityCheck draft={result.contract} isZh={isZh} />}
    </details>
  );
}
