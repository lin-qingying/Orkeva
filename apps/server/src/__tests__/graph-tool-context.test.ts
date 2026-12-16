import { expect, it, vi } from 'vitest';
import { ToolRegistry, type TaskRepository } from '@orkeva/core';
import { AppSettingsSchema, GraphSchema, TaskSummarySchema, type ChatMessage } from '@orkeva/shared';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import type { GraphService } from '../services/graph-service.js';

it('keeps local tool inputs and detailed snapshots out of graph-manager summary and inspection', async () => {
  const history: ChatMessage[] = [];
  const task = TaskSummarySchema.parse({
    id: 't', projectId: 'p', title: 'Test', status: 'idle', createdAt: 1, updatedAt: 1,
  });
  const tasks: TaskRepository = {
    list: () => [task], getById: () => task, save: () => {}, delete: () => false,
    listMessages: () => [...history], appendMessage: (message) => { history.push(message); },
  };
  const graph = GraphSchema.parse({
    id: 'g', taskId: task.id, title: 'Test', rootGoal: 'Report status', repoPath: process.cwd(),
    nodes: [{
      id: 'db', type: 'tool', title: 'Database', prompt: 'fixture-query', position: { x: 0, y: 0 },
      toolConfig: { toolKind: 'database', sql: 'fixture-query' },
      toolSnapshot: { status: 'ok', rowCount: 1, columns: ['fixture-column'], rows: [['fixture-row']] },
    }, {
      id: 'http', type: 'tool', title: 'Network', prompt: 'fixture-url', position: { x: 0, y: 0 },
      toolConfig: { toolKind: 'http_client', url: 'https://example.invalid/fixture-url' },
    }],
    edges: [], createdAt: 1, updatedAt: 1, status: 'completed',
  });
  const graphs = {
    requireWorkspace: () => ({ repoPath: process.cwd() }), getGraph: () => graph, getRuns: () => ({}),
  } as unknown as GraphService;
  const calls: string[] = [];
  const client = {
    resolveTarget: () => ({
      provider: { id: 'local' }, model: { id: 'mock', modalities: { input: ['text'] }, capabilities: {} },
    }),
    streamTurn: async ({ messages }: Parameters<MultiProtocolLlmClient['streamTurn']>[0]) => {
      calls.push(JSON.stringify(messages));
      return {
        text: '', toolCalls: calls.length === 1 ? [{
          id: 'read-status', name: 'inspect_node_artifact', argumentsJson: '{"nodeId":"db"}',
        }] : [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      };
    },
  } as unknown as MultiProtocolLlmClient;
  const service = new ChatOrchestratorService(
    tasks, graphs, client, { emit: vi.fn() }, undefined, new ToolRegistry(),
    { listPublic: () => [] } as unknown as LocalProviderStore, () => AppSettingsSchema.parse({}),
  );
  await service.sendMessage(task.id, { content: 'Please explain.', attachments: [] });
  expect(calls).toHaveLength(2);
  expect(calls.join(' ')).not.toContain('fixture-');
  const { content } = JSON.parse(calls[1]!).at(-1);
  expect(JSON.parse(content).toolSnapshot).toMatchObject({ status: 'ok', rowCount: 1 });
  expect(graph.nodes[0]!.toolSnapshot?.rows).toEqual([['fixture-row']]);
});
