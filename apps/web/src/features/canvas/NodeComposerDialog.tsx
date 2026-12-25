import { EditorForm, EditorCreationStatus, useEditorSubmission } from '../../components/ui/EditorForm';
import { localToolExample } from '../../services/tool-example';
import { useId, useState } from 'react';
import type {
  ArtifactEntityKind,
  EdgeKind,
  EdgePayloadMode,
  NodeType,
  ToolNodeKind,
} from '@orkeva/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input, Textarea } from '../../components/ui/Input';
import { Select } from '../../components/ui/Select';
import { FieldRow } from '../../components/ui/SectionCard';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useGraphStore, type NodeComposerRequest } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { NodeRoleIcon } from './nodes/NodePrimitives';
import {
  captureCanvasTaskSession,
  captureCanvasTaskVisit,
  isCurrentCanvasTaskSession,
  isCurrentCanvasTaskVisit,
  type CanvasTaskSession,
  type CanvasTaskVisit,
} from './canvas-task-visit';
import {
  EDGE_KIND_META,
  EDGE_KINDS,
  EDGE_MODE_META,
  EDGE_MODES,
  NODE_FAMILIES,
  NODE_TYPE_META,
} from './theme';

type CanvasSessionState = Parameters<typeof captureCanvasTaskVisit>[0];
type CreatedNodeGraph = NonNullable<CanvasSessionState['graph']> & { nodes: readonly { id: string }[] };

function hasGraphOrigin(origin: CanvasTaskSession | CanvasTaskVisit): origin is CanvasTaskVisit {
  return 'graphId' in origin && 'graphCreatedAt' in origin;
}

export function resolveCreatedNodeHistoryOrigin(
  origin: CanvasTaskVisit | CanvasTaskSession,
  live: CanvasSessionState,
  createdId: string,
  reloadedGraph?: CreatedNodeGraph | null,
): CanvasTaskVisit | null {
  if (hasGraphOrigin(origin)) return isCurrentCanvasTaskVisit(origin, live) ? origin : null;
  if (!isCurrentCanvasTaskSession(origin, live) || !reloadedGraph?.nodes.some(node => node.id === createdId)) return null;
  const adopted = captureCanvasTaskVisit({ ...live, graph: reloadedGraph });
  return adopted && isCurrentCanvasTaskVisit(adopted, live) ? adopted : null;
}

const requestKeys = new WeakMap<NodeComposerRequest, number>();
let nextRequestKey = 0;

function requestKey(req: NodeComposerRequest) {
  // Open actions allocate a request. Keep that identity stable across ordinary
  // canvas updates, without owning a second copy of the request in the store.
  const current = requestKeys.get(req);
  if (current !== undefined) return current;
  const key = ++nextRequestKey;
  requestKeys.set(req, key);
  return key;
}

export function NodeComposerDialog() {
  const activeTaskId = useGraphStore(s => s.activeTaskId);
  const req = useGraphStore(s => s.nodeComposerRequest);
  if (!req || !activeTaskId) return null;
  return <NodeComposerEditor key={`${activeTaskId}:${requestKey(req)}`} req={req} activeTaskId={activeTaskId} />;
}

