import { useEffect, useId, useState } from 'react';
import { ActionButton } from '../../components/ui/ActionButton';
import type { LocalChatAssembly, LocalResponsesAssembly, NodeInputManifest, Run } from '@orkeva/shared';
import {
  attemptPairStillCurrent, compareAttemptInputs, isFinalRecordedAttempt, prepareAttemptPair, retireMissingAttemptPair,
  type AttemptInputComparisonResult, type AttemptPairChoice,
} from './attempt-input-comparison';

const warnings: Record<Extract<AttemptInputComparisonResult, { state: 'unavailable' }>['reason'], [string, string]> = {
  'different-node': ['不能比较不同节点的记录。', 'Records from different nodes cannot be compared.'],
  'same-run': ['请选择另一条执行记录。', 'Choose a different run.'],
  unfinished: ['执行未结束或不是正式历史记录。', 'The execution did not end or is not a recorded run.'],
  'not-recorded': ['至少一条历史执行没有单独保存输入清单；不能推断它的输入。', 'At least one run did not save a separate input manifest; its inputs cannot be inferred.'],
  'unverifiable-fixed-port': ['至少一条执行的固定文档端口记录无法核对，不能比较。', 'At least one run has a fixed document port record that cannot be verified.'],
  'ambiguous-record': ['至少一条历史记录的来源或轮次不唯一，不能安全比较。', 'At least one run has ambiguous sources or turn positions and cannot be compared.'],
};

const projections: Record<NodeInputManifest['resolved'][number]['projection'], [string, string]> = {
  'tool-snapshot': ['工具快照', 'Tool snapshot'], decision: ['决策', 'Decision'],
  'entity-summary': ['实体摘要', 'Entity summary'], 'entity-detail': ['实体详情', 'Entity detail'],
  goal: ['任务目标', 'Task goal'], 'awaiting-artifact': ['尚无产物的提示', 'No-output placeholder'],
  summary: ['摘要', 'Summary'], diff: ['差异', 'Diff'], files: ['文件材料', 'File evidence'],
  error: ['错误材料', 'Error evidence'], full: ['完整视图', 'Full view'],
  'verification-result-v1': ['本批验证结果', 'Same-batch verification result'],
  'summary-fallback': ['缺少所需内容，使用摘要', 'Requested material absent; summary fallback'],
};

type Comparison = Extract<AttemptInputComparisonResult, { state: 'compared' }>;
type Edge = Comparison['edges'][number]['baseline'];
type Handoff = Comparison['changedHandoffs'][number]['baseline'];

function EdgeEvidence({ record, isZh, showFixedPort }: { record: Edge; isZh: boolean; showFixedPort: boolean }) {
  const t = (zh: string, en: string) => isZh ? zh : en;
  if (!record) return <span>{t('这次未声明此连线', 'This edge was not declared')}</span>;
  const { declared, resolved } = record;
  if (declared.orderRelease) return <span className="break-all">
    {t('同批验证成功后放行，不传内容', 'Released by same-batch Verify success; no content')} · {declared.sourceNodeId} ·
    {t('批次', 'Batch')}: {declared.orderRelease.batchId} · {t('来源执行', 'Producer run')}: {declared.orderRelease.sourceRunId}
  </span>;
  return <>
    <span>{t('来源', 'Source')}: {declared.sourceNodeId} · {declared.kind} / {declared.requestedMode}</span>
    <span className="block">{!declared.enabled ? t('停用', 'Disabled')
      : declared.consideredByCompiler ? t('参与编译', 'Considered by compiler') : t('不参与编译', 'Not considered by compiler')}</span>
    <span className="block">{resolved ? projections[resolved.projection][isZh ? 0 : 1] : t('未记录解析来源', 'No resolved source recorded')}
      {resolved?.compiler === 'budget-truncated' && <> · {t('预算裁剪', 'Budget clipped')}</>}
      {resolved?.compiler === 'budget-omitted' && <> · {t('未纳入预算', 'Budget omitted')}</>}
      {resolved?.entityProjectionClipped && <> · {t('实体视图已裁剪', 'Entity view clipped')}</>}
    </span>
    {showFixedPort && <span className="block">
      {resolved?.fixedDocumentPort === 'required-document'
        ? t('已记录通过固定文档端口解析', 'Resolved through the fixed document port')
        : t('未记录固定文档端口', 'No fixed document port recorded')}
    </span>}
    {resolved && <span className="block">
      {resolved.entityRevisionId ? <>{t('实体修订', 'Entity revision')}: {resolved.entityRevisionVersion ? 'v' + resolved.entityRevisionVersion + ' · ' : ''}{resolved.entityRevisionId}</>
        : t('实体修订未记录', 'No entity revision recorded')}
      {resolved.entityUsesUnversionedValue && <> · {t('含未分版字段', 'Includes unversioned fields')}</>}
      {resolved.proof && <> · verification → proof · {t('批次', 'Batch')}: {resolved.proof.batchId} · {t('来源执行', 'Producer run')}: {resolved.proof.sourceRunId}</>}
      {resolved.traceRunId && <> · {t('轨迹来源', 'Trace from')}: {resolved.traceRunId}</>}
    </span>}
  </>;
}

