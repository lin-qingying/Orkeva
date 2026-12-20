import { ReviewProofFailureHistory } from './ReviewProofFailureHistory';
import { labelReviewDocumentIssue, previewOtherReviewInputs, ReviewDocumentInput, ReviewDocumentStartNotice } from './ReviewDocumentInput';
import { captureReviewStartAttempt, rerunWithReviewInputFeedback } from './review-document-start-notice';
import { exactReviewForInspection } from './review-input-inspection-scope';
import { hasInspectorFieldDraft, isReviewModelSettingsFocusTarget, type ReadInspectorDraft } from './review-model-settings-navigation';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow, useViewport } from '@xyflow/react';
import { compileNodeContext, formatCompiledContextXml } from '@orkeva/core';
import type { EdgePayloadMode, GraphNode, NodeType } from '@orkeva/shared';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code,
  ExternalLink,
  GitBranch,
  GitMerge,
  History,
  Maximize2,
  PanelRight,
  Play,
  Plus,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Dialog, popPopoverLayer, pushPopoverLayer } from '../../components/ui/Dialog';
import { Input, Textarea } from '../../components/ui/Input';
import { MarkdownView } from '../../components/ui/MarkdownView';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { Tooltip } from '../../components/ui/Tooltip';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { NodeRoleIcon, ToolVectorIcon } from '../canvas/nodes/NodePrimitives';
import { showsGenericNodeRerun } from '../canvas/node-display-role';
import { keepInspectorEditorFocus, type InspectorPlacement } from '../canvas/canvas-inspector-placement';
import { cutEdgeWithUndo } from '../canvas/cut-edge-with-undo';
import {
  EDGE_MODE_META,
  EDGE_MODES,
  formatCostUsd,
  formatDuration,
  formatTokens,
  NODE_FAMILIES,
  NODE_TYPE_META,
} from '../canvas/theme';
import { DiffViewer } from './DiffViewer';
import { recordedAttempts, RunInputManifest } from './RunInputManifest';
import { useExpandedInspectorFocus } from './expanded-inspector-focus';

type PopoverTab = 'primary' | 'context' | 'execution' | 'config';

interface NodePopoverProps {
  canvasSize: { width: number; height: number };
  focusTargetRef?: Ref<HTMLDivElement>;
  modelRepairDraftReader?: RefObject<ReadInspectorDraft | null>;
  placement?: InspectorPlacement;
  onTogglePlacement?: () => void;
  onBeforeKeyboardClose?: (button: HTMLButtonElement) => void;
}

function defaultTabForNode(type: NodeType): PopoverTab {
  if (type === 'goal') return 'config';
  return 'primary';
}

function primaryTabLabel(type: NodeType, isZh: boolean): string {
  if (type === 'verify' || type === 'shell') return isZh ? '验证输出' : 'Output';
  if (type === 'code' || type === 'test' || type === 'fix' || type === 'docs') {
    return isZh ? '代码变更' : 'Changes';
  }
  if (type === 'explore' || type === 'plan' || type === 'review') {
    return isZh ? '发现与文件' : 'Findings';
  }
  return isZh ? '产物' : 'Artifact';
}

/**
 * Computes optimal 4-direction placement (Right -> Left -> Bottom -> Top)
 * avoiding the node itself, the right-side Chat drawer, and the bottom canvas toolbar.
 */
function computeSmartPlacement(
  nodeScreen: { x: number; y: number; w: number; h: number },
  canvasSize: { width: number; height: number },
  popW: number,
  popH: number,
  rightReserved: number,
) {
  const pad = 12;
  const gap = 12;
  const safeLeft = pad;
  const safeTop = pad;
  const safeRight = Math.max(safeLeft + popW, canvasSize.width - rightReserved - pad);
  const safeBottom = Math.max(safeTop + popH, canvasSize.height - 62);

  const spaceRight = safeRight - (nodeScreen.x + nodeScreen.w + gap);
  const spaceLeft = nodeScreen.x - gap - safeLeft;
  const spaceBottom = safeBottom - (nodeScreen.y + nodeScreen.h + gap);
  const spaceTop = nodeScreen.y - gap - safeTop;

  let left = safeRight - popW;
  let top = safeTop;

  if (spaceRight >= popW) {
    left = nodeScreen.x + nodeScreen.w + gap;
    top = nodeScreen.y;
  } else if (spaceLeft >= popW) {
    left = nodeScreen.x - gap - popW;
    top = nodeScreen.y;
  } else if (spaceBottom >= popH) {
    left = nodeScreen.x + (nodeScreen.w - popW) / 2;
    top = nodeScreen.y + nodeScreen.h + gap;
  } else if (spaceTop >= popH) {
    left = nodeScreen.x + (nodeScreen.w - popW) / 2;
    top = nodeScreen.y - gap - popH;
  } else {
    // Fallback: pick whichever horizontal side has more room
    left = spaceRight >= spaceLeft ? nodeScreen.x + nodeScreen.w + gap : nodeScreen.x - gap - popW;
    top = nodeScreen.y;
  }

  left = Math.max(safeLeft, Math.min(left, safeRight - popW));
  top = Math.max(safeTop, Math.min(top, safeBottom - popH));
  return { left: Math.round(left), top: Math.round(top) };
}

