import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { useNodeConfigDrafts } from './node-config-drafts';
import { usePendingNodeDeletion } from '../canvas/node-delete-actions';
import { ReviewProofFailureHistory } from './ReviewProofFailureHistory';
import { labelReviewDocumentIssue, previewOtherReviewInputs, ReviewDocumentInput, ReviewDocumentStartNotice } from './ReviewDocumentInput';
import { captureReviewStartAttempt, rerunWithReviewInputFeedback } from './review-document-start-notice';
import { exactReviewForInspection } from './review-input-inspection-scope';
import { hasInspectorFieldDraft, isReviewModelSettingsFocusTarget, type ReadInspectorDraft } from './review-model-settings-navigation';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow, useViewport } from '@xyflow/react';
import { compileNodeContext, formatCompiledContextXml } from '@orkeva/core';
import type { GraphNode, NodeType } from '@orkeva/shared';
import {
  ChevronDown,
  ChevronRight,
  Code,
  ExternalLink,
  GitBranch,
  GitMerge,
  History,
  Maximize2,
  LoaderCircle,
  PanelRight,
  Play,
  Plus,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { Disclosure } from '../../components/ui/Disclosure';
import { ToolStepStatus } from '../../components/ui/ToolStepStatus';
import { EdgeEnabledSwitch, EdgePayloadModeChoices } from '../canvas/EdgeControls';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { disambiguateActionTargets } from '../../components/ui/action-target-names';
import { plainPopoverKey } from '../../components/ui/anchored-popover';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input, Textarea } from '../../components/ui/Input';
import { FieldRow } from '../../components/ui/SectionCard';
import { MarkdownView } from '../../components/ui/MarkdownView';
import { MenuSurface } from '../../components/ui/MenuSurface';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { TabView } from '../../components/ui/TabView';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { invokeShortcutCommand } from '../../subsystems/keybindings/runtime';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { NodeRoleIcon, ToolVectorIcon } from '../canvas/nodes/NodePrimitives';
import { keepInspectorEditorFocus, type InspectorPlacement } from '../canvas/canvas-inspector-placement';
import { EdgeCutButton } from '../canvas/EdgeCutButton';
import { DELETE_SELECTION_COMMAND_ID, type NodeDeleteRequest } from '../canvas/delete-selection';
import { canvasNodeTargetName, namedCanvasAction } from '../canvas/node-action-target';
import {
  EDGE_MODE_META,
  formatCostUsd,
  formatDuration,
  formatTokens,
  NODE_FAMILIES,
  NODE_TYPE_META,
} from '../canvas/theme';
import { DiffViewer } from './DiffViewer';
import { recordedAttempts, RunInputManifest } from './RunInputManifest';
import { useExpandedInspectorFocus } from './expanded-inspector-focus';
import { CheckpointRestoreAction } from '../changes/CheckpointRestoreAction';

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
  const modelOverrideLabel = isZh ? '节点模型覆盖' : 'Model override';
  const notify = useNotificationStore((s) => s.notify);
  const viewport = useViewport();
  const { getInternalNode } = useReactFlow();

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeProject = useGraphStore((s) => s.activeProject);
  const graph = useGraphStore((s) => s.graph);
  const runs = useGraphStore((s) => s.runs);
  const layoutPositions = useGraphStore((s) => s.layoutPositions);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const pendingNodeDeletion = usePendingNodeDeletion(selectedNodeId ?? undefined);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const reviewInputInspection = useGraphStore((s) => s.reviewInputInspection);
  const openNodeComposer = useGraphStore((s) => s.openNodeComposer);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);

  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);

  const [tabByNode, setTabByNode] = useState<Record<string, PopoverTab>>({});
  const [inputRunByScope, setInputRunByScope] = useState<Record<string, string>>({});
  const expandedInspector = useExpandedInspectorFocus();
  const [appendMenu, setAppendMenu] = useState<{
    anchor: HTMLButtonElement;
    event: Event;
    initialFocus: 'first' | 'last';
    taskId: string;
    nodeId: string;
    visit: number;
  } | null>(null);
  const [showRawXml, setShowRawXml] = useState(false);
  const [expandedSlices, setExpandedSlices] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [applyingWorktree, setApplyingWorktree] = useState(false);
  const { options: catalogModels } = useModelCatalog();
  const budgetEditorRef = useRef<HTMLDivElement>(null);
  const editedBudgetField = useRef<HTMLInputElement | null>(null);
  const appendMenuId = useId();
  const activeAppendMenu = appendMenu?.taskId === activeTaskId && appendMenu.nodeId === selectedNodeId ? appendMenu : null;
  useEffect(() => { setAppendMenu(null); }, [activeTaskId, selectedNodeId]);

  const node: GraphNode | null = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId],
  );

  const { owner: nodeConfig, snapshot: configDrafts } = useNodeConfigDrafts(node);
  const titleDraft = configDrafts.drafts.title?.text ?? node?.title ?? '';
  const promptDraft = configDrafts.drafts.prompt?.text ?? node?.prompt ?? '';
  const titleSavingError = configDrafts.drafts.title?.phase === 'failed';
  const promptSavingError = configDrafts.drafts.prompt?.phase === 'failed';
  const draftErrorLabel = isZh ? '未能保存节点配置，请重试。' : 'Could not save node configuration. Retry.';
  const requiredTitle = !!configDrafts.drafts.title && !titleDraft.trim();
  const configBlocked = titleSavingError || promptSavingError || requiredTitle;
  const configBlockReason = requiredTitle ? (isZh ? '请输入节点标题。' : 'Node title is required.') : draftErrorLabel;
  const titleEditorId = useId(), promptEditorId = useId();
  const composition = useRef(new Set<'title' | 'prompt'>());
  const provisionalBlur = useRef(false);
  useLayoutEffect(() => { composition.current.clear(); provisionalBlur.current = false; }, [nodeConfig]);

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
  const activeTab = node.type === 'goal' ? 'config' : tabByNode[node.id] ?? defaultTabForNode(node.type);
  const setActiveTab = (tab: PopoverTab) =>
    setTabByNode((prev) => ({ ...prev, [node.id]: tab }));
  const incomingContextRows = activeTab === 'context' && compiledContext
    ? graph.edges.filter(edge => edge.target === node.id).map(edge => ({
        edge, src: graph.nodes.find(candidate => candidate.id === edge.source),
      }))
    : [];
  const incomingActionTargets = disambiguateActionTargets(incomingContextRows.map(({ src }) => src?.title ?? ''), {
    unnamed: row => isZh ? `入边 ${row}` : `Incoming connection ${row}`,
    duplicate: (source, row) => isZh ? `${source}（入边 ${row}）` : `${source} (connection ${row})`,
  });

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

  const openAppendMenu = (anchor: HTMLButtonElement, event: Event, initialFocus: 'first' | 'last') => {
    const current = useGraphStore.getState();
    if (current.loadingTask || current.activeTaskId !== activeTaskId || current.selectedNodeId !== node.id) return;
    setAppendMenu({ anchor, event, initialFocus, taskId: activeTaskId, nodeId: node.id, visit: current.getTaskVisit() });
  };

  const handleAppendTyped = (nextType: NodeType) => {
    const current = useGraphStore.getState();
    if (!activeAppendMenu || current.loadingTask || current.activeTaskId !== activeAppendMenu.taskId ||
        current.selectedNodeId !== activeAppendMenu.nodeId || current.getTaskVisit() !== activeAppendMenu.visit) return;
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

  const handleRerunWithFlush = () => {
    if (composition.current.size || provisionalBlur.current || configBlocked) return;
    return nodeConfig?.run(async (_visit, ownsFeedback) => {
      const current = useGraphStore.getState();
      const scope = captureReviewStartAttempt(activeTaskId, current.graph);
      return rerunWithReviewInputFeedback(activeTaskId, node.id, scope, isZh, ownsFeedback);
    });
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
            <IconButton
              size="auto"
              label={inspectorPlacement === 'docked'
                ? (isZh ? '移回节点旁' : 'Return to floating node details')
                : (isZh ? '固定详情窗格' : 'Dock node details')}
              icon={<PanelRight className="h-3.5 w-3.5" />}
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
            />
          )}
          {!inFocusModal && (
            <IconButton size="auto"
              label={isZh ? '放大查看完整内容' : 'Expand focus view'}
              icon={<Maximize2 className="h-3.5 w-3.5" />}
              ref={expandedInspector.expandButtonRef}
              onClick={(event) => expandedInspector.openFrom(event.currentTarget, event.detail, {
                taskId: activeTaskId, graphId: graph.id, graphCreatedAt: graph.createdAt, nodeId: node.id,
              })}
              className="rounded-md p-1"
            />
          )}
          <IconButton
            size="auto"
            label={inFocusModal
              ? (isZh ? '关闭放大视图' : 'Close focus view')
              : (isZh ? '关闭节点详情' : 'Close node details')}
            icon={<X className="h-3.5 w-3.5" />}
            ref={inFocusModal ? expandedInspector.closeButtonRef : undefined}
            data-dialog-initial-focus={inFocusModal ? "" : undefined}
            onClick={(event) => {
              const button = event.currentTarget;
              if (inFocusModal) {
                expandedInspector.closeFrom(button, event.detail);
                return;
              }
              if (event.detail === 0 && button.ownerDocument.activeElement === button) onBeforeKeyboardClose?.(button);
              selectNode(null);
            }}
            className="rounded-md p-1"
          />
        </div>
      </div>

      {/* Quick Action Bar */}
      <div className="relative flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          {!isGoal && (
            <>
              <ActionButton label={node.status === 'pending' ? (isZh ? '运行' : 'Run') : t('canvas.rerun')} icon={configDrafts.busy ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                variant={node.status === 'pending' ? 'primary' : 'secondary'}
                size="xs"
                className={configDrafts.busy ? 'aria-disabled:opacity-60 aria-disabled:cursor-wait' : 'aria-disabled:opacity-60 aria-disabled:cursor-not-allowed'}
                description={configBlocked ? configBlockReason : undefined}
                aria-disabled={configDrafts.busy || configBlocked || undefined} aria-busy={configDrafts.busy || undefined}
                onClick={() => void handleRerunWithFlush()} />
              <ActionButton label={t('canvas.fork')} icon={<GitBranch className="h-3 w-3" />}
                variant="secondary"
                size="xs"
                onClick={() =>
                  void apiClient
                    .forkNode(activeTaskId, node.id)
                    .catch((err) =>
                      notify(err instanceof Error ? err.message : 'Fork failed', { kind: 'error' }),
                    )
                } />
            </>
          )}
          <ActionButton
            label={t('canvas.append')}
            variant="plain"
            tooltip={false}
            touchTarget="comfortable"
            aria-haspopup="menu"
            aria-expanded={Boolean(activeAppendMenu)}
            aria-controls={activeAppendMenu ? appendMenuId : undefined}
            onClick={(event) => {
              if (activeAppendMenu) {
                event.currentTarget.focus({ preventScroll: true });
                setAppendMenu(null);
              } else openAppendMenu(event.currentTarget, event.nativeEvent, 'first');
            }}
            onKeyDown={(event) => {
              if (!plainPopoverKey(event.nativeEvent) || event.shiftKey ||
                  (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
              event.preventDefault();
              event.stopPropagation();
              openAppendMenu(event.currentTarget, event.nativeEvent, event.key === 'ArrowUp' ? 'last' : 'first');
            }}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <Plus aria-hidden="true" className="h-3 w-3" />
            <span>{t('canvas.append')}</span>
          </ActionButton>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!isGoal && (
            <IconButton size="auto" tone="danger" label={t('canvas.deleteNode')} icon={<Trash2 className="h-3.5 w-3.5" />}
              commandId={inFocusModal || selectedEdgeId ? undefined : DELETE_SELECTION_COMMAND_ID} scope="canvas"
              disabled={pendingNodeDeletion} aria-busy={pendingNodeDeletion || undefined}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                void invokeShortcutCommand(DELETE_SELECTION_COMMAND_ID, {
                  args: { kind: 'node', taskId: activeTaskId, nodeId: node.id } satisfies NodeDeleteRequest,
                });
              }}
              className="rounded p-1" />
          )}
          {activeProject && (
            <IconButton size="auto" label={t('common.openInIde')} icon={<ExternalLink className="h-3.5 w-3.5" />}
              onClick={() => platformBridge.openInExternalIde(node.meta?.worktreePath || activeProject.repoPath)}
              className="rounded p-1" />
          )}
        </div>

        {activeAppendMenu && createPortal(
          <MenuSurface id={appendMenuId} label={t('canvas.append')} anchor={activeAppendMenu.anchor}
            returnFocus={activeAppendMenu.anchor} openingEvent={activeAppendMenu.event}
            initialFocus={activeAppendMenu.initialFocus}
            onDismiss={() => setAppendMenu(current => current === activeAppendMenu ? null : current)}
            groups={NODE_FAMILIES.map(family => ({
              id: family.id,
              label: isZh ? family.labelZh : family.labelEn,
              items: family.types.map(type => {
                const meta = NODE_TYPE_META[type];
                return {
                  id: type,
                  label: isZh ? meta.labelZh : meta.labelEn,
                  icon: <span style={{ color: meta.accentHex }}><NodeRoleIcon type={type} className="h-3 w-3" /></span>,
                  onSelect: () => handleAppendTyped(type),
                };
              }),
            }))} />,
          activeAppendMenu.anchor.ownerDocument.body,
        )}
      </div>

      {/* Role-Adaptive Tabs */}
      <TabView value={activeTab} options={tabs} onChange={setActiveTab}
        ariaLabel={isZh ? '节点详情页面' : 'Node details pages'}
        panelClassName="flex-1 overflow-y-auto p-3.5">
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
                    <ScrollableReadingRegion label={isZh ? '测试命令输出' : 'Test command output'}
                      resetKey={JSON.stringify([graph.id, graph.createdAt, node.id, node.latestRunId])}
                      className="max-h-56 p-3 font-mono text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                      <pre>{node.artifact.testResult.output}</pre>
                    </ScrollableReadingRegion>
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
                    <ActionButton label={node.meta.worktreeApplied
                          ? t('canvas.worktreeApplied')
                          : t('canvas.applyWorktree')} icon={<GitMerge className="h-3 w-3" />}
                      variant={node.meta.worktreeApplied ? 'secondary' : 'primary'}
                      size="xs"
                      disabled={applyingWorktree || node.status === 'running' || node.meta.worktreeApplied}
                      onClick={() => void handleApplyWorktree()} />
                  </div>
                )}

                {node.artifact.gitCheckpoint && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                    <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      <History className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{node.artifact.gitCheckpoint}</span>
                    </div>
                    <CheckpointRestoreAction node={node} />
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
                          <ScrollableReadingRegion label={isZh ? `文件片段：${f.path}` : `File snippet: ${f.path}`}
                            resetKey={JSON.stringify([graph.id, graph.createdAt, node.id, node.latestRunId, f.path])}
                            className="max-h-36 p-2.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                            <pre>{f.snippet}</pre>
                          </ScrollableReadingRegion>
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
                <ActionButton label="XML" icon={<Code className="h-2.5 w-2.5" />} variant="plain" size="auto" tooltip={false}
                  aria-pressed={showRawXml} onClick={() => setShowRawXml((v) => !v)}
                  className="flex cursor-pointer items-center gap-1 rounded border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] aria-pressed:bg-[var(--bg-active)]"
                >
                  <span>XML</span>
                </ActionButton>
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
              <ScrollableReadingRegion label={isZh ? '下次输入的 XML 预览' : 'Next input XML preview'}
                resetKey={JSON.stringify([graph.id, graph.createdAt, node.id])}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-[10.5px] text-[var(--text-secondary)]">
                <pre>{formatCompiledContextXml(compiledContext)}</pre>
              </ScrollableReadingRegion>
            ) : (
              <div className="space-y-2">
                {incomingContextRows.map(({ edge, src }, index) => {
                    const slice = compiledContext.slices.find((s) => s.edgeId === edge.id);
                    const expanded = expandedSlices[edge.id] ?? false;
                    return (
                      <div
                        key={edge.id}
                        className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                      >
                        <div className="flex items-center justify-between gap-2 bg-[var(--bg-surface)] px-3 py-2">
                          <ActionButton label={src?.title ?? edge.source} variant="plain" size="auto" tooltip={false} disabled={!src}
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
                          </ActionButton>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <EdgeEnabledSwitch edgeId={edge.id}
                              aria-label={t('inspector.edgeEnableSwitch') + ' · ' + (src?.title ?? edge.source)}
                              checked={edge.enabled !== false}
                            />
                            <EdgeCutButton edgeId={edge.id} iconOnly size="auto"
                              aria-label={namedCanvasAction(t('canvas.cutEdge'), incomingActionTargets[index]!, isZh)}
                              className="rounded p-1" />
                          </div>
                        </div>

                        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-2.5 py-1.5">
                          <EdgePayloadModeChoices edgeId={edge.id} mode={edge.payloadMode} compact
                            label={t('inspector.edgePayloadMode') + ' · ' + incomingActionTargets[index]} />
                          {slice && (
                            <IconButton size="auto"
                              label={expanded ? (isZh ? '收起上下文预览' : 'Collapse context preview') : (isZh ? '展开上下文预览' : 'Expand context preview')}
                              aria-expanded={expanded}
                              icon={expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                              onClick={() =>
                                setExpandedSlices((p) => ({ ...p, [edge.id]: !expanded }))
                              }
                              className="p-0.5" />
                          )}
                        </div>

                        {expanded && slice && (
                          <ScrollableReadingRegion label={(isZh ? '上下文预览：' : 'Context preview: ') + incomingActionTargets[index]}
                            resetKey={JSON.stringify([graph.id, graph.createdAt, node.id, edge.id])}
                            className="max-h-36 border-t border-[var(--border-subtle)] px-3 py-2 font-mono text-[10.5px] text-[var(--text-secondary)]">
                            <pre className="whitespace-pre-wrap">{slice.content}</pre>
                          </ScrollableReadingRegion>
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
                  <Disclosure key={step.id} expanded={open} onExpandedChange={expanded => setExpandedTools(p => ({ ...p, [step.id]: expanded }))}
                    className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
                    headerClassName="flex w-full items-center justify-between gap-2 px-3 py-2 text-left" triggerClassName="hover:bg-[var(--bg-hover)]"
                    panelClassName="border-t border-[var(--border-subtle)] px-3 py-2 font-mono text-[10.5px] text-[var(--text-secondary)]"
                    panel={step.preview?.trim() ? step.preview : null}
                    header={<>
                      <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px]">
                        <span aria-hidden="true"><ToolVectorIcon tool={step.tool} className="h-3 w-3 shrink-0 text-[var(--text-muted)]" /></span>
                        <span className="font-medium text-[var(--text-primary)]">{step.tool}</span>
                        <span className="truncate text-[var(--text-muted)]">{step.argsSummary}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
                        {step.durationMs != null && <span className="text-[var(--text-muted)]">{step.durationMs}ms</span>}
                        <ToolStepStatus status={step.status} size="regular"
                          live={node.status === 'running' && latestExecution.status === 'running' && latestExecution.endedAt == null} />
                      </span>
                    </>} />
                );
              })
            )}
          </section>
        )}

        {/* NODE CONFIG TAB (Real per-node editing: title, prompt, model, budget, permissions) */}
        {activeTab === 'config' && (
          <div className="space-y-3.5">
            {!isGoal && <FieldRow layout="stacked" label={isZh ? '节点标题' : 'Node title'} control={
              <Input id={titleEditorId} value={titleDraft} onChange={event => { provisionalBlur.current = false; nodeConfig?.setField('title', event.target.value); }}
                aria-invalid={titleSavingError || !titleDraft.trim() || undefined}
                aria-busy={configDrafts.drafts.title?.phase === 'saving' || undefined}
                onCompositionStart={() => composition.current.add('title')}
                onCompositionEnd={() => { composition.current.delete('title'); provisionalBlur.current = false; }}
                onCommit={event => { void nodeConfig?.controllers.title.commit('explicit'); event.currentTarget.blur(); }}
                onBlur={event => {
                  const composing = composition.current.delete('title');
                  if (composing) provisionalBlur.current = true;
                  if (!composing && !isReviewModelSettingsFocusTarget(event.relatedTarget)) void nodeConfig?.controllers.title.commit('blur');
                }} />
            } />}

            <FieldRow layout="stacked" label={isZh ? '节点指令 (Prompt)' : 'Node prompt'} control={
              <Textarea id={promptEditorId} rows={3} value={promptDraft} onChange={event => { provisionalBlur.current = false; nodeConfig?.setField('prompt', event.target.value); }}
                aria-invalid={promptSavingError || undefined}
                aria-busy={configDrafts.drafts.prompt?.phase === 'saving' || undefined}
                onCompositionStart={() => composition.current.add('prompt')}
                onCompositionEnd={() => { composition.current.delete('prompt'); provisionalBlur.current = false; }}
                onBlur={event => {
                  const composing = composition.current.delete('prompt');
                  if (composing) provisionalBlur.current = true;
                  if (!composing && !isReviewModelSettingsFocusTarget(event.relatedTarget)) void nodeConfig?.controllers.prompt.commit('blur');
                }} />
            } />
            {(titleSavingError || promptSavingError) && <div className="flex flex-wrap items-center gap-2 text-xs">
              <span role="alert" className="text-[var(--text-secondary)]">{draftErrorLabel}</span>
              <ActionButton label={isZh ? '重试保存' : 'Retry saving'} variant="secondary" size="xs" onClick={event => {
                const id = titleSavingError ? titleEditorId : promptEditorId;
                event.currentTarget.ownerDocument.getElementById(id)?.focus({ preventScroll: true });
                if (titleSavingError) void nodeConfig?.controllers.title.commit('explicit');
                if (promptSavingError) void nodeConfig?.controllers.prompt.commit('explicit');
              }} />
            </div>}

            {!isGoal && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[var(--text-secondary)]">
                    {modelOverrideLabel}
                  </span>
                  <ModelSelect
                    ariaLabel={modelOverrideLabel}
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
                  <div role="group" aria-label={isZh ? '思考强度覆盖' : 'Reasoning effort'} className="flex flex-wrap justify-end gap-1">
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
                        <ActionButton key={eff || 'default'} label={isZh ? (labelsZh[eff] ?? eff) : eff || 'auto'}
                          variant="plain" size="auto" tooltip={false} aria-pressed={(node.config.reasoningEffort ?? '') === eff}
                          onClick={() => {
                            if ((node.config.reasoningEffort ?? '') === eff) return;
                            void apiClient
                              .updateNode(activeTaskId, node.id, { reasoningEffort: eff })
                              .catch((err) =>
                                notify(err instanceof Error ? err.message : 'Update failed', {
                                  kind: 'error',
                                }),
                              );
                          }}
                          className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition ${
                            (node.config.reasoningEffort ?? '') === eff
                              ? 'border-[var(--border-strong)] bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {isZh ? (labelsZh[eff] ?? eff) : eff || 'auto'}
                        </ActionButton>
                      ));
                    })()}
                  </div>
                </div>

                {(node.nodeKind === 'tool' || node.toolConfig) && (
                  <ActionButton label={isZh ? '打开交互工作台' : 'Open interactive workbench'} icon={<Terminal className="h-3.5 w-3.5" />}
                    variant="primary"
                    size="sm"
                    className="w-full"
                    onClick={() => openToolWorkbench(node.id)} />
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
                    aria-label={isZh ? '继承顶层目标锚点' : 'Inherit root goal'}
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
      </TabView>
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
          data-node-inspector-region={node.id}
          aria-description={focusTargetRef ? canvasNodeTargetName(graph.nodes, node, isZh) : undefined}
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
        ariaLabel={isZh ? '节点详情' : 'Node details'}
        maxWidthClass="max-w-[820px]"
      >
        <div ref={expandedInspector.expandedRegionRef} className="h-[640px] max-h-[84vh] bg-[var(--bg-panel)]">
          {renderContent(true)}
        </div>
      </Dialog>
    </>
  );
}
