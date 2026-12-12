import { useMemo, useState } from 'react';
import { compileNodeContext, extractEdgePayload, formatCompiledContextXml } from '@orkeva/core';
import type { EdgePayloadMode } from '@orkeva/shared';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code,
  ExternalLink,
  GitBranch,
  Pencil,
  Play,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Textarea } from '../../components/ui/Input';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore, type InspectorTab } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { ToolVectorIcon } from '../canvas/SemanticNodeCard';
import {
  EDGE_MODE_META,
  EDGE_MODES,
  formatDuration,
  formatTokens,
  NODE_TYPE_META,
} from '../canvas/theme';
import { DiffViewer } from './DiffViewer';

export function InspectorPanel() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeProject = useGraphStore((s) => s.activeProject);
  const graph = useGraphStore((s) => s.graph);
  const runs = useGraphStore((s) => s.runs);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const inspectorTab = useGraphStore((s) => s.inspectorTab);
  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const setInspectorTab = useGraphStore((s) => s.setInspectorTab);

  const [showRawXml, setShowRawXml] = useState(false);
  const [expandedSlices, setExpandedSlices] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [promptDraft, setPromptDraft] = useState('');

  const node = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId],
  );
  const edge = useMemo(
    () => graph?.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [graph, selectedEdgeId],
  );

  const compiledContext = useMemo(() => {
    if (!graph || !node) return null;
    return compileNodeContext(graph, node.id, runs);
  }, [graph, node, runs]);

  if (!graph || !activeTaskId || (!node && !edge)) return null;

  if (edge) {
    const sourceNode = graph.nodes.find((n) => n.id === edge.source);
    const targetNode = graph.nodes.find((n) => n.id === edge.target);
    const sourceRun = sourceNode?.latestRunId ? runs[sourceNode.latestRunId] : undefined;
    const extracted = sourceNode
      ? extractEdgePayload(sourceNode, edge.payloadMode, sourceRun)
      : null;

    return (
      <aside className="orkeva-panel-in absolute top-3 right-3 bottom-3 z-30 flex w-[384px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="min-w-0">
            <div className="mb-1 text-[10.5px] font-medium text-[var(--text-muted)]">
              {t('inspector.edgeTitle')}
            </div>
            <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
              <span className="truncate">{sourceNode?.title ?? edge.source}</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate">{targetNode?.title ?? edge.target}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => selectEdge(null)}
            className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div className="space-y-1.5">
            {EDGE_MODES.map((m) => {
              const active = edge.payloadMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    void apiClient.updateEdge(activeTaskId, edge.id, { payloadMode: m });
                    notify(`${t('canvas.switchMode')} → ${m}`);
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <span className="flex items-center gap-2 font-mono text-[12px]">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: EDGE_MODE_META[m].stroke }}
                    />
                    {m}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t(`edge.mode.${m}`)}
                  </span>
                </button>
              );
            })}
          </div>

          {extracted && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.edgePayload')}</span>
                <span className="tabular-nums font-mono text-[var(--text-muted)]">
                  {formatTokens(extracted.tokens)}
                </span>
              </div>
              <pre className="max-h-72 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                {extracted.content}
              </pre>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-3">
          <Button variant="ghost" size="sm" onClick={() => targetNode && selectNode(targetNode.id)}>
            {t('inspector.viewTarget')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => {
              void apiClient.deleteEdge(activeTaskId, edge.id);
              selectEdge(null);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t('canvas.cutEdge')}</span>
          </Button>
        </div>
      </aside>
    );
  }

  if (!node) return null;

  const meta = NODE_TYPE_META[node.type];
  const latestRun = node.latestRunId ? runs[node.latestRunId] : undefined;
  const budgetPct = compiledContext
    ? Math.min(100, Math.round((compiledContext.totalTokens / compiledContext.budgetTokens) * 100))
    : 0;

  const tabs: Array<{ id: InspectorTab; label: string; count?: number }> = [
    { id: 'context', label: t('inspector.context'), count: compiledContext?.slices.length ?? 0 },
    { id: 'stream', label: t('inspector.execution'), count: latestRun?.steps.length ?? node.completedTools.length },
    { id: 'artifact', label: t('inspector.artifact'), count: node.artifact?.filesChanged },
  ];

  const handleSavePrompt = async () => {
    const trimmed = promptDraft.trim();
    if (!trimmed) return;
    await apiClient.updateNode(activeTaskId, node.id, { prompt: trimmed });
    setEditingPrompt(false);
    notify(t('settings.saved'));
  };

  return (
    <aside className="orkeva-panel-in absolute top-3 right-3 bottom-3 z-30 flex w-[384px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]">
      {/* Header */}
      <div className="border-b border-[var(--border-subtle)] px-4 pt-3.5 pb-3">
        <div className="mb-1.5 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-muted)]">
              <span>{meta.label}</span>
              <span>·</span>
              <span>{t(`node.status.${node.status}`)}</span>
              {node.durationMs != null && <span>· {formatDuration(node.durationMs)}</span>}
            </div>
            <h3 className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
              {node.title}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => selectNode(null)}
            className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {editingPrompt ? (
          <div className="mb-2.5 space-y-2">
            <Textarea value={promptDraft} onChange={(e) => setPromptDraft(e.target.value)} rows={3} />
            <div className="flex justify-end gap-1.5">
              <Button variant="ghost" size="xs" onClick={() => setEditingPrompt(false)}>
                {t('common.cancel')}
              </Button>
              <Button variant="primary" size="xs" onClick={() => void handleSavePrompt()}>
                {t('common.save')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="group/prompt mb-3 flex items-start justify-between gap-2">
            <p className="line-clamp-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {node.prompt}
            </p>
            <button
              type="button"
              onClick={() => {
                setPromptDraft(node.prompt);
                setEditingPrompt(true);
              }}
              className="shrink-0 cursor-pointer rounded p-1 text-[var(--text-muted)] opacity-0 transition group-hover/prompt:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Pencil className="h-3 w-3" />
            </button>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {node.type !== 'goal' && (
              <>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => void apiClient.rerunNode(activeTaskId, node.id)}
                >
                  <Play className="h-3 w-3" />
                  <span>{t('canvas.rerun')}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => void apiClient.forkNode(activeTaskId, node.id)}
                >
                  <GitBranch className="h-3 w-3" />
                  <span>{t('canvas.fork')}</span>
                </Button>
              </>
            )}
          </div>
          {node.config.model && (
            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
              {node.config.model}
            </span>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-3 border-b border-[var(--border-subtle)] px-2 pt-1">
        {tabs.map((tab) => {
          const active = inspectorTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setInspectorTab(tab.id)}
              className={`relative flex cursor-pointer items-center justify-center gap-1.5 py-2 text-[12px] font-medium transition ${
                active
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count != null && tab.count > 0 && (
                <span className="tabular-nums font-mono text-[10px] text-[var(--text-muted)]">
                  {tab.count}
                </span>
              )}
              {active && (
                <span className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent)]" />
              )}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4">
        {inspectorTab === 'context' && compiledContext && (
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-[var(--text-primary)]">
                  {t('inspector.compiledInput')}
                </span>
                <button
                  type="button"
                  onClick={() => setShowRawXml((v) => !v)}
                  className="flex cursor-pointer items-center gap-1 rounded border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Code className="h-2.5 w-2.5" />
                  <span>{showRawXml ? 'Card' : 'XML'}</span>
                </button>
              </div>
              <div className="tabular-nums mb-1.5 flex justify-between font-mono text-[11px]">
                <span className="text-[var(--text-primary)]">
                  {formatTokens(compiledContext.totalTokens)}
                </span>
                <span className="text-[var(--text-muted)]">
                  {t('inspector.budget', {
                    budget: formatTokens(compiledContext.budgetTokens),
                    pct: budgetPct,
                  })}
                </span>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                  style={{ width: `${Math.max(4, budgetPct)}%` }}
                />
              </div>
            </div>

            {showRawXml ? (
              <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                {formatCompiledContextXml(compiledContext)}
              </pre>
            ) : compiledContext.slices.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] px-4 py-6 text-center text-[12px] text-[var(--text-muted)]">
                {node.type === 'goal' ? t('inspector.goalNoIncoming') : t('inspector.noIncoming')}
              </div>
            ) : (
              <div className="space-y-2">
                {compiledContext.slices.map((slice) => {
                  const expanded = expandedSlices[slice.edgeId] ?? true;
                  return (
                    <div
                      key={slice.edgeId}
                      className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                        <button
                          type="button"
                          onClick={() => selectNode(slice.sourceNodeId)}
                          className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left hover:text-[var(--accent)]"
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: EDGE_MODE_META[slice.mode].stroke }}
                          />
                          <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                            {slice.sourceTitle}
                          </span>
                        </button>
                        <div className="tabular-nums flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            {formatTokens(slice.tokens)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void apiClient.deleteEdge(activeTaskId, slice.edgeId)}
                            className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-2.5 py-1.5">
                        <div className="flex flex-wrap gap-1">
                          {EDGE_MODES.map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() =>
                                void apiClient.updateEdge(activeTaskId, slice.edgeId, {
                                  payloadMode: m as EdgePayloadMode,
                                })
                              }
                              className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] transition ${
                                slice.mode === m
                                  ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
                              }`}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSlices((prev) => ({ ...prev, [slice.edgeId]: !expanded }))
                          }
                          className="cursor-pointer p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      {expanded && (
                        <pre className="max-h-40 overflow-auto px-3 py-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                          {slice.content}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {inspectorTab === 'stream' && (
          <div className="space-y-2.5">
            {!latestRun || latestRun.steps.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] px-4 py-8 text-center text-[12px] text-[var(--text-muted)]">
                {t('inspector.noSteps')}
              </div>
            ) : (
              latestRun.steps.map((step) => {
                if (step.kind === 'thinking' || step.kind === 'text') {
                  return (
                    <div
                      key={step.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--text-primary)]"
                    >
                      <p className="whitespace-pre-wrap">{step.content}</p>
                    </div>
                  );
                }

                const open = expandedTools[step.id] ?? step.status === 'error';
                return (
                  <div
                    key={step.id}
                    className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedTools((p) => ({ ...p, [step.id]: !open }))}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <ToolVectorIcon
                          tool={step.tool}
                          className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                        />
                        <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                          {step.tool}
                        </span>
                        <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                          {step.argsSummary}
                        </span>
                      </div>
                      <div className="tabular-nums flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
                        {step.durationMs != null && (
                          <span className="text-[var(--text-muted)]">{step.durationMs}ms</span>
                        )}
                        {step.status === 'ok' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />}
                        {step.status === 'error' && <XCircle className="h-3.5 w-3.5 text-rose-500" />}
                      </div>
                    </button>
                    {open && step.preview && (
                      <div className="border-t border-[var(--border-subtle)] px-3 py-2 font-mono text-[10.5px] text-[var(--text-secondary)]">
                        {step.preview}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {inspectorTab === 'artifact' && (
          <div className="space-y-3">
            {!node.artifact ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] px-4 py-8 text-center text-[12px] text-[var(--text-muted)]">
                {t('inspector.noArtifact')}
              </div>
            ) : (
              <>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                  <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    {t('inspector.summary')}
                  </div>
                  <p className="text-[12px] leading-relaxed text-[var(--text-primary)]">
                    {node.artifact.summary}
                  </p>
                </div>

                {activeProject && (
                  <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px]">
                    <span className="font-mono text-[var(--text-muted)]">
                      {node.artifact.gitCheckpoint ?? activeProject.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => platformBridge.openInExternalIde(activeProject.repoPath)}
                      className="flex cursor-pointer items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>{t('common.openInIde')}</span>
                    </button>
                  </div>
                )}

                {node.artifact.testResult && (
                  <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]">
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px]">
                      <span className="flex min-w-0 items-center gap-1.5 truncate text-[var(--text-primary)]">
                        <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate">{node.artifact.testResult.command}</span>
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          node.artifact.testResult.exitCode === 0
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : 'bg-rose-500/15 text-rose-500'
                        }`}
                      >
                        exit {node.artifact.testResult.exitCode}
                      </span>
                    </div>
                    <pre className="max-h-52 overflow-auto p-3 font-mono text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                      {node.artifact.testResult.output}
                    </pre>
                  </div>
                )}

                {node.artifact.diff && <DiffViewer diff={node.artifact.diff} />}
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