function HandoffEvidence({ record, isZh }: { record: Handoff; isZh: boolean }) {
  const t = (zh: string, en: string) => isZh ? zh : en;
  if (!record) return <span>{t('没有已保存的适配记录', 'No saved adapter record')}</span>;
  return <>
    <span>{record.adapter === 'image' ? t('图片', 'Image') : t('文本', 'Text')} · {record.edgeFormat === 'xml' ? t('编译 XML', 'Compiled XML') : t('正文前缀', 'Text prefix')} · {
      record.adapterReturned ? t('有本地返回', 'Local return saved') : t('未记录返回', 'No saved return')
    }</span>
    <span className="block">{t('角色 / 项目 / 目标', 'Role / Project / Goal')}: {
      [record.roleInstruction, record.projectInstructions, record.taskGoal].map((present) => present ? t('含', 'Yes') : t('无', 'No')).join(' / ')
    }</span>
    {record.imageTextCoverage?.map(({ edgeId, coverage }) => <span key={edgeId} className="block">{edgeId}: {
      coverage === 'complete' ? t('全文', 'Complete') : coverage === 'prefix' ? t('仅前缀', 'Prefix only') : t('未纳入', 'Omitted')
    }</span>)}
  </>;
}

function localAssemblyLabel(state: LocalChatAssembly | undefined, isZh: boolean) {
  if (state === 'retained') return isZh ? '原编译消息保留' : 'Original compiled message retained';
  if (state === 'replaced') return isZh ? '原编译消息已被替换' : 'The original compiled message was replaced';
  if (state === 'unverifiable') return isZh ? '有本地观测，无法核对是否保留' : 'Observed locally; retention could not be verified';
  return isZh ? '未保存可核对的本地观测' : 'No verifiable local observation saved';
}

function responsesAssemblyLabel(state: LocalResponsesAssembly | undefined, isZh: boolean) {
  if (state === 'retained') return isZh ? '原编译输入项保留' : 'Original compiled input item retained';
  if (state === 'replaced') return isZh ? '原编译输入项已被替换' : 'The original compiled input item was replaced';
  if (state === 'unverifiable') return isZh ? '有本地观测，无法核对输入项是否保留' : 'Observed locally; input item retention could not be verified';
  return isZh ? '未保存可核对的 Responses 观测，不能比较。' : 'No verifiable Responses observation saved; cannot compare.';
}

