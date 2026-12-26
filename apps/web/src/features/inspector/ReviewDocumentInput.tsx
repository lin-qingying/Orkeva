import { useId, useLayoutEffect, useState, type MouseEvent } from 'react';
import { compileNodeContext, reviewDocumentMaterialKey, validReviewProof, type DocumentLocation } from '@orkeva/core';
import type { Graph, GraphNode, ReviewProofPort, ReviewDocumentIssue, Run } from '@orkeva/shared';
import { Button } from '../../components/ui/Button';
import { apiClient } from '../../services/api-client';
import { isReviewModelStartBlock } from './review-input-inspection-scope';
import { preserveInspectorDraftOnActivation, type ReadInspectorDraft } from './review-model-settings-navigation';

const issueText: Record<ReviewDocumentIssue, { zh: string; en: string }> = {
  'wait-not-released': { zh: '本批次尚无所选验证节点的成功执行。请将验证与审查一起排入新批次。', en: 'The selected Verify has not succeeded in this approved batch. Queue Verify and Review together.' },
  'wait-connection-changed': { zh: '所选成功等待条件的连线或固定文档配方已变化。', en: 'The success-only link or fixed-document recipe changed.' },
  'proof-connection-changed': { zh: '验证连线已变化；此配方只接受固定文档和一条验证摘要连线。', en: 'The inputs changed. This recipe requires a locked document and one verification summary edge.' },
  'proof-not-produced': { zh: '本批次没有所选验证节点的成功结果。请将验证与审查一起排入新批次。', en: 'No successful result from the selected Verify in this batch. Queue Verify and Review together.' },
  'proof-budget-insufficient': { zh: '固定文档和验证结果合计超出输入预算。', en: 'The locked document and verification result exceed the input budget.' },
  'unsupported-target': { zh: '当前卡片不能使用固定文档。', en: 'This node cannot use a fixed review document.' },
  'connection-changed': { zh: '文档连线已变更。恢复连线并重新选择版本。', en: 'The connection changed. Restore the connection and select the version again.' },
  'source-unavailable': { zh: '所选文档已不可用。', en: 'The chosen document is unavailable.' },
  'revision-unavailable': { zh: '找不到唯一的所选版本。', en: 'The selected version is missing or ambiguous.' },
  'body-unrecorded': { zh: '所选版本没有保存正文。', en: 'The selected version has no saved body.' },
  'material-changed': { zh: '所选版本的正文已变更，请重新选择。', en: 'The body of the selected revision changed. Select it again.' },
  'verification-unavailable': { zh: '保存的版本会在运行前核验，此处不展示未核验正文。', en: 'The saved version is verified before execution. Unverified text is not shown here.' },
  'model-unavailable': { zh: '没有可用的审查模型，请选择已配置的模型后重试。', en: 'No Review model is available. Choose a configured model and start again.' },
  'adapter-input-overridden': { zh: '供应商自定义设置会替换执行输入。请保留请求正文或选择其他模型。', en: 'The provider overrides the request input. Preserve it or choose another model.' },
  'budget-insufficient': { zh: '固定文档超出输入预算，请提高预算或选择更短的版本。', en: 'The document is too large for this input budget. Increase the budget or choose a shorter version.' },
};

export const labelReviewDocumentIssue = (issue: ReviewDocumentIssue, isZh: boolean) =>
  issueText[issue][isZh ? 'zh' : 'en'];

type Choice = DocumentLocation & { key: string; body: string; title: string };

