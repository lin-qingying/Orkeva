import { useId, useMemo, useState } from 'react';
import type { NodeInputManifest, Run } from '@orkeva/shared';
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
  'summary-fallback': ['所请求内容缺失，实际保存摘要', 'Requested output unavailable; saved a summary'],
};

function uniqueByEdge<T extends { edgeId: string }>(rows: readonly T[]): Map<string, T | null> {
  const index = new Map<string, T | null>();
  for (const row of rows) index.set(row.edgeId, index.has(row.edgeId) ? null : row);
  return index;
}

export function recordedEvidenceRows(run: Run) {
  const manifest = run.inputManifest;
  if (run.id.startsWith('run_preview_') || run.compiledContext.nodeId !== run.nodeId || manifest?.version !== 1
    || typeof run.endedAt !== 'number' || !Number.isFinite(run.endedAt)
    || !['completed', 'failed', 'stale'].includes(run.status)) return [];
  const declared = uniqueByEdge(manifest.declared.edges);
  const resolved = uniqueByEdge(manifest.resolved);
  const rows = [];
  for (const [edgeId, slice] of uniqueByEdge(run.compiledContext.slices)) {
    const edge = declared.get(edgeId);
    const source = resolved.get(edgeId);
    if (!slice || !edge?.enabled || !edge.consideredByCompiler || !source
      || edge.sourceNodeId !== slice.sourceNodeId || edge.requestedMode !== slice.mode
      || source.compiler === 'budget-omitted' || source.projection === 'awaiting-artifact' || !slice.content) continue;
    let characters = 0;
    for (const _ of slice.content) characters++;
    rows.push({
      edgeId,
      label: slice.sourceTitle || slice.sourceNodeId,
      projection: source.projection,
      characters,
      clipped: slice.truncated || source.compiler === 'budget-truncated' || source.entityProjectionClipped === true,
      selectedVersion: source.entityRevisionId ? source.entityRevisionVersion : undefined,
      mixesUnversionedValues: source.entityUsesUnversionedValue === true,
    });
  }
  return rows;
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
  const rows = useMemo(() => recordedEvidenceRows(run), [run]);
  // Keep the explicit disclosure and its focus boundary if its same-run
  // material disappears. A different historical identity is keyed by parent.
  if (rows.length === 0 && !visited) return null;

  return (
    <div data-recorded-attempt={run.id} className="rounded-md border border-[var(--border-subtle)] p-2">
      <button type="button" onClick={() => { setVisited(true); setExpanded((open) => !open); }}
        aria-expanded={expanded} aria-controls={expanded ? id : undefined}
        className="cursor-pointer break-all text-left font-medium underline underline-offset-2">
        {isZh ? `${expanded ? '收起' : '查看'}执行 ${run.id} 的证据范围（只读）`
          : `${expanded ? 'Hide' : 'View'} evidence scope for run ${run.id} (read-only)`}
      </button>
      {expanded && <section id={id} aria-label={isZh ? '此执行的证据范围' : 'Evidence scope for this run'}>
        <p className="mt-1">
          {isZh
            ? '列表只显示本次保存的入边材料，不确认最终发给模型的内容。仅查看列表不会发送消息或启动节点。'
            : 'This list shows saved incoming-edge evidence, not what the model received. Viewing it does not send a message or start a run.'}
        </p>
        {rows.length === 0 && <p>{isZh ? '这次执行当前没有可核对的材料。' : 'This run has no currently verifiable evidence.'}</p>}
        {rows.length > 0 && <ul className="mt-1 space-y-1">
          {rows.map((row) => (
            <li key={row.edgeId} className="break-words rounded border border-[var(--border-subtle)] p-1.5">
              <span className="block font-medium">{row.label} · {projectionNames[row.projection][isZh ? 0 : 1]}</span>
              <span>
                {isZh ? `${row.characters} 个字符` : `${row.characters} characters`}
                {row.clipped && (isZh ? ' · 材料已裁剪' : ' · Clipped')}
                {row.selectedVersion !== undefined && (isZh ? ` · 所选实体 v${row.selectedVersion}` : ` · Selected entity v${row.selectedVersion}`)}
                {row.mixesUnversionedValues && (isZh ? ' · 含未分版字段' : ' · Includes unversioned fields')}
              </span>
            </li>
          ))}
        </ul>}
        <ArchivedInputExcerpts key={JSON.stringify([run.id, run.endedAt, run.compiledContext.compiledAt])} run={run} isZh={isZh} />
      </section>}
    </div>
  );
}