export function NodePopover({ canvasSize, focusTargetRef, modelRepairDraftReader,
  placement: inspectorPlacement = 'anchored', onTogglePlacement, onBeforeKeyboardClose }: NodePopoverProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const viewport = useViewport();
  const { getInternalNode } = useReactFlow();

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeProject = useGraphStore((s) => s.activeProject);
  const graph = useGraphStore((s) => s.graph);
  const runs = useGraphStore((s) => s.runs);
  const layoutPositions = useGraphStore((s) => s.layoutPositions);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const reviewInputInspection = useGraphStore((s) => s.reviewInputInspection);
  const openNodeComposer = useGraphStore((s) => s.openNodeComposer);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);

  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);

  const [tabByNode, setTabByNode] = useState<Record<string, PopoverTab>>({});
  const [inputRunByScope, setInputRunByScope] = useState<Record<string, string>>({});
  const expandedInspector = useExpandedInspectorFocus();
  const [appendMenuOpen, setAppendMenuOpen] = useState(false);
  const [appendMenuPos, setAppendMenuPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [promptDraft, setPromptDraft] = useState('');
  const [showRawXml, setShowRawXml] = useState(false);
  const [expandedSlices, setExpandedSlices] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);
  const [applyingWorktree, setApplyingWorktree] = useState(false);
  const { options: catalogModels } = useModelCatalog();
  const appendBtnRef = useRef<HTMLButtonElement>(null);
  const appendMenuRef = useRef<HTMLDivElement>(null);
  const budgetEditorRef = useRef<HTMLDivElement>(null);
  const editedBudgetField = useRef<HTMLInputElement | null>(null);
  const appendPopoverId = useId();

  // Reset the append menu whenever node selection changes or clears
  useEffect(() => {
    setAppendMenuOpen(false);
  }, [selectedNodeId]);

  const node: GraphNode | null = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId],
  );

  useLayoutEffect(() => {
    if (!modelRepairDraftReader || !node) return;
    const readDraft = () => {
      const budget = budgetEditorRef.current?.querySelector('input');
      return hasInspectorFieldDraft(
        { title: node.type === 'goal' ? undefined : node.title, prompt: node.prompt, budget: node.config.budgetTokens },
        { title: titleDraft, prompt: promptDraft, budget: budget && budget === editedBudgetField.current ? budget.value : undefined },
      );
    };
    modelRepairDraftReader.current = readDraft;
    return () => {
      if (modelRepairDraftReader.current === readDraft) modelRepairDraftReader.current = null;
    };
  }, [modelRepairDraftReader, node, titleDraft, promptDraft]);

  useLayoutEffect(() => {
    if (!reviewInputInspection) return;
    const state = useGraphStore.getState();
    if (!state.loadingTask && state.selectedNodeId === reviewInputInspection.nodeId &&
        exactReviewForInspection(reviewInputInspection, state.graph, state.activeTaskId, state.getTaskVisit())) {
      setTabByNode((prev) => ({ ...prev, [reviewInputInspection.nodeId]: reviewInputInspection.destination }));
    }
    state.consumeReviewInputInspection(reviewInputInspection);
  }, [reviewInputInspection]);

  // Sync controlled drafts when switching selected node or receiving external WS updates
  useEffect(() => {
    setTitleDraft(node?.title ?? '');
    setPromptDraft(node?.prompt ?? '');
  }, [node?.id, node?.title, node?.prompt]);

  const updateAppendMenuPos = useCallback(() => {
    const rect = appendBtnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuW = 304;
    const gap = 6;
    const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
    const openUp = spaceBelow < 240 && rect.top > spaceBelow;
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - menuW - 10));
    setAppendMenuPos(
      openUp
        ? { left, bottom: window.innerHeight - rect.top + gap }
        : { left, top: rect.bottom + gap },
    );
  }, []);

  // The popup is a body portal; the same trigger can move without remounting
  // when docking or when its actual canvas changes size.
  useLayoutEffect(() => {
    if (appendMenuOpen) updateAppendMenuPos();
  }, [appendMenuOpen, inspectorPlacement, canvasSize.width, canvasSize.height, updateAppendMenuPos]);

  useLayoutEffect(() => {
    if (!appendMenuOpen) return;
    pushPopoverLayer(appendPopoverId);
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        appendBtnRef.current &&
        !appendBtnRef.current.contains(target) &&
        appendMenuRef.current &&
        !appendMenuRef.current.contains(target)
      ) {
        setAppendMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setAppendMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', updateAppendMenuPos);
    window.addEventListener('scroll', updateAppendMenuPos, true);
    return () => {
      popPopoverLayer(appendPopoverId);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', updateAppendMenuPos);
      window.removeEventListener('scroll', updateAppendMenuPos, true);
    };
  }, [appendMenuOpen, appendPopoverId, updateAppendMenuPos]);

  const contextPreview = useMemo(() => {
    if (!graph || !node) return null;
    const strict = compileNodeContext(graph, node.id, runs);
    return { context: node.reviewDocumentInput ? previewOtherReviewInputs(graph, node, runs) : strict,
      fixedIssue: strict.reviewDocumentIssue };
  }, [graph, node, runs]);
  const compiledContext = contextPreview?.context;

  const inputScope = node && activeTaskId ? JSON.stringify([activeTaskId, node.id]) : '';
  const inputNodeId = node?.id;
  const attempts = useMemo(() => inputNodeId ? recordedAttempts(runs, inputNodeId) : [], [inputNodeId, runs]);
  const selectInputRun = useCallback((runId: string) => {
    if (inputScope) setInputRunByScope((prev) => ({ ...prev, [inputScope]: runId }));
  }, [inputScope]);

  if (!graph || !activeTaskId || !node) return null;

  const meta = NODE_TYPE_META[node.type];
  const activeTab = tabByNode[node.id] ?? defaultTabForNode(node.type);
  const setActiveTab = (tab: PopoverTab) =>
    setTabByNode((prev) => ({ ...prev, [node.id]: tab }));

  const nodePos = layoutPositions[node.id] ?? node.position;
  const internal = getInternalNode(node.id);
  const measuredW = internal?.measured?.width ?? meta.defaultWidth;
  const measuredH = internal?.measured?.height ?? meta.baseHeight;
  const nodeScreen = {
    x: nodePos.x * viewport.zoom + viewport.x,
    y: nodePos.y * viewport.zoom + viewport.y,
    w: measuredW * viewport.zoom,
    h: measuredH * viewport.zoom,
  };

  const popW = 392;
  const popH = node.type === 'goal' ? 320 : 448;
  const rightReserved = assistantOpen && !assistantDocked ? 376 : 0;
  const placement = computeSmartPlacement(nodeScreen, canvasSize, popW, popH, rightReserved);

  const latestRun = node.latestRunId ? runs[node.latestRunId] : undefined;
  const latestExecution = latestRun?.id.startsWith('run_preview_') ? undefined : latestRun;
  const isGoal = node.type === 'goal';
  const nodeCostLabel = formatCostUsd(node.costUsd ?? latestRun?.usage.costUsd);

  const tabs: Array<{ id: PopoverTab; label: string; count?: number }> = isGoal
    ? [{ id: 'config', label: isZh ? '目标与下游' : 'Goal & Downstream' }]
    : [
        { id: 'primary', label: primaryTabLabel(node.type, isZh), count: node.artifact?.filesChanged },
        { id: 'context', label: t('inspector.context'), count: compiledContext?.slices.length ?? 0 },
        { id: 'execution', label: t('inspector.execution'), count: latestExecution?.steps.length ?? 0 },
        { id: 'config', label: isZh ? '设置' : 'Config' },
      ];

  const handleAppendTyped = (nextType: NodeType) => {
    setAppendMenuOpen(false);
    openNodeComposer({
      mode: 'append',
      parentNodeId: node.id,
      defaultType: nextType,
      defaultPayloadMode:
        node.type === 'code' || node.type === 'test' || node.type === 'fix'
          ? 'diff'
          : node.type === 'verify'
            ? 'error'
            : 'summary',
    });
  };

  const handleApplyWorktree = async () => {
    setApplyingWorktree(true);
    try {
      const res = await apiClient.applyWorktree(activeTaskId, node.id);
      notify(
        `${t('canvas.worktreeApplied')} (${res.appliedFiles.length + res.deletedFiles.length}f)`,
        { kind: 'success' },
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to apply worktree', { kind: 'error' });
    } finally {
      setApplyingWorktree(false);
    }
  };

  const flushNodeDrafts = async (): Promise<boolean> => {
    const patch: { title?: string; prompt?: string } = {};
    const nextTitle = titleDraft.trim();
    const nextPrompt = promptDraft.trim();
    if (!isGoal && nextTitle && nextTitle !== node.title) patch.title = nextTitle;
    if (nextPrompt !== node.prompt) patch.prompt = nextPrompt;
    if (Object.keys(patch).length === 0) return true;
    try {
      await apiClient.updateNode(activeTaskId, node.id, patch);
      notify(t('settings.saved'), { kind: 'success' });
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Save failed', { kind: 'error' });
      return false;
    }
  };

  const handleRerunWithFlush = async () => {
    const scope = captureReviewStartAttempt(activeTaskId, graph);
    const ok = await flushNodeDrafts();
    if (!ok) return;
    await rerunWithReviewInputFeedback(activeTaskId, node.id, scope, isZh);
  };

  const renderContent = (inFocusModal = false) => (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
            <span style={{ color: meta.accentHex }}>
              <NodeRoleIcon type={node.type} className="h-3 w-3" />
            </span>
            <span>{meta.label}</span>
            <span>·</span>
            <span>{t(`node.status.${node.status}`)}</span>
            {node.durationMs != null && <span>· {formatDuration(node.durationMs)}</span>}
            {node.tokensUsed > 0 && <span>· {formatTokens(node.tokensUsed)}</span>}
            {nodeCostLabel && <span className="text-[var(--text-secondary)]">· {nodeCostLabel}</span>}
          </div>
          <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
            {node.title}
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!inFocusModal && onTogglePlacement && (
            <button
              type="button"
              title={inspectorPlacement === 'docked'
                ? (isZh ? '移回节点旁' : 'Return to floating node details')
                : (isZh ? '固定详情窗格' : 'Dock node details')}
              aria-label={isZh ? '固定节点详情' : 'Dock node details'}
              aria-pressed={inspectorPlacement === 'docked'}
              onMouseDown={(event) => {
                if (event.button !== 0) return;
                const editor = event.currentTarget.ownerDocument.activeElement;
                const surface = event.currentTarget.closest<HTMLElement>('[data-node-inspector-region]');
                if (editor instanceof HTMLElement && keepInspectorEditorFocus(editor, surface, event.currentTarget)) {
                  event.preventDefault();
                }
              }}
              onClick={onTogglePlacement}
              className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] aria-pressed:bg-[var(--bg-active)] aria-pressed:text-[var(--accent)]"
            >
              <PanelRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          {!inFocusModal && (
            <Tooltip content={isZh ? '放大查看完整内容' : 'Expand focus view'}>
              <button
                type="button"
                aria-label={isZh ? '放大查看完整内容' : 'Expand focus view'}
                ref={expandedInspector.expandButtonRef}
                onClick={(event) => expandedInspector.openFrom(event.currentTarget, event.detail, {
                  taskId: activeTaskId, graphId: graph.id, graphCreatedAt: graph.createdAt, nodeId: node.id,
                })}
                className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
          <button
            type="button"
            aria-label={inFocusModal
              ? (isZh ? '关闭放大视图' : 'Close focus view')
              : (isZh ? '关闭节点详情' : 'Close node details')}
            ref={inFocusModal ? expandedInspector.closeButtonRef : undefined}
            onClick={(event) => {
              const button = event.currentTarget;
              if (inFocusModal) {
                expandedInspector.closeFrom(button, event.detail);
                return;
              }
              if (event.detail === 0 && button.ownerDocument.activeElement === button) onBeforeKeyboardClose?.(button);
              selectNode(null);
            }}
            className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Quick Action Bar */}
      <div className="relative flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          {!isGoal && (
            <>
              {showsGenericNodeRerun(node) && (
                <Button
                  variant={node.status === 'pending' ? 'primary' : 'secondary'}
                  size="xs"
                  onClick={() => void handleRerunWithFlush()}
                >
                  <Play className="h-3 w-3" />
                  <span>
                    {node.status === 'pending' ? (isZh ? '运行' : 'Run') : t('canvas.rerun')}
                  </span>
                </Button>
              )}
              <Button
                variant="secondary"
                size="xs"
                onClick={() =>
                  void apiClient
                    .forkNode(activeTaskId, node.id)
                    .catch((err) =>
                      notify(err instanceof Error ? err.message : 'Fork failed', { kind: 'error' }),
                    )
                }
              >
                <GitBranch className="h-3 w-3" />
                <span>{t('canvas.fork')}</span>
              </Button>
            </>
          )}
          <button
            ref={appendBtnRef}
            type="button"
            aria-expanded={appendMenuOpen}
            onClick={() => setAppendMenuOpen((v) => !v)}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
            <span>{t('canvas.append')}</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!isGoal && (
            <Tooltip content={t('canvas.deleteNode')}>
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(true)}
                className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
          {activeProject && (
            <Tooltip content={t('common.openInIde')}>
              <button
                type="button"
                onClick={() =>
                  platformBridge.openInExternalIde(node.meta?.worktreePath || activeProject.repoPath)
                }
                className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
        </div>

        {/* 4-Family Typed Node Append Picker (Portaled to body so short Goal cards never clip it) */}
        {appendMenuOpen &&
          appendMenuPos &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={appendMenuRef}
              data-node-append-picker
              style={{
                left: appendMenuPos.left,
                top: appendMenuPos.top,
                bottom: appendMenuPos.bottom,
              }}
              className="fixed z-[9998]"
            >
              <div className="orkeva-pop-in w-[304px] space-y-2 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 shadow-[var(--shadow-dropdown)]">
                {NODE_FAMILIES.map((fam) => (
                  <div key={fam.id}>
                    <div className="mb-1 px-1 text-[10px] font-medium text-[var(--text-muted)]">
                      {isZh ? fam.labelZh : fam.labelEn}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {fam.types.map((nt) => {
                        const m = NODE_TYPE_META[nt];
                        return (
                          <button
                            key={nt}
                            type="button"
                            onClick={() => void handleAppendTyped(nt)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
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
            </div>,
            document.body,
          )}
      </div>

      {/* Role-Adaptive Tabs */}
      {tabs.length > 1 && (
        <div className="flex border-b border-[var(--border-subtle)] px-2">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`relative flex flex-1 cursor-pointer items-center justify-center gap-1 py-2 text-[11.5px] font-medium transition ${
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
      )}

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {/* PRIMARY TAB (Role-Adaptive: Diff / Terminal / Findings) */}
        {activeTab === 'primary' && (
          <div className="space-y-3">
            {node.type === 'verify' && (
              <div className="text-[11px] text-[var(--text-muted)]">
                <h4 className="font-medium">{isZh ? '当前节点产物' : 'Current node artifact'}</h4>
                <p>{isZh ? '这里显示画布上保存的产物，不随「上下文」的历史执行选择切换。'
                  : 'This is the artifact on the canvas. Choosing a historical run in Context does not change it.'}</p>
              </div>
            )}
            {!node.artifact ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] py-8 text-center text-[12px] text-[var(--text-muted)]">
                {t('inspector.noArtifact')}
              </div>
            ) : (
              <>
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
                    <pre className="max-h-56 overflow-auto p-3 font-mono text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                      {node.artifact.testResult.output}
                    </pre>
                  </div>
                )}

                {node.meta?.worktreePath && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-indigo-500/25 bg-indigo-500/8 px-3 py-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-primary)]">
                        <GitBranch className="h-3.5 w-3.5 text-indigo-400" />
                        <span>{t('canvas.isolatedWorktree')}</span>
                        {node.meta.branchLabel && (
                          <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            ({node.meta.branchLabel})
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                        {node.meta.worktreePath}
                      </div>
                    </div>
                    <Button
                      variant={node.meta.worktreeApplied ? 'secondary' : 'primary'}
                      size="xs"
                      disabled={applyingWorktree || node.status === 'running' || node.meta.worktreeApplied}
                      onClick={() => void handleApplyWorktree()}
                    >
                      <GitMerge className="h-3 w-3" />
                      <span>
                        {node.meta.worktreeApplied
                          ? t('canvas.worktreeApplied')
                          : t('canvas.applyWorktree')}
                      </span>
                    </Button>
                  </div>
                )}

                {node.artifact.gitCheckpoint && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                    <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      <History className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{node.artifact.gitCheckpoint}</span>
                    </div>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => setConfirmRestoreOpen(true)}
                    >
                      {t('changes.restoreCheckpoint')}
                    </Button>
                  </div>
                )}

                {node.artifact.diff && <DiffViewer diff={node.artifact.diff} />}

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                  <div className="mb-1.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                    {t('inspector.summary')}
                  </div>
                  <MarkdownView
                    content={node.artifact.summary}
                    className="text-[12px] leading-relaxed text-[var(--text-primary)]"
                  />
                  {node.artifact.decisions.length > 0 && (
                    <ul className="mt-2 space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[11.5px] text-[var(--text-secondary)]">
                      {node.artifact.decisions.map((d, i) => (
                        <li key={i}>· {d}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {!node.artifact.diff && node.artifact.files.length > 0 && (
                  <div className="space-y-1.5">
                    {node.artifact.files.map((f) => (
                      <div
                        key={f.path}
                        className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                      >
                        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-[11px]">
                          <span className="truncate text-[var(--text-primary)]">{f.path}</span>
                          {f.lineRange && (
                            <span className="text-[10px] text-[var(--text-muted)]">L{f.lineRange}</span>
                          )}
                        </div>
                        {f.snippet && (
                          <pre className="max-h-36 overflow-auto p-2.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                            {f.snippet}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* CONTEXT IN TAB */}
        {activeTab === 'context' && compiledContext && (
          <div className="space-y-3">
            <RunInputManifest attempts={attempts} latestRunId={node.latestRunId} historyNodeId={node.id}
              selectedRunId={inputRunByScope[inputScope]} verifyNodeId={node.type === 'verify' ? node.id : undefined}
              evidencePanelScope={JSON.stringify([activeTaskId, graph.id, graph.createdAt, node.id])}
              onSelectRun={selectInputRun} isZh={isZh} allowLocalStepEscape={!inFocusModal} />

            <ReviewDocumentInput key={JSON.stringify([activeTaskId, graph.id, graph.createdAt, node.id])}
              graph={graph} node={node} isZh={isZh} />
            <ReviewDocumentStartNotice node={node} isZh={isZh} />
            <ReviewProofFailureHistory graph={graph} node={node} runs={runs} isZh={isZh} />
            {contextPreview?.fixedIssue && (
              <p className="rounded-xl border border-[var(--border-subtle)] p-3 text-[11.5px] text-[var(--text-secondary)]">
                {labelReviewDocumentIssue(contextPreview.fixedIssue, isZh)}
              </p>
            )}
            <section aria-label={node.reviewDocumentInput
                ? (isZh ? '其他入边预览（不含固定文档）' : 'Other incoming preview (excludes the fixed document)')
                : (isZh ? '当前图 · 下次输入预览' : 'Current graph · Next input preview')} className="space-y-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-[var(--text-primary)]">
                  {node.reviewDocumentInput
                ? (isZh ? '其他入边预览（不含固定文档）' : 'Other incoming preview (excludes the fixed document)')
                : (isZh ? '当前图 · 下次输入预览' : 'Current graph · Next input preview')} · {formatTokens(compiledContext.totalTokens)}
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
              <div className="h-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)]"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.max(4, Math.round((compiledContext.totalTokens / compiledContext.budgetTokens) * 100)),
                    )}%`,
                  }}
                />
              </div>
            </div>

            {showRawXml ? (
              <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-[10.5px] text-[var(--text-secondary)]">
                {formatCompiledContextXml(compiledContext)}
              </pre>
            ) : (
              <div className="space-y-2">
                {graph.edges
                  .filter((e) => e.target === node.id)
                  .map((edge) => {
                    const slice = compiledContext.slices.find((s) => s.edgeId === edge.id);
                    const src = graph.nodes.find((n) => n.id === edge.source);
                    const expanded = expandedSlices[edge.id] ?? false;
                    return (
                      <div
                        key={edge.id}
                        className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                      >
                        <div className="flex items-center justify-between gap-2 bg-[var(--bg-surface)] px-3 py-2">
                          <button
                            type="button"
                            onClick={() => src && selectNode(src.id)}
                            className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left hover:text-[var(--accent)]"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: EDGE_MODE_META[edge.payloadMode].stroke }}
                            />
                            <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                              {src?.title ?? edge.source}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <Switch
                              checked={edge.enabled !== false}
                              onChange={(enabled) =>
                                void apiClient.updateEdge(activeTaskId, edge.id, { enabled })
                              }
                            />
                            <button
                              type="button"
                              onClick={() => void cutEdgeWithUndo(activeTaskId, edge.id, { ...edge }, t('canvas.cutEdge'), isZh, false)
                                .catch((error) => notify(error instanceof Error ? error.message : 'Cut failed', { kind: 'error' }))}
                              className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-2.5 py-1.5">
                          <div className="flex flex-wrap gap-1">
                            {EDGE_MODES.map((m) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() =>
                                  void apiClient.updateEdge(activeTaskId, edge.id, {
                                    payloadMode: m as EdgePayloadMode,
                                  })
                                }
                                className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                  edge.payloadMode === m
                                    ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
                                }`}
                              >
                                {m}
                              </button>
                            ))}
                          </div>
                          {slice && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSlices((p) => ({ ...p, [edge.id]: !expanded }))
                              }
                              className="cursor-pointer p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              {expanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                          )}
                        </div>

                        {expanded && slice && (
                          <pre className="max-h-36 overflow-auto border-t border-[var(--border-subtle)] px-3 py-2 font-mono text-[10.5px] whitespace-pre-wrap text-[var(--text-secondary)]">
                            {slice.content}
                          </pre>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
            </section>
          </div>
        )}

        {/* EXECUTION TAB */}
        {activeTab === 'execution' && (
          <section className="space-y-2" aria-label={isZh ? '最新执行' : 'Latest run'}>
            <p className="break-all text-[11px] text-[var(--text-muted)]">
              {isZh ? '最新执行' : 'Latest run'}
              {latestExecution && <> · <code>{latestExecution.id}</code></>}
              {latestRun && !latestExecution && (isZh ? ' · 输入预览不是执行记录' : ' · Input preview is not a run record')}
            </p>
            {!latestExecution || latestExecution.steps.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] py-8 text-center text-[12px] text-[var(--text-muted)]">
                {t('inspector.noSteps')}
              </div>
            ) : (
              latestExecution.steps.map((step) => {
                if (step.kind === 'thinking' || step.kind === 'text') {
                  return (
                    <div
                      key={step.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                    >
                      <MarkdownView
                        content={step.content}
                        className="text-[12px] leading-relaxed text-[var(--text-primary)]"
                      />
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
                      <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px]">
                        <ToolVectorIcon tool={step.tool} className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                        <span className="font-medium text-[var(--text-primary)]">{step.tool}</span>
                        <span className="truncate text-[var(--text-muted)]">{step.argsSummary}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
                        {step.durationMs != null && (
                          <span className="text-[var(--text-muted)]">{step.durationMs}ms</span>
                        )}
                        {step.status === 'ok' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />}
                        {step.status === 'error' && <XCircle className="h-3.5 w-3.5 text-rose-500" />}
                      </span>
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
          </section>
        )}

        {/* NODE CONFIG TAB (Real per-node editing: title, prompt, model, budget, permissions) */}
        {activeTab === 'config' && (
          <div className="space-y-3.5">
            {!isGoal && (
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {isZh ? '节点标题' : 'Node title'}
                </label>
                <Input
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={(e) => {
                    if (!isReviewModelSettingsFocusTarget(e.relatedTarget)) void flushNodeDrafts();
                  }}
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                {isZh ? '节点指令 (Prompt)' : 'Node prompt'}
              </label>
              <Textarea
                rows={3}
                value={promptDraft}
                onChange={(e) => setPromptDraft(e.target.value)}
                onBlur={(e) => {
                  if (!isReviewModelSettingsFocusTarget(e.relatedTarget)) void flushNodeDrafts();
                }}
              />
            </div>

            {!isGoal && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[var(--text-secondary)]">
                    {isZh ? '节点模型覆盖' : 'Model override'}
                  </span>
                  <ModelSelect
                    size="xs"
                    align="right"
                    allowUnset
                    unsetLabel={t('common.inherit')}
                    value={node.config.model}
                    onChange={(model) =>
                      void apiClient.updateNode(activeTaskId, node.id, {
                        model,
                        modelLockedByUser: Boolean(model),
                      })
                    }
                    className="w-[180px]"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[var(--text-secondary)]">
                    {isZh ? '思考强度覆盖' : 'Reasoning effort'}
                  </span>
                  <div className="flex flex-wrap justify-end gap-1">
                    {(() => {
                      const matchedModel = catalogModels.find(
                        (m) => m.value === (node.config.model || node.meta?.lastModelUsed),
                      );
                      const dynamicLevels =
                        matchedModel?.supportedEfforts && matchedModel.supportedEfforts.length > 0
                          ? matchedModel.supportedEfforts
                          : ['low', 'medium', 'high'];
                      const labelsZh: Record<string, string> = {
                        '': '默认',
                        none: '关闭',
                        minimal: '极低',
                        low: '低',
                        medium: '中',
                        high: '高',
                        xhigh: '极高',
                        max: '最高',
                      };
                      return ['', ...dynamicLevels].map((eff) => (
                        <button
                          key={eff || 'default'}
                          type="button"
                          onClick={() =>
                            void apiClient
                              .updateNode(activeTaskId, node.id, { reasoningEffort: eff })
                              .catch((err) =>
                                notify(err instanceof Error ? err.message : 'Update failed', {
                                  kind: 'error',
                                }),
                              )
                          }
                          className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition ${
                            (node.config.reasoningEffort ?? '') === eff
                              ? 'border-[var(--border-strong)] bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {isZh ? (labelsZh[eff] ?? eff) : eff || 'auto'}
                        </button>
                      ));
                    })()}
                  </div>
                </div>

                {(node.nodeKind === 'tool' || node.toolConfig) && (
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full"
                    onClick={() => openToolWorkbench(node.id)}
                  >
                    <Terminal className="h-3.5 w-3.5" />
                    <span>{isZh ? '打开交互工作台' : 'Open interactive workbench'}</span>
                  </Button>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[var(--text-secondary)]">
                    {isZh ? '上下文预算 (tokens)' : 'Context budget'}
                  </span>
                  <div ref={budgetEditorRef} className="w-24">
                    <Input
                      mono
                      type="number"
                      min={2000}
                      max={200000}
                      defaultValue={node.config.budgetTokens}
                      key={`${node.id}-budget`}
                      onInput={(e) => { editedBudgetField.current = e.currentTarget; }}
                      onBlur={(e) => {
                        if (isReviewModelSettingsFocusTarget(e.relatedTarget)) return;
                        const raw = Number(e.target.value);
                        if (!Number.isFinite(raw)) {
                          e.target.value = String(node.config.budgetTokens);
                          return;
                        }
                        const clamped = Math.max(2000, Math.min(200000, Math.round(raw)));
                        e.target.value = String(clamped);
                        if (clamped !== node.config.budgetTokens) {
                          void apiClient
                            .updateNode(activeTaskId, node.id, { budgetTokens: clamped })
                            .catch((err) =>
                              notify(err instanceof Error ? err.message : 'Update failed', {
                                kind: 'error',
                              }),
                            );
                        }
                      }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[var(--text-secondary)]">
                    {isZh ? '工具权限' : 'Tool permissions'}
                  </span>
                  <SegmentedControl<'read-only' | 'workspace-write'>
                    value={node.config.toolPermissions === 'read-only' ? 'read-only' : 'workspace-write'}
                    onChange={(toolPermissions) =>
                      void apiClient.updateNode(activeTaskId, node.id, { toolPermissions })
                    }
                    options={[
                      { value: 'read-only', label: isZh ? '只读' : 'Read-only' },
                      { value: 'workspace-write', label: isZh ? '可写代码' : 'Write' },
                    ]}
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[var(--text-secondary)]">
                    {isZh ? '继承顶层目标锚点' : 'Inherit root goal'}
                  </span>
                  <Switch
                    checked={node.config.inheritGoal}
                    onChange={(inheritGoal) =>
                      void apiClient.updateNode(activeTaskId, node.id, { inheritGoal })
                    }
                  />
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {!expandedInspector.open && (
        <div
          ref={focusTargetRef}
          role={focusTargetRef ? 'region' : undefined}
          aria-label={focusTargetRef ? (isZh ? '节点详情' : 'Node details') : undefined}
          tabIndex={focusTargetRef ? -1 : undefined}
          data-node-inspector-region
          style={inspectorPlacement === 'anchored' ? { left: placement.left, top: placement.top, width: popW, height: popH } : undefined}
          onClick={(e) => e.stopPropagation()}
          className={`orkeva-dialog-in overflow-hidden border border-[var(--border-default)] bg-[var(--bg-panel)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-[var(--text-primary)] ${inspectorPlacement === 'anchored'
            ? 'absolute z-30 rounded-2xl shadow-[var(--shadow-popover)]'
            : 'relative h-full w-full rounded-xl'}`}
        >
          {renderContent(false)}
        </div>
      )}

      <Dialog
        open={expandedInspector.open}
        layerRef={expandedInspector.layerRef}
        onClose={() => expandedInspector.close()}
        onEscape={(event) => expandedInspector.close(event.isComposing || event.repeat ? null : event.target)}
        hideHeader
        maxWidthClass="max-w-[820px]"
      >
        <div ref={expandedInspector.expandedRegionRef} className="h-[640px] max-h-[84vh] bg-[var(--bg-panel)]">
          {renderContent(true)}
        </div>
      </Dialog>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={t('canvas.deleteNodeTitle')}
        description={t('canvas.deleteNodeDesc')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          expandedInspector.close();
          void apiClient
            .deleteNode(activeTaskId, node.id)
            .then(() => {
              selectNode(null);
              notify(t('canvas.deleteNode'), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Failed to delete node', {
                kind: 'error',
              }),
            );
        }}
      />

      <ConfirmDialog
        open={confirmRestoreOpen}
        title={t('changes.restoreTitle')}
        description={t('changes.restoreDesc')}
        confirmLabel={t('changes.restoreCheckpoint')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setConfirmRestoreOpen(false)}
        onConfirm={() => {
          setConfirmRestoreOpen(false);
          void apiClient
            .restoreCheckpoint(activeTaskId, node.id)
            .then((res) => {
              notify(
                t('changes.restored', {
                  restored: res.restoredFiles.length,
                  deleted: res.deletedFiles.length,
                }),
                { kind: 'success' },
              );
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Restore failed', { kind: 'error' }),
            );
        }}
      />
    </>
  );
}
