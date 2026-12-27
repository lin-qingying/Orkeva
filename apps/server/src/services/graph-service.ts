import { reviewVerifyDependency } from '@orkeva/shared';
import crypto from 'node:crypto';
import {
  compileNodeContext,
  estimateTokens,
  extractEdgePayload,
  getDownstreamChain,
  pinReviewDocumentInput, validReviewProof, validReviewWait,
  resolveReviewDocumentInput,
  wouldCreateCycle,
  type EventBusPort,
  type GraphNodePositionPatch,
  type GraphRepository,
  type LockedReviewEdgeWrite,
  type ProjectRepository,
  type ReviewEdgeWriteStamp,
  type TaskRepository,
} from '@orkeva/core';
import { capturedBrowserFix, isContextEdge, isWorkflowProcess } from '@orkeva/shared';
import type {
  AppSettings,
  ArtifactEntity,
  DecisionState,
  EdgeKind,
  EdgePayloadMode,
  Graph,
  GraphEdge,
  GraphNode,
  NodeKind,
  NodeType,
  PlacementHint,
  Position,
  Run,
  SetReviewDocumentInputRequest,
  ToolNodeConfig,
  ToolNodeSnapshot,
} from '@orkeva/shared';
import { bindBatchForks, forkMetadata, ForkWorkspaceError, resolveNodeWorkspace } from '../engine/fork-workspace.js';
import { computeLocalPlacement } from '../engine/spatial-placement.js';
import { needsPlanReview, reviewedRevision, ReviewedWave } from '../engine/plan-approval.js';
import { settledWorkflowStatus } from '../engine/workflow-state.js';
import { fixedReviewEdgePreview, identifyReviewDocument, ReviewDocumentInputError } from '../engine/review-document-input.js';
import type { WaveScheduler } from '../engine/wave-scheduler.js';
import type { LocalAssetStore } from '../infrastructure/assets/asset-store.js';
import type { TerminalSessionManager } from '../infrastructure/tools/live-tool-runtime.js';
import type {
  CheckpointManager,
  RestoreCheckpointResult,
} from '../infrastructure/git/checkpoint-manager.js';
import type { WorktreeManager } from '../infrastructure/git/worktree-manager.js';
import type { DecisionWakeup } from './chat-wakeups.js';
import { requireTaskWorkspace } from './workspace-binding.js';

export class BrowserObservationChanged extends Error {}

const READ_ONLY_TYPES = new Set<NodeType>([
  'goal',
  'explore',
  'plan',
  'review',
  'decision',
  'write',
  'artifact',
  'tool',
  'group',
]);

function inferNodeKind(type: NodeType, explicit?: NodeKind): NodeKind {
  if (explicit) return explicit;
  if (type === 'artifact') return 'artifact';
  if (type === 'tool') return 'tool';
  if (type === 'decision') return 'decision';
  if (type === 'group') return 'group';
  return 'process';
}

export interface BatchCreateNodeSpec {
  tempId?: string;
  type: NodeType;
  nodeKind?: NodeKind;
  title: string;
  prompt?: string;
  model?: string;
  reasoningEffort?: string;
  toolPermissions?: 'read-only' | 'workspace-write' | 'full';
  lifecycleMode?: 'keep' | 'morph' | 'dissolve';
  placementHint?: PlacementHint;
  artifactEntity?: ArtifactEntity;
  toolConfig?: ToolNodeConfig;
  decisionState?: DecisionState;
  groupSize?: { width: number; height: number };
}

export interface BatchCreateEdgeSpec {
  source: string;
  target: string;
  edgeKind?: EdgeKind;
  payloadMode?: EdgePayloadMode;
  label?: string;
}

type LockedEdgeSnapshot = {
  graphId: string;
  graphCreatedAt: number;
  taskId: string;
  edge: GraphEdge;
  index: number;
  binding: NonNullable<GraphNode['reviewDocumentInput']>;
  revision: number;
};
type LockedEdgeUndo = {
  snapshot: LockedEdgeSnapshot;
  operation: 'cut' | 'restore';
  stamp: ReviewEdgeWriteStamp;
  expires: number;
};

function ownsReviewEdge(node: GraphNode | undefined, edgeId: string): boolean {
  return node?.reviewDocumentInput?.edgeId === edgeId || reviewVerifyDependency(node?.reviewDocumentInput)?.edgeId === edgeId;
}

function sameReviewBinding(node: GraphNode | undefined, snapshot: LockedEdgeSnapshot): boolean {
  const pin = node?.reviewDocumentInput;
  const before = snapshot.binding;
  return !!pin && node?.id === snapshot.edge.target && node.reviewDocumentBindingRevision === snapshot.revision &&
    pin.waitFor?.edgeId === before.waitFor?.edgeId && pin.waitFor?.sourceNodeId === before.waitFor?.sourceNodeId &&
    pin.waitFor?.condition === before.waitFor?.condition && pin.proof?.edgeId === before.proof?.edgeId && pin.proof?.sourceNodeId === before.proof?.sourceNodeId &&
    pin.contract === before.contract && pin.port === before.port && pin.edgeId === before.edgeId &&
    pin.sourceNodeId === before.sourceNodeId && pin.revisionId === before.revisionId &&
    pin.revisionVersion === before.revisionVersion && pin.materialIdentity === before.materialIdentity;
}

function sameReviewEdge(edge: GraphEdge | undefined, before: GraphEdge): boolean {
  return !!edge && edge.id === before.id && edge.source === before.source && edge.target === before.target &&
    edge.payloadMode === before.payloadMode && edge.edgeKind === before.edgeKind && edge.enabled === before.enabled &&
    edge.label === before.label;
}

export class GraphService {
  private readonly graphCache = new Map<string, Graph>();
  private readonly runsCache = new Map<string, Record<string, Run>>();
  private readonly lockedEdgeUndos = new Map<string, LockedEdgeUndo>();
  private decisionResolvedHandler?: (ev: DecisionWakeup) => void;

  constructor(
    private readonly graphRepo: GraphRepository,
    private readonly taskRepo: TaskRepository,
    private readonly eventBus: EventBusPort,
    private readonly scheduler: WaveScheduler,
    private readonly getSettings: () => AppSettings,
    private readonly worktreeManager?: WorktreeManager,
    private readonly checkpointManager?: CheckpointManager,
    private readonly projectRepo?: ProjectRepository,
    private readonly assetStore?: LocalAssetStore,
    private readonly terminalManager?: TerminalSessionManager,
  ) {}

  public setDecisionResolvedHandler(
    handler: (ev: DecisionWakeup) => void,
  ): void {
    this.decisionResolvedHandler = handler;
  }

  public requireWorkspace(taskId: string, requestedRoot?: string) {
    return requireTaskWorkspace(
      this.taskRepo.getById(taskId), this.projectRepo, this.getGraph(taskId), requestedRoot,
    );
  }

  private resolveProjectContext(taskId: string, overrideInstructions?: string) {
    const { task, project } = this.requireWorkspace(taskId);
    return {
      instructions: overrideInstructions ?? (project.instructions.trim() || undefined),
      defaultModel: task.model?.trim() || project.defaultModel?.trim() || undefined,
    };
  }

  public getGraph(taskId: string): Graph | null {
    const cached = this.graphCache.get(taskId);
    if (cached) return cached;
    const loaded = this.graphRepo.getByTaskId(taskId);
    if (loaded) this.graphCache.set(taskId, loaded);
    return loaded;
  }

  public getRuns(taskId: string): Record<string, Run> {
    const cached = this.runsCache.get(taskId);
    if (cached) return cached;
    const graph = this.getGraph(taskId);
    if (!graph) return {};
    const loaded = this.graphRepo.listRuns(graph.id);
    this.runsCache.set(taskId, loaded);
    return loaded;
  }

