import { Hono } from 'hono';
import {
  AppendNodeRequestSchema,
  CreateEdgeRequestSchema,
  CreateTaskRequestSchema,
  GuardResponseRequestSchema,
  SendChatMessageRequestSchema,
  UpdateEdgeRequestSchema,
  UpdateNodeRequestSchema,
  UpdateTaskRequestSchema,
} from '@orkeva/shared';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import type { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

export function createTaskRoutes(
  taskService: TaskService,
  chatService: ChatOrchestratorService,
  graphService: GraphService,
) {
  const router = new Hono();

  router.get('/', (c) => {
    const projectId = c.req.query('projectId');
    const tasks = taskService.listTasks(projectId ?? undefined);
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
    return c.json(detail);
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
      return c.json({ error: err instanceof Error ? err.message : 'Failed to send message' }, 404);
    }
  });

  // Graph Playback Controls
  router.post('/:taskId/graph/pause', (c) => {
    const ok = graphService.pause(c.req.param('taskId'));
    if (!ok) return c.json({ error: 'Graph not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:taskId/graph/resume', (c) => {
    const ok = graphService.resume(c.req.param('taskId'));
    if (!ok) return c.json({ error: 'Graph not found' }, 404);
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
    );
    if ('error' in res) return c.json({ error: res.error }, 400);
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
    const removed = graphService.deleteEdge(c.req.param('taskId'), c.req.param('edgeId'));
    if (!removed) return c.json({ error: 'Edge not found' }, 404);
    return c.json({ ok: true });
  });

  // Node Mutations
  router.patch('/:taskId/nodes/:nodeId', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = UpdateNodeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid node update', issues: parsed.error.issues }, 400);
    }
    const node = graphService.updateNode(c.req.param('taskId'), c.req.param('nodeId'), parsed.data);
    if (!node) return c.json({ error: 'Node not found' }, 404);
    return c.json({ node });
  });

  router.post('/:taskId/nodes/:nodeId/rerun', (c) => {
    void graphService.rerunNode(c.req.param('taskId'), c.req.param('nodeId'));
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
    const ok = graphService.resolveGuard(
      c.req.param('taskId'),
      c.req.param('nodeId'),
      parsed.data.approved,
    );
    if (!ok) return c.json({ error: 'Node not found' }, 404);
    return c.json({ ok: true });
  });

  return router;
}