export function AttemptInputComparison({ baseline, attempts, isZh }: { baseline: Run; attempts: Run[]; isZh: boolean }) {
  const id = useId();
  const [choice, setChoice] = useState<AttemptPairChoice>({ stage: 'none' });
  const pair = 'pair' in choice ? choice.pair : undefined;
  const candidates = attempts.filter((item) => item.id !== baseline.id && item.nodeId === baseline.nodeId && isFinalRecordedAttempt(item));
  const comparison = pair ? candidates.find((item) => item.id === pair.peerId) : undefined;
  const pairCurrent = pair !== undefined && attemptPairStillCurrent(pair, baseline, comparison, attempts);
  const comparisonId = pairCurrent ? pair.peerId : '';
  useEffect(() => {
    if (pair && !pairCurrent) setChoice((previous) =>
      'pair' in previous && previous.pair === pair ? retireMissingAttemptPair(previous, baseline, comparison, attempts) : previous);
  }, [pair, pairCurrent, baseline, comparison, attempts]);
  const result = comparison && pairCurrent && choice.stage === 'confirmed' ? compareAttemptInputs(baseline, comparison) : undefined;
  const localChanges = result?.state === 'compared' ? result.changedLocalChatAssemblies : undefined;
  const t = (zh: string, en: string) => isZh ? zh : en;
  const left = t('当前所选', 'Selected run');
  const right = t('另一条记录', 'Compared run');
  const compareLabel = pair && pairCurrent
    ? `${choice.stage === 'confirmed' ? t('收起比较', 'Hide comparison of') : t('比较', 'Compare')} ${pair.baselineId} ${t('和', 'and')} ${pair.peerId}`
    : t('选择另一条记录后比较', 'Choose another run to compare');
  if (!isFinalRecordedAttempt(baseline) || (candidates.length === 0 && choice.stage === 'none')) return null;
  return (
    <details className="nokey space-y-2 rounded-md border border-[var(--border-subtle)] p-2" data-canvas-read-only-preview>
      <summary className="cursor-pointer font-medium">{t('比较两次历史执行的已存输入（只读）', 'Compare two runs’ saved inputs (read-only)')}</summary>
      <label htmlFor={id}>{t('明确选择另一条历史执行', 'Choose another recorded run')}</label>
      <select id={id} value={comparisonId} onChange={(event) => {
        const peer = candidates.find((item) => item.id === event.target.value);
        const next = peer ? prepareAttemptPair(baseline, peer, attempts) : undefined;
        setChoice(next ? { stage: 'chosen', pair: next } : { stage: 'none' });
      }}
        className="block w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] p-1">
        <option value="">{t('尚未选择', 'Not selected')}</option>
        {candidates.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {new Date(candidate.startedAt).toLocaleString(isZh ? 'zh-CN' : 'en-US')} · {candidate.id}
          </option>
        ))}
      </select>
      <p>{t('只比较已保存的声明、来源和本地适配信息。不读取材料正文，不证明输入内容相同，也不证明最终送达。', 'Only saved declarations, provenance, and local adapter metadata are compared. This does not compare material text or verify input identity or delivery.')}</p>
      <ActionButton label={compareLabel} variant="plain" size="auto" tooltip={false}
        className="break-all rounded border border-[var(--border-default)] p-1 aria-disabled:opacity-60"
        aria-disabled={!pairCurrent} aria-expanded={Boolean(result)} aria-controls={result ? id + '-comparison' : undefined}
        onClick={() => {
          if (pairCurrent) setChoice((previous) => 'pair' in previous && previous.pair === pair
            ? { stage: previous.stage === 'confirmed' ? 'chosen' : 'confirmed', pair }
            : previous);
        }} />
      {(choice.stage === 'retired' || (pair && !pairCurrent)) && (
        <p role="status">{t('所选记录缺失或已替换，请重选并确认比较。',
          'A selected record is missing or was replaced. Select and confirm again.')}</p>
      )}
      {result?.state === 'unavailable' && <p role="status" id={id + '-comparison'}>{warnings[result.reason][isZh ? 0 : 1]}</p>}
      {result?.state === 'compared' && <div className="space-y-2" id={id + '-comparison'}>
        <p className="break-all" role="status">{left}: {baseline.id} · {right}: {comparisonId}</p>
        <p>{t('连线记录差异', 'Changed edge records')}: {result.edges.length} · {t('元数据未见差异的连线记录', 'Edge records with no metadata difference')}: {result.unchangedEdges}</p>
        {result.inheritGoal && <p>{t('声明继承目标', 'Goal inheritance requested')}: {
          [result.inheritGoal.baseline, result.inheritGoal.comparison].map((value) => value ? t('是', 'Yes') : t('否', 'No')).join(' → ')
        }</p>}
        {result.edges.map(({ id: edgeId, baseline: a, comparison: b }) => {
          const showFixedPort = a?.resolved?.fixedDocumentPort !== undefined || b?.resolved?.fixedDocumentPort !== undefined;
          return <section key={edgeId} className="break-all rounded border border-[var(--border-subtle)] p-1.5">
            <h6 className="font-medium">{t('已保存的连线 ID', 'Saved edge ID')}: {edgeId}</h6>
            <div><strong>{left}: </strong><EdgeEvidence record={a} isZh={isZh} showFixedPort={showFixedPort} /></div>
            <div><strong>{right}: </strong><EdgeEvidence record={b} isZh={isZh} showFixedPort={showFixedPort} /></div>
          </section>;
        })}
        {result.changedHandoffs.length > 0 && <section>
          <h6 className="font-medium">{t('本地适配记录差异', 'Changed local adapter records')}</h6>
          {result.changedHandoffs.map(({ turn, baseline: a, comparison: b }) => (
            <div key={turn} className="break-all rounded border border-[var(--border-subtle)] p-1.5">
              <span>{t('所存轮次', 'Saved turn')}: {turn}</span>
              <div><strong>{left}: </strong><HandoffEvidence record={a} isZh={isZh} /></div>
              <div><strong>{right}: </strong><HandoffEvidence record={b} isZh={isZh} /></div>
            </div>
          ))}
        </section>}
        {localChanges && <section>
          <h6 className="font-medium">{t('首个本地 Chat Completions 观测差异', 'Changed first local Chat Completions observations')}</h6>
          <p>{t('只比较各轮首个已保存的本地 fetch 入口观测；不代表后续重试，也不证明请求发出、送达或使用。',
            'This compares only the first saved local fetch observation per turn. It does not describe later retries and does not prove transmission, receipt, or use.')}</p>
          {localChanges.map(({ turn, baseline: a, comparison: b }) => (
            <div key={turn} className="break-all rounded border border-[var(--border-subtle)] p-1.5">
              <span>{t('所存轮次', 'Saved turn')}: {turn}</span>
              <div><strong>{left}: </strong>{localAssemblyLabel(a, isZh)}</div>
              <div><strong>{right}: </strong>{localAssemblyLabel(b, isZh)}</div>
            </div>
          ))}
        </section>}
        {(result.localResponsesComparisons || result.incomparableLocalProtocols) && <section>
          <h6 className="font-medium">{t('首个本地 Responses 观测对照', 'First local Responses observations')}</h6>
          <p>{t('只对照已保存的本地 fetch 入口观测，不比较协议间的状态；不代表后续重试，也不证明请求发出、送达或使用。',
            'This compares only saved local fetch observations, never states across protocols. It does not describe later retries and does not prove transmission, receipt, or use.')}</p>
          {result.incomparableLocalProtocols && (
            <div className="break-all rounded border border-[var(--border-subtle)] p-1.5">
              <p>{t('已记录的协议不同，不作同协议比较。', 'Different recorded protocols; no same-protocol comparison.')}</p>
              {[result.incomparableLocalProtocols.baseline, result.incomparableLocalProtocols.comparison].map(({ protocol, turns }, i) => (
                <div key={i}><strong>{i === 0 ? left : right}: </strong>{protocol === 'chat' ? 'Chat Completions' : 'Responses'}
                  {' · '}{t('所存轮次', 'Saved turns')}: {turns.join(', ')}
                </div>
              ))}
            </div>
          )}
          {result.localResponsesComparisons?.map((row) => (
            <div key={row.turn} className="break-all rounded border border-[var(--border-subtle)] p-1.5">
              <span>{t('所存轮次', 'Saved turn')}: {row.turn}</span>
              <div><strong>{left}: </strong>{responsesAssemblyLabel(row.baseline, isZh)}</div>
              <div><strong>{right}: </strong>{responsesAssemblyLabel(row.comparison, isZh)}</div>
            </div>
          ))}
        </section>}
      </div>}
    </details>
  );
}