export function reviewDocumentChoices(graph: Graph, node: GraphNode): Choice[] {
  if (node.type !== 'review' || (node.nodeKind != null && node.nodeKind !== 'process') ||
      node.artifactEntity || node.toolConfig || node.decisionState ||
      node.config.lifecycleMode === 'morph' || node.config.lifecycleMode === 'dissolve') return [];
  return graph.edges.filter((e) => e.target === node.id && (e.edgeKind ?? 'context') === 'context' &&
    e.enabled !== false && e.payloadMode === 'full').flatMap((e) => {
    const sources = graph.nodes.filter((src) => src.id === e.source);
    const src = sources[0];
    const entity = src?.artifactEntity;
    if (sources.length !== 1 || !src || src.type !== 'artifact' ||
        (src.nodeKind != null && src.nodeKind !== 'artifact') || entity?.kind !== 'document') return [];
    return entity.revisions.flatMap((r) => {
      if (typeof r.content !== 'string' || entity.revisions.filter((other) =>
        other.id === r.id || other.version === r.version).length !== 1) return [];
      return [{ key: JSON.stringify([e.id, src.id, r.id, r.version]), body: r.content, title: src.title,
        edgeId: e.id, sourceNodeId: src.id, revisionId: r.id, revisionVersion: r.version }];
    });
  });
}

// Browser has no authority to attest the pinned revision. Show the other
// edges' ordinary previews without reinterpreting the locked edge as active.
export function previewOtherReviewInputs(graph: Graph, node: GraphNode, runs: Record<string, Run>) {
  const fixed = node.reviewDocumentInput;
  if (!fixed) return compileNodeContext(graph, node.id, runs);
  const model = {
    ...graph,
    nodes: graph.nodes.map((candidate) => candidate.id === node.id ? { ...candidate, reviewDocumentInput: undefined } : candidate),
    edges: graph.edges.filter((edge) => edge.target !== node.id || (!fixed.proof && !fixed.waitFor &&
      edge.id !== fixed.edgeId && edge.source !== fixed.sourceNodeId)),
  };
  return compileNodeContext(model, node.id, runs);
}

type ReviewModelRepairAction = { reviewLabel: string; readDraft: ReadInspectorDraft; open: () => void };

function ReviewModelSettingsAction({ action, isZh }: { action: ReviewModelRepairAction; isZh: boolean }) {
  const [blockedByDraft, setBlockedByDraft] = useState(false);
  const protectDraft = (event: Pick<Event, 'preventDefault'>) => {
    const blocked = preserveInspectorDraftOnActivation(action.readDraft, event);
    if (blocked) setBlockedByDraft(true);
    return blocked;
  };
  const protectPointer = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button === 0) protectDraft(event);
  };
  return (
    <div data-canvas-read-only-preview className="nokey mt-2">
      <Button type="button" size="xs" variant="secondary" data-review-model-settings-action
        onPointerDown={protectPointer} onMouseDown={protectPointer} onClick={(event) => {
          if (!protectDraft(event)) {
            setBlockedByDraft(false);
            action.open();
          }
        }}>
        {isZh ? '查看此审查的模型设置' : "View this Review's model settings"}
      </Button>
      {blockedByDraft && (
        <p role="status" className="mt-1 text-[var(--text-secondary)]">
          {isZh ? '请先完成当前节点的编辑，或撤销未保存的改动。' : 'Finish editing the current node or undo its unsaved changes first.'}
        </p>
      )}
    </div>
  );
}

export function ReviewDocumentStartNotice({ node, isZh, modelRepair }: {
  node: GraphNode;
  isZh: boolean;
  modelRepair?: ReviewModelRepairAction;
}) {
  if (!node.reviewDocumentStartBlock) return null;
  const action = isReviewModelStartBlock(node.reviewDocumentStartBlock) ? modelRepair : undefined;
  return (
    <div className="rounded-xl border border-amber-500/40 bg-[var(--bg-panel)] p-3 text-ui-12px shadow-[var(--shadow-popover)]">
      <div role="status">
        <p className="font-semibold text-[var(--text-primary)]">
          {isZh ? '审查未启动' : 'Review did not start'} · {action?.reviewLabel ?? node.title}
        </p>
        <p className="mt-1 text-[var(--text-secondary)]">{labelReviewDocumentIssue(node.reviewDocumentStartBlock, isZh)}</p>
      </div>
      {action && <ReviewModelSettingsAction key={`${node.id}:${node.reviewDocumentStartBlock}`} action={action} isZh={isZh} />}
    </div>
  );
}

