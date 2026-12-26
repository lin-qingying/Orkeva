import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { useEffect, useId } from 'react';
import { formatCompiledContextXml } from '@orkeva/core';
import type { NodeInputManifest, Run } from '@orkeva/shared';
import { RecordedEvidenceScope } from '../node-inquiry/RecordedEvidenceScope';
import { ArchivedAttemptSteps } from './ArchivedAttemptSteps';
import { AttemptInputComparison } from './AttemptInputComparison';
import { ToolObservationTiming } from './ToolObservationTiming';
import { savedFixedDocumentPortStatus, savedInputProvenance } from './saved-input-provenance';
import { savedLocalChatAssemblies, savedLocalResponsesAssemblies } from './saved-local-chat-assembly';

export function recordedAttempts(runs: Readonly<Record<string, Run>>, nodeId: string): Run[] {
  return Object.values(runs)
    .filter((run) => run.nodeId === nodeId && !run.id.startsWith('run_preview_'))
    .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
}

const projections: Record<NodeInputManifest['resolved'][number]['projection'], [string, string]> = {
  'tool-snapshot': ['工具快照', 'Tool snapshot'],
  decision: ['决策', 'Decision'],
  'entity-summary': ['实体摘要视图', 'Entity summary view'],
  'entity-detail': ['实体详细视图', 'Entity detail view'],
  goal: ['目标指令', 'Goal instruction'],
  'awaiting-artifact': ['尚无产物的提示', 'No-output placeholder'],
  summary: ['摘要', 'Summary'],
  diff: ['差异', 'Diff'],
  files: ['文件资料', 'File evidence'],
  error: ['失败证据', 'Failure evidence'],
  full: ['完整视图', 'Full view'],
  'verification-result-v1': ['本批验证结果', 'Same-batch verification result'],
  'summary-fallback': ['缺少所请求内容，使用摘要', 'Requested output unavailable; summary fallback'],
};

/** Read terminal metadata only from the selected row, never from the canvas artifact or latest run. */
function SelectedVerifyOutcome({ attempts, run, nodeId, selectedId, isZh }: {
  attempts: Run[]; run: Run; nodeId: string; selectedId: string; isZh: boolean;
}) {
  const local = (zh: string, en: string) => isZh ? zh : en;
  const status = run.status;
  const terminal = status === 'completed' || status === 'failed' || status === 'stale';
  const verified = run.id === selectedId && !run.id.startsWith('run_preview_')
    && run.nodeId === nodeId && run.compiledContext?.nodeId === nodeId
    && attempts.filter((candidate) => candidate.id === selectedId).length === 1
    && terminal && Number.isFinite(run.startedAt) && typeof run.endedAt === 'number'
    && Number.isFinite(run.endedAt) && run.endedAt >= run.startedAt;
  const exitCode = verified ? run.artifact?.testResult?.exitCode : undefined;
  const title = local('所选执行的结果', 'Selected run outcome');
  return (
    <section aria-label={title} className="space-y-1 rounded-md border border-[var(--border-subtle)] p-2">
      <p className="break-all font-medium">{title} · <code>{selectedId}</code></p>
      {!verified ? (
        <p>{local('无法从这条记录核对最终状态。', 'No verifiable final status in this record.')}</p>
      ) : (
        <>
          <p>{local('已归档状态', 'Archived status')}: {status === 'completed' ? local('已完成', 'Completed')
            : status === 'failed' ? local('失败', 'Failed') : local('已过时', 'Stale')}</p>
          <p>{Number.isSafeInteger(exitCode)
            ? <>{local('已存结果中的退出码', 'Exit code in the saved result')}: {exitCode}</>
            : local('没有可核对的已存结果退出码。', 'No verifiable exit code in the saved result.')}</p>
          <p>{local('退出码是结果字段，不证明某条命令实际执行过。', 'A saved exit code is not proof that a command ran.')}</p>
        </>
      )}
    </section>
  );
}

type Props = {
  attempts: Run[];
  latestRunId?: string;
  selectedRunId?: string;
  evidencePanelScope?: string;
  verifyNodeId?: string;
  historyNodeId?: string;
  allowLocalStepEscape?: boolean;
  onSelectRun: (id: string) => void;
  isZh: boolean;
};

export function selectRecordedAttempt(attempts: Run[], selectedRunId?: string, latestRunId?: string) {
  if (selectedRunId !== undefined) return attempts.find((item) => item.id === selectedRunId);
  return attempts.find((item) => item.id === latestRunId) ?? attempts[0];
}

