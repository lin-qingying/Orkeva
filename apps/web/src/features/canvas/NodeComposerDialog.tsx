import { localToolExample } from '../../services/tool-example';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { Switch } from '../../components/ui/Switch';
import { editorCurrent, requireEditor, useEditorOrigin } from './editorOrigin';
import { beginNewMemberOnce } from './newMemberOnce';
import { detachNodeDraft, retainDetachedDraft, type DetachedNodeDraft } from './disconnectedNodeDraft';
import { apiClient } from '../../services/api-client';
import { useGraphStore, type NodeComposerRequest } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { NodeRoleIcon } from './nodes/NodePrimitives';
import {
  EDGE_KIND_META,
  EDGE_KINDS,
  EDGE_MODE_META,
  EDGE_MODES,
  NODE_FAMILIES,
  NODE_TYPE_META,
} from './theme';

export function NodeComposerDialog({ recoverOnDisconnect = false }: { recoverOnDisconnect?: boolean } = {}) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const origin = useEditorOrigin();
  const graph = useGraphStore((s) => s.canvasSync ? s.durableCanvasGraph : s.graph);
  const phase = useGraphStore((s) => s.canvasSync?.phase);
  const req = useGraphStore((s) => s.nodeComposerRequest);
  const closeNodeComposer = useGraphStore((s) => s.closeNodeComposer);
  const selectNode = useGraphStore((s) => s.selectNode);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const pushUndoEntry = useGraphStore((s) => s.pushUndoEntry);

  const [nodeType, setNodeType] = useState<NodeType>('code');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [edgeKind, setEdgeKind] = useState<EdgeKind>('context');
  const [payloadMode, setPayloadMode] = useState<EdgePayloadMode>('summary');
  const [toolKind, setToolKind] = useState<ToolNodeKind>('terminal');
  const [toolTarget, setToolTarget] = useState('');
  const [artifactKind, setArtifactKind] = useState<ArtifactEntityKind>('document');
  const [decisionOptionsRaw, setDecisionOptionsRaw] = useState('方案 A\n方案 B');
  const [autoRun, setAutoRun] = useState(false);
  const [submittingRequest, setSubmittingRequest] = useState<NodeComposerRequest | null>(null);
  const [lostParent, setLostParent] = useState<NodeComposerRequest | null>(null);
  const lostParentRef = useRef<NodeComposerRequest | null>(null);
  const verified = phase !== undefined;
  const inFlight = useRef<{ req: NodeComposerRequest; cancel: () => void } | null>(null);

  // This component is mounted for the entire verified task visit, including
  // when the actual canvas and its controls are removed during a disconnect.
  const entered = useRef<{ request: NodeComposerRequest; title: string; prompt: string; edited: boolean } | null>(null);
  const sent = useRef<NodeComposerRequest | null>(null);
  const detached = useRef<DetachedNodeDraft | null>(null);
  const [recovered, setRecovered] = useState<DetachedNodeDraft | null>(null);
  const discardRecovered = () => {
    detached.current = null;
    setRecovered(null);
  };

  useLayoutEffect(() => {
    if (!recoverOnDisconnect) return;
    return useGraphStore.subscribe((state, before) => {
      const update = state.canvasSync;
      const oldRequest = before.nodeComposerRequest;
      const text = entered.current;
      if (update?.phase === 'pending' && update.stage === 'connection' && oldRequest &&
          text?.request === oldRequest && text.edited && sent.current !== oldRequest &&
          lostParentRef.current !== oldRequest) {
        detached.current = detachNodeDraft(update, oldRequest, text);
      }
      // Once a trusted snapshot retires the origin, no later read revives it.
      detached.current = update ? retainDetachedDraft(detached.current, update) : null;
      setRecovered(update?.phase === 'trusted' ? detached.current : null);
    });
  }, [recoverOnDisconnect]);

  useEffect(() => {
    if (!req) {
      entered.current = null;
      return;
    }
    setNodeType(req.defaultType);
    const meta = NODE_TYPE_META[req.defaultType];
    const seedTitle = isZh ? meta.labelZh : meta.labelEn;
    setTitle(seedTitle);
    setPrompt('');
    if (recoverOnDisconnect) entered.current = { request: req, title: seedTitle, prompt: '', edited: false };
    setEdgeKind(req.defaultType === 'artifact' ? 'produces' : 'context');
    setPayloadMode(req.mode === 'append' ? req.defaultPayloadMode : 'summary');
    setToolKind('terminal');
    setToolTarget('');
    setArtifactKind('document');
    setDecisionOptionsRaw(isZh ? '方案 A\n方案 B' : 'Option A\nOption B');
    setAutoRun(false);
  }, [req, isZh, recoverOnDisconnect]);

  useLayoutEffect(() => {
    if (!verified || req?.mode !== 'append') return;
    // If a confirmed read actually removed the parent, a later ID reuse
    // cannot rebind this draft. Keep its text available to copy instead.
    const observeParent = (s: ReturnType<typeof useGraphStore.getState>) => {
      if (s.nodeComposerRequest !== req || s.canvasSync?.phase !== 'trusted' ||
          lostParentRef.current === req || s.canvasSync.snapshot.graph?.nodes.some(n => n.id === req.parentNodeId)) return;
      lostParentRef.current = req;
      setLostParent(req);
    };
    const off = useGraphStore.subscribe(observeParent);
    observeParent(useGraphStore.getState());
    return off;
  }, [req, verified]);

  if (!req || !activeTaskId) {
    return recovered && phase === 'trusted' ? (
      <aside data-recovered-node-draft aria-label={t('canvas.recoveredDraft')} className="absolute bottom-16 left-3 z-30 w-80 max-w-[calc(100%-24px)] space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 shadow-[var(--shadow-popover)]">
        <h2 className="text-sm font-semibold">{t('canvas.recoveredDraft')}</h2>
        <p className="text-xs text-[var(--text-secondary)]">{t('canvas.recoveredDraftHint')}</p>
        <Input readOnly aria-label={t('canvas.recoveredDraftTitle')} value={recovered.title} />
        <Textarea readOnly aria-label={t('canvas.recoveredDraftPrompt')} value={recovered.prompt} rows={3} />
        <Button type="button" variant="ghost" size="sm" onClick={discardRecovered}>{t('canvas.discardRecoveredDraft')}</Button>
      </aside>
    ) : null;
  }

  const rememberField = (key: 'title' | 'prompt', value: string, edited = true) => {
    if (entered.current?.request !== req) return;
    entered.current[key] = value;
    entered.current.edited ||= edited;
  };

  const parentNode =
    req.mode === 'append' ? graph?.nodes.find((n) => n.id === req.parentNodeId) : undefined;
  const target = req.mode === 'append' ? { node: req.parentNodeId } : undefined;
  const confirmed = lostParent !== req && editorCurrent(origin, target);
  const submitting = submittingRequest === req;
  const closeDraft = () => {
    if (useGraphStore.getState().nodeComposerRequest !== req) return;
    if (inFlight.current?.req === req) inFlight.current.cancel();
    closeNodeComposer();
  };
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
      const nextTitle = isZh ? nextMeta.labelZh : nextMeta.labelEn;
      rememberField('title', nextTitle, false);
      setTitle(nextTitle);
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
    if (useGraphStore.getState().nodeComposerRequest !== req || lostParentRef.current === req || !editorCurrent(origin, target)) return;
    if (!cleanTitle || (isProcess && !cleanPrompt) || inFlight.current?.req === req) return;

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

    const ticket = beginNewMemberOnce(origin, nodeType, isTool ? toolKind : undefined);
    if (!ticket) return;
    const submission = { req, cancel: ticket.cancel };
    inFlight.current = submission;
    if (recoverOnDisconnect) sent.current = req;
    setSubmittingRequest(req);
    try {
      const input = {
        title: cleanTitle,
        prompt: cleanPrompt,
        type: nodeType,
        ...extraFields,
        autoRun: isProcess ? autoRun : false,
      };
      const { node } = req.mode === 'append'
        ? await apiClient.appendNode(activeTaskId, req.parentNodeId, {
            ...input, edgeKind, payloadMode, placementHint: isArtifact || isTool ? 'satellite' : 'flow',
          })
        : await apiClient.createNode(activeTaskId, { ...input, position: req.position });

      let followedUp = false;
      await ticket.finish(node, id => {
        if (useGraphStore.getState().nodeComposerRequest !== req || lostParentRef.current === req || !editorCurrent(origin)) return;
        let createdId = id;
        selectNode(id);
        pushUndoEntry({
          label: `${req.mode === 'append' ? t('canvas.append') : isZh ? '新建节点' : 'Create node'} · ${cleanTitle}`,
          undo: async () => {
            requireEditor(origin, { node: createdId });
            await apiClient.deleteNode(activeTaskId, createdId);
          },
          redo: async () => {
            requireEditor(origin, ...(target ? [target] : []));
            const recreated = req.mode === 'append'
              ? await apiClient.appendNode(activeTaskId, req.parentNodeId, {
                  ...input, edgeKind, payloadMode, autoRun: false,
                })
              : await apiClient.createNode(activeTaskId, { ...input, position: req.position, autoRun: false });
            createdId = recreated.node.id;
          },
        });
        if (isTool) openToolWorkbench(id);
        followedUp = true;
      });
      if (useGraphStore.getState().nodeComposerRequest === req) closeNodeComposer();
      if (!followedUp && phase !== undefined) notify(isZh
        ? (isTool ? '已创建节点，但未确认它仍在当前画布上，没有自动打开工作台。' : '已创建节点，但未确认它仍在当前画布上，没有自动选中它。')
        : (isTool ? 'Node created, but its place on the current canvas could not be confirmed. The workbench was not opened.' : 'Node created, but its place on the current canvas could not be confirmed. It was not selected.'),
      { kind: 'info' });
    } catch (err) {
      ticket.cancel();
      notify(err instanceof Error ? err.message : 'Failed to create node', { kind: 'error' });
    } finally {
      if (inFlight.current === submission) inFlight.current = null;
      setSubmittingRequest(current => current === req ? null : current);
    }
  };

  return (
    <Dialog
      open={Boolean(req)}
      onClose={closeDraft}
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
      <form data-canvas-draft onSubmit={(e) => void handleSubmit(e)} className="max-h-[82vh] space-y-4 overflow-y-auto p-5">
        {phase !== undefined && !confirmed && (
          <p role="status" className="text-[12px] text-[var(--text-secondary)]">
            {(phase === 'trusted' || lostParent === req)
              ? (isZh ? '原上游节点已移除。请复制草稿后重新选择节点。' : 'The original upstream node was removed. Copy your draft and select a node again.')
              : (isZh ? '正在确认画布，草稿已保留，暂不能提交。' : 'Confirming the canvas. Your draft is kept, but cannot be submitted yet.')}
          </p>
        )}
        <fieldset disabled={verified && ((phase !== 'trusted' && lostParent !== req) || submitting)} className="m-0 min-w-0 space-y-4 border-0 p-0">
        {/* Coding-First Universal 4-Family Node Type Picker */}
        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5">
          {NODE_FAMILIES.map((fam) => (
            <div key={fam.id} className="flex flex-wrap items-center gap-1.5">
              <span className="w-28 shrink-0 text-[10.5px] font-medium text-[var(--text-muted)]">
                {isZh ? fam.labelZh : fam.labelEn}
              </span>
              <div className="flex flex-1 flex-wrap gap-1">
                {fam.types.map((nt) => {
                  const m = NODE_TYPE_META[nt];
                  const active = nodeType === nt;
                  return (
                    <button
                      key={nt}
                      type="button"
                      onClick={() => handleSelectType(nt)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span style={{ color: m.accentHex }}>
                        <NodeRoleIcon type={nt} className="h-3 w-3" />
                      </span>
                      <span>{isZh ? m.labelZh : m.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Title */}
        <div>
          <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
            {isZh ? '节点标题' : 'Title'}
          </label>
          <Input value={title} onChange={(e) => { rememberField('title', e.target.value); setTitle(e.target.value); }} />
        </div>

        {/* Tool-Specific Config */}
        {isTool && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                {isZh ? '软件工具类型' : 'Software tool'}
              </label>
              <Select
                value={toolKind}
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
            </div>
            {toolKind !== 'live_preview' && (
              <div>
                <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                  {toolKind === 'terminal'
                    ? isZh
                      ? '启动命令（可选）'
                      : 'Command (optional)'
                    : toolKind === 'database'
                      ? isZh
                        ? '数据库路径（留空默认库）'
                        : 'DB path'
                      : isZh
                        ? '目标 URL（可选）'
                        : 'Target URL'}
                </label>
                <Input
                  mono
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
              </div>
            )}
          </div>
        )}

        {/* Artifact Entity Specific Config */}
        {isArtifact && (
          <div>
            <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {isZh ? '实体内容类型' : 'Artifact kind'}
            </label>
            <Select
              value={artifactKind}
              onChange={(v) => setArtifactKind(v as ArtifactEntityKind)}
              options={[
                { value: 'document', label: isZh ? '文档 / 大纲 / 正文 (Markdown)' : 'Document (Markdown)' },
                { value: 'structured', label: isZh ? '结构化设定 / 清单' : 'Structured Note' },
              ]}
              className="w-full"
            />
          </div>
        )}

        {/* Decision Specific Options */}
        {isDecision && (
          <div>
            <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {isZh ? '候选方案（每行一个）' : 'Options (one per line)'}
            </label>
            <Textarea
              rows={3}
              value={decisionOptionsRaw}
              onChange={(e) => setDecisionOptionsRaw(e.target.value)}
            />
          </div>
        )}

        {/* Prompt / Body */}
        {!isTool && !isGroup && (
          <div>
            <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {isArtifact
                ? isZh
                  ? '初始正文内容（支持 Markdown）'
                  : 'Initial content (Markdown)'
                : isDecision
                  ? isZh
                    ? '需要决策的问题描述'
                    : 'Decision question'
                  : isZh
                    ? '节点执行指令 (Prompt)'
                    : 'Node prompt'}
            </label>
            <Textarea
              autoFocus
              rows={4}
              value={prompt}
              onChange={(e) => { rememberField('prompt', e.target.value); setPrompt(e.target.value); }}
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
          </div>
        )}

        {/* Edge Kind & Payload Mode when appending */}
        {req.mode === 'append' && (
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-secondary)]">
                {isZh ? '连线语义类型' : 'Edge kind'}
              </span>
              <div className="flex flex-wrap gap-1">
                {EDGE_KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setEdgeKind(k)}
                    className={`cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition ${
                      edgeKind === k
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)]'
                    }`}
                  >
                    {isZh ? EDGE_KIND_META[k].labelZh : EDGE_KIND_META[k].labelEn}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-secondary)]">
                {isZh ? '上下文载荷模式' : 'Payload mode'}
              </span>
              <div className="flex flex-wrap gap-1">
                {EDGE_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPayloadMode(m)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition ${
                      payloadMode === m
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)]'
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: EDGE_MODE_META[m].stroke }}
                    />
                    <span>{m}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Auto-run toggle only for AI Process nodes */}
        {isProcess && (
          <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
            <div>
              <div className="text-[12px] font-medium text-[var(--text-primary)]">
                {isZh ? '创建后立即开始执行' : 'Run immediately after creating'}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {isZh
                  ? '关闭时保持等待状态，方便你连线或调整模型后再运行'
                  : 'Leave off to keep pending while wiring edges'}
              </div>
            </div>
            <Switch checked={autoRun} onChange={setAutoRun} />
          </div>
        )}

        </fieldset>
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button variant="ghost" size="sm" onClick={closeDraft}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="submit"
            disabled={!confirmed || submitting || !title.trim() || (isProcess && !prompt.trim())}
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
      </form>
    </Dialog>
  );
}