export async function reviewDocumentIdentity(graph: Graph, node: GraphNode, selection: DocumentLocation, body: string) {
  const bytes = new TextEncoder().encode(reviewDocumentMaterialKey(graph, node, selection, body));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function observeReviewDocumentConfirmation(graph: Graph, node: GraphNode) {
  return {
    graphId: graph.id, graphCreatedAt: graph.createdAt, taskId: graph.taskId, nodeId: node.id,
    bindingRevision: node.reviewDocumentBindingRevision ?? 0,
    lockedIdentity: node.reviewDocumentInput?.materialIdentity,
    lockedVersion: node.reviewDocumentInput?.revisionVersion,
  };
}

type ObservedReviewDocument = ReturnType<typeof observeReviewDocumentConfirmation>;
type Confirmation = { observed: ObservedReviewDocument; choice: Choice | null; retired?: true };

export function reviewDocumentConfirmationCurrent(observed: ObservedReviewDocument, graph: Graph, node: GraphNode) {
  const current = observeReviewDocumentConfirmation(graph, node);
  return observed.taskId === current.taskId && observed.nodeId === current.nodeId &&
    observed.graphId === current.graphId && observed.graphCreatedAt === current.graphCreatedAt &&
    observed.bindingRevision === current.bindingRevision && observed.lockedIdentity === current.lockedIdentity;
}

export function ReviewDocumentInput({ graph, node, isZh }: { graph: Graph; node: GraphNode; isZh: boolean }) {
  const id = useId();
  const [draft, setDraft] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  const choices = reviewDocumentChoices(graph, node);
  const fixed = node.reviewDocumentInput;
  const draftStillMatches = !!draft && !draft.retired && reviewDocumentConfirmationCurrent(draft.observed, graph, node) &&
    (!draft.choice || choices.some((choice) => choice.key === draft.choice?.key && choice.body === draft.choice.body));
  useLayoutEffect(() => {
    // Once a rendered selection has been invalidated, returning to the prior
    // edge mode must not bring its confirmation back.
    if (draft && !draft.retired && !draftStillMatches) {
      setDraft((current) => current === draft ? { ...draft, retired: true } : current);
    }
  }, [draft, draftStillMatches]);
  if (node.type !== 'review' && !fixed) return null;
  const label = isZh ? '审查所需文档版本' : 'Required document version';
  const clearing = !!draft && !draft.choice && draftStillMatches;

  const begin = (choice: Choice | null) => {
    setDraft({ observed: observeReviewDocumentConfirmation(graph, node), choice });
    setMessage(undefined);
  };
  const persist = async () => {
    if (!draft || busy || !draftStillMatches) return;
    // Use precisely the review the user made, never the props from a later
    // render. The server CAS also catches a new edit during SHA-256 or transport.
    const { observed, choice } = draft;
    setBusy(true);
    setMessage(undefined);
    try {
      const binding = choice ? {
        edgeId: choice.edgeId, sourceNodeId: choice.sourceNodeId, revisionId: choice.revisionId,
        revisionVersion: choice.revisionVersion,
        materialIdentity: await reviewDocumentIdentity(graph, node, choice, choice.body),
      } : null;
      await apiClient.setReviewDocumentInput(observed.taskId, observed.nodeId, {
        graphId: observed.graphId, graphCreatedAt: observed.graphCreatedAt,
        expectedBindingRevision: observed.bindingRevision, binding, ...(!binding && fixed?.proof ? { proof: null } : {}), ...(!binding && fixed?.waitFor ? { waitFor: null } : {}),
      });
      setDraft(undefined);
      setMessage({ error: false, text: isZh ? '已保存，未启动运行。' : 'Saved. No run started.' });
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : (isZh ? '无法保存' : 'Could not save') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={label} data-canvas-read-only-preview
      className="nokey space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-ui-11-5px">
      <p className="font-medium text-[var(--text-primary)]">{label}</p>
      <p className="text-[var(--text-secondary)]">{fixed
        ? (isZh ? `已固定 V${fixed.revisionVersion}。版本不可用时不开始审查，不改用活动版本。`
          : `Locked to V${fixed.revisionVersion}. If it is unavailable, Review will not start or use the active version instead.`)
        : (isZh ? '可把审查的一份输入固定到某个已保存版本。保存不会运行节点。'
          : 'Lock one Review input to a saved document version. Saving does not run the node.')}</p>
      {choices.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={id} className="sr-only">{label}</label>
          <select id={id} value={draftStillMatches ? draft?.choice?.key ?? '' : ''} disabled={busy}
            onChange={(e) => {
              const choice = choices.find((item) => item.key === e.currentTarget.value);
              if (choice) begin(choice);
              else setDraft(undefined);
            }}
            className="min-w-0 max-w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-[var(--text-primary)]">
            <option value="">{isZh ? '选择已保存版本' : 'Choose a saved version'}</option>
            {choices.map((choice) => <option key={choice.key} value={choice.key}>
              {`${choice.title} · V${choice.revisionVersion}${choice.body === '' ? (isZh ? '（空文档）' : ' (empty document)') : ''}`}
            </option>)}
          </select>
          <Button size="xs" variant="secondary" disabled={!draftStillMatches || !draft?.choice || busy}
            onClick={() => void persist()}>
            {isZh ? '锁定此版本' : 'Lock this version'}
          </Button>
        </div>
      )}
      {draft && !draftStillMatches && <p role="status" className="text-[var(--text-secondary)]">
        {isZh ? '文档版本或固定设置已变化。请重新选择，或重新确认解除。'
          : 'The document version or lock changed. Choose again or reopen the removal confirmation.'}
      </p>}
      {!choices.length && !fixed && <p className="text-[var(--text-muted)]">
        {isZh ? '先用已启用的全文上下文连线把文档接到当前审查节点。'
          : 'Connect a document to this Review with an enabled full-context edge first.'}
      </p>}
      {fixed && !clearing && <ReviewProofInput key={JSON.stringify([graph.taskId, graph.id, graph.createdAt, node.id, node.reviewDocumentBindingRevision])}
        graph={graph} node={node} isZh={isZh} />}
      {fixed && !clearing && <Button size="xs" variant="ghost" disabled={busy} onClick={() => begin(null)}>
        {isZh ? '解除固定…' : 'Remove version lock…'}
      </Button>}
      {fixed && clearing && <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
        <span>{isZh ? `解除 V${draft.observed.lockedVersion} 后，普通连线可再次使用文档的活动版本。`
          : `After removing the V${draft.observed.lockedVersion} lock, ordinary edges can use the active version again.`}</span>
        {fixed.waitFor && <span>{isZh ? '也将解除成功等待；这条连线会恢复普通输入。' : 'This also removes the success gate; the edge will again carry ordinary input.'}</span>}
        {fixed.proof && <span>{isZh ? '也将解除本批验证结果要求，连线恢复普通输入。' : 'This also removes the same-batch proof requirement and restores ordinary inputs.'}</span>}
        <Button size="xs" variant="secondary" disabled={busy} onClick={() => void persist()}>
          {isZh ? '确认解除' : 'Remove the lock'}
        </Button>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
          {isZh ? '取消' : 'Cancel'}
        </Button>
      </div>}
      {message && <p role={message.error ? 'alert' : 'status'} className="text-[var(--text-secondary)]">{message.text}</p>}
    </section>
  );
}

function ReviewProofInput({graph, node, isZh}: { graph: Graph; node: GraphNode; isZh: boolean }) {
  const fixed = node.reviewDocumentInput!;
  const [choice, choose] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const choices = graph.edges.flatMap((edge) => {
    const port: ReviewProofPort = { edgeId: edge.id, sourceNodeId: edge.source, output: 'verification', port: 'proof' };
    return validReviewProof(graph, node, fixed.edgeId, port) ? [port] : [];
  });
  const selected = choices.find((port) => port.edgeId === choice);
  if (!choices.length && !fixed.proof && !fixed.waitFor) return null;
  const save = async (proof: ReviewProofPort | null, orderOnly = false) => {
    if (busy) return;
    const { edgeId, sourceNodeId, revisionId, revisionVersion, materialIdentity } = fixed;
    setBusy(true);
    try {
      await apiClient.setReviewDocumentInput(graph.taskId, node.id, { graphId: graph.id, graphCreatedAt: graph.createdAt,
        expectedBindingRevision: node.reviewDocumentBindingRevision ?? 0,
        binding: { edgeId, sourceNodeId, revisionId, revisionVersion, materialIdentity },
        ...(orderOnly && proof ? { waitFor: { edgeId: proof.edgeId, sourceNodeId: proof.sourceNodeId, condition: 'success' as const } } :
          fixed.waitFor ? { waitFor: null } : { proof }) });
      setMessage(isZh ? '已保存，未启动。' : 'Saved. No run started.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save'); }
    finally { setBusy(false); }
  };
  return <fieldset className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
    <legend>{isZh ? '本批验证结果' : 'Same-batch verification result'}</legend>
    <p>{isZh ? '只认本次已确认计划中的指定验证节点，不使用历史结果。可接收结果，或只等成功而不传内容。' :
      'Use the selected Verify in this approved batch, never a previous result. Choose to receive its result or only wait for success.'}</p>
    {fixed.waitFor ? <>
      <p>{choices.some((p) => p.edgeId === fixed.waitFor?.edgeId) ? '' : (isZh ? '连线不可用 · ' : 'Connection unavailable · ')}
        {isZh ? '只等本批验证成功，不传内容' : 'Wait for success in this batch; no content'} · {fixed.waitFor.sourceNodeId}</p>
      <Button size="xs" variant="secondary" disabled={busy} onClick={() => void save(null)}>
        {isZh ? '恢复普通连线输入' : 'Restore ordinary edge input'}</Button>
    </> : fixed.proof ? <>
      <p>{choices.some((p) => p.edgeId === fixed.proof?.edgeId) ? (isZh ? '已要求' : 'Required') :
        (isZh ? '连线不可用' : 'Connection unavailable')} · {fixed.proof.sourceNodeId} · verification → proof</p>
      <Button size="xs" variant="secondary" disabled={busy} onClick={() => void save(null)}>
        {isZh ? '恢复普通连线输入' : 'Restore ordinary edge input'}</Button>
    </> : <>
      <label>{isZh ? '验证节点' : 'Verify node'} <select value={choice} disabled={busy} onChange={(event) => choose(event.target.value)}>
        <option value="">{isZh ? '选择来源' : 'Choose a source'}</option>
        {choices.map((p) => <option key={p.edgeId} value={p.edgeId}>{graph.nodes.find((n) => n.id === p.sourceNodeId)?.title} · {p.sourceNodeId}</option>)}
      </select></label>
      <Button size="xs" variant="secondary" disabled={!selected || busy} onClick={() => selected && void save(selected)}>
        {isZh ? '要求本批结果' : 'Require same-batch result'}</Button>
      <Button size="xs" variant="secondary" disabled={!selected || busy} onClick={() => selected && void save(selected, true)}>
        {isZh ? '只等成功，不传内容' : 'Wait for success without content'}</Button>
    </>}
    {message && <p role="status">{message}</p>}
  </fieldset>;
}