function NodeComposerEditor({ req, activeTaskId }: { req: NodeComposerRequest; activeTaskId: string }) {
  const autoRunFieldId = useId();
  const selectionGroupId = useId();
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';

  const graph = useGraphStore(s => s.graph);
  const closeNodeComposer = useGraphStore(s => s.closeNodeComposer);

  const [nodeType, setNodeType] = useState<NodeType>(req.defaultType);
  const [title, setTitle] = useState(() => {
    const meta = NODE_TYPE_META[req.defaultType];
    return isZh ? meta.labelZh : meta.labelEn;
  });
  const [prompt, setPrompt] = useState('');
  const [edgeKind, setEdgeKind] = useState<EdgeKind>(() => req.defaultType === 'artifact' ? 'produces' : 'context');
  const [payloadMode, setPayloadMode] = useState<EdgePayloadMode>(() => req.mode === 'append' ? req.defaultPayloadMode : 'summary');
  const [toolKind, setToolKind] = useState<ToolNodeKind>('terminal');
  const [toolTarget, setToolTarget] = useState('');
  const [artifactKind, setArtifactKind] = useState<ArtifactEntityKind>('document');
  const [decisionOptionsRaw, setDecisionOptionsRaw] = useState(() => isZh ? '方案 A\n方案 B' : 'Option A\nOption B');
  const [autoRun, setAutoRun] = useState(false);
  const submission = useEditorSubmission();
  const submitting = submission.pending;
  const [error, setError] = useState<string | null>(null);

  const parentNode =
    req.mode === 'append' ? graph?.nodes.find((n) => n.id === req.parentNodeId) : undefined;
  const isTool = nodeType === 'tool';
  const isArtifact = nodeType === 'artifact';
  const isDecision = nodeType === 'decision';
  const isGroup = nodeType === 'group';
  const isProcess = !isTool && !isArtifact && !isDecision && !isGroup;

  const handleSelectType = (next: NodeType) => {
    const prevMeta = NODE_TYPE_META[nodeType];
    const nextMeta = NODE_TYPE_META[next];
    const defaultPrev = isZh ? prevMeta.labelZh : prevMeta.labelEn;
    if (!title.trim() || title.trim() === defaultPrev) {
      setTitle(isZh ? nextMeta.labelZh : nextMeta.labelEn);
    }
    setNodeType(next);
    if (next === 'artifact') setEdgeKind('produces');
    else if (next === 'review' || next === 'fix') setEdgeKind('feedback');
    else setEdgeKind('context');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanTitle || (isProcess && !cleanPrompt) || submission.isPending()) return;

    const opening = useGraphStore.getState();
    // The first standalone node can create the graph itself. A nonempty or
    // append canvas must already have an exact graph identity.
    const origin = opening.graph || req.mode === 'append'
      ? captureCanvasTaskVisit(opening) : captureCanvasTaskSession(opening);
    if (!origin || origin.taskId !== activeTaskId || opening.nodeComposerRequest !== req) return;

    const now = Date.now();
    const extraFields = {
      nodeKind: isTool
        ? ('tool' as const)
        : isArtifact
          ? ('artifact' as const)
          : isDecision
            ? ('decision' as const)
            : isGroup
              ? ('group' as const)
              : ('process' as const),
      toolConfig: isTool
        ? {
            toolKind,
            command: toolKind === 'terminal' ? toolTarget.trim() || undefined : undefined,
            url:
              toolKind === 'browser' || toolKind === 'http_client'
                ? toolTarget.trim() || localToolExample()
                : undefined,
            dbPath: toolKind === 'database' ? toolTarget.trim() || undefined : undefined,
            previewFormat: toolKind === 'live_preview' ? ('html' as const) : undefined,
          }
        : undefined,
      artifactEntity: isArtifact
        ? {
            kind: artifactKind,
            content: cleanPrompt,
            revisions: [
              {
                id: `rev_${now.toString(36)}`,
                version: 1,
                createdAt: now,
                editedBy: 'user' as const,
                content: cleanPrompt,
              },
            ],
            activeVersion: 1,
          }
        : undefined,
      decisionState: isDecision
        ? {
            question: cleanPrompt || cleanTitle,
            options: decisionOptionsRaw
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean)
              .map((label, i) => ({ id: `opt_${i + 1}`, label })),
            allowCustom: true,
          }
        : undefined,
    };

    const create = (initial: boolean) => {
      const fields = { title: cleanTitle, prompt: cleanPrompt, type: nodeType, ...extraFields, autoRun: initial && isProcess && autoRun };
      return req.mode === 'append'
        ? apiClient.appendNode(origin.taskId, req.parentNodeId, {
            ...fields, edgeKind, payloadMode,
            ...(initial ? { placementHint: isArtifact || isTool ? 'satellite' : 'flow' } : {}),
          })
        : apiClient.createNode(origin.taskId, { ...fields, position: req.position });
    };

    if (!submission.begin()) return;
    setError(null);
    try {
      const { node } = await create(true);
      let latest = useGraphStore.getState();
      if (!isCurrentCanvasTaskSession(origin, latest)) return;

      // A WebSocket patch can synthesize temporary graph metadata on a blank
      // canvas; only the authoritative reload can prove the new history owner.
      const reloadedGraph = hasGraphOrigin(origin) ? undefined : await latest.syncActiveTaskSilently();
      latest = useGraphStore.getState();
      const historyOrigin = resolveCreatedNodeHistoryOrigin(origin, latest, node.id, reloadedGraph);
      if (!historyOrigin) {
        // The write succeeded on its original task. If we could not verify a
        // first graph, do not attach history or offer to submit it a second time.
        if (!hasGraphOrigin(origin) && isCurrentCanvasTaskSession(origin, latest) && latest.nodeComposerRequest === req) {
          latest.closeNodeComposer();
        }
        return;
      }

      let createdId = node.id;
      latest.pushUndoEntry({
        label: `${req.mode === 'append' ? t('canvas.append') : isZh ? '新建节点' : 'Create node'} · ${cleanTitle}`,
        undo: async () => { await apiClient.deleteNode(origin.taskId, createdId); },
        redo: async () => { createdId = (await create(false)).node.id; },
      }, historyOrigin);

      // History belongs to the original intact visit even if the draft was
      // dismissed. Selection and the editor handoff require the same opener.
      latest = useGraphStore.getState();
      if (latest.nodeComposerRequest !== req || !isCurrentCanvasTaskVisit(historyOrigin, latest)) return;
      latest.closeNodeComposer();
      latest = useGraphStore.getState();
      if (!latest.nodeComposerRequest && isCurrentCanvasTaskVisit(historyOrigin, latest) &&
          latest.selectedNodeId === opening.selectedNodeId && latest.selectedEdgeId === opening.selectedEdgeId &&
          latest.boxMoveSelection === opening.boxMoveSelection && latest.reviewInputInspection === opening.reviewInputInspection &&
          latest.inspectorTab === opening.inspectorTab && latest.activeToolWorkbenchNodeId === opening.activeToolWorkbenchNodeId) {
        latest.selectNode(createdId);
        const afterSelection = useGraphStore.getState();
        if (isTool && !afterSelection.nodeComposerRequest && isCurrentCanvasTaskVisit(historyOrigin, afterSelection) &&
            afterSelection.selectedNodeId === createdId && afterSelection.activeToolWorkbenchNodeId === opening.activeToolWorkbenchNodeId) {
          afterSelection.openToolWorkbench(createdId);
        }
      }
    } catch (err) {
      const latest = useGraphStore.getState();
      if (latest.nodeComposerRequest === req && isCurrentCanvasTaskSession(origin, latest) &&
          (!hasGraphOrigin(origin) || isCurrentCanvasTaskVisit(origin, latest))) {
        setError(err instanceof Error ? err.message : (isZh ? '无法创建节点。' : 'Failed to create node'));
      }
    } finally {
      submission.finish();
    }
  };

  return (
    <Dialog
      open
      onClose={closeNodeComposer}
      title={
        req.mode === 'append'
          ? isZh
            ? `追加下游节点${parentNode ? `（上游：${parentNode.title}）` : ''}`
            : `Append downstream node${parentNode ? ` (from ${parentNode.title})` : ''}`
          : isZh
            ? '新建画布节点'
            : 'Create canvas node'
      }
      maxWidthClass="max-w-[560px]"
    >
      <EditorCreationStatus pending={submitting} dismissible />
      <EditorForm pending={submitting} onSubmit={(e) => void handleSubmit(e)} className="max-h-[82vh] space-y-4 overflow-y-auto p-5">
        {/* Coding-First Universal 4-Family Node Type Picker */}
        <div role="group" aria-label={isZh ? '节点类型' : 'Node type'}
          className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5">
          {NODE_FAMILIES.map((fam) => (
            <div key={fam.id} role="group" aria-labelledby={selectionGroupId + '-' + fam.id} className="flex flex-wrap items-center gap-1.5">
              <span id={selectionGroupId + '-' + fam.id} className="w-28 shrink-0 text-[10.5px] font-medium text-[var(--text-muted)]">
                {isZh ? fam.labelZh : fam.labelEn}
              </span>
              <div className="flex flex-1 flex-wrap gap-1">
                {fam.types.map((nt) => {
                  const m = NODE_TYPE_META[nt];
                  const active = nodeType === nt;
                  return (
                    <Button key={nt} variant="plain" type="button" disabled={submitting} aria-pressed={active}
                      onClick={() => handleSelectType(nt)}
                      className={`inline-flex cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span aria-hidden="true" style={{ color: m.accentHex }}>
                        <NodeRoleIcon type={nt} className="h-3 w-3" />
                      </span>
                      <span>{isZh ? m.labelZh : m.labelEn}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <FieldRow layout="stacked" label={isZh ? '节点标题' : 'Title'} control={
          <Input readOnly={submitting} value={title} onChange={(e) => setTitle(e.target.value)} />
        } />

        {isTool && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FieldRow layout="stacked" label={isZh ? '软件工具类型' : 'Software tool'} control={
              <Select
                disabled={submitting} value={toolKind}
                onChange={(v) => setToolKind(v as ToolNodeKind)}
                options={[
                  { value: 'terminal', label: isZh ? '实时终端 (Terminal)' : 'Terminal' },
                  { value: 'browser', label: isZh ? '内置浏览器 (Browser)' : 'Browser' },
                  { value: 'http_client', label: isZh ? '接口调试 (HTTP Client)' : 'HTTP Client' },
                  { value: 'database', label: isZh ? '数据库 (SQLite)' : 'Database' },
                  { value: 'live_preview', label: isZh ? '渲染沙箱 (HTML / SVG)' : 'Live Preview' },
                ]}
                className="w-full"
              />
            } />
            {toolKind !== 'live_preview' && (
              <FieldRow layout="stacked" label={
                toolKind === 'terminal'
                  ? isZh ? '启动命令（可选）' : 'Command (optional)'
                  : toolKind === 'database'
                    ? isZh ? '数据库路径（留空默认库）' : 'DB path'
                    : isZh ? '目标 URL（可选）' : 'Target URL'
              } control={
                <Input
                  mono readOnly={submitting}
                  value={toolTarget}
                  onChange={(e) => setToolTarget(e.target.value)}
                  placeholder={
                    toolKind === 'terminal'
                      ? 'pnpm dev'
                      : toolKind === 'browser' || toolKind === 'http_client'
                        ? localToolExample()
                        : ''
                  }
                />
              } />
            )}
          </div>
        )}

        {isArtifact && (
          <FieldRow layout="stacked" label={isZh ? '实体内容类型' : 'Artifact kind'} control={
            <Select
              disabled={submitting} value={artifactKind}
              onChange={(v) => setArtifactKind(v as ArtifactEntityKind)}
              options={[
                { value: 'document', label: isZh ? '文档 / 大纲 / 正文 (Markdown)' : 'Document (Markdown)' },
                { value: 'structured', label: isZh ? '结构化设定 / 清单' : 'Structured Note' },
              ]}
              className="w-full"
            />
          } />
        )}

        {isDecision && (
          <FieldRow layout="stacked" label={isZh ? '候选方案（每行一个）' : 'Options (one per line)'} control={
            <Textarea readOnly={submitting} rows={3} value={decisionOptionsRaw} onChange={(e) => setDecisionOptionsRaw(e.target.value)} />
          } />
        )}

        {!isTool && !isGroup && (
          <FieldRow layout="stacked" label={
            isArtifact
              ? isZh ? '初始正文内容（支持 Markdown）' : 'Initial content (Markdown)'
              : isDecision
                ? isZh ? '需要决策的问题描述' : 'Decision question'
                : isZh ? '节点执行指令 (Prompt)' : 'Node prompt'
          } control={
            <Textarea
              data-dialog-initial-focus
              rows={4} readOnly={submitting}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                isArtifact
                  ? isZh
                    ? '输入文档、大纲、角色设定或架构说明…'
                    : 'Write document or spec content…'
                  : isZh
                    ? '清晰描述此节点要完成的任务、目标文件或创作要求…'
                    : 'Describe the exact goal, target files, or creative brief…'
              }
            />
          } />
        )}

        {/* Edge Kind & Payload Mode when appending */}
        {req.mode === 'append' && (
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <div role="group" aria-labelledby={selectionGroupId + '-edge-kind'} className="flex flex-wrap items-center justify-between gap-2">
              <span id={selectionGroupId + '-edge-kind'} className="text-[11px] text-[var(--text-secondary)]">
                {isZh ? '连线语义类型' : 'Edge kind'}
              </span>
              <div className="flex flex-wrap gap-1">
                {EDGE_KINDS.map((k) => (
                  <Button key={k} variant="plain" type="button" disabled={submitting} aria-pressed={edgeKind === k}
                    onClick={() => setEdgeKind(k)}
                    className={`cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition ${
                      edgeKind === k
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)]'
                    }`}
                  >
                    {isZh ? EDGE_KIND_META[k].labelZh : EDGE_KIND_META[k].labelEn}
                  </Button>
                ))}
              </div>
            </div>
            <div role="group" aria-labelledby={selectionGroupId + '-edge-payload'} className="flex flex-wrap items-center justify-between gap-2">
              <span id={selectionGroupId + '-edge-payload'} className="text-[11px] text-[var(--text-secondary)]">
                {isZh ? '上下文载荷模式' : 'Payload mode'}
              </span>
              <div className="flex flex-wrap gap-1">
                {EDGE_MODES.map((m) => (
                  <Button key={m} variant="plain" type="button" disabled={submitting} aria-pressed={payloadMode === m}
                    onClick={() => setPayloadMode(m)}
                    className={`inline-flex cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition ${
                      payloadMode === m
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)]'
                    }`}
                  >
                    <span aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: EDGE_MODE_META[m].stroke }}
                    />
                    <span>{m}</span>
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Auto-run toggle only for AI Process nodes */}
        {isProcess && (
          <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
            <div>
              <div id={autoRunFieldId + '-label'} className="text-[12px] font-medium text-[var(--text-primary)]">
                {isZh ? '创建后立即开始执行' : 'Run immediately after creating'}
              </div>
              <div id={autoRunFieldId + '-description'} className="text-[11px] text-[var(--text-muted)]">
                {isZh
                  ? '关闭时保持等待状态，方便你连线或调整模型后再运行'
                  : 'Leave off to keep pending while wiring edges'}
              </div>
            </div>
            <Switch disabled={submitting} checked={autoRun} onChange={setAutoRun}
              aria-labelledby={autoRunFieldId + '-label'} aria-describedby={autoRunFieldId + '-description'} />
          </div>
        )}

        {error && <div role="alert" className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-500 dark:text-rose-200">{error}</div>}
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button variant="ghost" size="sm" onClick={closeNodeComposer}>
            {t(submitting ? 'common.close' : 'common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="submit"
            disabled={submitting || !title.trim() || (isProcess && !prompt.trim())}
          >
            {isTool
              ? isZh
                ? '创建并打开工作台'
                : 'Create & Open'
              : autoRun && isProcess
                ? isZh
                  ? '创建并运行'
                  : 'Create & Run'
                : isZh
                  ? '创建节点'
                  : 'Create node'}
          </Button>
        </div>
      </EditorForm>
    </Dialog>
  );
}
