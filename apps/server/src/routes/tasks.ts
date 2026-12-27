import { Hono } from 'hono';
import { z } from 'zod';
import {
  AbortChatMessageRequestSchema,
  AppendNodeRequestSchema,
  CreateEdgeRequestSchema,
  CreateNodeRequestSchema,
  CreateTaskRequestSchema,
  EditArtifactContentRequestSchema,
  type GraphNode,
  type Graph,
  type ToolNodeConfig,
  type DatabaseExecutionExpectation,
  DatabaseExecutionExpectationSchema,
  databaseTargetFingerprint,
  databaseQueryFingerprint,
  ownedDatabaseObservation,
  GuardResponseRequestSchema,
  LockedReviewEdgeUndoRequestSchema,
  ResolveDecisionRequestSchema,
  RegenerateChatMessageRequestSchema,
  SendChatMessageRequestSchema,
  SetReviewDocumentInputRequestSchema,
  SwitchArtifactRevisionRequestSchema,
  ToolNodeConfigSchema,
  UpdateEdgeRequestSchema,
  UpdateNodePositionsRequestSchema,
  UpdateNodeRequestSchema,
  UpdateTaskRequestSchema,
} from '@orkeva/shared';
import { ForkWorkspaceError } from '../engine/fork-workspace.js';
import { ReviewDocumentInputError } from '../engine/review-document-input.js';
import type { LocalAssetStore } from '../infrastructure/assets/asset-store.js';
import type { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import {
  executeDatabaseToolNode,
  executeHttpClientToolNode,
  probeBrowserToolNode,
  type TerminalSessionManager,
} from '../infrastructure/tools/live-tool-runtime.js';
import { ChatHistoryChangeError, type ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { BrowserObservationChanged, type GraphService } from '../services/graph-service.js';
import { WorkspaceBindingError } from '../services/workspace-binding.js';
import type { TaskService } from '../services/task-service.js';

const TerminalInputRequestSchema = z.object({
  sessionId: z.string().min(1).max(256).refine(id => id.trim() === id),
  data: z.string(),
}).strict();

const isTerminalTool = (node: GraphNode | undefined): node is GraphNode =>
  node?.type === 'tool' && node.nodeKind === 'tool' && node.toolConfig?.toolKind === 'terminal';

export function createTaskRoutes(
  taskService: TaskService,
  chatService: ChatOrchestratorService,
  graphService: GraphService,
  deps?: {
    terminalManager: TerminalSessionManager;
    settingsStore: LocalSettingsStore;
    assetStore: LocalAssetStore;
    defaultDbPath: string;
  },
) {
  const router = new Hono();
  const latestBrowserProbe = new WeakMap<GraphNode, symbol>();
  const latestDatabaseRun = new WeakMap<GraphNode, symbol>();
  const databaseTarget = (graph: Graph, node: GraphNode, cfg: ToolNodeConfig) =>
    databaseTargetFingerprint(cfg.dbPath, graph.repoPath, node.meta?.worktreePath, node.meta?.forkRootId);
  const currentDatabase = (graph: Graph, node: GraphNode) =>
    graphService.getGraph(graph.taskId) === graph && graph.nodes.find(n => n.id === node.id) === node &&
    node.toolConfig?.toolKind === 'database';
  const matchesDatabaseExpectation = (graph: Graph, node: GraphNode, expected: DatabaseExecutionExpectation, target: string) => {
    if (!currentDatabase(graph, node) || graph.id !== expected.graphId || graph.createdAt !== expected.graphCreatedAt || target !== expected.target) return false;
    if (!expected.observationId) return true;
    const observed = ownedDatabaseObservation(node.toolSnapshot, { taskId: graph.taskId, graphId: graph.id, graphCreatedAt: graph.createdAt, nodeId: node.id });
    return observed?.id === expected.observationId && observed.target === target && node.toolSnapshot?.status === 'ok';
  };
  router.onError((err, c) => {
    if (err instanceof BrowserObservationChanged) return c.json({ error: 'Browser capture changed. Review the current diagnostics.' }, 409);
    if (err instanceof ReviewDocumentInputError) {
      return c.json({ code: err.code, reason: err.reason, nodeId: err.nodeId, error: err.message }, 409);
    }
    if (err instanceof ForkWorkspaceError) return c.json({ error: err.message }, 409);
    throw err;
  });

  router.get('/', (c) => {
    const projectId = c.req.query('projectId');
    const archived = c.req.query('archived');
    const tasks = taskService.listTasks(projectId ?? undefined, {
      archived: archived === '1' || archived === 'true',
    });
    return c.json({ tasks });
  });

  router.post('/', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CreateTaskRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid task payload', issues: parsed.error.issues }, 400);
    }
    const task = await taskService.createTask(parsed.data);
    return c.json({ task }, 201);
  });

  router.get('/:taskId', async (c) => {
    const detail = await taskService.getTaskDetail(c.req.param('taskId'));
    if (!detail) return c.json({ error: 'Task not found' }, 404);
    const chatActivity = chatService.getChatActivity?.(c.req.param('taskId'));
    return c.json({ ...detail, ...(chatActivity?.taskCreatedAt === detail.task.createdAt ? { chatActivity } : {}) });
  });

  router.patch('/:taskId', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = UpdateTaskRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid task update', issues: parsed.error.issues }, 400);
    }
    const task = taskService.updateTask(c.req.param('taskId'), parsed.data);
    if (!task) return c.json({ error: 'Task not found' }, 404);
    return c.json({ task });
  });

  router.delete('/:taskId', (c) => {
    const deleted = taskService.deleteTask(c.req.param('taskId'));
    if (!deleted) return c.json({ error: 'Task not found' }, 404);
    return c.json({ ok: true });
  });

  // Conversational Orchestrator Chat
  router.get('/:taskId/messages', (c) => {
    const history = taskService.getChatHistory(c.req.param('taskId'));
    return history ? c.json(history) : c.json({ error: 'Task not found' }, 404);
  });

  router.get('/:taskId/messages/:messageId/attachments/:index', async (c) => {
    const index = c.req.param('index'), at = c.req.query('expectedTaskCreatedAt');
    if (!/^(?:0|[1-9]\d*)$/.test(index) || !Number.isSafeInteger(Number(index)) ||
        !at || !Number.isFinite(Number(at)) || String(Number(at)) !== at ||
        Object.keys(c.req.query()).some(key => key !== 'expectedTaskCreatedAt'))
      return c.json({ error: 'An attachment index and task identity are required.' }, 400);
    try {
      c.header('Cache-Control', 'no-store');
      return c.json(await chatService.previewHistoryAttachment(c.req.param('taskId'), c.req.param('messageId'), Number(index), Number(at)));
    } catch (err) {
      if (err instanceof ChatHistoryChangeError || err instanceof WorkspaceBindingError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });

  router.get('/:taskId/messages/activity', (c) => {
    const chatActivity = chatService.getChatActivity(c.req.param('taskId'));
    return chatActivity ? c.json({ chatActivity }) : c.json({ error: 'Task not found' }, 404);
  });

  router.post('/:taskId/messages', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = SendChatMessageRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid chat message', issues: parsed.error.issues }, 400);
    }
    try {
      const result = await chatService.sendMessage(c.req.param('taskId'), parsed.data);
      return c.json(result);
    } catch (err) {
      if (err instanceof WorkspaceBindingError) throw err;
      if (err instanceof ChatHistoryChangeError) return c.json({ error: err.message, ...(err.code && { code: err.code }) }, err.status);
      const msg = err instanceof Error ? err.message : 'Failed to send message';
      const status = msg === 'Task not found' ? 404 : 500;
      return c.json({ error: msg }, status);
    }
  });

  router.post('/:taskId/messages/abort', async (c) => {
    const parsed = AbortChatMessageRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'A chat turn identity is required to request a stop.' }, 400);
    const receipt = chatService.requestChatAbort(c.req.param('taskId'), parsed.data);
    return receipt ? c.json(receipt) : c.json({ error: 'The requested chat turn is no longer active.' }, 409);
  });

  router.post('/:taskId/messages/:messageId/regenerate', async (c) => {
    const parsed = RegenerateChatMessageRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Invalid regeneration request' }, 400);
    try {
      const result = await chatService.regenerateMessage(
        c.req.param('taskId'),
        c.req.param('messageId'),
        parsed.data,
      );
      return c.json(result);
    } catch (err) {
      if (err instanceof WorkspaceBindingError) throw err;
      if (err instanceof ChatHistoryChangeError) return c.json({ error: err.message, ...(err.code && { code: err.code }) }, err.status);
      return c.json({ error: err instanceof Error ? err.message : 'Failed to regenerate' }, 400);
    }
  });

  // Graph Playback Controls
  router.post('/:taskId/graph/pause', (c) => {
    const ok = graphService.pause(c.req.param('taskId'));
    if (!ok) return c.json({ error: 'Graph not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:taskId/graph/resume', async (c) => {
    const body = await c.req.json().catch(() => ({})) as { reviewedRevision?: unknown } | null;
    const revision = typeof body?.reviewedRevision === 'string' ? body.reviewedRevision : undefined;
    const taskId = c.req.param('taskId');
    if (graphService.requiresFreshReview(taskId, revision)) {
      return c.json({ error: '方案尚未确认或已变更，请刷新画布并重新审阅。' }, 409);
    }
    const ok = graphService.resume(taskId, undefined, revision);
    if (!ok) return c.json({ error: 'Graph not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:taskId/graph/stop', (c) => {
    const ok = graphService.stop(c.req.param('taskId'));
    if (!ok) return c.json({ error: 'Graph not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:taskId/graph/run', async (c) => {
    const body = await c.req.json().catch(() => ({})) as { reviewedRevision?: unknown } | null;
    const revision = typeof body?.reviewedRevision === 'string' ? body.reviewedRevision : undefined;
    const taskId = c.req.param('taskId');
    if (graphService.requiresFreshReview(taskId, revision)) {
      return c.json({ error: '方案尚未确认或已变更，请刷新画布并重新审阅。' }, 409);
    }
    const ok = graphService.runPendingOrStale(taskId, undefined, revision);
    if (!ok) return c.json({ error: 'No pending or stale nodes to run' }, 400);
    return c.json({ ok: true });
  });

  router.patch('/:taskId/graph/positions', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = UpdateNodePositionsRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid positions payload', issues: parsed.error.issues }, 400);
    }
    graphService.updateNodePositions(c.req.param('taskId'), parsed.data.positions);
    return c.json({ ok: true });
  });

  // Edge Context Mutations
  router.post('/:taskId/edges', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CreateEdgeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid edge payload', issues: parsed.error.issues }, 400);
    }
    const res = graphService.createEdge(
      c.req.param('taskId'),
      parsed.data.source,
      parsed.data.target,
      parsed.data.payloadMode,
      parsed.data.edgeKind,
      parsed.data.label,
      parsed.data.enabled,
      parsed.data.expectedGraph,
    );
    if ('error' in res) {
      if (res.conflict) return c.json({ code: 'canvas-edge-graph-changed', error: res.error }, 409);
      return c.json({ error: res.error }, 400);
    }
    return c.json({ edge: res.edge }, 201);
  });

  router.patch('/:taskId/edges/:edgeId', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = UpdateEdgeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid edge update', issues: parsed.error.issues }, 400);
    }
    const edge = graphService.updateEdge(c.req.param('taskId'), c.req.param('edgeId'), parsed.data);
    if (!edge) return c.json({ error: 'Edge not found' }, 404);
    return c.json({ edge });
  });

  router.delete('/:taskId/edges/:edgeId', (c) => {
    const history = c.req.query('history') === 'unlocked'
      ? { graphId: c.req.query('graphId'), graphCreatedAt: Number(c.req.query('graphCreatedAt')) } : undefined;
    const explicitGraph = !history && (c.req.query('graphId') !== undefined || c.req.query('graphCreatedAt') !== undefined)
      ? { graphId: c.req.query('graphId'), graphCreatedAt: Number(c.req.query('graphCreatedAt')) } : undefined;
    const cut = graphService.cutCanvasEdge(c.req.param('taskId'), c.req.param('edgeId'), history, explicitGraph);
    if (cut.status === 'not-found') return c.json({ error: 'Edge not found' }, 404);
    if (cut.status === 'graph-changed') return c.json({ code: 'canvas-edge-graph-changed',
      error: 'The graph changed. No connection was removed.' }, 409);
    if (cut.status !== 'ok') return c.json({
      code: 'locked-review-edge-changed',
      error: 'The fixed Review edge changed. Nothing was cut. Refresh the canvas and try again.',
    }, 409);
    return c.json({ ok: true, lockedReviewUndo: cut.lockedReviewUndo });
  });

  router.post('/:taskId/edges/locked-review-undo', async (c) => {
    const parsed = LockedReviewEdgeUndoRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Invalid fixed Review edge undo request' }, 400);
    const token = graphService.applyLockedReviewEdgeUndo(c.req.param('taskId'), parsed.data.token);
    if (!token) return c.json({
      code: 'locked-review-edge-changed',
      error: 'This fixed Review edge can no longer be changed by Undo or Redo. No graph changes were made.',
    }, 409);
    return c.json({ ok: true, token });
  });

  // Node Mutations
  router.post('/:taskId/nodes', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CreateNodeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid node payload', issues: parsed.error.issues }, 400);
    }
    const node = graphService.createStandaloneNode(c.req.param('taskId'), parsed.data);
    if (!node) return c.json({ error: 'Graph not found' }, 404);
    return c.json({ node }, 201);
  });

  router.patch('/:taskId/nodes/:nodeId', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = UpdateNodeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid node update', issues: parsed.error.issues }, 400);
    }
    const { model, modelLockedByUser, expectedDatabase } = parsed.data;
    if (expectedDatabase) {
      const graph = graphService.getGraph(c.req.param('taskId'));
      const node = graph?.nodes.find(n => n.id === c.req.param('nodeId'));
      const cfg = parsed.data.toolConfig, previous = node?.toolConfig;
      if (!graph || !node || previous?.toolKind !== 'database' || cfg?.toolKind !== 'database') {
        return c.json({ error: 'Database target changed' }, 409);
      }
      const workspace = [graph.repoPath, node.meta?.worktreePath, node.meta?.forkRootId];
      const target = await databaseTarget(graph, node, cfg);
      if (node.toolConfig !== previous || workspace[0] !== graph.repoPath || workspace[1] !== node.meta?.worktreePath ||
          workspace[2] !== node.meta?.forkRootId || !matchesDatabaseExpectation(graph, node, expectedDatabase, target)) {
        return c.json({ error: 'Database target changed' }, 409);
      }
    }
    const node = graphService.updateNode(c.req.param('taskId'), c.req.param('nodeId'), {
      ...parsed.data,
      modelLockedByUser: model === undefined ? modelLockedByUser : Boolean(model.trim()),
    });
    if (!node) return c.json({ error: 'Node not found' }, 404);
    return c.json({ node });
  });

  router.delete('/:taskId/nodes/:nodeId', async (c) => {
    const res = await graphService.deleteNode(c.req.param('taskId'), c.req.param('nodeId'));
    if (!res.ok) return c.json({ error: res.error ?? 'Failed to delete node' }, 400);
    return c.json({ ok: true });
  });

  router.post('/:taskId/nodes/:nodeId/apply-worktree', async (c) => {
    try {
      const result = await graphService.applyWorktree(c.req.param('taskId'), c.req.param('nodeId'));
      return c.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof WorkspaceBindingError) throw err;
      return c.json({ error: err instanceof Error ? err.message : 'Failed to apply worktree' }, 400);
    }
  });

  router.post('/:taskId/checkpoints/:nodeId/restore', async (c) => {
    try {
      const result = await graphService.restoreCheckpoint(c.req.param('taskId'), c.req.param('nodeId'));
      return c.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof WorkspaceBindingError) throw err;
      return c.json({ error: err instanceof Error ? err.message : 'Failed to restore checkpoint' }, 400);
    }
  });

  router.post('/:taskId/nodes/:nodeId/rerun', async (c) => {
    const ok = await graphService.rerunNode(c.req.param('taskId'), c.req.param('nodeId'));
    if (!ok) return c.json({ error: 'Node not found or cannot be rerun' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:taskId/nodes/:nodeId/fork', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { prompt?: string };
    const node = await graphService.forkNode(
      c.req.param('taskId'),
      c.req.param('nodeId'),
      body.prompt,
    );
    if (!node) return c.json({ error: 'Node not found' }, 404);
    return c.json({ node }, 201);
  });

  router.post('/:taskId/nodes/:nodeId/append', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = AppendNodeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid append payload', issues: parsed.error.issues }, 400);
    }
    const node = await graphService.appendNode(
      c.req.param('taskId'),
      c.req.param('nodeId'),
      parsed.data,
    );
    if (!node) return c.json({ error: 'Parent node not found' }, 404);
    return c.json({ node }, 201);
  });

  router.post('/:taskId/nodes/:nodeId/guard', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = GuardResponseRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid guard response' }, 400);
    const node = graphService.getGraph(c.req.param('taskId'))?.nodes.find((n) => n.id === c.req.param('nodeId'));
    if (node?.status !== 'waiting_guard' || node.guardRequest?.requestId !== parsed.data.requestId) {
      return c.json({ error: '审批已失效，请刷新画布。' }, 409);
    }
    const ok = graphService.resolveGuard(
      c.req.param('taskId'),
      c.req.param('nodeId'),
      parsed.data.approved,
    );
    if (!ok) return c.json({ error: 'Node not found' }, 404);
    return c.json({ ok: true });
  });

  router.put('/:taskId/nodes/:nodeId/review-document-input', async (c) => {
    const parsed = SetReviewDocumentInputRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Invalid fixed review document selection' }, 400);
    const result = graphService.setReviewDocumentInput(c.req.param('taskId'), c.req.param('nodeId'), parsed.data);
    if (result.status === 'not-found') return c.json({ error: 'Review node not found' }, 404);
    if (result.status === 'conflict') return c.json({ error: 'The Review or graph changed, or a run is still active. Wait for it to finish or stop it, then reopen and select the revision again.' }, 409);
    return c.json({ node: result.node });
  });

  // First-Class Artifact Direct Editing & Revision Switching
  router.patch('/:taskId/nodes/:nodeId/artifact-content', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = EditArtifactContentRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid artifact content' }, 400);
    const node = graphService.editArtifactContent(
      c.req.param('taskId'),
      c.req.param('nodeId'),
      parsed.data.content,
      parsed.data.summary,
    );
    if (!node) return c.json({ error: 'Node not found' }, 404);
    return c.json({ node });
  });

  router.post('/:taskId/nodes/:nodeId/artifact-revision', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = SwitchArtifactRevisionRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid version' }, 400);
    const node = graphService.switchArtifactRevision(
      c.req.param('taskId'),
      c.req.param('nodeId'),
      parsed.data.version,
    );
    if (!node) return c.json({ error: 'Node or revision not found' }, 404);
    return c.json({ node });
  });

  // Interactive Decision Card Resolution
  router.post('/:taskId/nodes/:nodeId/decision', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = ResolveDecisionRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid decision payload' }, 400);
    const node = graphService.resolveDecision(
      c.req.param('taskId'),
      c.req.param('nodeId'),
      parsed.data,
    );
    if (!node) return c.json({ error: 'Decision node not found' }, 404);
    return c.json({ node });
  });

  // Live Software Tool Node Execution (terminal / browser / http_client / database / live_preview)
  router.post('/:taskId/nodes/:nodeId/tool/run', async (c) => {
    const taskId = c.req.param('taskId');
    const nodeId = c.req.param('nodeId');
    const graph = graphService.getGraph(taskId);
    const node = graph?.nodes.find((n) => n.id === nodeId);
    if (!graph || node?.type !== 'tool' || node.nodeKind !== 'tool' || !node.toolConfig || !deps) {
      return c.json({ error: 'Tool node not found' }, 404);
    }

    const initialConfig = node.toolConfig;
    let cfg = initialConfig;
    const rawBody = await c.req.json().catch(() => ({}));
    graphService.requireWorkspace(taskId);
    let expectedDatabase: DatabaseExecutionExpectation | undefined;
    if (rawBody && typeof rawBody === 'object' && 'expectedDatabase' in rawBody) {
      const parsed = DatabaseExecutionExpectationSchema.safeParse(rawBody.expectedDatabase);
      if (!parsed.success || cfg.toolKind !== 'database') return c.json({ error: 'Invalid database execution target' }, 400);
      expectedDatabase = parsed.data;
    }
    if (rawBody && typeof rawBody === 'object' && Object.keys(rawBody as object).length > 0) {
      const parsedCfg = ToolNodeConfigSchema.partial().safeParse(rawBody);
      if (!parsedCfg.success) {
        return c.json({ error: 'Invalid tool config', issues: parsedCfg.error.issues }, 400);
      }
      cfg = { ...cfg, ...parsedCfg.data, toolKind: cfg.toolKind };
    }
    const owner = { taskId, graphId: graph.id, graphCreatedAt: graph.createdAt, nodeId };
    const token = Symbol();
    const ownsProbe = () => latestBrowserProbe.get(node) === token && graphService.getGraph(taskId) === graph &&
      graph.taskId === taskId && graph.id === owner.graphId && graph.createdAt === owner.graphCreatedAt &&
      graph.nodes.find(n => n.id === nodeId) === node && node.toolConfig?.toolKind === 'browser';
    if (cfg.toolKind === 'browser') latestBrowserProbe.set(node, token);
    const originalWorkspace = [graph.repoPath, node.meta?.worktreePath, node.meta?.forkRootId];
    const ownsDatabase = () => latestDatabaseRun.get(node) === token && currentDatabase(graph, node) &&
      graph.id === owner.graphId && graph.createdAt === owner.graphCreatedAt &&
      node.toolConfig === initialConfig && graph.repoPath === originalWorkspace[0] &&
      node.meta?.worktreePath === originalWorkspace[1] && node.meta?.forkRootId === originalWorkspace[2];
    if (cfg.toolKind === 'database') latestDatabaseRun.set(node, token);
    const repoPath = await graphService.getNodeWorkspace(graph, node);
    if (cfg.toolKind === 'browser' && !ownsProbe()) return c.json({ error: 'Browser capture superseded' }, 409);
    if (cfg.toolKind === 'database') {
      // Web Crypto and workspace resolution can yield; the exact run owner
      // must still be current immediately before synchronous SQLite execution.
      const [target, query] = await Promise.all([databaseTarget(graph, node, cfg), databaseQueryFingerprint(cfg.sql)]);
      if (!ownsDatabase() || (expectedDatabase && !matchesDatabaseExpectation(graph, node, expectedDatabase, target))) {
        return c.json({ error: 'Database execution superseded' }, 409);
      }
      node.toolConfig = cfg;
      const snap = { ...executeDatabaseToolNode(cfg, repoPath, deps.defaultDbPath),
        databaseObservation: { ...owner, id: globalThis.crypto.randomUUID(), target, query } };
      graphService.updateToolSnapshot(taskId, nodeId, snap);
      return c.json({ snapshot: snap });
    }
    node.toolConfig = cfg;

    if (cfg.toolKind === 'terminal') {
      try {
        const snap = deps.terminalManager.start({
          taskId,
          nodeId,
          repoPath,
          command: cfg.command,
          cwd: cfg.cwd,
          onSnapshotUpdate: (s) => {
            graphService.updateToolSnapshot(taskId, nodeId, s);
          },
        });
        return c.json({ snapshot: snap });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Failed to start terminal' }, 400);
      }
    }

    if (cfg.toolKind === 'http_client') {
      const snap = await executeHttpClientToolNode(cfg, deps.settingsStore.getSettings().network);
      graphService.updateToolSnapshot(taskId, nodeId, snap);
      return c.json({ snapshot: snap });
    }

    if (cfg.toolKind === 'browser') {
      const snap = await probeBrowserToolNode(
        cfg,
        deps.settingsStore.getSettings().network,
        deps.assetStore,
        owner,
      );
      if (!ownsProbe()) return c.json({ error: 'Browser capture superseded' }, 409);
      graphService.updateToolSnapshot(taskId, nodeId, snap);
      return c.json({ snapshot: snap });
    }

    // live_preview
    const snap = {
      status: 'ok' as const,
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: [],
      updatedAt: Date.now(),
    };
    graphService.updateToolSnapshot(taskId, nodeId, snap);
    return c.json({ snapshot: snap });
  });

  router.post('/:taskId/nodes/:nodeId/tool/input', async (c) => {
    const taskId = c.req.param('taskId');
    const nodeId = c.req.param('nodeId');
    const input = TerminalInputRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!deps || !input.success) return c.json({ error: 'Invalid terminal input' }, 400);
    const graph = graphService.getGraph(taskId);
    const node = graph?.nodes.find(candidate => candidate.id === nodeId);
    if (graph?.taskId !== taskId || !isTerminalTool(node)) {
      return c.json({ error: 'Terminal node not found' }, 404);
    }

    const { id: graphId, createdAt, repoPath } = graph;
    const { forkRootId, worktreePath, worktreeApplied } = node.meta ?? {};
    await graphService.getNodeWorkspace(graph, node);
    // Workspace resolution may wait for Git. Retain the opening task/graph
    // and terminal node, then let the manager validate the exact session
    // and write in one synchronous step.
    const liveGraph = graphService.getGraph(taskId);
    const liveNode = liveGraph?.nodes.find(candidate => candidate.id === nodeId);
    if (liveGraph !== graph || liveGraph.taskId !== taskId || liveGraph.id !== graphId ||
        liveGraph.createdAt !== createdAt || liveGraph.repoPath !== repoPath || liveNode !== node ||
        !isTerminalTool(liveNode) || liveNode.meta?.forkRootId !== forkRootId ||
        liveNode.meta?.worktreePath !== worktreePath || liveNode.meta?.worktreeApplied !== worktreeApplied) {
      return c.json({ ok: false });
    }
    graphService.requireWorkspace(taskId);
    const { sessionId, data } = input.data;
    return c.json({ ok: deps.terminalManager.sendInput(taskId, nodeId, sessionId, data) });
  });

  router.post('/:taskId/nodes/:nodeId/tool/stop', (c) => {
    const taskId = c.req.param('taskId');
    const nodeId = c.req.param('nodeId');
    if (!deps) return c.json({ error: 'Unavailable' }, 500);
    const graph = graphService.getGraph(taskId);
    if (!graph?.nodes.some((n) => n.id === nodeId)) {
      return c.json({ error: 'Tool node not found' }, 404);
    }
    const snap = deps.terminalManager.stop(taskId, nodeId);
    if (snap) graphService.updateToolSnapshot(taskId, nodeId, snap);
    return c.json({ ok: true, snapshot: snap });
  });

  return router;
}
