import { fixedReviewEdgePreview, ReviewDocumentInputError } from './review-document-input.js';
import crypto from 'node:crypto';
import {
  extractEdgePayload,
  publishVerification, validReviewProof, type PublishedVerification,
  type EventBusPort,
  type GraphRepository,
  type ProjectRepository,
  type TaskRepository,
} from '@orkeva/core';
import { isContextEdge, isWorkflowProcess, reviewVerifyDependency, type VerifySuccessReceipt } from '@orkeva/shared';
import type {
  AppSettings,
  EdgeKind,
  EdgePayloadMode,
  Graph,
  GraphEdge,
  GraphNode,
  NodeType,
  Run,
} from '@orkeva/shared';
import { requireTaskWorkspace } from '../services/workspace-binding.js';
import { WorkspaceWriters } from './workspace-writers.js';
import type { NodeRunner, ProposedSubnodeSpec } from './node-runner.js';
import { forkMetadata } from './fork-workspace.js';
import { computeLocalPlacement } from './spatial-placement.js';
import { effectivePermission } from './execution-permissions.js';
import { needsPlanReview, type ReviewedWave } from './plan-approval.js';
import { settledWorkflowStatus } from './workflow-state.js';

const READ_ONLY_NODE_TYPES = new Set<NodeType>([
  'explore',
  'plan',
  'review',
  'decision',
  'external',
  'write',
]);
const MAX_SPAWN_DEPTH = 2;
const MAX_GRAPH_NODES = 28;

export interface WaveFrontierEvent {
  /** Queued evidence is invalid after stopping, pausing or replacing this generation. */
  isCurrent?: () => boolean;
  /** After dispatch the assistant may legitimately edit the reviewed plan itself. */
  stillActive?: () => boolean;
  taskId: string;
  graph: Graph;
  runs: Record<string, Run>;
  completedIds: string[];
  failedIds: string[];
  openQuestions: Array<{ nodeId: string; title: string; questions: string[] }>;
  pendingProposals: string[];
}

interface SchedulerSession {
  generation: number;
  paused: boolean;
  lastPause?: symbol;
  pauseWaiters: Array<() => void>;
  abortSignal: { aborted: boolean };
  runningLoop: boolean;
  currentReview?: () => boolean;
  guardWaiters: Map<string, (approved: boolean) => void>;
  userStopped: boolean;
}

/**
 * Wave-Based Concurrent DAG Scheduler for Orkeva's Living Graph:
 * - Dispatches ready read-only & isolated-worktree nodes concurrently (up to 3 active)
 * - Serializes writers sharing a checkout within each wave
 * - Enforces all 4 engine-level guardrails on node-spawned downstream nodes
 * - Hands wave frontier events (completion, failure, openQuestions, parallel proposals)
 *   back to the Assistant Graph Manager instead of running hardcoded fix templates!
 */
export class WaveScheduler {
  private readonly sessions = new Map<string, SchedulerSession>();
  private readonly nodeAttempts = new WeakMap<GraphNode, symbol>();
  // A stopped runner may finish its historical Run after a new lock edit.
  // The edit does not replace the canonical Graph used by ordinary writers.
  private readonly graphLockEditGenerations = new WeakMap<Graph, number>();
  private readonly writers = new WorkspaceWriters();
  private onWaveFrontier?: (event: WaveFrontierEvent) => void;

  constructor(
    private readonly nodeRunner: NodeRunner,
    private readonly graphRepo: GraphRepository,
    private readonly taskRepo: TaskRepository,
    private readonly eventBus: EventBusPort,
    private readonly getSettings: () => AppSettings,
    private readonly projectRepo: ProjectRepository,
  ) {}

  public setWaveFrontierHandler(handler: (event: WaveFrontierEvent) => void): void {
    this.onWaveFrontier = handler;
  }

  public isUserStopped(taskId: string): boolean {
    const s = this.sessions.get(taskId);
    return Boolean(s?.userStopped || s?.paused);
  }

  /** A pause retires the previous wakeup even if the same session is resumed. */
  public wakeupGuard(taskId: string): () => boolean {
    const session = this.getOrCreateSession(taskId);
    const { generation, lastPause } = session;
    return () => this.sessions.get(taskId) === session && session.generation === generation &&
      session.lastPause === lastPause && !session.userStopped && !session.paused;
  }

