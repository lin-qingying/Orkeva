import path from 'node:path';
import { Hono } from 'hono';
import { isInspection } from '../engine/execution-permissions.js';
import type { ToolRegistry } from '@orkeva/core';
import type { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import type { McpManager } from '../infrastructure/mcp/mcp-manager.js';
import { workspaceRoot } from '../services/workspace-binding.js';
import type { ProjectService } from '../services/project-service.js';

export function createToolRoutes(
  toolRegistry: ToolRegistry,
  projectService: ProjectService,
  settingsStore: LocalSettingsStore,
  mcpManager?: McpManager,
) {
  const router = new Hono();

  router.get('/', (c) => {
    return c.json({
      tools: toolRegistry.listDescriptors(),
      mcpServers: mcpManager?.getStatuses() ?? [],
    });
  });

  router.post('/mcp/reload', async (c) => {
    if (!mcpManager) return c.json({ mcpServers: [], tools: toolRegistry.listDescriptors() });
    const statuses = await mcpManager.syncWithSettings(settingsStore.getSettings().mcpServers);
    return c.json({ mcpServers: statuses, tools: toolRegistry.listDescriptors() });
  });

  router.post('/execute', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      tool?: string;
      input?: unknown;
      projectId?: string;
      repoPath?: string;
    };

    if (!body.tool) {
      return c.json({ error: 'Missing tool name' }, 400);
    }

    let repoPath: string | undefined;
    if (body.projectId !== undefined) {
      if (typeof body.projectId !== 'string' || !body.projectId.trim()) {
        return c.json({ error: 'Invalid projectId' }, 400);
      }
      const project = await projectService.getProject(body.projectId);
      if (!project) return c.json({ error: 'Project not found' }, 404);
      repoPath = project.repoPath;
    }
    if (body.repoPath !== undefined) {
      if (typeof body.repoPath !== 'string' || !body.repoPath.trim()) {
        return c.json({ error: 'Invalid repoPath' }, 400);
      }
      if (repoPath && path.relative(repoPath, path.resolve(body.repoPath)) !== '') {
        return c.json({ error: 'Project and repoPath do not match' }, 409);
      }
      const normalized = path.resolve(body.repoPath);
      const projects = await projectService.listProjects();
      const matched = projects.find((p) => {
        const pNorm = path.resolve(p.repoPath);
        return process.platform === 'win32'
          ? pNorm.toLowerCase() === normalized.toLowerCase()
          : pNorm === normalized;
      });
      if (!matched) {
        return c.json({ error: 'Requested repoPath does not match any registered project' }, 403);
      }
      repoPath = matched.repoPath;
    }
    if (!repoPath) {
      const def = await projectService.ensureDefaultProject();
      repoPath = def.repoPath;
    }

    const root = workspaceRoot(repoPath);
    const settings = settingsStore.getSettings();
    const result = await toolRegistry.execute(body.tool, body.input ?? {}, {
      repoPath: root,
      guardrails: settings.guardrails,
      network: settings.network,
      authorizeTool: isInspection,
    });

    if (result.denied) {
      return c.json({ error: '此入口只支持本地只读检查。其他操作请通过已授权的节点执行。' }, 403);
    }
    return c.json({ result });
  });

  return router;
}
