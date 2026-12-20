import { useId, useMemo, useState } from 'react';
import type { NodeInputManifest, Run } from '@orkeva/shared';
import { savedInputProvenance } from '../inspector/saved-input-provenance';
import { ArchivedInputExcerpts } from './ArchivedInputExcerpts';

const projectionNames: Record<NodeInputManifest['resolved'][number]['projection'], [string, string]> = {
  'tool-snapshot': ['工具快照', 'Tool snapshot'],
  decision: ['决策结论', 'Decision outcome'],
  'entity-summary': ['实体摘要', 'Entity summary'],
  'entity-detail': ['实体详情', 'Entity detail'],
  goal: ['任务目标', 'Task goal'],
  'awaiting-artifact': ['等待产物', 'Awaiting output'],
  summary: ['摘要', 'Summary'],
  diff: ['差异', 'Diff'],
  files: ['文件资料', 'File evidence'],
  error: ['失败证据', 'Failure evidence'],
  full: ['完整视图', 'Full view'],
  'verification-result-v1': ['本批验证结果', 'Same-batch verification result'],
  'summary-fallback': ['所请求内容缺失，实际保存摘要', 'Requested output unavailable; saved a summary'],
};

function uniqueByEdge<T extends { edgeId: string }>(rows: readonly T[]): Map<string, T | null> {
  const index = new Map<string, T | null>();
  for (const row of rows) index.set(row.edgeId, index.has(row.edgeId) ? null : row);
  return index;
}

type EvidenceRow = {
  edgeId: string;
  sourceNodeId: string;
  sourceTitle?: string;
  projection: NodeInputManifest['resolved'][number]['projection'];
  characters: number;
  clipped: boolean;
  selectedVersion?: number;
  mixesUnversionedValues: boolean;
};

export function recordedEvidenceView(run: Run) {
  const manifest = run.inputManifest;
  const view = { rows: [] as EvidenceRow[], conflicting: 0, missingProvenance: 0 };
  if (run.id.startsWith('run_preview_') || run.compiledContext.nodeId !== run.nodeId || manifest?.version !== 1
    || typeof run.endedAt !== 'number' || !Number.isFinite(run.endedAt)
    || !['completed', 'failed', 'stale'].includes(run.status)) return view;

  const provenance = new Map(savedInputProvenance(run).map((row) => [row.edgeId, row]));
  // Keep compiler slice order. Only count/display a slice after corroborating
  // its metadata with the same proof used in the saved declaration list.
  for (const [edgeId, slice] of uniqueByEdge(run.compiledContext.slices)) {
    const proof = provenance.get(edgeId);
    if (!slice || proof?.state === 'unverifiable') {
      view.conflicting++;
      continue;
    }
    if (proof?.state !== 'recorded' || typeof proof.declared.sourceNodeId !== 'string' || !proof.declared.sourceNodeId.trim()) {
      view.missingProvenance++;
      continue;
    }
    const source = proof.resolved;
    if (source.compiler === 'budget-omitted' || source.projection === 'awaiting-artifact' || !slice.content) continue;

    let characters = 0;
    for (const _ of slice.content) characters++;
    view.rows.push({
      edgeId,
      sourceNodeId: proof.declared.sourceNodeId,
      sourceTitle: proof.sourceTitle,
      projection: source.projection,
      characters,
      clipped: slice.truncated || source.entityProjectionClipped === true,
      selectedVersion: source.entityRevisionId ? source.entityRevisionVersion : undefined,
      mixesUnversionedValues: source.entityUsesUnversionedValue === true,
    });
  }
  return view;
}

export function recordedEvidenceRows(run: Run) {
  return recordedEvidenceView(run).rows;
}