  public startNewGeneration(taskId: string): { generation: number; abortSignal: { aborted: boolean } } {
    const prev = this.sessions.get(taskId);
    if (prev) {
      prev.abortSignal.aborted = true;
      this.writers.cancelWaiting(taskId);
      for (const w of prev.pauseWaiters.splice(0)) w();
      for (const resolve of prev.guardWaiters.values()) resolve(false);
      prev.guardWaiters.clear();
    }

    const session: SchedulerSession = {
      generation: (prev?.generation ?? 0) + 1,
      paused: false,
      pauseWaiters: [],
      abortSignal: { aborted: false },
      runningLoop: false,
      guardWaiters: new Map(),
      userStopped: false,
    };
    this.sessions.set(taskId, session);
    return { generation: session.generation, abortSignal: session.abortSignal };
  }

  public noteReviewLockEdit(graph: Graph): void {
    this.graphLockEditGenerations.set(graph, (this.graphLockEditGenerations.get(graph) ?? 0) + 1);
  }

  public hasActiveWave(taskId: string): boolean {
    return this.sessions.get(taskId)?.runningLoop === true;
  }

  /** Wake paused work only to retire an invalidated wave, never to authorize effects. */
  public wakeInvalidReview(taskId: string): void {
    const s = this.sessions.get(taskId);
    if (!s?.runningLoop || !s.currentReview || s.currentReview()) return;
    this.writers.cancelWaiting(taskId);
    for (const w of s.pauseWaiters.splice(0)) w();
    for (const respond of s.guardWaiters.values()) respond(false);
    s.guardWaiters.clear();
  }

