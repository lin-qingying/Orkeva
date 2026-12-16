import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ToolRegistry } from '@orkeva/core';
import {
  AppSettingsSchema,
  GraphSchema,
  ProjectSchema,
  TaskSummarySchema,
  type Graph,
  type Run,
} from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeRunner } from '../engine/node-runner.js';
import type { WaveScheduler } from '../engine/wave-scheduler.js';
import { CheckpointManager } from '../infrastructure/git/checkpoint-manager.js';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { logger } from '../infrastructure/logging/logger.js';
import { editFileTool, writeFileTool } from '../infrastructure/tools/edit-tools.js';
import { manageFileTool } from '../infrastructure/tools/fs-tools.js';
import { gitCheckpointTool } from '../infrastructure/tools/git-tools.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

let dir: string;
let repo: string;
let manager: CheckpointManager;
const file = (name: string) => path.join(repo, name);
const write = (path: string, content: string) => ({ name: 'write_file', args: { path, content } });
const manage = (action: string, path: string, destination?: string) => ({
  name: 'manage_file', args: { action, path, destination },
});

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-checkpoint-'));
  repo = path.join(dir, 'repo');
  await fs.mkdir(repo);
  manager = new CheckpointManager(path.join(dir, 'data'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

// Drive the real execution loop, tool registry and filesystem without a network provider.
async function run(
  calls: Array<{ name: string; args: Record<string, unknown> }>,
  approve?: () => Promise<boolean>,
  outcome: 'completed' | 'failed' | 'aborted' = 'completed',
) {
  const graph = GraphSchema.parse({
    id: 'g', taskId: 't', title: 'Task', repoPath: repo, rootGoal: 'edit',
    nodes: [{ id: 'n', type: 'code', title: 'Edit', prompt: 'edit', position: { x: 0, y: 0 } }],
    edges: [], createdAt: 0, updatedAt: 0,
  });
  const node = graph.nodes[0]!;
  const tools = new ToolRegistry()
    .register(writeFileTool)
    .register(editFileTool)
    .register(manageFileTool)
    .register({
      ...gitCheckpointTool,
      execute: async () => ({ data: { checkpointRef: 'abc123', hasDirtyChanges: false }, preview: 'ref' }),
    });
  const abortSignal = { aborted: false };
  const runs: Record<string, Run> = {};
  let turn = 0;
  const client = {
    resolveTarget: () => ({ provider: { id: 'test' }, model: { id: 'test', limit: {} } }),
    streamTurn: async () => {
      if (turn && outcome === 'failed') throw new Error('stream interrupted');
      if (turn && outcome === 'aborted') abortSignal.aborted = true;
      return {
        toolCalls: turn++ ? [] : calls.map(({ name, args }, index) => ({
          id: String(index), name, argumentsJson: JSON.stringify(args),
        })),
        text: 'done',
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      };
    },
  } as unknown as MultiProtocolLlmClient;
  const runner = new NodeRunner(client, tools, { emit: () => {} }, manager);
  const status = await runner.executeNode({
    taskId: graph.taskId, graph, node, runs,
    settings: AppSettingsSchema.parse({ guardrails: { autopilotDefault: !approve } }),
    hooks: {
      waitIfPaused: async () => true, waitForGuard: approve ?? (async () => true),
      onProposeSubnodes: () => {}, onPersist: () => {}, abortSignal,
    },
  });
  expect(status).toBe(outcome);
  return { graph, node, runRecord: runs[node.latestRunId!]!, id: node.artifact?.gitCheckpoint };
}

// Use the same restore route as ChangesDrawer/NodePopover, without a listening socket.
async function restore(graph: Graph) {
  const project = ProjectSchema.parse({
    id: 'p', name: 'fixture', repoPath: repo, createdAt: 0, updatedAt: 0,
  });
  const task = TaskSummarySchema.parse({
    id: 't', projectId: project.id, title: 'Task', status: 'completed', createdAt: 0, updatedAt: 0,
  });
  const service = new GraphService(
    {
      getByTaskId: () => graph, saveGraph: () => {}, listRuns: () => ({}),
      saveRun: () => {}, deleteByTaskId: () => {},
    },
    {
      list: () => [task], getById: (id) => id === task.id ? task : null, save: () => {}, delete: () => false,
      listMessages: () => [], appendMessage: () => {},
    },
    { emit: () => {} }, {} as WaveScheduler, () => AppSettingsSchema.parse({}), undefined, manager,
    {
      list: () => [project], getById: (id) => id === project.id ? project : null,
      getByRepoPath: (value) => value === repo ? project : null, save: () => {}, delete: () => false,
    },
  );
  return createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service)
    .request('/t/checkpoints/n/restore', { method: 'POST' });
}

describe('node checkpoint integrity', () => {
  it('round trips arbitrary bytes and permissions captured after approval', async () => {
    const original = Buffer.from([0, 255, 128, 10, 13]);
    await fs.writeFile(file('data'), 'value before the approval prompt');
    const { graph, node } = await run([write('data', 'edited')], async () => {
      await fs.writeFile(file('data'), original);
      await fs.chmod(file('data'), 0o750);
      return true;
    });
    expect(node.artifact?.files).toMatchObject([{ path: 'data', role: 'modified' }]);
    expect(node.artifact?.diff).toContain('Binary files differ');
    expect((await restore(graph)).status).toBe(200);
    expect(await fs.readFile(file('data'))).toEqual(original);
    if (process.platform !== 'win32') expect((await fs.stat(file('data'))).mode & 0o777).toBe(0o750);
    expect(node.status).toBe('stale');
  });

  it('does not register rejected, failed, unchanged or reverted operations, even with a Git ref', async () => {
    await fs.writeFile(file('a'), 'original');
    const rejected = await run([write('a', 'rejected')], async () => false);
    expect(rejected.node.completedTools[0]?.ok).toBe(false);
    expect(rejected.id).toBeUndefined();
    const failed = await run([{
      name: 'edit_file', args: { path: 'a', target: 'not present', replacement: 'wrong' },
    }]);
    expect(failed.node.completedTools[0]?.ok).toBe(false);
    expect(failed.id).toBeUndefined();
    const unchanged = await run([write('a', 'original'), write('a', 'modified'), write('a', 'original')]);
    expect(unchanged.id).toBeUndefined();
    expect(await fs.readFile(file('a'), 'utf8')).toBe('original');
    expect(await fs.readdir(dir)).toEqual(['repo']);
  });

  it('blocks a write on a read error rather than recording a missing file', async () => {
    await fs.writeFile(file('a'), 'original');
    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error('read failed'), { code: 'EIO' }));
    const { node, id } = await run([write('a', 'overwrite')]);
    expect(node.completedTools[0]).toMatchObject({ ok: false, preview: expect.stringContaining('read failed') });
    expect(id).toBeUndefined();
    expect(await fs.readFile(file('a'), 'utf8')).toBe('original');
  });

  it('preserves the first preimage and restores only successful mutations, not a copy source', async () => {
    await fs.writeFile(file('src'), Buffer.from([250, 251, 252]));
    await fs.writeFile(file('other'), 'untouched');
    await fs.writeFile(file('dst'), 'original');
    const { graph, id } = await run([
      write('dst', 'middle'), manage('copy', 'src', 'dst'),
      { name: 'edit_file', args: { path: 'other', target: 'absent', replacement: 'ignored' } },
    ]);
    const saved = await manager.getCheckpoint('t', id!);
    expect(saved?.files.map((entry) => entry.path)).toEqual(['dst']);
    await fs.writeFile(file('src'), 'new source');
    await fs.writeFile(file('other'), 'new user data');
    expect((await restore(graph)).status).toBe(200);
    expect(await fs.readFile(file('src'), 'utf8')).toBe('new source');
    expect(await fs.readFile(file('other'), 'utf8')).toBe('new user data');
    expect(await fs.readFile(file('dst'), 'utf8')).toBe('original');
  });

  it('does not claim intervening user edits as the result of an earlier tool call', async () => {
    await fs.writeFile(file('doc'), 'original');
    let approvals = 0;
    const { node, graph } = await run([write('doc', 'edit 1'), write('doc', 'edit 2')], async () => {
      if (++approvals === 2) await fs.writeFile(file('doc'), 'manual edit');
      return true;
    });
    expect(node.completedTools.map((t) => t.ok)).toEqual([true, false]);
    expect(node.artifact?.diff).not.toContain('manual edit');
    expect((await restore(graph)).status).toBe(400);
    expect(await fs.readFile(file('doc'), 'utf8')).toBe('manual edit');
  });

  it('does not record a directory as a file or recursively delete it without a backup', async () => {
    await fs.mkdir(file('folder'));
    await fs.writeFile(file('folder/data'), 'original');
    const { node, id } = await run([
      { name: 'manage_file', args: { action: 'delete', path: 'folder', recursive: true } },
    ]);
    expect(node.completedTools[0]?.ok).toBe(false);
    expect(id).toBeUndefined();
    expect(await fs.readFile(file('folder/data'), 'utf8')).toBe('original');
  });

  it.each(['failed', 'aborted'] as const)('retains recoverable changes when a later turn is %s', async (outcome) => {
    if (outcome === 'failed') vi.spyOn(logger, 'error').mockImplementation(() => {});
    await fs.writeFile(file('a'), 'before');
    const { graph, node, id, runRecord } = await run([write('a', 'edited')], undefined, outcome);
    expect(node.status).toBe(outcome === 'failed' ? 'failed' : 'stale');
    expect(id).toMatch(/^ck_/);
    expect(runRecord.artifact?.gitCheckpoint).toBe(id);
    expect(node.artifact).toMatchObject({ filesChanged: 1, files: [{ path: 'a', role: 'modified' }] });
    expect(await fs.readFile(file('a'), 'utf8')).toBe('edited');
    expect((await restore(graph)).status).toBe(200);
    expect(await fs.readFile(file('a'), 'utf8')).toBe('before');
  });

  it.each([
    { importFile: true, overwrite: true },
    { importFile: true, overwrite: false },
    { importFile: false, overwrite: false },
  ])('refuses non-reversible moves between two temporary folders: %o', async ({ importFile, overwrite }) => {
    const other = path.join(dir, 'other');
    await fs.mkdir(other);
    const source = path.join(importFile ? other : repo, 'source');
    const target = path.join(importFile ? repo : other, 'target');
    await fs.writeFile(source, 'only copy');
    if (overwrite) await fs.writeFile(target, 'existing');
    const { node, id } = await run([manage('move', source, target)], async () => true);
    expect(node.completedTools[0]?.ok).toBe(false);
    expect(id).toBeUndefined();
    expect(await fs.readFile(source, 'utf8')).toBe('only copy');
    if (overwrite) expect(await fs.readFile(target, 'utf8')).toBe('existing');
    else await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('recovers moved and deleted bytes, deleting only a matching node-created file', async () => {
    await fs.writeFile(file('old'), Buffer.from([0, 5, 9]));
    await fs.writeFile(file('deleted'), '');
    const { graph } = await run([manage('move', 'old', 'new'), manage('delete', 'deleted')]);
    const res = await restore(graph);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ restoredFiles: ['old', 'deleted'], deletedFiles: ['new'] });
    expect(await fs.readFile(file('old'))).toEqual(Buffer.from([0, 5, 9]));
    expect(await fs.readFile(file('deleted'), 'utf8')).toBe('');
    await expect(fs.stat(file('new'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['created', 'modified', 'deleted'])('preflights all paths before reverting a conflicting %s file', async (kind) => {
    await fs.writeFile(file('first'), 'original');
    if (kind !== 'created') await fs.writeFile(file('last'), 'old');
    const { graph, node } = await run([
      write('first', 'node change'),
      kind === 'deleted' ? manage('delete', 'last') : write('last', 'result'),
    ]);
    await fs.writeFile(file('last'), 'later user edits');
    const res = await restore(graph);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('last') });
    expect(node.status).toBe('completed');
    expect(await fs.readFile(file('first'), 'utf8')).toBe('node change');
    expect(await fs.readFile(file('last'), 'utf8')).toBe('later user edits');
  });

  it('refuses legacy nulls, corrupt snapshots, missing manifests and different workspaces', async () => {
    await fs.writeFile(file('a'), 'old');
    const { graph, id } = await run([write('a', 'after')]);
    const filename = path.join(dir, 'data', 'checkpoints', 't', `${id}.json`);
    const manifest = await manager.getCheckpoint('t', id!);
    await expect(manager.restoreCheckpoint('t', id!, dir)).rejects.toThrow('工作区不匹配');
    await fs.writeFile(filename, JSON.stringify({ ...manifest, version: undefined, files: { a: null } }));
    expect((await restore(graph)).status).toBe(400);
    const before = manifest?.files[0]?.before;
    if (before?.kind !== 'file') throw new Error('expected file snapshot');
    before.bytes = Buffer.from('corrupt').toString('base64');
    await fs.writeFile(filename, JSON.stringify(manifest));
    expect((await restore(graph)).status).toBe(400);
    await fs.unlink(filename);
    expect((await restore(graph)).status).toBe(400);
    expect(await fs.readFile(file('a'), 'utf8')).toBe('after');
  });
});