  /** Store the review requirement with the graph, never a reusable grant. */
  public setPlanReview(taskId: string, required: boolean): void {
    const graph = this.getGraph(taskId);
    if (!graph) return;
    const anchor = graph.nodes.find((n) => n.type === 'goal') ?? graph.nodes[0];
    if (!anchor || Boolean(anchor.meta?.planReviewRequired) === required) return;
    // Changing a preference cannot release outstanding work for automatic execution.
    if (!required && graph.nodes.some((n) => n.status !== 'completed')) return;
    anchor.meta = { ...anchor.meta, planReviewRequired: required };
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched', taskId, graphId: graph.id,
      timestamp: graph.updatedAt, upsertNodes: [anchor],
    });
  }

  public pause(taskId: string): boolean {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    return this.scheduler.pause(taskId, graph);
  }

  public requiresFreshReview(taskId: string, revision?: string): boolean {
    const graph = this.getGraph(taskId);
    return !!graph && ReviewedWave.request(graph, this.getSettings(), revision) === null;
  }

  private assertReviewInputs(graph: Graph, includes: (node: GraphNode) => boolean) {
    for (const node of graph.nodes) {
      if (!node.reviewDocumentInput || !includes(node)) continue;
      const compiled = compileNodeContext(graph, node.id, {}, undefined, identifyReviewDocument);
      // The grant has not run the producer yet. Structural/material failures are not deferred.
      const dependency = reviewVerifyDependency(node.reviewDocumentInput);
      if (dependency && (compiled.reviewDocumentIssue === 'proof-not-produced' || compiled.reviewDocumentIssue === 'wait-not-released')) {
        const source = graph.nodes.find((n) => n.id === dependency.sourceNodeId);
        if (source && (includes(source) || this.scheduler.hasActiveWave(graph.taskId))) continue;
      }
      if (compiled.reviewDocumentIssue) throw new ReviewDocumentInputError(node.id, compiled.reviewDocumentIssue);
    }
  }

  public setReviewDocumentInput(taskId: string, nodeId: string, change: SetReviewDocumentInputRequest) {
    const current = this.getGraph(taskId);
    const currentNode = current?.nodes.find((node) => node.id === nodeId);
    if (!current || !currentNode) return { status: 'not-found' as const };
    this.requireWorkspace(taskId);
    if (current.id !== change.graphId || current.createdAt !== change.graphCreatedAt ||
        (currentNode.reviewDocumentBindingRevision ?? 0) !== change.expectedBindingRevision ||
        this.scheduler.hasActiveWave(taskId) || currentNode.status === 'running' || currentNode.status === 'waiting_guard') {
      return { status: 'conflict' as const };
    }
    const previous = currentNode.reviewDocumentInput;
    let next: GraphNode['reviewDocumentInput'];
    if (change.binding) {
      const pin = pinReviewDocumentInput(current, currentNode, change.binding, identifyReviewDocument);
      if ('issue' in pin) throw new ReviewDocumentInputError(nodeId, pin.issue);
      if (pin.input.materialIdentity !== change.binding.materialIdentity) {
        throw new ReviewDocumentInputError(nodeId, 'material-changed');
      }
      const proof = change.proof === undefined ? previous?.proof : change.proof;
      const waitFor = change.waitFor === undefined ? previous?.waitFor : change.waitFor;
      if (waitFor && (proof || !validReviewWait(current, currentNode, pin.input.edgeId, waitFor))) {
        throw new ReviewDocumentInputError(nodeId, 'wait-connection-changed');
      }
      if (proof && !validReviewProof(current, currentNode, pin.input.edgeId, proof)) {
        throw new ReviewDocumentInputError(nodeId, 'proof-connection-changed');
      }
      next = proof ? { ...pin.input, proof } : waitFor ? { ...pin.input, waitFor } : pin.input;
    } else if (change.proof || change.waitFor || (previous?.proof && change.proof !== null) || (previous?.waitFor && change.waitFor !== null)) {
      // Removing a document must not silently discard a mandatory producer.
      return { status: 'conflict' as const };
    }
    const unchanged = previous?.materialIdentity === next?.materialIdentity &&
      previous?.waitFor?.edgeId === next?.waitFor?.edgeId && previous?.waitFor?.sourceNodeId === next?.waitFor?.sourceNodeId &&
      previous?.proof?.edgeId === next?.proof?.edgeId && previous?.proof?.sourceNodeId === next?.proof?.sourceNodeId;

    // Stage the intended lock fields and UI derivatives only. Do not replace
    // the canonical graph: an ordinary write may already be waiting on a
    // workspace action holding current Graph/Node references.
    const staged = structuredClone(current);
    const target = staged.nodes.find((node) => node.id === nodeId)!;
    if (next) target.reviewDocumentInput = next;
    else delete target.reviewDocumentInput;
    const runs = this.getRuns(taskId);
    const edgePreviews = staged.edges.filter((edge) => edge.id === previous?.edgeId || edge.id === next?.edgeId || edge.id === reviewVerifyDependency(previous)?.edgeId || edge.id === reviewVerifyDependency(next)?.edgeId);
    for (const edge of edgePreviews) this.rehydrateEdge(staged, runs, edge);
    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(staged, nodeId, true);
    const changedAt = Date.now();
    const committed = this.graphRepo.updateReviewDocumentBinding?.(current, {
      nodeId, expectedRevision: change.expectedBindingRevision, input: next, unchanged,
      staleNodeIds: staleNodes.map((node) => node.id), edgePreviews, updatedAt: changedAt,
      verifyStoredMaterial: (stored) => {
        if (!next) return true;
        const storedTarget = stored.nodes.find((node) => node.id === nodeId);
        if (!storedTarget) return false;
        const checked = pinReviewDocumentInput(stored, storedTarget, next, identifyReviewDocument);
        return 'input' in checked && checked.input.materialIdentity === next.materialIdentity &&
          (!next.proof || validReviewProof(stored, storedTarget, next.edgeId, next.proof)) &&
          (!next.waitFor || validReviewWait(stored, storedTarget, next.edgeId, next.waitFor));
      },
    });
    if (!committed) return { status: 'conflict' as const };
    if (unchanged) return { status: 'ok' as const, node: currentNode };

    // No await separates the successful transaction and applying its narrow
    // projection to the one live graph and the node/edge instances it owns.
    if (next) currentNode.reviewDocumentInput = next;
    else delete currentNode.reviewDocumentInput;
    currentNode.reviewDocumentBindingRevision = change.expectedBindingRevision + 1;
    delete currentNode.reviewDocumentStartBlock;
    this.scheduler.noteReviewLockEdit(current);
    const { staleNodes: changedNodes } = this.markSubgraphStale(current, nodeId, true);
    const edges = current.edges.filter((edge) => edgePreviews.some((preview) => preview.id === edge.id));
    for (const edge of edges) {
      const preview = edgePreviews.find((candidate) => candidate.id === edge.id)!;
      edge.tokenEstimate = preview.tokenEstimate;
      edge.preview = preview.preview;
    }
    current.updatedAt = Math.max(current.updatedAt, changedAt);
    this.eventBus.emit({
      type: 'graph.patched', taskId, graphId: current.id, timestamp: current.updatedAt,
      upsertNodes: [currentNode, ...changedNodes.filter((node) => node !== currentNode)], upsertEdges: edges, staleEdgeIds,
    });
    return { status: 'ok' as const, node: currentNode };
  }

  public resume(taskId: string, projectInstructions?: string, reviewedRevision?: string): boolean {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    if ((graph.status === 'paused' || graph.status === 'blocked') &&
        graph.nodes.some((n) => n.status === 'stale' && isWorkflowProcess(n)) &&
        !graph.nodes.some((n) => n.status === 'running' || n.status === 'waiting_guard')) {
      return this.runPendingOrStale(taskId, projectInstructions, reviewedRevision);
    }
    const grant = ReviewedWave.request(graph, this.getSettings(), reviewedRevision);
    if (grant === null) return false;
    this.assertReviewInputs(graph, (node) => node.status === 'pending' || node.status === 'stale');
    const ctx = this.resolveProjectContext(taskId, projectInstructions);
    return this.scheduler.resume(taskId, graph, this.getRuns(taskId), ctx.instructions, ctx.defaultModel, grant);
  }

  public runPendingOrStale(taskId: string, projectInstructions?: string, reviewedRevision?: string): boolean {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    this.requireWorkspace(taskId);
    const runs = this.getRuns(taskId);
    const grant = ReviewedWave.request(graph, this.getSettings(), reviewedRevision);
    if (grant === null || (grant && this.scheduler.hasActiveWave(taskId))) return false;
    this.assertReviewInputs(graph, (node) => node.status === 'pending' || node.status === 'stale');
    const promoted: GraphNode[] = [];
    for (const node of graph.nodes) {
      if (node.status === 'stale' && isWorkflowProcess(node)) {
        node.status = 'pending';
        promoted.push(node);
      }
    }
    const hasPending = graph.nodes.some((node) => node.status === 'pending' && isWorkflowProcess(node));
    if (!hasPending) return false;

    graph.status = 'running';
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      graphMeta: { status: 'running' },
      upsertNodes: promoted,
    });

    const ctx = this.resolveProjectContext(taskId, projectInstructions);
    void this.scheduler.runWaveLoop(taskId, graph, runs, ctx.instructions, ctx.defaultModel, grant);
    return true;
  }

  public stop(taskId: string): boolean {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    return this.scheduler.stop(taskId, graph);
  }

  public async cleanupTask(taskId: string): Promise<void> {
    const graph = this.getGraph(taskId);
    const activeFork = graph?.nodes.some((node) => node.status === 'running' ||
      node.status === 'waiting_guard' || node.toolSnapshot?.status === 'running');
    // Clear caches & stop live processes synchronously BEFORE awaiting async disk cleanup
    this.graphCache.delete(taskId);
    this.runsCache.delete(taskId);
    this.terminalManager?.stopByTask(taskId);
    if (graph) {
      this.scheduler.stop(taskId, graph);
    }
    if (!activeFork) {
      await this.worktreeManager?.cleanupTaskWorktrees(graph?.repoPath, taskId);
    }
    await this.checkpointManager?.cleanupTask(taskId);
    await this.assetStore?.cleanupTask(taskId);
  }

  /**
   * Ensures a graph exists for `taskId`, lazily initializing it with a root `n_goal`
   * anchor only when the Assistant or user actually begins building a graph.
   */
  public ensureGraph(
    taskId: string,
    rootGoal: string,
    repoPath?: string,
    attachedFiles?: Array<{ path: string; content: string }>,
  ): { graph: Graph; created: boolean } {
    const workspace = this.requireWorkspace(taskId, repoPath);
    const existing = this.getGraph(taskId);
    if (existing) {
      if (attachedFiles?.length) {
        const goal = existing.nodes.find((n) => n.id === 'n_goal');
        if (goal?.artifact) {
          const existingPaths = new Set(goal.artifact.files.map((f) => f.path));
          for (const af of attachedFiles) {
            if (!existingPaths.has(af.path)) {
              goal.artifact.files.push({ path: af.path, snippet: af.content.slice(0, 3500), role: 'read' });
            }
          }
        }
      }
      return { graph: existing, created: false };
    }

    const settings = this.getSettings();
    const now = Date.now();
    const graphId = `graph_${taskId}`;
    const cleanGoal = rootGoal.trim() || '新任务';
    const goalSummary =
      attachedFiles && attachedFiles.length > 0
        ? `${cleanGoal}\n\n引用文件：${attachedFiles.map((f) => f.path).join(', ')}`
        : cleanGoal;

    const goalNode = this.makeNode({
      id: 'n_goal',
      type: 'goal',
      nodeKind: 'process',
      title: '任务意图',
      prompt: cleanGoal,
      status: 'completed',
      position: { x: 60, y: 220 },
      userPositioned: true,
      config: {
        model: '',
        reasoningEffort: '',
        inheritGoal: true,
        toolPermissions: 'read-only',
        budgetTokens: settings.canvas.defaultNodeBudgetTokens,
      },
      artifact: {
        summary: goalSummary,
        decisions: [],
        openQuestions: [],
        files: (attachedFiles ?? []).map((f) => ({
          path: f.path,
          snippet: f.content.slice(0, 3500),
          role: 'read' as const,
        })),
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      },
      tokensUsed: estimateTokens(goalSummary),
      durationMs: 0,
    });

    const graph: Graph = {
      id: graphId,
      taskId,
      title: cleanGoal.length > 32 ? `${cleanGoal.slice(0, 32)}…` : cleanGoal,
      repoPath: workspace.repoPath,
      rootGoal: cleanGoal,
      status: 'idle',
      nodes: [goalNode],
      edges: [],
      createdAt: now,
      updatedAt: now,
    };
    this.graphCache.set(taskId, graph);
    this.runsCache.set(taskId, {});
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId,
      timestamp: now,
      reset: true,
      graphMeta: {
        title: graph.title,
        repoPath: graph.repoPath,
        rootGoal: graph.rootGoal,
        status: 'idle',
        planningError: null,
        planningErrorCode: null,
      },
      upsertNodes: [goalNode],
      upsertEdges: [],
    });

    return { graph, created: true };
  }

  /**
   * Atomic batch node + semantic edge creation used by the Assistant Graph Manager's `create_nodes` tool.
   * Uses collision-free omnidirectional local placement without clobbering existing layouts.
   */
  public batchCreateNodes(
    taskId: string,
    params: {
      rootGoal?: string;
      repoPath?: string;
      attachedFiles?: Array<{ path: string; content: string }>;
      requirePlanReview?: boolean;
      nodes: BatchCreateNodeSpec[];
      edges?: BatchCreateEdgeSpec[];
    },
  ): { createdNodes: GraphNode[]; createdEdges: GraphEdge[] } {
    const { graph: current } = this.ensureGraph(
      taskId,
      params.rootGoal || '工作流任务',
      params.repoPath,
      params.attachedFiles,
    );
    // Stage new nodes and edges so an ambiguous branch cannot leave runnable orphans.
    const graph = { ...current, nodes: [...current.nodes], edges: [...current.edges] };
    const runs = this.getRuns(taskId);
    const settings = this.getSettings();

    if (params.requirePlanReview || settings.canvas.executionMode === 'plan_first') {
      this.setPlanReview(taskId, true);
    }
    const idMap = new Map<string, string>();
    const createdNodes: GraphNode[] = [];
    const createdEdges: GraphEdge[] = [];
    const suffixBase = crypto.randomUUID().slice(0, 8);

    // Pre-scan requested edges to discover anchor parents for collision-free placement
    const rawEdges = params.edges ?? [];

    params.nodes.forEach((spec, idx) => {
      const nodeId = `n_${spec.type}_${suffixBase}_${idx}`;
      if (spec.tempId) {
        if (idMap.has(spec.tempId) || current.nodes.some((n) => n.id === spec.tempId)) {
          throw new ForkWorkspaceError('批量节点标识重复，请为每个新节点指定不同的临时标识。');
        }
        idMap.set(spec.tempId, nodeId);
      }

      const nodeKind = inferNodeKind(spec.type, spec.nodeKind);
      const isStaticEntity = nodeKind === 'artifact' || nodeKind === 'tool' || nodeKind === 'group';

      // Find anchor nodes pointing into this new node (if any)
      const incomingSpecs = rawEdges.filter((e) => e.target === spec.tempId || e.target === nodeId);
      const anchors: GraphNode[] = [];
      for (const inc of incomingSpecs) {
        const resolvedSrc = idMap.get(inc.source) ?? inc.source;
        const found =
          graph.nodes.find((n) => n.id === resolvedSrc) ??
          createdNodes.find((n) => n.id === resolvedSrc);
        if (found) anchors.push(found);
      }
      if (anchors.length === 0) {
        const goal = graph.nodes.find((n) => n.id === 'n_goal');
        if (goal) anchors.push(goal);
      }

      const hint: PlacementHint =
        spec.placementHint ??
        (anchors.length > 1
          ? 'converge'
          : nodeKind === 'artifact' || nodeKind === 'tool'
            ? 'satellite'
            : 'flow');

      const position = computeLocalPlacement({
        existingNodes: [...graph.nodes, ...createdNodes],
        anchorNodes: anchors,
        hint,
        siblingIndex: idx,
        siblingTotal: params.nodes.length,
      });

      const node = this.makeNode({
        id: nodeId,
        type: spec.type === 'goal' ? 'plan' : spec.type,
        nodeKind,
        title: spec.title,
        prompt: spec.prompt ?? '',
        status: isStaticEntity ? 'completed' : 'pending',
        position,
        userPositioned: true,
        placementHint: hint,
        spawnDepth: 0,
        config: {
          model: spec.model ?? '',
          automaticModelRef: spec.model?.trim() || undefined,
          reasoningEffort: spec.reasoningEffort ?? '',
          inheritGoal: true,
          toolPermissions:
            spec.toolPermissions ??
            (READ_ONLY_TYPES.has(spec.type) ? 'read-only' : 'workspace-write'),
          budgetTokens: settings.canvas.defaultNodeBudgetTokens,
          lifecycleMode: spec.lifecycleMode,
        },
        artifactEntity: spec.artifactEntity,
        toolConfig: spec.toolConfig,
        toolSnapshot: spec.toolConfig
          ? { status: 'idle', ports: [], logTail: [], consoleErrors: [], networkErrors: [] }
          : undefined,
        decisionState: spec.decisionState,
        groupSize: spec.groupSize,
      });

      createdNodes.push(node);
    });

    graph.nodes.push(...createdNodes);

    const allNodeIds = new Set(graph.nodes.map((n) => n.id));
    rawEdges.forEach((es, idx) => {
      const src = idMap.get(es.source) ?? es.source;
      const dst = idMap.get(es.target) ?? es.target;
      if (!allNodeIds.has(src) || !allNodeIds.has(dst) || src === dst || wouldCreateCycle(graph.edges, src, dst)) {
        throw new ForkWorkspaceError('无法确认批量节点的上游工作区，请检查连线。');
      }
      if (graph.edges.some((e) => e.source === src && e.target === dst)) return;

      const edge = this.makeEdge(
        graph,
        runs,
        `e_${src}_${dst}_${suffixBase}_${idx}`,
        src,
        dst,
        es.payloadMode ?? 'summary',
        es.edgeKind ?? 'context',
        es.label,
      );
      graph.edges.push(edge);
      createdEdges.push(edge);
    });

    // Ensure every created process node without an incoming edge connects cleanly from n_goal if n_goal exists
    const hasGoal = graph.nodes.some((n) => n.id === 'n_goal');
    if (hasGoal) {
      for (const cn of createdNodes) {
        if (cn.nodeKind === 'group' || cn.id === 'n_goal') continue;
        const hasIncoming = graph.edges.some((e) => e.target === cn.id);
        if (!hasIncoming) {
          const goalHasFiles =
            (graph.nodes.find((n) => n.id === 'n_goal')?.artifact?.files.length ?? 0) > 0;
          const edge = this.makeEdge(
            graph,
            runs,
            `e_n_goal_${cn.id}_${suffixBase}`,
            'n_goal',
            cn.id,
            goalHasFiles ? 'files' : 'summary',
            cn.nodeKind === 'artifact' ? 'produces' : 'context',
          );
          graph.edges.push(edge);
          createdEdges.push(edge);
        }
      }
    }

    bindBatchForks(graph, createdNodes);
    current.nodes = graph.nodes;
    current.edges = graph.edges;
    current.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, current);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: current.id,
      timestamp: current.updatedAt,
      upsertNodes: createdNodes,
      upsertEdges: createdEdges,
    });

    return { createdNodes, createdEdges };
  }

  // ==========================================================================
  // First-Class Artifact Editing, Revisions, Decisions & Live Tool Snapshots
  // ==========================================================================

  public editArtifactContent(
    taskId: string,
    nodeId: string,
    content: string,
    summary?: string,
  ): GraphNode | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return null;

    const now = Date.now();
    const prev = node.artifactEntity;
    const prevRevs = prev?.revisions ?? [];
    const nextVer = prevRevs.length + 1;

    node.nodeKind = 'artifact';
    node.artifactEntity = {
      kind: prev?.kind ?? 'document',
      ...prev,
      content,
      revisions: [
        ...prevRevs,
        {
          id: `rev_u_${now.toString(36)}`,
          version: nextVer,
          createdAt: now,
          editedBy: 'user',
          summary: summary?.trim() || `人工编辑 v${nextVer}`,
          content,
          assetUrl: prev?.assetUrl,
          mimeType: prev?.mimeType,
        },
      ],
      activeVersion: nextVer,
    };
    node.artifact = {
      ...(node.artifact ?? {
        summary: '',
        decisions: [],
        openQuestions: [],
        files: [],
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      }),
      summary: summary?.trim() || content.slice(0, 320),
    };
    node.status = 'completed';

    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, nodeId, false);
    const runs = this.getRuns(taskId);
    for (const e of graph.edges.filter((x) => x.source === nodeId)) {
      this.rehydrateEdge(graph, runs, e);
    }

    graph.updatedAt = now;
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: now,
      upsertNodes: [node, ...staleNodes],
      upsertEdges: graph.edges.filter((x) => x.source === nodeId),
      staleEdgeIds,
    });
    return node;
  }

  public switchArtifactRevision(taskId: string, nodeId: string, version: number): GraphNode | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node?.artifactEntity) return null;
    const rev = node.artifactEntity.revisions.find((r) => r.version === version);
    if (!rev) return null;

    node.artifactEntity = {
      ...node.artifactEntity,
      activeVersion: rev.version,
      content: rev.content ?? node.artifactEntity.content,
      assetUrl: rev.assetUrl ?? node.artifactEntity.assetUrl,
    };

    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, nodeId, false);
    const runs = this.getRuns(taskId);
    for (const e of graph.edges.filter((x) => x.source === nodeId)) {
      this.rehydrateEdge(graph, runs, e);
    }

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      upsertNodes: [node, ...staleNodes],
      upsertEdges: graph.edges.filter((x) => x.source === nodeId),
      staleEdgeIds,
    });
    return node;
  }

  public resolveDecision(
    taskId: string,
    nodeId: string,
    choice: { selectedOptionId?: string; customAnswer?: string },
  ): GraphNode | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    this.requireWorkspace(taskId);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node?.decisionState) return null;

    const now = Date.now();
    node.decisionState = {
      ...node.decisionState,
      selectedOptionId: choice.selectedOptionId,
      customAnswer: choice.customAnswer?.trim() || undefined,
      decidedAt: now,
    };
    const picked = node.decisionState.options.find((o) => o.id === choice.selectedOptionId);
    const summaryText = [
      picked ? `已选方案：${picked.label}` : '',
      choice.customAnswer?.trim() ? `补充意见：${choice.customAnswer.trim()}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    node.status = 'completed';
    node.artifact = {
      summary: summaryText || '已确认决策',
      decisions: summaryText ? [summaryText] : [],
      openQuestions: [],
      files: [],
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
    };

    const runs = this.getRuns(taskId);
    const outEdges = graph.edges.filter((e) => e.source === nodeId);
    for (const e of outEdges) this.rehydrateEdge(graph, runs, e);

    graph.updatedAt = now;
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: now,
      upsertNodes: [node],
      upsertEdges: outEdges,
    });

    // Auto-resume downstream pending nodes if any are now unblocked; otherwise wake Assistant Graph Manager!
    const hasPending = graph.nodes.some((n) => n.status === 'pending' && isWorkflowProcess(n));
    if (hasPending) {
      if (needsPlanReview(graph, this.getSettings())) return node;
      const ctx = this.resolveProjectContext(taskId);
      void this.scheduler.runWaveLoop(taskId, graph, runs, ctx.instructions, ctx.defaultModel);
    } else {
      const stillWaitingDecision = graph.nodes.some(
        (n) => (n.nodeKind === 'decision' || n.type === 'decision') && n.status === 'pending',
      );
      if (!stillWaitingDecision && graph.status === 'paused' && !this.scheduler.hasActiveWave(taskId)) {
        graph.status = settledWorkflowStatus(graph.nodes);
        graph.updatedAt = Date.now();
        this.persistGraphAndTask(taskId, graph);
        this.eventBus.emit({
          type: 'graph.patched',
          taskId,
          graphId: graph.id,
          timestamp: graph.updatedAt,
          graphMeta: { status: graph.status },
        });
      }
      // Every resolution/revision replaces decisionState, even in the same millisecond.
      const answer = node.decisionState;
      const active = this.scheduler.wakeupGuard(taskId);
      this.decisionResolvedHandler?.({
        isCurrent: () => active() && this.getGraph(taskId) === graph && graph.nodes.includes(node) &&
          node.status === 'completed' && node.decisionState === answer,
        taskId,
        nodeId,
        summary: summaryText || '已确认决策',
      });
    }

    return node;
  }

  public updateToolSnapshot(
    taskId: string,
    nodeId: string,
    snapshot: ToolNodeSnapshot,
  ): GraphNode | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return null;

    node.toolSnapshot = snapshot;
    node.status = snapshot.status === 'error' ? 'failed' : snapshot.status === 'running' ? 'running' : 'completed';

    const runs = this.getRuns(taskId);
    const outEdges = graph.edges.filter((e) => e.source === nodeId);
    for (const e of outEdges) this.rehydrateEdge(graph, runs, e);

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      upsertNodes: [node],
      upsertEdges: outEdges,
    });
    return node;
  }

  // ==========================================================================
  // Interactive Graph-as-Context Mutations
  // ==========================================================================

  public updateEdge(
    taskId: string,
    edgeId: string,
    patch: { edgeKind?: EdgeKind; payloadMode?: EdgePayloadMode; label?: string; enabled?: boolean },
  ): GraphEdge | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const runs = this.getRuns(taskId);
    const edge = graph.edges.find((e) => e.id === edgeId);
    if (!edge) return null;

    const wasContext = isContextEdge(edge);
    const previousKind = edge.edgeKind ?? 'context';
    const previousMode = edge.payloadMode;
    if (patch.edgeKind) edge.edgeKind = patch.edgeKind;
    if (patch.payloadMode) edge.payloadMode = patch.payloadMode;
    if (patch.label !== undefined) edge.label = patch.label;
    if (typeof patch.enabled === 'boolean') edge.enabled = patch.enabled;

    const isContext = isContextEdge(edge);
    const changedInput = wasContext !== isContext ||
      (isContext && (previousKind !== (edge.edgeKind ?? 'context') || previousMode !== edge.payloadMode));
    const proofOwner = changedInput ? graph.nodes.find((n) => n.id === edge.target && reviewVerifyDependency(n.reviewDocumentInput)) : undefined;
    // Changing and then restoring an input on a bound Review is a new plan decision, not the old grant.
    if (proofOwner) proofOwner.reviewDocumentBindingRevision = (proofOwner.reviewDocumentBindingRevision ?? 0) + 1;
    this.rehydrateEdge(graph, runs, edge);
    const updatedRuns = changedInput ? this.recompileTargetRun(graph, runs, edge.target) : [];
    const { staleNodes, staleEdgeIds } = changedInput
      ? this.markSubgraphStale(graph, edge.target, true)
      : { staleNodes: [], staleEdgeIds: [] };

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    for (const r of updatedRuns) this.graphRepo.saveRun(graph.id, r);

    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertEdges: [edge],
      upsertNodes: proofOwner && !staleNodes.includes(proofOwner) ? [proofOwner, ...staleNodes] : staleNodes,
      upsertRuns: updatedRuns,
      staleEdgeIds,
    });

    if (isContext && changedInput && !proofOwner) {
      this.eventBus.emit({
        type: 'edge.pulse',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        edgeId: edge.id,
        tokens: edge.tokenEstimate,
        mode: edge.payloadMode,
      });
    }
    return edge;
  }

  public deleteEdge(taskId: string, edgeId: string): GraphEdge | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const runs = this.getRuns(taskId);
    const idx = graph.edges.findIndex((e) => e.id === edgeId);
    if (idx === -1) return null;

    const prior = graph.edges[idx]!;
    const fixedTarget = graph.nodes.find((node) => node.id === prior.target && (ownsReviewEdge(node, edgeId) || (reviewVerifyDependency(node.reviewDocumentInput) && isContextEdge(prior))));
    if (fixedTarget) {
      const next = (fixedTarget.reviewDocumentBindingRevision ?? 0) + 1;
      if (!Number.isSafeInteger(next)) return null;
      fixedTarget.reviewDocumentBindingRevision = next;
    }
    const [removed] = graph.edges.splice(idx, 1);
    const removedContext = removed && isContextEdge(removed) ? removed : undefined;
    const updatedRuns = removedContext ? this.recompileTargetRun(graph, runs, removedContext.target) : [];
    const { staleNodes, staleEdgeIds } = removedContext
      ? this.markSubgraphStale(graph, removedContext.target, true)
      : { staleNodes: [], staleEdgeIds: [] };

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    for (const r of updatedRuns) this.graphRepo.saveRun(graph.id, r);

    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      removeEdgeIds: [edgeId],
      upsertNodes: fixedTarget ? [fixedTarget, ...staleNodes.filter((node) => node !== fixedTarget)] : staleNodes,
      upsertRuns: updatedRuns,
      staleEdgeIds,
    });
    return removed ?? null;
  }

  public cutCanvasEdge(
    taskId: string, edgeId: string, unlockedHistory?: { graphId: string | undefined; graphCreatedAt: number },
    expectedGraph?: { graphId: string | undefined; graphCreatedAt: number },
  ):
    { status: 'not-found' | 'conflict' | 'graph-changed' } | { status: 'ok'; lockedReviewUndo?: string | null } {
    const graph = this.getGraph(taskId);
    const persisted = this.graphRepo.getByTaskId(taskId);
    const edge = graph?.edges.find((item) => item.id === edgeId);
    if (expectedGraph && (!graph || !persisted || graph.id !== expectedGraph.graphId ||
        graph.createdAt !== expectedGraph.graphCreatedAt || persisted.id !== graph.id ||
        persisted.createdAt !== graph.createdAt)) return { status: 'graph-changed' };
    if (!graph || !edge) return { status: unlockedHistory ? 'conflict' : 'not-found' };
    const storedEdge = persisted?.edges.find((item) => item.id === edgeId);
    if (unlockedHistory) {
      // A legacy entry has no fixed-edge receipt. Confirm exact same ownership
      // against the stored graph as well as the in-process graph before any
      // mutation. Ordinary local operations do not await between this and cut.
      if (graph.id !== unlockedHistory.graphId || graph.createdAt !== unlockedHistory.graphCreatedAt ||
          !persisted || persisted.id !== graph.id || persisted.createdAt !== graph.createdAt ||
          !sameReviewEdge(storedEdge, edge) ||
          [graph, persisted].some((owner) => owner.nodes.some((node) => ownsReviewEdge(node, edgeId)))) {
        return { status: 'conflict' };
      }
      return this.deleteEdge(taskId, edgeId) ? { status: 'ok' } : { status: 'not-found' };
    }
    const target = graph.nodes.find((node) => node.id === edge.target);
    const binding = target?.reviewDocumentInput;
    const storedTarget = persisted?.nodes.find((node) => node.id === edge.target);
    if (!ownsReviewEdge(target, edgeId) && !ownsReviewEdge(storedTarget, edgeId)) {
      return this.deleteEdge(taskId, edgeId) ? { status: 'ok' } : { status: 'not-found' };
    }
    const revision = target?.reviewDocumentBindingRevision;
    if (!binding || !ownsReviewEdge(target, edgeId) || !target || !persisted || persisted.id !== graph.id ||
        persisted.createdAt !== graph.createdAt || typeof revision !== 'number' || revision < 1 ||
        !Number.isSafeInteger(revision + 1)) return { status: 'conflict' };
    const snapshot: LockedEdgeSnapshot = {
      graphId: graph.id, graphCreatedAt: graph.createdAt, taskId, index: graph.edges.indexOf(edge),
      // Do not hold a preview, a body, or a Run in an undo handle.
      edge: { id: edge.id, source: edge.source, target: edge.target, payloadMode: edge.payloadMode,
        edgeKind: edge.edgeKind, enabled: edge.enabled, label: edge.label, tokenEstimate: 0 },
      binding: { ...binding }, revision,
    };
    if (!sameReviewBinding(storedTarget, snapshot) || !sameReviewEdge(storedEdge, snapshot.edge) ||
        reviewedRevision(persisted) !== reviewedRevision(graph)) return { status: 'conflict' };
    if (!this.graphRepo.writeLockedReviewEdge || !this.reviewEdgeUndoIdle(graph) ||
        'issue' in resolveReviewDocumentInput(graph, target, binding, identifyReviewDocument)) {
      // Existing edits can cut a link during a wave, but that is not an
      // authorization to put it back after concurrent work has progressed.
      return this.deleteEdge(taskId, edgeId) ? { status: 'ok', lockedReviewUndo: null } : { status: 'not-found' };
    }
    const stamp = this.commitLockedEdgeUndo(graph, snapshot, 'cut');
    if (!stamp) return { status: 'conflict' };
    return { status: 'ok', lockedReviewUndo: this.issueLockedEdgeUndo({ ...snapshot, revision: revision + 1 }, 'restore', stamp) };
  }

  public applyLockedReviewEdgeUndo(taskId: string, token: string): string | null {
    const undo = this.lockedEdgeUndos.get(token);
    if (!undo || undo.snapshot.taskId !== taskId) return null;
    this.lockedEdgeUndos.delete(token);
    const graph = this.getGraph(taskId);
    if (!graph || graph.id !== undo.snapshot.graphId || graph.createdAt !== undo.snapshot.graphCreatedAt ||
        Date.now() >= undo.expires || !this.reviewEdgeUndoIdle(graph)) return null;
    const stamp = this.commitLockedEdgeUndo(graph, undo.snapshot, undo.operation, undo.stamp);
    return stamp ? this.issueLockedEdgeUndo({ ...undo.snapshot, revision: undo.snapshot.revision + 1 },
      undo.operation === 'cut' ? 'restore' : 'cut', stamp) : null;
  }

  private reviewEdgeUndoIdle(graph: Graph): boolean {
    return !this.scheduler.hasActiveWave(graph.taskId) && graph.status !== 'running' && graph.status !== 'planning' &&
      !graph.nodes.some((node) => node.status === 'running' || node.status === 'waiting_guard');
  }

  private issueLockedEdgeUndo(snapshot: LockedEdgeSnapshot, operation: LockedEdgeUndo['operation'], stamp: ReviewEdgeWriteStamp): string {
    const now = Date.now();
    for (const [token, old] of this.lockedEdgeUndos) if (now >= old.expires) this.lockedEdgeUndos.delete(token);
    if (this.lockedEdgeUndos.size >= 64) {
      const oldest = this.lockedEdgeUndos.keys().next();
      if (!oldest.done) this.lockedEdgeUndos.delete(oldest.value);
    }
    const token = crypto.randomUUID();
    this.lockedEdgeUndos.set(token, { snapshot, operation, stamp, expires: now + 5 * 60_000 });
    return token;
  }

  private commitLockedEdgeUndo(
    graph: Graph, snapshot: LockedEdgeSnapshot, operation: LockedEdgeUndo['operation'], expected?: ReviewEdgeWriteStamp,
  ): ReviewEdgeWriteStamp | null {
    const nextRevision = snapshot.revision + 1;
    if (!Number.isSafeInteger(nextRevision)) return null;
    const graphRevision = reviewedRevision(graph);
    let change: LockedReviewEdgeWrite | undefined;
    let changedEdges: string[] = [];
    const committed = this.graphRepo.writeLockedReviewEdge?.(graph, expected, (stored) => {
      if (!this.reviewEdgeUndoIdle(stored) || reviewedRevision(stored) !== graphRevision) return;
      const targets = stored.nodes.filter((node) => node.id === snapshot.edge.target);
      const target = targets[0];
      if (!target || targets.length !== 1 || !sameReviewBinding(target, snapshot)) return;
      const index = stored.edges.findIndex((edge) => edge.id === snapshot.edge.id);
      let edge: GraphEdge;
      if (operation === 'cut') {
        if (!sameReviewEdge(stored.edges[index], snapshot.edge) ||
            'issue' in resolveReviewDocumentInput(stored, target, snapshot.binding, identifyReviewDocument)) return;
        [edge] = stored.edges.splice(index, 1) as [GraphEdge];
      } else {
        if (index !== -1 || stored.edges.some((e) => e.source === snapshot.edge.source && e.target === snapshot.edge.target) ||
            wouldCreateCycle(stored.edges, snapshot.edge.source, snapshot.edge.target)) return;
        edge = { ...snapshot.edge };
        stored.edges.splice(snapshot.index, 0, edge);
        if ('issue' in resolveReviewDocumentInput(stored, target, snapshot.binding, identifyReviewDocument)) return;
        this.rehydrateEdge(stored, this.getRuns(graph.taskId), edge);
      }
      // The material and edge identity do not change, but this is a new
      // connection decision and must never revive a prior plan approval.
      target.reviewDocumentBindingRevision = nextRevision;
      const { staleNodes, staleEdgeIds } = this.markSubgraphStale(stored, target.id, true);
      const [preview] = this.recompileTargetRun(stored, { ...this.getRuns(graph.taskId) }, target.id);
      if (!preview) return;
      changedEdges = staleEdgeIds;
      change = { operation, edge, nodes: [target, ...staleNodes.filter((node) => node !== target)],
        preview, updatedAt: Math.max(Date.now(), stored.updatedAt) };
      return change;
    });
    if (!committed || !change) return null;
    // The same in-process graph remains authoritative for ordinary work.
    if (operation === 'cut') {
      graph.edges = graph.edges.filter((edge) => edge.id !== snapshot.edge.id);
    } else {
      graph.edges.splice(snapshot.index, 0, change.edge);
    }
    const upserts: GraphNode[] = [];
    for (const node of change.nodes) {
      const current = graph.nodes.find((candidate) => candidate.id === node.id)!;
      current.status = node.status;
      current.latestRunId = node.latestRunId;
      if (current.id === snapshot.edge.target) current.reviewDocumentBindingRevision = nextRevision;
      upserts.push(current);
    }
    this.scheduler.noteReviewLockEdit(graph);
    this.getRuns(graph.taskId)[change.preview.id] = change.preview;
    graph.updatedAt = change.updatedAt;
    const task = this.taskRepo.getById(graph.taskId);
    if (task) this.eventBus.emit({ type: 'task.updated', timestamp: graph.updatedAt, task });
    this.eventBus.emit({ type: 'graph.patched', taskId: graph.taskId, graphId: graph.id, timestamp: graph.updatedAt,
      ...(operation === 'cut' ? { removeEdgeIds: [snapshot.edge.id] } : { upsertEdges: [change.edge] }),
      upsertNodes: upserts, upsertRuns: [change.preview], staleEdgeIds: changedEdges });
    return committed;
  }

  public createEdge(
    taskId: string,
    source: string,
    target: string,
    payloadMode: EdgePayloadMode = 'summary',
    edgeKind: EdgeKind = 'context',
    label?: string,
    enabled = true,
    expectedGraph?: { graphId: string; graphCreatedAt: number },
  ): { edge: GraphEdge } | { error: string; conflict?: true } {
    const graph = this.getGraph(taskId);
    if (expectedGraph) {
      const persisted = this.graphRepo.getByTaskId(taskId);
      if (!graph || !persisted || graph.id !== expectedGraph.graphId || graph.createdAt !== expectedGraph.graphCreatedAt ||
          persisted.id !== graph.id || persisted.createdAt !== graph.createdAt) {
        return { error: 'The graph changed. No connection was created.', conflict: true };
      }
    }
    if (!graph) return { error: 'Task graph not found' };
    const runs = this.getRuns(taskId);
    if (!graph.nodes.some((n) => n.id === source) || !graph.nodes.some((n) => n.id === target)) {
      return { error: 'Source or target node not found' };
    }
    if (wouldCreateCycle(graph.edges, source, target)) {
      return { error: '禁止形成环路：图上下文必须保持 DAG 无环拓扑' };
    }
    if (graph.edges.some((e) => e.source === source && e.target === target)) {
      return { error: '这两个节点之间已存在上下文连线' };
    }

    const baseId = `e_${source}_${target}_${Date.now().toString(36).slice(-4)}`;
    const persisted = this.graphRepo.getByTaskId(taskId);
    const reservedIds = new Set(graph.edges.map((item) => item.id));
    for (const owner of [graph, persisted]) {
      if (!owner || owner.id !== graph.id || owner.createdAt !== graph.createdAt) continue;
      for (const node of owner.nodes) {
        if (node.reviewDocumentInput) reservedIds.add(node.reviewDocumentInput.edgeId);
        const dependency = reviewVerifyDependency(node.reviewDocumentInput);
        if (dependency) reservedIds.add(dependency.edgeId);
      }
    }
    let edgeId = baseId;
    for (let suffix = 1; reservedIds.has(edgeId); suffix++) edgeId = `${baseId}_${suffix}`;
    const edge = this.makeEdge(
      graph,
      runs,
      edgeId,
      source,
      target,
      payloadMode,
      edgeKind,
      label,
      enabled,
    );
    graph.edges.push(edge);
    const isContext = isContextEdge(edge);
    const proofOwner = isContext ? graph.nodes.find((n) => n.id === target && reviewVerifyDependency(n.reviewDocumentInput)) : undefined;
    if (proofOwner) proofOwner.reviewDocumentBindingRevision = (proofOwner.reviewDocumentBindingRevision ?? 0) + 1;
    const updatedRuns = isContext ? this.recompileTargetRun(graph, runs, target) : [];
    const { staleNodes, staleEdgeIds } = isContext
      ? this.markSubgraphStale(graph, target, true)
      : { staleNodes: [], staleEdgeIds: [] };

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    for (const r of updatedRuns) this.graphRepo.saveRun(graph.id, r);

    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertEdges: [edge],
      upsertNodes: proofOwner && !staleNodes.includes(proofOwner) ? [proofOwner, ...staleNodes] : staleNodes,
      upsertRuns: updatedRuns,
      staleEdgeIds,
    });
    if (isContext && !proofOwner) this.eventBus.emit({
      type: 'edge.pulse',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      edgeId: edge.id,
      tokens: edge.tokenEstimate,
      mode: edge.payloadMode,
    });
    return { edge };
  }

  public createStandaloneNode(
    taskId: string,
    input: {
      title: string;
      prompt?: string;
      type: NodeType;
      nodeKind?: NodeKind;
      position?: Position;
      placementHint?: PlacementHint;
      artifactEntity?: ArtifactEntity;
      toolConfig?: ToolNodeConfig;
      decisionState?: DecisionState;
      groupSize?: { width: number; height: number };
      autoRun?: boolean;
    },
  ): GraphNode | null {
    if (!this.taskRepo.getById(taskId)) return null;
    const { graph } = this.ensureGraph(taskId, input.title);
    const nodeKind = inferNodeKind(input.type, input.nodeKind);
    const isStaticEntity = nodeKind === 'artifact' || nodeKind === 'tool' || nodeKind === 'group';

    const suffix = crypto.randomUUID().slice(0, 8);
    const nodeId = `n_free_${suffix}`;
    const pos =
      input.position ??
      computeLocalPlacement({
        existingNodes: graph.nodes,
        anchorNodes: [],
        hint: input.placementHint ?? 'flow',
      });

    const newNode = this.makeNode({
      id: nodeId,
      type: input.type === 'goal' ? 'plan' : input.type,
      nodeKind,
      title: input.title,
      prompt: input.prompt ?? '',
      status: isStaticEntity ? 'completed' : 'pending',
      position: pos,
      userPositioned: true,
      placementHint: input.placementHint,
      config: {
        model: '',
        reasoningEffort: '',
        inheritGoal: true,
        toolPermissions: READ_ONLY_TYPES.has(input.type) ? 'read-only' : 'workspace-write',
        budgetTokens: this.getSettings().canvas.defaultNodeBudgetTokens,
      },
      artifactEntity: input.artifactEntity,
      toolConfig: input.toolConfig,
      toolSnapshot: input.toolConfig
        ? { status: 'idle', ports: [], logTail: [], consoleErrors: [], networkErrors: [] }
        : undefined,
      decisionState: input.decisionState,
      groupSize: input.groupSize,
    });

    graph.nodes.push(newNode);
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      upsertNodes: [newNode],
    });
    if (input.autoRun && !isStaticEntity && nodeKind !== 'decision' && !needsPlanReview(graph, this.getSettings())) {
      const ctx = this.resolveProjectContext(taskId);
      void this.scheduler.runWaveLoop(taskId, graph, this.getRuns(taskId), ctx.instructions, ctx.defaultModel);
    }
    return newNode;
  }

  public async deleteNode(
    taskId: string,
    nodeId: string,
    options: { rewireBypass?: boolean } = {},
  ): Promise<{ ok: boolean; error?: string }> {
    const graph = this.getGraph(taskId);
    if (!graph) return { ok: false, error: 'Graph not found' };
    const idx = graph.nodes.findIndex((n) => n.id === nodeId);
    if (idx === -1) return { ok: false, error: 'Node not found' };
    const node = graph.nodes[idx]!;
    if (node.meta?.worktreePath && (node.status === 'running' || node.status === 'waiting_guard' ||
        node.toolSnapshot?.status === 'running')) {
      return { ok: false, error: '请先停止正在使用分叉工作树的节点。' };
    }
    if (node.type === 'goal') {
      return { ok: false, error: '顶层意图节点不可删除' };
    }
    if (node.status === 'running' || node.status === 'waiting_guard') {
      return { ok: false, error: '请先停止正在运行或等待审批的节点。' };
    }

    const runs = this.getRuns(taskId);
    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, nodeId, false);
    const incoming = graph.edges.filter((e) => e.target === nodeId);
    const outgoing = graph.edges.filter((e) => e.source === nodeId);
    const removedEdgeIds = [...incoming, ...outgoing].map((e) => e.id);

    graph.nodes.splice(idx, 1);
    graph.edges = graph.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);

    const bypassEdges: GraphEdge[] = [];
    if (options.rewireBypass && incoming.length > 0 && outgoing.length > 0) {
      for (const inc of incoming.filter(isContextEdge)) {
        for (const out of outgoing.filter(isContextEdge)) {
          if (
            inc.source !== out.target &&
            !wouldCreateCycle(graph.edges, inc.source, out.target) &&
            !graph.edges.some((e) => e.source === inc.source && e.target === out.target)
          ) {
            const bridge = this.makeEdge(
              graph,
              runs,
              `e_bypass_${inc.source}_${out.target}_${crypto.randomUUID().slice(0, 6)}`,
              inc.source,
              out.target,
              inc.payloadMode,
              out.edgeKind ?? 'context',
            );
            graph.edges.push(bridge);
            bypassEdges.push(bridge);
          }
        }
      }
    }

    this.terminalManager?.stop(taskId, nodeId);

    if (node.meta?.worktreePath && this.worktreeManager &&
        !graph.nodes.some((other) => other.meta?.worktreePath === node.meta?.worktreePath)) {
      await this.worktreeManager.removeWorktree(graph.repoPath, node.meta.worktreePath);
    }

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      removeNodeIds: [nodeId],
      removeEdgeIds: removedEdgeIds,
      upsertEdges: bypassEdges.length > 0 ? bypassEdges : undefined,
      upsertNodes: staleNodes.filter((n) => n.id !== nodeId),
      staleEdgeIds: staleEdgeIds.filter((id) => !removedEdgeIds.includes(id)),
    });
    return { ok: true };
  }

  public updateNodePositions(taskId: string, positions: readonly GraphNodePositionPatch[]): boolean {
    if (!positions.length) return false;
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    const nodes = new Map(graph.nodes.map(node => [node.id, node]));
    const positionsById = new Map<string, GraphNodePositionPatch>();
    for (const { nodeId, x, y, userPositioned } of positions) {
      if (!nodes.has(nodeId) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      positionsById.set(nodeId, {
        nodeId, x: Math.round(x) || 0, y: Math.round(y) || 0,
        userPositioned: userPositioned ?? positionsById.get(nodeId)?.userPositioned,
      });
    }
    if (!positionsById.size) return false;
    const normalized = [...positionsById.values()];
    const updatedAt = Date.now();
    const apply = (committed: readonly GraphNodePositionPatch[], timestamp: number) => {
      for (const { nodeId, x, y, userPositioned } of committed) {
        const node = nodes.get(nodeId)!;
        if (node.position.x !== x || node.position.y !== y) node.position = { ...node.position, x, y };
        if (node.userPositioned !== userPositioned) node.userPositioned = userPositioned;
      }
      graph.updatedAt = timestamp;
    };

    if (this.graphRepo.updateNodePositions) {
      const saved = this.graphRepo.updateNodePositions(graph, normalized, updatedAt);
      if (saved) apply(saved.positions, saved.updatedAt);
      if (!saved || saved.positions.length !== normalized.length) {
        // A removed node (or replaced graph) must not be returned from the stale cache.
        this.graphCache.delete(taskId);
        this.runsCache.delete(taskId);
      }
      return saved?.changed ?? false;
    }

    // Preserve compatibility with lightweight repositories without a layout writer.
    const changes = new Map<string, GraphNodePositionPatch>();
    for (const position of normalized) {
      const node = nodes.get(position.nodeId)!;
      const userPositioned = position.userPositioned ?? node.userPositioned;
      if (node.position.x !== position.x || node.position.y !== position.y || node.userPositioned !== userPositioned) {
        changes.set(node.id, { ...position, userPositioned });
      }
    }
    if (!changes.size) return false;
    this.graphRepo.saveGraph({
      ...graph, updatedAt,
      nodes: graph.nodes.map(node => {
        const patch = changes.get(node.id);
        return patch
          ? { ...node, position: { ...node.position, x: patch.x, y: patch.y }, userPositioned: patch.userPositioned }
          : node;
      }),
    });
    apply([...changes.values()], updatedAt);
    return true;
  }

  public updateNode(
    taskId: string,
    nodeId: string,
    patch: {
      title?: string;
      prompt?: string;
      model?: string;
      automaticModelRef?: string;
      reasoningEffort?: string;
      modelLockedByUser?: boolean;
      budgetTokens?: number;
      toolPermissions?: 'read-only' | 'workspace-write' | 'full';
      inheritGoal?: boolean;
      position?: Position;
      userPositioned?: boolean;
      collapsed?: boolean;
      artifactEntity?: ArtifactEntity;
      toolConfig?: ToolNodeConfig;
      decisionState?: DecisionState;
      groupSize?: { width: number; height: number };
    },
  ): GraphNode | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return null;

    const { groupSize } = patch;
    if (groupSize && (node.type === 'group' || node.nodeKind === 'group') &&
        Object.entries(patch).every(([field, value]) => field === 'groupSize' || value === undefined)) {
      return this.resizeGroup(taskId, graph, node, groupSize);
    }

    const semanticChange =
      patch.title !== undefined ||
      patch.prompt !== undefined ||
      patch.model !== undefined ||
      patch.modelLockedByUser !== undefined ||
      patch.reasoningEffort !== undefined ||
      patch.budgetTokens !== undefined ||
      patch.toolPermissions !== undefined ||
      patch.inheritGoal !== undefined ||
      patch.artifactEntity !== undefined;

    if (patch.title) node.title = patch.title;
    if (patch.prompt !== undefined) node.prompt = patch.prompt;
    if (patch.position) node.position = patch.position;
    if (typeof patch.userPositioned === 'boolean') node.userPositioned = patch.userPositioned;
    if (typeof patch.collapsed === 'boolean') node.collapsed = patch.collapsed;
    if (patch.artifactEntity) node.artifactEntity = patch.artifactEntity;
    if (patch.toolConfig) node.toolConfig = patch.toolConfig;
    if (patch.decisionState) node.decisionState = patch.decisionState;
    if (patch.groupSize) node.groupSize = patch.groupSize;

    node.config = {
      ...node.config,
      model: patch.model !== undefined ? patch.model : node.config.model,
      // Only the internal, validated assistant assignment can provide this marker.
      automaticModelRef: patch.model === undefined
        ? node.config.automaticModelRef
        : patch.automaticModelRef === patch.model.trim() ? patch.automaticModelRef : undefined,
      reasoningEffort:
        patch.reasoningEffort !== undefined ? patch.reasoningEffort : node.config.reasoningEffort,
      modelLockedByUser:
        patch.modelLockedByUser !== undefined
          ? patch.modelLockedByUser
          : node.config.modelLockedByUser,
      budgetTokens: patch.budgetTokens ?? node.config.budgetTokens,
      toolPermissions: patch.toolPermissions ?? node.config.toolPermissions,
      inheritGoal: patch.inheritGoal !== undefined ? patch.inheritGoal : node.config.inheritGoal,
    };

    const { staleNodes, staleEdgeIds } = semanticChange
      ? this.markSubgraphStale(graph, nodeId, node.nodeKind !== 'artifact' && node.nodeKind !== 'tool')
      : { staleNodes: [], staleEdgeIds: [] };
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);

    const upserts = [node, ...staleNodes.filter((n) => n.id !== node.id)];
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertNodes: upserts,
      staleEdgeIds,
    });
    return node;
  }

  private resizeGroup(taskId: string, graph: Graph, node: GraphNode, size: NonNullable<GraphNode['groupSize']>): GraphNode | null {
    // Stage only the fields a pure resize can change. Keep the live node and
    // graph references used by the scheduler, and leave mixed edits alone.
    const resized = { ...node, groupSize: { ...size } };
    const anchor = graph.nodes.find((n) => n.type === 'goal') ?? graph.nodes[0];
    const stagedAnchor = anchor === node ? resized : anchor && { ...anchor };
    const staged: Graph = {
      ...graph,
      nodes: graph.nodes.map((n) => n === node ? resized : n === anchor && stagedAnchor ? stagedAnchor : n),
      updatedAt: Date.now(),
    };
    if (!this.persistGraphAndTask(taskId, staged, () => {
      node.groupSize = resized.groupSize;
      graph.updatedAt = staged.updatedAt;
      if (anchor && stagedAnchor && stagedAnchor.meta !== anchor.meta) anchor.meta = stagedAnchor.meta;
    })) return null;

    this.eventBus.emit({
      type: 'graph.patched', taskId, graphId: graph.id, timestamp: Date.now(),
      upsertNodes: [node], staleEdgeIds: [],
    });
    return node;
  }

  public async rerunNode(taskId: string, nodeId: string, projectInstructions?: string): Promise<boolean> {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    this.requireWorkspace(taskId);
    const runs = this.getRuns(taskId);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node || node.type === 'goal' || node.nodeKind === 'tool' || node.nodeKind === 'group') {
      return false;
    }

    const downstream = getDownstreamChain(graph.edges.filter(isContextEdge), nodeId);
    // Never orphan a guard waiter or partially reset a live subgraph.
    if (graph.nodes.some((n) =>
      (n.id === nodeId || downstream.nodeIds.has(n.id)) &&
      (n.status === 'running' || n.status === 'waiting_guard')
    )) return false;

    this.assertReviewInputs(graph, (candidate) => candidate === node || downstream.nodeIds.has(candidate.id));

    // If rerunning a morphed creative artifact (e.g. Document / Image), switch back to process briefly while regenerating
    if (node.nodeKind === 'artifact' && (node.type === 'write' || node.type === 'image_gen')) {
      node.nodeKind = 'process';
    }

    const cascadedNodes: GraphNode[] = [];
    for (const id of downstream.nodeIds) {
      const dn = graph.nodes.find((n) => n.id === id);
      if (
        dn &&
        dn.type !== 'goal' &&
        dn.nodeKind !== 'artifact' &&
        dn.nodeKind !== 'tool' &&
        dn.nodeKind !== 'decision' &&
        dn.nodeKind !== 'group' &&
        dn.status !== 'running'
      ) {
        dn.status = 'pending';
        cascadedNodes.push(dn);
      }
    }

    node.status = 'pending';
    const review = needsPlanReview(graph, this.getSettings());
    graph.status = review ? 'paused' : 'running';
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);

    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      graphMeta: { status: graph.status },
      upsertNodes: [node, ...cascadedNodes],
      staleEdgeIds: Array.from(downstream.edgeIds),
    });

    if (!review) {
      const ctx = this.resolveProjectContext(taskId, projectInstructions);
      void this.scheduler.runWaveLoop(taskId, graph, runs, ctx.instructions, ctx.defaultModel);
    }
    return true;
  }

  public async forkNode(
    taskId: string,
    nodeId: string,
    customPrompt?: string,
    projectInstructions?: string,
    isCurrent?: () => boolean,
  ): Promise<GraphNode | null> {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    this.requireWorkspace(taskId);
    const runs = this.getRuns(taskId);
    const source = graph.nodes.find((n) => n.id === nodeId);
    if (!source) return null;
    if (source.reviewDocumentInput) {
      throw new ForkWorkspaceError('This Review has a fixed document version. Forking cannot carry that lock yet; no fork was created.');
    }

    const initialGraphId = graph.id;
    const initialGeneration = graph.createdAt;
    const initialRepo = graph.repoPath;
    const initialRevision = source.reviewDocumentBindingRevision ?? 0;
    const checkPersistentReview = source.type === 'review' || source.reviewDocumentBindingRevision !== undefined;
    const originalWorktrees = new Set(graph.nodes.flatMap((node) => node.meta?.worktreePath ? [node.meta.worktreePath] : []));
    const canPublish = () => {
      if (isCurrent?.() === false) return false;
      if (this.getGraph(taskId) !== graph || graph.id !== initialGraphId || graph.createdAt !== initialGeneration ||
          graph.repoPath !== initialRepo || !graph.nodes.includes(source)) {
        throw new ForkWorkspaceError('分叉期间原任务已改变，未调度新节点。');
      }
      if (source.reviewDocumentInput || (source.reviewDocumentBindingRevision ?? 0) !== initialRevision) {
        throw new ForkWorkspaceError('The Review document lock changed while preparing the fork. No fork was published or run.');
      }
      if (checkPersistentReview) {
        const persisted = this.graphRepo.getByTaskId(taskId);
        const original = persisted?.nodes.filter((node) => node.id === nodeId);
        if (persisted?.id !== initialGraphId || persisted.createdAt !== initialGeneration ||
            persisted.repoPath !== initialRepo || original?.length !== 1 || original[0]?.type !== source.type) {
          throw new ForkWorkspaceError('分叉期间原任务已改变，未调度新节点。');
        }
        if (original[0]?.reviewDocumentInput || (original[0]?.reviewDocumentBindingRevision ?? 0) !== initialRevision) {
          throw new ForkWorkspaceError('The Review document lock changed while preparing the fork. No fork was published or run.');
        }
      }
      return true;
    };

    const suffix = crypto.randomUUID().slice(0, 8);
    const forkId = `${source.id}_fork_${suffix}`;
    const forkType: NodeType = source.type === 'goal' ? 'code' : source.type;

    if (forkMetadata(source)) {
      throw new ForkWorkspaceError('暂不支持嵌套分叉，请基于主项目新建分叉。');
    }
    if (!canPublish()) return null;
    await this.getNodeWorkspace(graph, source);
    if (!canPublish()) return null;
    // Even a read-only fork may later acquire a writable child.
    const wt = await this.worktreeManager?.createWorktree(initialRepo, taskId, forkId);
    if (!wt?.worktreePath) {
      if (!canPublish()) return null;
      throw new ForkWorkspaceError('无法建立隔离工作树，未创建或运行分叉。请检查 Git 仓库与工作区。');
    }
    const worktreePath = wt.worktreePath;
    let published = false;
    try {
      if (!canPublish()) return null;
      this.requireWorkspace(taskId);
      const forkCount = graph.nodes.filter((n) => n.id.startsWith(`${source.id}_fork_`)).length;
      const branchLabel = `Fork ${String.fromCharCode(66 + (forkCount % 24))}`;
      const pos = computeLocalPlacement({
        existingNodes: graph.nodes,
        anchorNodes: [source],
        hint: 'parallel',
        siblingIndex: forkCount,
      });

      const forkNode = this.makeNode({
        id: forkId,
        type: forkType,
        nodeKind: 'process',
        title: `${source.title} · ${branchLabel}`,
        prompt: customPrompt?.trim() || `探索与「${source.title}」不同的替代实现方案：${source.prompt}`,
        status: 'pending',
        position: pos,
        userPositioned: true,
        placementHint: 'parallel',
        config: { ...source.config },
        meta: { branchLabel, worktreePath, forkRootId: forkId },
      });

      const incoming = graph.edges.filter((e) => e.target === nodeId);
      const newEdges: GraphEdge[] = [
        // Always draw a crisp `derives` dashed-chevron visual link from source -> fork
        this.makeEdge(graph, runs, `e_derive_${suffix}`, nodeId, forkId, 'summary', 'derives'),
        ...incoming.map((e, i) =>
          this.makeEdge(graph, runs, `e_fork_${suffix}_${i}`, e.source, forkId, e.payloadMode, e.edgeKind, e.label, e.enabled),
        ),
      ];

      // No await from this check through publication and wave admission.
      if (!canPublish()) return null;
      graph.nodes.push(forkNode);
      graph.edges.push(...newEdges);
      published = true;
      this.persistGraphAndTask(taskId, graph);
      this.eventBus.emit({
        type: 'graph.patched',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        upsertNodes: [forkNode],
        upsertEdges: newEdges,
      });

      if (!needsPlanReview(graph, this.getSettings())) {
        const ctx = this.resolveProjectContext(taskId, projectInstructions);
        void this.scheduler.runWaveLoop(taskId, graph, runs, ctx.instructions, ctx.defaultModel);
      }
      return forkNode;
    } finally {
      if (!published && !originalWorktrees.has(worktreePath) &&
          !graph.nodes.some((node) => node.meta?.worktreePath === worktreePath) &&
          !this.getGraph(taskId)?.nodes.some((node) => node.meta?.worktreePath === worktreePath)) {
        // Only the checkout reserved by this request is considered; keep the
        // existing non-forcing, ownership/cleanliness-checked Git removal.
        await this.worktreeManager?.removeWorktree(initialRepo, worktreePath);
      }
    }
  }

  public async getNodeWorkspace(graph: Graph, node: GraphNode): Promise<string> {
    return resolveNodeWorkspace(graph, node, this.worktreeManager);
  }

  public async applyWorktree(
    taskId: string,
    nodeId: string,
  ): Promise<{ appliedFiles: string[]; deletedFiles: string[] }> {
    const graph = this.getGraph(taskId);
    if (!graph) throw new Error('Graph not found');
    this.requireWorkspace(taskId);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node || !node.meta?.worktreePath) throw new Error('该节点没有独立的分叉工作树');
    if (!this.worktreeManager) throw new Error('Worktree manager unavailable');

    await this.getNodeWorkspace(graph, node);
    const members = graph.nodes.filter((n) => n.meta?.worktreePath === node.meta?.worktreePath);
    if (members.some((n) => n.status === 'pending') || graph.nodes.some((n) => n.status === 'running' || n.status === 'waiting_guard' ||
        n.toolSnapshot?.status === 'running')) {
      throw new ForkWorkspaceError('请先停止正在使用项目或分叉的节点，再采纳变更。');
    }
    const res = await this.worktreeManager.applyWorktreeToMain(graph.repoPath, node.meta.worktreePath);
    for (const member of members) member.meta = { ...member.meta, worktreeApplied: true };
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      upsertNodes: members,
    });
    return res;
  }

  public async restoreCheckpoint(taskId: string, nodeId: string): Promise<RestoreCheckpointResult> {
    const graph = this.getGraph(taskId);
    if (!graph) throw new Error('Graph not found');
    this.requireWorkspace(taskId);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node?.artifact?.gitCheckpoint) throw new Error('该节点没有可回退的快照记录');
    if (!this.checkpointManager) throw new Error('Checkpoint manager unavailable');

    const res = await this.checkpointManager.restoreCheckpoint(
      taskId,
      node.artifact.gitCheckpoint,
      await this.getNodeWorkspace(graph, node),
      node.artifact.files.map((f) => f.path),
    );

    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, nodeId, true);
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      upsertNodes: staleNodes,
      staleEdgeIds,
    });
    return res;
  }

  public async appendNode(
    taskId: string,
    parentNodeId: string,
    input: {
      expectedBrowserObservationId?: string;
      title: string;
      prompt?: string;
      type: NodeType;
      nodeKind?: NodeKind;
      edgeKind?: EdgeKind;
      payloadMode: EdgePayloadMode;
      placementHint?: PlacementHint;
      artifactEntity?: ArtifactEntity;
      toolConfig?: ToolNodeConfig;
      decisionState?: DecisionState;
      autoRun?: boolean;
    },
    projectInstructions?: string,
  ): Promise<GraphNode | null> {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    this.requireWorkspace(taskId);
    const runs = this.getRuns(taskId);
    const parent = graph.nodes.find((n) => n.id === parentNodeId);
    if (!parent) return null;
    await this.getNodeWorkspace(graph, parent);
    if (this.getGraph(taskId) !== graph || !graph.nodes.includes(parent)) return null;

    if (input.expectedBrowserObservationId) {
      const capture = capturedBrowserFix(parent.toolSnapshot, {
        taskId, graphId: graph.id, graphCreatedAt: graph.createdAt, nodeId: parent.id,
      });
      if (parent.toolConfig?.toolKind !== 'browser' || input.type !== 'fix' ||
          capture?.observation.id !== input.expectedBrowserObservationId) throw new BrowserObservationChanged();
      // A queued/retried repair must not pick up tomorrow's errors via a live feedback edge.
      input = { ...input, prompt: capture.prompt, edgeKind: 'derives' };
    }
    const nodeKind = inferNodeKind(input.type, input.nodeKind);
    const isStaticEntity = nodeKind === 'artifact' || nodeKind === 'tool' || nodeKind === 'group';
    const suffix = crypto.randomUUID().slice(0, 8);
    const nodeId = `n_step_${suffix}`;
    const pos = computeLocalPlacement({
      existingNodes: graph.nodes,
      anchorNodes: [parent],
      hint: input.placementHint ?? (isStaticEntity ? 'satellite' : 'flow'),
    });

    const newNode = this.makeNode({
      id: nodeId,
      meta: forkMetadata(parent),
      type: input.type,
      nodeKind,
      title: input.title,
      prompt: input.prompt ?? '',
      status: isStaticEntity ? 'completed' : 'pending',
      position: pos,
      userPositioned: true,
      placementHint: input.placementHint,
      config: {
        model: '',
        reasoningEffort: '',
        inheritGoal: true,
        toolPermissions: READ_ONLY_TYPES.has(input.type) ? 'read-only' : 'workspace-write',
        budgetTokens: this.getSettings().canvas.defaultNodeBudgetTokens,
      },
      artifactEntity: input.artifactEntity,
      toolConfig: input.toolConfig,
      toolSnapshot: input.toolConfig
        ? { status: 'idle', ports: [], logTail: [], consoleErrors: [], networkErrors: [] }
        : undefined,
      decisionState: input.decisionState,
    });
    const newEdge = this.makeEdge(
      graph,
      runs,
      `e_${parentNodeId}_${nodeId}`,
      parentNodeId,
      nodeId,
      input.payloadMode,
      input.edgeKind ?? (nodeKind === 'artifact' ? 'produces' : 'context'),
    );

    graph.nodes.push(newNode);
    graph.edges.push(newEdge);
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertNodes: [newNode],
      upsertEdges: [newEdge],
    });

    if (input.autoRun !== false && !isStaticEntity && nodeKind !== 'decision' && !needsPlanReview(graph, this.getSettings())) {
      const ctx = this.resolveProjectContext(taskId, projectInstructions);
      void this.scheduler.runWaveLoop(taskId, graph, runs, ctx.instructions, ctx.defaultModel);
    }
    return newNode;
  }

  public resolveGuard(taskId: string, nodeId: string, approved: boolean): boolean {
    if (approved) this.requireWorkspace(taskId);
    if (this.scheduler.resolveGuard(taskId, nodeId, approved)) return true;
    // Never turn an unmatched approval into a fresh graph run.
    return false;
  }

  // ==========================================================================
  // Helpers
  // ==========================================================================

  private persistGraphAndTask(taskId: string, graph: Graph, onGraphCommit?: () => void): boolean {
    const task = this.taskRepo.getById(taskId);
    if (!task) return false;
    // Also pin plans composed directly in the canvas (not only via chat).
    if (this.getSettings().canvas.executionMode === 'plan_first') {
      const anchor = graph.nodes.find((n) => n.type === 'goal') ?? graph.nodes[0];
      if (anchor) anchor.meta = { ...anchor.meta, planReviewRequired: true };
    }
    const wake = graph.status === 'paused' && graph.nodes.some((n) =>
      n.status === 'running' || n.status === 'waiting_guard'
    );
    if (!onGraphCommit && wake) this.scheduler.wakeInvalidReview(taskId);
    this.graphRepo.saveGraph(graph);
    if (onGraphCommit) {
      // The task summary has a separate write. Do not hide a committed graph
      // from the cache if that later step fails.
      onGraphCommit();
      if (wake) this.scheduler.wakeInvalidReview(taskId);
    }
    const updated = {
      ...task,
      status: graph.status,
      nodeCount: graph.nodes.length,
      hasGraph: graph.nodes.length > 0,
      updatedAt: Date.now(),
    };
    this.taskRepo.save(updated);
    this.eventBus.emit({ type: 'task.updated', timestamp: Date.now(), task: updated });
    return true;
  }

  private rehydrateEdge(graph: Graph, runs: Record<string, Run>, edge: GraphEdge) {
    if (!isContextEdge(edge)) {
      edge.tokenEstimate = 0;
      edge.preview = undefined;
      return;
    }
    const fixed = fixedReviewEdgePreview(graph, edge);
    if (fixed) {
      edge.tokenEstimate = fixed.tokens;
      edge.preview = fixed.preview;
      return;
    }
    const source = graph.nodes.find((n) => n.id === edge.source);
    if (!source) return;
    const sourceRun = source.latestRunId ? runs[source.latestRunId] : undefined;
    const payload = extractEdgePayload(source, edge.payloadMode, sourceRun);
    edge.tokenEstimate = payload.tokens;
    edge.preview = payload.preview;
  }

  private recompileTargetRun(graph: Graph, runs: Record<string, Run>, targetNodeId: string): Run[] {
    const target = graph.nodes.find((n) => n.id === targetNodeId);
    if (!target) return [];
    const compiledContext = compileNodeContext(graph, targetNodeId, runs, undefined, identifyReviewDocument);
    const previewRunId = `run_preview_${graph.id.length}_${graph.id}_${targetNodeId}`;
    // A draft input is not the input used for the running or past execution.
    const previewRun: Run = {
      id: previewRunId,
      nodeId: targetNodeId,
      status: 'pending',
      compiledContext,
      steps: [],
      output: '',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      startedAt: runs[previewRunId]?.startedAt ?? Date.now(),
    };
    runs[previewRunId] = previewRun;
    if (!target.latestRunId || target.latestRunId.startsWith('run_preview_')) {
      target.latestRunId = previewRunId;
    }
    return [previewRun];
  }

  private markSubgraphStale(graph: Graph, startNodeId: string, includeStart: boolean) {
    const dependencyEdges = graph.edges.filter(isContextEdge);
    const downstream = getDownstreamChain(dependencyEdges, startNodeId);
    const staleIds = new Set<string>(downstream.nodeIds);
    if (includeStart) staleIds.add(startNodeId);
    const staleNodes: GraphNode[] = [];
    for (const id of staleIds) {
      const node = graph.nodes.find((n) => n.id === id);
      if (
        node &&
        node.nodeKind !== 'tool' &&
        node.nodeKind !== 'group' &&
        (node.status === 'completed' || node.status === 'failed')
      ) {
        node.status = 'stale';
        staleNodes.push(node);
      }
    }
    return { staleNodes, staleEdgeIds: Array.from(downstream.edgeIds) };
  }

  private makeNode(
    input: Partial<GraphNode> & Pick<GraphNode, 'id' | 'type' | 'title' | 'prompt' | 'position'>,
  ): GraphNode {
    return {
      status: 'pending',
      config: {
        model: '',
        reasoningEffort: '',
        inheritGoal: true,
        toolPermissions: 'workspace-write',
        budgetTokens: 16000,
      },
      activeTools: [],
      completedTools: [],
      tokensUsed: 0,
      ...input,
    };
  }

  private makeEdge(
    graph: Graph,
    runs: Record<string, Run>,
    id: string,
    source: string,
    target: string,
    payloadMode: EdgePayloadMode,
    edgeKind: EdgeKind = 'context',
    label?: string,
    enabled = true,
  ): GraphEdge {
    const edge: GraphEdge = {
      id,
      source,
      target,
      edgeKind,
      payloadMode,
      label,
      tokenEstimate: 0,
      enabled,
    };
    this.rehydrateEdge(graph, runs, edge);
    return edge;
  }
}