  public pause(taskId: string, graph: Graph): boolean {
    const s = this.getOrCreateSession(taskId);
    s.lastPause = Symbol();
    s.paused = true;
    graph.status = 'paused';
    graph.updatedAt = Date.now();
    this.persistGraph(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      graphMeta: { status: 'paused' },
    });
    return true;
  }

  public resume(
    taskId: string,
    graph: Graph,
    runs: Record<string, Run>,
    projectInstructions?: string,
    defaultModel?: string,
    grant?: ReviewedWave,
  ): boolean {
    const s = this.getOrCreateSession(taskId);
    if (grant ? !grant.current(graph) : needsPlanReview(graph, this.getSettings())) return false;
    s.paused = false;
    s.userStopped = false;
    graph.status = 'running';
    graph.updatedAt = Date.now();
    this.persistGraph(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      graphMeta: { status: 'running' },
    });
    for (const w of s.pauseWaiters.splice(0)) w();
    if (!s.runningLoop) {
      void this.runWaveLoop(taskId, graph, runs, projectInstructions, defaultModel, grant);
    }
    return true;
  }

  public stop(taskId: string, graph: Graph): boolean {
    const prev = this.sessions.get(taskId);
    if (prev) {
      prev.abortSignal.aborted = true;
      this.writers.cancelWaiting(taskId);
      prev.paused = false;
      prev.userStopped = true;
      prev.generation += 1;
      for (const w of prev.pauseWaiters.splice(0)) w();
      for (const resolve of prev.guardWaiters.values()) resolve(false);
      prev.guardWaiters.clear();
      prev.runningLoop = false;
    }

    const now = Date.now();
    const affectedNodes: GraphNode[] = [];
    for (const node of graph.nodes) {
      if (node.status === 'running' || node.status === 'waiting_guard') {
        node.status = 'stale';
        node.activeTools = [];
        node.guardRequest = undefined;
        affectedNodes.push(node);
      }
    }

    graph.status = 'idle';
    graph.updatedAt = now;
    this.persistGraph(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: now,
      graphMeta: { status: 'idle' },
      upsertNodes: affectedNodes,
    });
    return true;
  }

  public resolveGuard(taskId: string, nodeId: string, approved: boolean): boolean {
    const s = this.sessions.get(taskId);
    const resolver = s?.guardWaiters.get(nodeId);
    if (resolver) {
      s!.guardWaiters.delete(nodeId);
      resolver(approved);
      return true;
    }
    return false;
  }

  public async runWaveLoop(
    taskId: string,
    graph: Graph,
    runs: Record<string, Run>,
    projectInstructions?: string,
    defaultModel?: string,
    grant?: ReviewedWave,
  ): Promise<void> {
    const session = this.getOrCreateSession(taskId);
    if (session.runningLoop || graph.taskId !== taskId) return;
    if (grant ? !grant.consume(graph) : needsPlanReview(graph, this.getSettings())) return;
    let valid = true;
    let approvedPlanChanged = false;
    let blockedDocument: ReviewDocumentInputError | undefined;
    const reviewed = () => {
      if (valid) {
        valid = grant ? grant.current(graph) : !needsPlanReview(graph, this.getSettings());
        if (grant && !valid) approvedPlanChanged = true;
      }
      return valid;
    };
    session.currentReview = reviewed;
    session.runningLoop = true;
    session.paused = false;
    for (const w of session.pauseWaiters.splice(0)) w();
    session.userStopped = false;
    session.abortSignal = { aborted: false };
    const gen = session.generation;
    const lockEditGeneration = this.graphLockEditGenerations.get(graph) ?? 0;
    const lockEditedSinceLaunch = () => (this.graphLockEditGenerations.get(graph) ?? 0) !== lockEditGeneration;
    const executionCurrent = () =>
      !session.abortSignal.aborted && session.generation === gen && reviewed();
    const waitIfPaused = async () => {
      while (session.paused && executionCurrent()) {
        await new Promise<void>((resolve) => session.pauseWaiters.push(resolve));
      }
      return executionCurrent();
    };

    graph.status = 'running';
    graph.updatedAt = Date.now();
    this.persistGraph(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: graph.updatedAt,
      graphMeta: { status: 'running' },
    });

    const activePromises = new Set<Promise<void>>();
    // Private to this one consumed grant/loop. A resumed/new loop cannot use saved green cards as publications.
    const proofBatch = grant && graph.nodes.some((n) => reviewVerifyDependency(n.reviewDocumentInput)) ? {
      id: crypto.randomUUID(), approvedRevision: grant.revision, publishing: new Set<string>(), publications: new Map<string, PublishedVerification>(),
      successes: new Map<string, VerifySuccessReceipt>(),
      waitingOn: new Set(graph.nodes.flatMap((n) => n.reviewDocumentInput?.waitFor ? [n.reviewDocumentInput.waitFor.sourceNodeId] : [])),
      producers: new Set(graph.nodes.flatMap((n) => n.reviewDocumentInput?.proof ? [n.reviewDocumentInput.proof.sourceNodeId] : [])),
    } : undefined;
    const completedIds: string[] = [];
    const failedIds: string[] = [];
    const heldProposalIds = new Set<string>();
    const activeWriters = new Set<string>();
    const writerRoot = (node: GraphNode) =>
      READ_ONLY_NODE_TYPES.has(node.type) && node.config.toolPermissions === 'read-only'
        ? null
        : node.meta?.worktreePath || graph.repoPath;

    const launchNode = (node: GraphNode) => {
      // A new attempt owns the node even while it is waiting for its checkout.
      const attempt = Symbol();
      let publication: PublishedVerification | undefined;
      let success: VerifySuccessReceipt | undefined;
      if (proofBatch?.producers.has(node.id) || proofBatch?.waitingOn.has(node.id)) proofBatch.publishing.add(node.id);
      this.nodeAttempts.set(node, attempt);
      const root = writerRoot(node);
      if (root) activeWriters.add(root);

      this.refreshIncomingEdges(graph, runs, node.id);

      const cancelled = () => session.abortSignal.aborted || session.generation !== gen;
      const execute = async () => {
        if (cancelled() || !graph.nodes.includes(node) || node.status !== 'running') return;
        if (!reviewed()) return 'aborted' as const;
        if (session.paused) {
          // Do not hold a shared checkout while a paused task waits for the user.
          node.status = 'pending';
          this.persistGraph(taskId, graph);
          this.eventBus.emit({
            type: 'node.state', taskId, graphId: graph.id, timestamp: Date.now(),
            nodeId: node.id, status: 'pending',
          });
          return;
        }
        // The project can be moved or unbound while this task waits for another writer.
        requireTaskWorkspace(this.taskRepo.getById(taskId), this.projectRepo, graph);
        // A paused or cancelled waiter must not spend the user's approval.
        if (grant && !grant.take(node.id)) {
          valid = false;
          return 'aborted' as const;
        }
        return this.nodeRunner.executeNode({
          taskId,
          graph,
          runs,
          node,
          settings: this.getSettings(),
          projectInstructions,
          defaultModel,
          hooks: {
            abortSignal: session.abortSignal,
            executionCurrent,
            orderRelease: node.reviewDocumentInput?.waitFor && proofBatch
              ? proofBatch.successes.get(node.reviewDocumentInput.waitFor.sourceNodeId) : undefined,
            publishedProof: node.reviewDocumentInput?.proof && proofBatch
              ? proofBatch.publications.get(node.reviewDocumentInput.proof.sourceNodeId) : undefined,
            ownsNodeAttempt: () => !lockEditedSinceLaunch() && this.sessions.get(taskId) === session &&
              this.nodeAttempts.get(node) === attempt,
            waitIfPaused,
            waitForGuard: async (nodeId, action, reason) => {
              const target = graph.nodes.find((n) => n.id === nodeId);
              if (!target || !executionCurrent() || session.guardWaiters.has(nodeId)) return false;
              const requestId = crypto.randomUUID();
              const answer = new Promise<boolean>((resolve) => {
                session.guardWaiters.set(nodeId, resolve);
              });
              target.status = 'waiting_guard';
              target.guardRequest = { requestId, action, reason, requestedAt: Date.now() };
              this.persistGraph(taskId, graph);
              this.eventBus.emit({
                type: 'guard.ask',
                requestId,
                taskId,
                graphId: graph.id,
                timestamp: Date.now(),
                nodeId,
                action,
                reason,
              });
              const approved = await answer;
              if (!(await waitIfPaused()) || target.guardRequest?.requestId !== requestId) return false;
              target.guardRequest = undefined;
              target.status = 'running';
              this.persistGraph(taskId, graph);
              this.eventBus.emit({
                type: 'node.state',
                taskId,
                graphId: graph.id,
                timestamp: Date.now(),
                nodeId,
                status: 'running',
              });
              return approved;
            },
            onProposeSubnodes: (parentNodeId, proposed) => {
              // Guardrail 3: if multiple branches are active in parallel OR plan_first mode is active,
              // hold newly spawned nodes for Assistant Graph Manager review at wave frontier!
              const holdForReview =
                activePromises.size > 1 || !!grant || needsPlanReview(graph, this.getSettings());
              const createdIds = this.growSubnodes(taskId, graph, runs, parentNodeId, proposed);
              if (holdForReview) {
                for (const id of createdIds) heldProposalIds.add(id);
              }
            },
            onPersist: (g, run, verifyFailure) => {
              if (proofBatch?.waitingOn.has(node.id) && node.type === 'verify' && run.nodeId === node.id &&
                run.status === 'completed' && run.endedAt !== undefined && executionCurrent() && !lockEditedSinceLaunch() &&
                this.nodeAttempts.get(node) === attempt && graph.nodes.includes(node)) {
                success = { condition: 'success', batchId: proofBatch.id, approvedRevision: proofBatch.approvedRevision,
                  sourceNodeId: node.id, sourceRunId: run.id };
                run.verificationOrderSuccess = success;
              }
              if (proofBatch?.producers.has(node.id) && node.type === 'verify' && this.nodeAttempts.get(node) === attempt &&
                executionCurrent() && !lockEditedSinceLaunch() && graph.nodes.includes(node)) {
                publication = publishVerification(proofBatch.id, proofBatch.approvedRevision, node.id, run);
                if (publication) run.verificationPublication = { batchId: proofBatch.id,
                  approvedRevision: proofBatch.approvedRevision, output: 'verification' };
                if (verifyFailure && grant && run.status === 'failed' && run.endedAt !== undefined && run.nodeId === node.id) {
                  const waiting = g.nodes.flatMap((target) => {
                    const pin = target.reviewDocumentInput;
                    const proof = pin?.proof;
                    if (target.type !== 'review' || !isWorkflowProcess(target) || !pin || !proof ||
                        proof.sourceNodeId !== node.id || target.status !== 'pending' ||
                        !grant.available(target.id) || !validReviewProof(g, target, pin.edgeId, proof)) return [];
                    return [{ reviewNodeId: target.id, edgeId: proof.edgeId, bindingRevision: target.reviewDocumentBindingRevision ?? 0 }];
                  });
                  if (waiting.length) run.reviewProofFailure = { taskId, graphId: g.id, graphCreatedAt: g.createdAt,
                    batchId: proofBatch.id, approvedRevision: proofBatch.approvedRevision, sourceNodeId: node.id,
                    sourceRunId: run.id, reason: verifyFailure, waiting };
                }
              }
              // Only explain an already-started attempt retired by the existing plan check.
              // Do not infer a cause from stale status alone or from the current graph on reload.
              const recordPlanInterruption = approvedPlanChanged && run.status === 'stale' &&
                run.endedAt !== undefined && !cancelled() && this.sessions.get(taskId) === session &&
                this.nodeAttempts.get(node) === attempt && g.nodes.includes(node) &&
                node.latestRunId === run.id && run.nodeId === node.id && runs[run.id] === run;
              if (recordPlanInterruption) run.interruptionReason = 'approved-plan-changed';
              this.graphRepo.saveRun(g.id, run);
              if (lockEditedSinceLaunch()) {
                // Publish only the finalized historical Run, never stale nodes.
                this.eventBus.emit({ type: 'graph.patched', taskId, graphId: g.id,
                  timestamp: Date.now(), upsertRuns: [run] });
                return;
              }
              this.persistGraph(taskId, g);
              if (recordPlanInterruption) this.eventBus.emit({ type: 'graph.patched', taskId, graphId: g.id,
                timestamp: Date.now(), upsertRuns: [run] });
            },
          },
        });
      };
      const p = (root === null
        ? execute()
        : this.writers.run(taskId, () => node.meta?.worktreePath || graph.repoPath, execute))
        .then((outcome) => {
          if (cancelled() || !graph.nodes.includes(node) || (!outcome && reviewed())) return;
          for (const e of graph.edges.filter((x) => x.source === node.id)) {
            this.rehydrateEdge(graph, runs, e);
          }
          if ((!outcome || outcome === 'aborted') && !reviewed()) {
            node.status = 'stale';
            node.activeTools = [];
            node.guardRequest = undefined;
            this.eventBus.emit({
              type: 'graph.patched', taskId, graphId: graph.id, timestamp: Date.now(), upsertNodes: [node],
            });
          }
          if (outcome === 'completed') {
            completedIds.push(node.id);
            if (success && executionCurrent() && !lockEditedSinceLaunch() && this.nodeAttempts.get(node) === attempt) {
              proofBatch?.successes.set(node.id, success);
            }
            if (publication && executionCurrent() && this.nodeAttempts.get(node) === attempt) {
              proofBatch?.publications.set(node.id, publication);
            }
          }
          else if (outcome === 'failed') failedIds.push(node.id);
        })
        .catch((err) => {
          if (cancelled()) return;
          if (err instanceof ReviewDocumentInputError) {
            // A waiting attempt could lose its source after the request preflight.
            // Stop this wave without writing a new Run or replacing old output.
            blockedDocument = err;
            node.status = 'stale';
            node.reviewDocumentStartBlock = err.reason;
            this.eventBus.emit({ type: 'graph.patched', taskId, graphId: graph.id,
              timestamp: Date.now(), upsertNodes: [node] });
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          node.status = 'failed';
          node.activeTools = [];
          node.guardRequest = undefined;
          node.artifact = {
            summary: `节点执行异常：${msg}`,
            decisions: [],
            openQuestions: [],
            files: [],
            filesChanged: 0,
            insertions: 0,
            deletions: 0,
          };
          this.persistGraph(taskId, graph);
          this.eventBus.emit({
            type: 'node.state',
            taskId,
            graphId: graph.id,
            timestamp: Date.now(),
            nodeId: node.id,
            status: 'failed',
          });
          failedIds.push(node.id);
        })
        .finally(() => {
          proofBatch?.publishing.delete(node.id);
          if (root) activeWriters.delete(root);
          activePromises.delete(p);
        });

      activePromises.add(p);
    };

    try {
      while (!session.abortSignal.aborted && session.generation === gen) {
        while (session.paused && executionCurrent()) {
          await new Promise<void>((r) => session.pauseWaiters.push(r));
        }
        if (session.abortSignal.aborted || session.generation !== gen) break;

        const readyNodes = !blockedDocument && reviewed()
          ? this.findReadyNodes(graph).filter((n) => !proofBatch?.publishing.has(reviewVerifyDependency(n.reviewDocumentInput)?.sourceNodeId ?? '') && !heldProposalIds.has(n.id) && (!grant || grant.available(n.id)))
          : [];
        for (const candidate of readyNodes) {
          if (activePromises.size >= 3) break;
          const root = writerRoot(candidate);
          if (root && activeWriters.has(root)) continue;
          candidate.status = 'running';
          if (candidate.reviewDocumentStartBlock) {
            delete candidate.reviewDocumentStartBlock;
            this.eventBus.emit({ type: 'graph.patched', taskId, graphId: graph.id,
              timestamp: Date.now(), upsertNodes: [candidate] });
          }
          launchNode(candidate);
        }

        if (activePromises.size === 0) break;
        await Promise.race(activePromises);
      }

      if (!session.abortSignal.aborted && session.generation === gen) {
        const hasPendingDecision = graph.nodes.some(
          (n) => (n.nodeKind === 'decision' || n.type === 'decision') && n.status === 'pending',
        );
        const needsReview = !reviewed() || (grant && graph.nodes.some((n) =>
          n.status === 'pending' && !grant.available(n.id),
        ));
        graph.status = blockedDocument ? 'blocked' : hasPendingDecision || needsReview
          ? 'paused'
          : settledWorkflowStatus(graph.nodes, failedIds.length > 0);
        graph.updatedAt = Date.now();
        this.persistGraph(taskId, graph);
        this.eventBus.emit({
          type: 'graph.patched',
          taskId,
          graphId: graph.id,
          timestamp: Date.now(),
          graphMeta: { status: graph.status },
        });
      }
    } finally {
      if (this.sessions.get(taskId)?.generation === gen) {
        session.runningLoop = false;
        session.currentReview = undefined;
      }
    }

    // Guardrail 4: Notify Assistant Graph Manager at wave frontier (unless user paused/stopped or waiting on a Decision card)
    const waitingDecision = graph.nodes.some(
      (n) => (n.nodeKind === 'decision' || n.type === 'decision') && n.status === 'pending',
    );
    if (
      !session.abortSignal.aborted &&
      !session.userStopped &&
      !session.paused &&
      !waitingDecision &&
      !blockedDocument &&
      reviewed() &&
      (completedIds.length > 0 || failedIds.length > 0) &&
      this.onWaveFrontier
    ) {
      const openQuestions = graph.nodes
        .filter((n) => completedIds.includes(n.id) && (n.artifact?.openQuestions?.length ?? 0) > 0)
        .map((n) => ({
          nodeId: n.id,
          title: n.title,
          questions: n.artifact!.openQuestions,
        }));

      const stillActive = this.wakeupGuard(taskId);
      this.onWaveFrontier({
        isCurrent: () => stillActive() && executionCurrent(),
        stillActive,
        taskId,
        graph,
        runs,
        completedIds,
        failedIds,
        openQuestions,
        pendingProposals: Array.from(heldProposalIds),
      });
    }
  }

  private findReadyNodes(graph: Graph): GraphNode[] {
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    return graph.nodes.filter((n) => {
      if (n.status !== 'pending') return false;
      if (!isWorkflowProcess(n)) return false;
      const incoming = graph.edges.filter((e) => e.target === n.id && isContextEdge(e));
      if (incoming.length === 0) return true;
      return incoming.every((e) => {
        const src = nodeMap.get(e.source);
        if (!src) return true;
        if (src.nodeKind === 'artifact' || src.nodeKind === 'tool' || src.nodeKind === 'group') {
          return true;
        }
        if (e.payloadMode === 'error' || e.edgeKind === 'feedback') {
          return src.status === 'failed' || src.status === 'completed';
        }
        return src.status === 'completed';
      });
    });
  }

  /**
   * Engine-enforced local downstream spawning with hard depth & fan-out guardrails.
   */
  private growSubnodes(
    taskId: string,
    graph: Graph,
    runs: Record<string, Run>,
    parentNodeId: string,
    proposed: ProposedSubnodeSpec[],
  ): string[] {
    const parent = graph.nodes.find((n) => n.id === parentNodeId);
    if (!parent) return [];

    // Guardrail 2: enforce spawnDepth <= 2 and total graph node cap
    const parentDepth = parent.spawnDepth ?? 0;
    if (parentDepth >= MAX_SPAWN_DEPTH || graph.nodes.length >= MAX_GRAPH_NODES) {
      return [];
    }

    // Guardrail 1: max 3 direct children per node
    const capped = proposed.slice(0, 3);
    const newNodes: GraphNode[] = [];
    const newEdges: GraphEdge[] = [];

    capped.forEach((p, idx) => {
      const id = `n_sub_${crypto.randomUUID().slice(0, 8)}_${idx}`;
      const pos = computeLocalPlacement({
        existingNodes: [...graph.nodes, ...newNodes],
        anchorNodes: [parent],
        hint: p.placementHint ?? 'flow',
        siblingIndex: idx,
        siblingTotal: capped.length,
      });

      const resolvedType: NodeType =
        p.type === 'goal' || p.type === 'artifact' || p.type === 'tool' || p.type === 'group'
          ? 'code'
          : p.type;
      const isDecision = resolvedType === 'decision';

      const node: GraphNode = {
        id,
        type: resolvedType,
        nodeKind: isDecision ? 'decision' : 'process',
        title: p.title,
        prompt: p.prompt,
        status: 'pending',
        position: pos,
        userPositioned: true,
        placementHint: p.placementHint ?? 'flow',
        spawnDepth: parentDepth + 1,
        spawnedBy: parentNodeId,
        meta: forkMetadata(parent),
        decisionState: isDecision
          ? {
              question: p.prompt || p.title,
              options: [
                { id: 'opt_confirm', label: '确认继续', recommended: true },
                { id: 'opt_adjust', label: '需要调整方案' },
              ],
              allowCustom: true,
            }
          : undefined,
        config: {
          model: '',
          reasoningEffort: '',
          inheritGoal: true,
          toolPermissions:
            READ_ONLY_NODE_TYPES.has(resolvedType) || effectivePermission(graph, parent) === 'read-only'
              ? 'read-only'
              : 'workspace-write',
          budgetTokens: this.getSettings().canvas.defaultNodeBudgetTokens,
        },
        activeTools: [],
        completedTools: [],
        tokensUsed: 0,
      };
      newNodes.push(node);
      newEdges.push(
        this.buildEdge(
          graph,
          runs,
          `e_${parentNodeId}_${id}`,
          parentNodeId,
          id,
          p.payloadMode,
          p.edgeKind ?? 'context',
        ),
      );
    });

    graph.nodes.push(...newNodes);
    graph.edges.push(...newEdges);
    this.persistGraph(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertNodes: newNodes,
      upsertEdges: newEdges,
    });
    return newNodes.map((n) => n.id);
  }

  private refreshIncomingEdges(graph: Graph, runs: Record<string, Run>, nodeId: string) {
    const incoming = graph.edges.filter((e) => e.target === nodeId && isContextEdge(e));
    for (const e of incoming) this.rehydrateEdge(graph, runs, e);
  }

  private buildEdge(
    graph: Graph,
    runs: Record<string, Run>,
    id: string,
    source: string,
    target: string,
    payloadMode: EdgePayloadMode,
    edgeKind: EdgeKind = 'context',
  ): GraphEdge {
    const edge: GraphEdge = {
      id,
      source,
      target,
      edgeKind,
      payloadMode,
      tokenEstimate: 0,
      enabled: true,
    };
    this.rehydrateEdge(graph, runs, edge);
    return edge;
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
    const src = graph.nodes.find((n) => n.id === edge.source);
    if (!src) return;
    const srcRun = src.latestRunId ? runs[src.latestRunId] : undefined;
    const payload = extractEdgePayload(src, edge.payloadMode, srcRun);
    edge.tokenEstimate = payload.tokens;
    edge.preview = payload.preview;
  }

  private persistGraph(taskId: string, graph: Graph) {
    const task = this.taskRepo.getById(taskId);
    if (!task) return;
    this.graphRepo.saveGraph(graph);
    const updated = {
      ...task,
      status: graph.status,
      nodeCount: graph.nodes.length,
      hasGraph: graph.nodes.length > 0,
      updatedAt: Date.now(),
    };
    this.taskRepo.save(updated);
    this.eventBus.emit({ type: 'task.updated', timestamp: Date.now(), task: updated });
  }

  private getOrCreateSession(taskId: string): SchedulerSession {
    let s = this.sessions.get(taskId);
    if (!s) {
      s = {
        generation: 1,
        paused: false,
        pauseWaiters: [],
        abortSignal: { aborted: false },
        runningLoop: false,
        guardWaiters: new Map(),
        userStopped: false,
      };
      this.sessions.set(taskId, s);
    }
    return s;
  }
}