/** Visible in the expanded scope only. Both the name and ID are archived, not live graph lookups. */
export function RecordedEvidenceList({ rows, isZh }: { rows: EvidenceRow[]; isZh: boolean }) {
  if (!rows.length) return null;
  return (
    <ul className="mt-1 space-y-1">
      {rows.map((row) => (
        <li key={row.edgeId} className="break-words rounded border border-[var(--border-subtle)] p-1.5">
          <span className="block font-medium">{row.sourceTitle && <>{row.sourceTitle} · </>}{projectionNames[row.projection][isZh ? 0 : 1]}</span>
          <span className="block">{isZh ? '来源节点 ID：' : 'Source node ID: '}<code className="break-all">{row.sourceNodeId}</code></span>
          <span>
            {isZh ? `${row.characters} 个字符` : `${row.characters} characters`}
            {row.clipped && (isZh ? ' · 材料已裁剪' : ' · Clipped')}
            {row.selectedVersion !== undefined && (isZh ? ` · 所选实体 v${row.selectedVersion}` : ` · Selected entity v${row.selectedVersion}`)}
            {row.mixesUnversionedValues && (isZh ? ' · 含未分版字段' : ' · Includes unversioned fields')}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Explain why the archived scope does not list every stored fragment. */
export function recordedEvidenceNotices(view: ReturnType<typeof recordedEvidenceView>, isZh: boolean) {
  const { rows, conflicting, missingProvenance } = view;
  const notices: { kind: 'conflicting' | 'missing' | 'empty'; text: string }[] = [];
  if (conflicting > 0) notices.push({ kind: 'conflicting', text: isZh
    ? '有些已存片段的来源或投影与声明不一致，或者无法唯一核对，未列入证据列表。'
    : 'Some saved fragments have conflicting or ambiguous source or projection records. They are not listed as evidence.',
  });
  if (missingProvenance > 0) notices.push({ kind: 'missing', text: isZh
    ? '有些已存片段缺少可核对的来源信息，未列入证据列表。'
    : 'Some saved fragments lack enough source information to verify them. They are not listed as evidence.',
  });
  if (rows.length === 0) notices.push({ kind: 'empty', text: isZh
    ? '这次执行当前没有可核对的材料。' : 'This run has no currently verifiable evidence.',
  });
  return notices;
}

/**
 * Use the Run explicitly selected by the parent history inspector. Do not
 * resolve current graph data or change the old run. The evidence list shows metadata;
 * quotation preparation is its own explicit, local operation.
 */
export function RecordedEvidenceScope({ run, isZh }: { run: Run; isZh: boolean }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [visited, setVisited] = useState(false);
  const view = useMemo(() => recordedEvidenceView(run), [run]);
  const { rows, conflicting, missingProvenance } = view;
  // Keep the explicit disclosure and its focus boundary if its same-run
  // material disappears. A different historical identity is keyed by parent.
  if (rows.length === 0 && conflicting === 0 && missingProvenance === 0 && !visited) return null;

  return (
    <div data-recorded-attempt={run.id} data-canvas-read-only-preview
      className="nokey rounded-md border border-[var(--border-subtle)] p-2">
      <button type="button" onClick={() => { setVisited(true); setExpanded((open) => !open); }}
        aria-expanded={expanded} aria-controls={expanded ? id : undefined}
        className="cursor-pointer break-all text-left font-medium underline underline-offset-2">
        {isZh ? `${expanded ? '收起' : '查看'}执行 ${run.id} 的证据范围（只读）`
          : `${expanded ? 'Hide' : 'View'} evidence scope for run ${run.id} (read-only)`}
      </button>
      {expanded && <section id={id} aria-label={isZh ? '此执行的证据范围' : 'Evidence scope for this run'}>
        <p className="mt-1">
          {isZh
            ? '这里只列出本次保存且来源可核对的材料，不代表模型实际收到了什么。查看不会发送消息或启动执行。'
            : 'This list shows saved evidence with matching source records, not what the model received. Viewing it does not send a message or start a run.'}
        </p>
        {recordedEvidenceNotices(view, isZh).map(({ kind, text }) => <p key={kind}>{text}</p>)}
        <RecordedEvidenceList rows={rows} isZh={isZh} />
        <ArchivedInputExcerpts key={JSON.stringify([run.id, run.endedAt, run.compiledContext.compiledAt])} run={run} isZh={isZh} />
      </section>}
    </div>
  );
}