export function RunInputManifest({
  attempts, latestRunId, selectedRunId, evidencePanelScope, verifyNodeId, historyNodeId, onSelectRun, isZh, allowLocalStepEscape = true,
}: Props) {
  const id = useId();
  const run = selectRecordedAttempt(attempts, selectedRunId, latestRunId);
  const initialId = selectedRunId === undefined ? run?.id : undefined;
  useEffect(() => {
    if (initialId) onSelectRun(initialId);
  }, [initialId, onSelectRun]);
  if (!run && selectedRunId === undefined) return null;
  const m = run?.inputManifest;
  const local = (zh: string, en: string) => isZh ? zh : en;
  const provenance = run ? savedInputProvenance(run) : [];
  const uniqueRecordedRun = run && attempts.filter(attempt => attempt.id === run.id).length === 1;
  const chatAssemblies = savedLocalChatAssemblies(uniqueRecordedRun ? run : undefined);
  const responsesAssemblies = savedLocalResponsesAssemblies(uniqueRecordedRun ? run : undefined);
  const completeEdgeIds = provenance.flatMap(row =>
    row.state === 'recorded' && row.resolved.compiler === 'included' ? [row.edgeId] : []);
  return (
    <section aria-labelledby={id + '-title'} className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-ui-11-5px text-[var(--text-secondary)]">
      <h4 id={id + '-title'} className="font-medium text-[var(--text-primary)]">
        {local('所选执行 · 已保存的输入记录', 'Selected run · Saved input evidence')}
      </h4>
      <label htmlFor={id} className="sr-only">{local('选择历史执行', 'Choose a recorded run')}</label>
      <select
        id={id}
        value={run?.id ?? selectedRunId}
        onChange={(e) => onSelectRun(e.target.value)}
        className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] p-1"
      >
        {!run && <option value={selectedRunId}>{local('所选执行已不可用', 'Selected run unavailable')}</option>}
        {attempts.map((attempt) => (
          <option key={attempt.id} value={attempt.id}>
            {new Date(attempt.startedAt).toLocaleString(isZh ? 'zh-CN' : 'en-US')} · {attempt.id}
          </option>
        ))}
      </select>
      {uniqueRecordedRun && run && run.id === selectedRunId && !run.id.startsWith('run_preview_') &&
        historyNodeId && run.nodeId === historyNodeId && run.compiledContext?.nodeId === historyNodeId &&
        run.status === 'stale' && run.interruptionReason === 'approved-plan-changed' &&
        Number.isFinite(run.startedAt) && typeof run.endedAt === 'number' &&
        Number.isFinite(run.endedAt) && run.endedAt >= run.startedAt && (
          <p>{local('已批准的计划发生了变化，这次执行已中断。', 'The approved plan changed, so this run was interrupted.')}</p>
      )}
      {run && selectedRunId && verifyNodeId && (
        <SelectedVerifyOutcome attempts={attempts} run={run} selectedId={selectedRunId} nodeId={verifyNodeId} isZh={isZh} />
      )}
      {!run ? (
        <p>{local('所选执行已不可用，请手动选择其他记录。', 'This run is unavailable. Select another run explicitly.')}</p>
      ) : !m ? (
        <p>{local('旧运行只保存了编译包，没有单独的解析来源或发出记录。', 'This older run saved a compiled packet without separate resolution or delivery evidence.')}</p>
      ) : (
        <>
          <p>{local('来源在节点起跑时记录，不是排队快照；不会随当前画布改动。', 'Sources are recorded at launch, not when queued, and do not follow current canvas edits.')}</p>
          {run.status !== 'completed' && run.status !== 'failed' && (
            <p>{local('这次执行的记录可能还不完整。显示 0 条不代表没有调用适配器或工具。',
              'These saved details may be incomplete. A count of zero does not mean no adapter or tool was called.')}</p>
          )}
          <details open>
            <summary className="cursor-pointer font-medium">{local('声明与解析', 'Declared and resolved')}</summary>
            <p>{local('包括节点指令', 'Includes the declared node instruction')} · {m.declared.inheritGoal ? local('声明继承目标', 'Inherit goal requested') : local('未声明继承目标', 'No goal inheritance requested')}</p>
            {run && savedFixedDocumentPortStatus(run, provenance) === 'unverifiable' && (
              <p>{local('此执行的固定文档端口记录无法核对。', 'The fixed document port record for this run cannot be verified.')}</p>
            )}
            {m.declared.edges.length === 0 && <p>{local('未声明入边。', 'No declared incoming edges.')}</p>}
            <ul className="mt-1 space-y-1">
              {provenance.map((row) => {
                const resolved = row.state === 'recorded' ? row.resolved : undefined;
                const declared = row.declared;
                return (
                  <li key={row.edgeId} className="break-all rounded-md border border-[var(--border-subtle)] p-1.5">
                    {declared ? (
                      <span>{local('历史声明来源', 'Historically declared source')}: {declared.sourceNodeId}{!declared.orderRelease && <> → {declared.requestedMode}</>}</span>
                    ) : (
                      <span>{local('历史入边', 'Historical incoming edge')}: {row.edgeId}</span>
                    )}
                    {row.state === 'recorded' && row.sourceTitle && (
                      <span className="block">{local('已保存的来源名称', 'Saved source title')}: {row.sourceTitle}</span>
                    )}
                    <span className="block">
                      {resolved ? projections[resolved.projection][isZh ? 0 : 1]
                        : row.state === 'unverifiable' ? local('所保存的来源记录无法核对', 'Saved source records cannot be verified')
                          : row.state === 'not-recorded' ? local('没有已保存的解析记录', 'No saved resolution record')
                            : row.state === 'order-only' ? <>{local('同批成功后放行，不传内容', 'Released by success in this batch; no content')} · {local('批次', 'Batch')}: {declared?.orderRelease?.batchId} · {local('来源执行', 'Producer run')}: {declared?.orderRelease?.sourceRunId}</>
                            : row.state === 'lineage' ? local('仅谱系', 'Lineage only')
                              : local('已停用', 'Disabled')}
                      {resolved?.fixedDocumentPort === 'required-document' ? (
                        <> · {local('已记录通过固定文档端口解析', 'Resolved through the fixed document port')}</>
                      ) : resolved?.projection === 'entity-detail' && declared?.kind === 'context' &&
                        declared.requestedMode === 'full' ? (
                        <> · {local('未记录固定文档端口', 'No fixed document port recorded')}</>
                      ) : null}
                      {resolved?.entityRevisionId && <> · v{resolved.entityRevisionVersion} ({resolved.entityRevisionId})</>}
                      {resolved?.entityUsesUnversionedValue && <> · {local('部分取自未分版字段', 'Includes unversioned fields')}</>}
                      {resolved?.proof && <> · verification → proof · {local('批次', 'Batch')}: {resolved.proof.batchId} · {local('来源执行', 'Producer run')}: {resolved.proof.sourceRunId}</>}
                      {resolved?.traceRunId && <> · {local('轨迹来源', 'Trace from')}: {resolved.traceRunId}</>}
                      {resolved?.entityProjectionClipped && <> · {local('实体视图已裁剪', 'Entity view clipped')}</>}
                      {resolved?.compiler === 'budget-truncated' && <> · {local('预算裁剪', 'Clipped by budget')}</>}
                      {resolved?.compiler === 'budget-omitted' && <> · {local('预算未纳入', 'Omitted by budget')}</>}
                    </span>
                    {resolved?.projection === 'files' && (
                      resolved.autoFileReads ? (
                        <div className="mt-1 border-l border-[var(--border-subtle)] pl-1.5">
                          <p>{local('自动文件清单的已保存引用', 'Saved references for the automatic file list')}</p>
                          <p>{local('来源执行', 'Producer run')}: {resolved.autoFileReads.producerRunId}</p>
                          <p>{local('只标明曾将文件加入清单的读取分项，不代表其他读取、文件版本或送达。', 'Each reference is the read item that added the file to the list. This does not attest other reads, a resource version, or delivery.')}</p>
                          <ul>
                            {resolved.autoFileReads.entries.map(({ file, stepIndex, item }) => (
                              <li key={file}>
                                {local('文件条目', 'File-list item')} {file} · {local('来源步骤', 'Producer step')} {stepIndex + 1} · {local('读取分项', 'Read item')} {item}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : (
                        <p>{local('未记录可核对的内置读取引用。', 'No verifiable built-in read reference was saved.')}</p>
                      )
                    )}
                  </li>
                );
              })}
            </ul>
          </details>
          <details>
            <summary className="cursor-pointer font-medium">{local('已保存的本地适配器记录', 'Saved local adapter records')} ({m.handoffs.length})</summary>
            <p>{local('不记录最终发出的请求，不能确认提供商收到哪些内容。', 'The final transport request is not recorded; provider receipt of any content is unverified.')}</p>
            <ul className="mt-1 space-y-1">
              {m.handoffs.map((handoff, index) => {
                const isText = handoff.adapter === 'text' && handoff.edgeFormat === 'xml';
                const first = isText ? chatAssemblies.get(handoff.turn) : undefined;
                const firstResponses = isText ? responsesAssemblies.get(handoff.turn) : undefined;
                return (
                  <li key={index} className="break-all">
                    {local('第', 'Turn ')}{handoff.turn}{local('轮', '')} · {handoff.adapter === 'image' ? local('图片', 'Image') : local('文本', 'Text')}
                    {' · '}{handoff.adapterReturned ? local('有本地返回', 'Adapter returned') : local('未记录返回', 'No recorded return')}
                    {' · '}{handoff.edgeFormat === 'xml' ? local('XML 编译包', 'Compiled XML') : local('正文前 1200 个 UTF-16 代码单元', 'First 1,200 UTF-16 code units of slice text')}
                    {handoff.roleInstruction && <> · {local('角色指令', 'Role instruction')}</>}
                    {handoff.projectInstructions && <> · {local('项目规则', 'Project instructions')}</>}
                    {handoff.taskGoal && <> · {local('任务目标', 'Task goal')}</>}

                    {firstResponses && (
                      <div className="mt-1 border-l border-[var(--border-subtle)] pl-1.5">
                        <p>{local('本轮首个有记录的 Responses 文本请求（本地 fetch 入口）', 'First recorded Responses text request this turn (local fetch entry)')}</p>
                        <p>{firstResponses === 'retained'
                          ? local('保留原编译输入项。', 'Original compiled input item retained.')
                          : firstResponses === 'replaced' ? local('原编译输入项已被替换。', 'The original compiled input item was replaced.')
                            : local('无法核对原编译输入项是否保留。', 'Retention of the original compiled input item could not be verified.')}</p>
                        {firstResponses === 'retained' && (
                          completeEdgeIds.length > 0
                            ? <p>{local('完整编译片段的入边', 'Edges with complete compiled slices')}: {completeEdgeIds.join(', ')}</p>
                            : <p>{local('没有可核对的完整编译片段。', 'No complete compiled slices can be identified.')}</p>
                        )}
                        <p>{local('只记录标准文本输入的本地组装，不证明续接状态、后续重试、请求发出、送达或使用。',
                          'This records only local assembly of standard text input. It does not attest continuation state, later retries, transmission, receipt, or use.')}</p>
                      </div>
                    )}
                    {isText && !firstResponses && (
                      first ? (
                        <div className="mt-1 border-l border-[var(--border-subtle)] pl-1.5">
                          <p>{local('本轮首个有记录的 Chat Completions 请求（本地 fetch 入口）', 'First recorded Chat Completions request this turn (local fetch entry)')}</p>
                          <p>{first === 'retained'
                            ? local('保留原编译消息。', 'Original compiled message retained.')
                            : first === 'replaced' ? local('原编译消息已被替换。', 'The original compiled message was replaced.')
                              : local('无法核对原编译消息是否保留。', 'Retention of the original compiled message could not be verified.')}</p>
                          {first === 'retained' && (
                            completeEdgeIds.length > 0
                              ? <p>{local('完整编译片段的入边', 'Edges with complete compiled slices')}: {completeEdgeIds.join(', ')}</p>
                              : <p>{local('没有可核对的完整编译片段。', 'No complete compiled slices can be identified.')}</p>
                          )}
                          <p>{local('不代表其他重试，也不证明请求已发出、被收到或使用。', 'This does not attest to other retries, transmission, receipt, or use.')}</p>
                        </div>
                      ) : (
                        <p>{local('未记录可核对的本地文本请求。', 'No verifiable local text request was recorded.')}</p>
                      )
                    )}
                    {handoff.imageTextCoverage?.map((entry) => (
                      <span key={entry.edgeId} className="block">
                        {entry.edgeId}: {entry.coverage === 'complete' ? local('全文', 'Complete')
                          : entry.coverage === 'prefix' ? local('仅前缀', 'Prefix only') : local('未纳入', 'Omitted')}
                      </span>
                    ))}
                  </li>
                );
              })}
            </ul>
          </details>
          <details>
            <summary className="cursor-pointer font-medium">{local('已保存的工具结果与错误', 'Saved tool results and errors')} ({m.observations.length + m.unlistedObservationCount})</summary>
            <p>{local('仅列入已记录的结果或错误，不包括所有内部提示和工具尝试。不证明动作实际执行、已发给模型或供下游复用。此处不另存资源版本、参数或原文。',
              'Only saved result or error entries are counted, not every internal notice or tool attempt. This does not prove the action ran or the material reached a model or downstream node. Resource versions, arguments, and raw results are not copied here.')}</p>
            <ul>
              {m.observations.map((entry) => {
                const step = run.steps[entry.stepIndex];
                return (
                  <li className="break-all" key={entry.stepIndex}>
                    {step?.kind === 'tool' && step.id === entry.stepId
                      ? <>{local('步骤', 'Step')} {entry.stepIndex + 1} · {step.tool}</> : entry.stepId}
                    {' · '}{entry.result !== 'ok' ? local('错误消息', 'Error message')
                      : entry.readFile ? local('工具已返回响应', 'Tool returned a response') : local('成功结果', 'Success result')}
                    {entry.truncatedBeforeAppend && <> · {local('工作消息已裁剪', 'Working message clipped')}</>}
                    <ToolObservationTiming recordedAfterTurn={entry.recordedAfterTurn} handoffs={m.handoffs} isZh={isZh} />
                    {entry.readFile && (
                      <div className="mt-1 border-l border-[var(--border-subtle)] pl-1.5">
                        <p>{local('内置文件读取 · 路径和资源版本未另存', 'Built-in file read · Paths and resource versions not recorded here')}</p>
                        {entry.readFile.outcome === 'no-confirmed-result' && (
                          <p>{local('记录了读取请求，没有已确认的结果。', 'A read was requested; no result is confirmed.')}</p>
                        )}
                        {entry.truncatedBeforeAppend && (
                          <p>{local('以下是裁剪前的工具返回，不能确认各项保留在工作消息中。',
                            'These tool results precede clipping; individual retention in the working message is unverified.')}</p>
                        )}
                        <ul>
                          {entry.readFile.items.map((item) => (
                            <li key={item.item}>
                              {local('第', 'Item ')}{item.item}{local('项', '')} · {
                                item.outcome === 'text' ? local('读到文本', 'Text returned')
                                  : item.outcome === 'binary-omitted' ? local('二进制，未返回文件正文', 'Binary; no file body returned')
                                    : item.outcome === 'error' ? local('读取失败', 'Read failed')
                                      : item.outcome === 'empty-range' ? local('该范围无内容', 'No content in this range')
                                        : local('未确认读取结果', 'Read result unknown')
                              }
                              {item.range && <> · {local('行', 'Lines ')}{item.range.startLine}–{item.range.endLine}
                                {item.range.partial && <> ({local('部分', 'partial')})</>}</>}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {m.unlistedObservationCount > 0 && <p>{local('未逐条记录', 'Not individually listed')}: {m.unlistedObservationCount}</p>}
          </details>
        </>
      )}
      {selectedRunId !== undefined && evidencePanelScope && (
        <ArchivedAttemptSteps scope={evidencePanelScope} selectedRunId={selectedRunId} run={run} isZh={isZh}
          allowLocalEscape={allowLocalStepEscape} />
      )}
      {run && selectedRunId === run.id && evidencePanelScope && (
        <RecordedEvidenceScope
          key={JSON.stringify([evidencePanelScope, run.id, run.startedAt, run.endedAt,
            run.compiledContext.compiledAt, run.inputManifest?.version])}
          run={run}
          isZh={isZh}
        />
      )}
      {run && selectedRunId === run.id && evidencePanelScope && (
        <AttemptInputComparison key={JSON.stringify([evidencePanelScope, run.id])} baseline={run} attempts={attempts} isZh={isZh} />
      )}
      {run && (
        <details>
          <summary className="cursor-pointer font-medium">{local('已保存的编译包（不是最终请求）', 'Saved compiled packet (not the transport request)')}</summary>
          <ScrollableReadingRegion label={local('已保存的编译包内容', 'Saved compiled packet content')}
            resetKey={JSON.stringify([evidencePanelScope, run.id])}
            className="mt-2 max-h-36 rounded-lg bg-[var(--bg-input)] p-2 font-mono text-ui-10-5px">
            <pre>{formatCompiledContextXml(run.compiledContext)}</pre>
          </ScrollableReadingRegion>
        </details>
      )}
    </section>
  );
}
