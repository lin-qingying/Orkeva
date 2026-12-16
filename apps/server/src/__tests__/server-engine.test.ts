import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildUnifiedFileDiff } from '../engine/diff-utils.js';
import { validateAssistantModelChoice, type CandidateModelProfile } from '../engine/model-routing.js';
import { computeLocalPlacement } from '../engine/spatial-placement.js';
import type { WaveScheduler } from '../engine/wave-scheduler.js';
import { LocalWorkspaceFs } from '../infrastructure/fs/workspace-fs.js';
import {
  buildAnthropicMessages,
  buildGeminiContents,
  computeTurnCostUsd,
  isOpenAiReasoningModel,
  sanitizeSchemaForGemini,
  type LlmMessage,
  type ResolvedModelTarget,
} from '../infrastructure/llm/llm-client.js';
import { zodToJsonSchema } from '../infrastructure/llm/zod-schema.js';
import { editFileTool } from '../infrastructure/tools/edit-tools.js';
import { executeDatabaseToolNode } from '../infrastructure/tools/live-tool-runtime.js';
import { GraphService } from '../services/graph-service.js';
import {
  buildModelsListUrl,
  normalizeProtocolBaseUrl,
} from '../infrastructure/providers/url-normalizer.js';
import {
  globToRegExp,
  OutsideWorkspaceError,
  resolveWorkspacePath,
} from '../infrastructure/tools/path-guard.js';

describe('path-guard', () => {
  it('resolves paths inside repo and rejects escaping paths unless allowOutside is true', () => {
    const repo = path.resolve('tmp-orkeva-workspace');
    const inside = resolveWorkspacePath(repo, 'src/index.ts');
    expect(inside.relPath).toBe('src/index.ts');

    expect(() => resolveWorkspacePath(repo, '../outside.txt')).toThrow(OutsideWorkspaceError);

    const allowed = resolveWorkspacePath(repo, '../outside.txt', true);
    expect(allowed.absPath).toContain('outside.txt');
  });

  it('converts glob patterns accurately', () => {
    const re = globToRegExp('src/**/*.test.ts');
    expect(re.test('src/a/b/foo.test.ts')).toBe(true);
    expect(re.test('src/foo.test.ts')).toBe(true);
    expect(re.test('src/foo.ts')).toBe(false);
  });
});

describe('url-normalizer', () => {
  it('strips full endpoint suffixes cleanly across all protocols', () => {
    expect(normalizeProtocolBaseUrl('chat', 'https://api.openai.com/v1/chat/completions/')).toBe(
      'https://api.openai.com/v1',
    );
    expect(normalizeProtocolBaseUrl('responses', 'https://api.openai.com/v1/responses')).toBe(
      'https://api.openai.com/v1',
    );
    expect(normalizeProtocolBaseUrl('anthropic', 'https://api.anthropic.com/v1/messages')).toBe(
      'https://api.anthropic.com',
    );
    expect(
      normalizeProtocolBaseUrl('gemini', 'https://generativelanguage.googleapis.com/v1beta/models'),
    ).toBe('https://generativelanguage.googleapis.com/v1beta');
  });

  it('builds models list URLs for each protocol', () => {
    expect(buildModelsListUrl('chat', 'https://api.openai.com/v1', 'sk-1')).toBe(
      'https://api.openai.com/v1/models',
    );
    expect(buildModelsListUrl('anthropic', 'https://api.anthropic.com', 'sk-ant')).toBe(
      'https://api.anthropic.com/v1/models',
    );
    expect(buildModelsListUrl('gemini', 'https://generativelanguage.googleapis.com', 'gkey')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models?key=gkey',
    );
  });
});

describe('zodToJsonSchema', () => {
  it('converts objects, enums, arrays, defaults, and optionals accurately', () => {
    const schema = z.object({
      path: z.string(),
      mode: z.enum(['literal', 'regex']).default('literal'),
      limit: z.number().optional(),
      tags: z.array(z.string()),
    });
    const json = zodToJsonSchema(schema);
    expect(json.type).toBe('object');
    expect(json.required).toEqual(['path', 'tags']);
    const props = json.properties as Record<string, Record<string, unknown>>;
    expect(props.mode).toEqual({ type: 'string', enum: ['literal', 'regex'], default: 'literal' });
    expect(props.tags).toEqual({ type: 'array', items: { type: 'string' } });
  });
});

describe('buildUnifiedFileDiff', () => {
  it('generates valid unified diffs for created, modified, deleted, and unchanged files', () => {
    // 1. Newly created untracked file
    const created = buildUnifiedFileDiff('src/new-file.ts', null, 'export const a = 1;\nexport const b = 2;\n');
    expect(created).not.toBeNull();
    expect(created?.file.role).toBe('created');
    expect(created?.insertions).toBe(2);
    expect(created?.deletions).toBe(0);
    expect(created?.patch).toContain('new file mode 100644');
    expect(created?.patch).toContain('+export const a = 1;');

    // 2. Modified file
    const modified = buildUnifiedFileDiff(
      'src/app.ts',
      'line1\nline2\nline3\n',
      'line1\nline2-edited\nline3\nline4\n',
    );
    expect(modified).not.toBeNull();
    expect(modified?.file.role).toBe('modified');
    expect(modified?.insertions).toBe(2);
    expect(modified?.deletions).toBe(1);
    expect(modified?.patch).toContain('-line2');
    expect(modified?.patch).toContain('+line2-edited');
    expect(modified?.patch).toContain('+line4');

    // 3. Deleted file
    const deleted = buildUnifiedFileDiff('src/old.ts', 'gone\n', null);
    expect(deleted?.file.role).toBe('deleted');
    expect(deleted?.deletions).toBe(1);
    expect(deleted?.patch).toContain('deleted file mode 100644');

    // 4. Identical content -> null
    expect(buildUnifiedFileDiff('src/same.ts', 'hello\n', 'hello\n')).toBeNull();
  });
});

describe('computeTurnCostUsd', () => {
  it('computes accurate USD cost with provider priceRate and CNY conversion', () => {
    const baseTarget = {
      provider: { priceRate: 1 },
      model: {
        pricing: { input: 3, output: 15, currency: 'USD', source: 'catalog', overridden: false },
      },
    } as unknown as ResolvedModelTarget;

    // 100k input @ $3/1M = $0.30, 10k output @ $15/1M = $0.15 => $0.45
    expect(computeTurnCostUsd({ promptTokens: 100_000, completionTokens: 10_000 }, baseTarget)).toBe(0.45);

    const halfRateTarget = {
      provider: { priceRate: 0.5 },
      model: {
        pricing: { input: 3, output: 15, currency: 'USD', source: 'catalog', overridden: false },
      },
    } as unknown as ResolvedModelTarget;
    expect(computeTurnCostUsd({ promptTokens: 100_000, completionTokens: 10_000 }, halfRateTarget)).toBe(
      0.225,
    );
  });
});

describe('multi-protocol LLM message & schema formatting', () => {
  const multiToolMsgs: LlmMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'inspect files' },
    {
      role: 'assistant',
      content: 'reading two files',
      toolCalls: [
        { id: 'tc1', name: 'read_file', argumentsJson: '{"path":"a.ts"}' },
        { id: 'tc2', name: 'read_file', argumentsJson: '{"path":"b.ts"}' },
      ],
    },
    { role: 'tool', toolCallId: 'tc1', toolName: 'read_file', content: 'content A' },
    { role: 'tool', toolCallId: 'tc2', toolName: 'read_file', content: 'content B' },
  ];

  it('merges consecutive tool_result blocks into a single user turn for Anthropic', () => {
    const wire = buildAnthropicMessages(multiToolMsgs);
    expect(wire.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const toolTurn = wire[2]!.content as Array<{ type: string; tool_use_id: string }>;
    expect(toolTurn).toHaveLength(2);
    expect(toolTurn[0]?.tool_use_id).toBe('tc1');
    expect(toolTurn[1]?.tool_use_id).toBe('tc2');
  });

  it('merges consecutive functionResponse parts and strips unsupported schema keys for Gemini', () => {
    const contents = buildGeminiContents(multiToolMsgs);
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[2]!.parts).toHaveLength(2);

    const sanitized = sanitizeSchemaForGemini({
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string', default: 'summary' },
        nested: { type: 'array', items: { type: 'string', default: 'x' } },
      },
    });
    expect(sanitized.additionalProperties).toBeUndefined();
    const props = sanitized.properties as Record<string, Record<string, unknown>>;
    expect(props.mode?.default).toBeUndefined();
    expect((props.nested?.items as Record<string, unknown>)?.default).toBeUndefined();
  });

  it('identifies OpenAI reasoning models requiring max_completion_tokens', () => {
    expect(isOpenAiReasoningModel('o1')).toBe(true);
    expect(isOpenAiReasoningModel('o3-mini')).toBe(true);
    expect(isOpenAiReasoningModel('openai/o4-mini')).toBe(true);
    expect(isOpenAiReasoningModel('gpt-5')).toBe(true);
    expect(isOpenAiReasoningModel('gpt-4o')).toBe(false);
    expect(isOpenAiReasoningModel('claude-sonnet-4-20250514')).toBe(false);
  });
});

describe('LocalWorkspaceFs security containment', () => {
  it('blocks sibling-prefix path traversal in readFileSnippet and listDirectory', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-sec-'));
    const repoDir = path.join(tmpBase, 'app');
    const siblingDir = path.join(tmpBase, 'app-secret');
    try {
      await fs.mkdir(repoDir, { recursive: true });
      await fs.mkdir(siblingDir, { recursive: true });
      await fs.writeFile(path.join(repoDir, 'ok.txt'), 'safe', 'utf8');
      await fs.writeFile(path.join(siblingDir, 'leak.txt'), 'SECRET', 'utf8');

      const fsPort = new LocalWorkspaceFs();
      expect(await fsPort.readFileSnippet(repoDir, 'ok.txt')).toBe('safe');
      expect(await fsPort.readFileSnippet(repoDir, '../app-secret/leak.txt')).toBeNull();
      await expect(fsPort.listDirectory(repoDir, '../app-secret')).rejects.toThrow();
    } finally {
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  });
});

describe('GraphService cascade rerun & project context hydration', () => {
  it('promotes downstream nodes to pending on rerunNode and passes project instructions & defaultModel', async () => {
    const graph = {
      id: 'g_1',
      taskId: 't_1',
      title: 'Test',
      repoPath: process.cwd(),
      rootGoal: 'Build feature',
      status: 'completed' as const,
      nodes: [
        {
          id: 'n_goal',
          type: 'goal' as const,
          title: 'Goal',
          prompt: 'Build feature',
          status: 'completed' as const,
          position: { x: 0, y: 0 },
          config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only' as const, budgetTokens: 8000 },
          activeTools: [],
          completedTools: [],
          tokensUsed: 0,
        },
        {
          id: 'n_code',
          type: 'code' as const,
          title: 'Code',
          prompt: 'Write code',
          status: 'completed' as const,
          position: { x: 200, y: 0 },
          config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'workspace-write' as const, budgetTokens: 8000 },
          activeTools: [],
          completedTools: [],
          tokensUsed: 0,
        },
        {
          id: 'n_verify',
          type: 'verify' as const,
          title: 'Verify',
          prompt: 'Run tests',
          status: 'completed' as const,
          position: { x: 400, y: 0 },
          config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'workspace-write' as const, budgetTokens: 8000 },
          activeTools: [],
          completedTools: [],
          tokensUsed: 0,
        },
      ],
      edges: [
        { id: 'e1', source: 'n_goal', target: 'n_code', edgeKind: 'context' as const, payloadMode: 'summary' as const, tokenEstimate: 10, enabled: true },
        { id: 'e2', source: 'n_code', target: 'n_verify', edgeKind: 'context' as const, payloadMode: 'diff' as const, tokenEstimate: 10, enabled: true },
      ],
      createdAt: 1,
      updatedAt: 1,
    };

    const runWaveLoop = vi.fn().mockResolvedValue(undefined);
    const service = new GraphService(
      {
        getByTaskId: () => graph,
        saveGraph: () => {},
        listRuns: () => ({}),
        saveRun: () => {},
        deleteByTaskId: () => {},
      },
      {
        list: () => [],
        getById: () => ({
          id: 't_1',
          projectId: 'p_1',
          title: 'Task',
          status: 'completed',
          pinned: false,
          archived: false,
          nodeCount: 3,
          hasGraph: true,
          model: '',
          createdAt: 1,
          updatedAt: 1,
        }),
        save: () => {},
        delete: () => true,
        listMessages: () => [],
        appendMessage: () => {},
      },
      { emit: () => {} },
      { runWaveLoop } as unknown as WaveScheduler,
      () => ({ canvas: { defaultNodeBudgetTokens: 16000 } }) as never,
      undefined,
      undefined,
      {
        list: () => [],
        getById: () => ({
          id: 'p_1',
          name: 'Proj',
          repoPath: process.cwd(),
          description: '',
          instructions: 'Always use strict TypeScript',
          pinnedFiles: [],
          defaultModel: 'openai/gpt-4o',
          detectedDocs: [],
          taskCount: 1,
          createdAt: 1,
          updatedAt: 1,
        }),
        getByRepoPath: () => null,
        save: () => {},
        delete: () => true,
      },
    );

    const ok = await service.rerunNode('t_1', 'n_code');
    expect(ok).toBe(true);
    expect(graph.nodes.find((n) => n.id === 'n_code')?.status).toBe('pending');
    expect(graph.nodes.find((n) => n.id === 'n_verify')?.status).toBe('pending');
    expect(runWaveLoop).toHaveBeenCalledWith(
      't_1',
      graph,
      expect.any(Object),
      'Always use strict TypeScript',
      'openai/gpt-4o',
    );
  });

  it('enforces smart model routing whitelist & supports collision-free spatial placement and live SQLite tool execution', async () => {
    const candidates: CandidateModelProfile[] = [
      {
        ref: 'openai/gpt-5',
        providerName: 'OpenAI',
        modelId: 'gpt-5',
        modalitiesIn: ['text', 'image'],
        modalitiesOut: ['text'],
        reasoning: true,
        supportedEfforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium',
        toolCall: true,
      },
    ];
    expect(validateAssistantModelChoice('openai/gpt-5', 'high', candidates, true)).toEqual({
      model: 'openai/gpt-5',
      reasoningEffort: 'high',
    });
    // Hallucinated model rejected safely
    expect(validateAssistantModelChoice('fake/model', 'ultra', candidates, true)).toEqual({
      model: '',
      reasoningEffort: '',
    });
    // Unsupported effort falls back to defaultEffort
    expect(validateAssistantModelChoice('openai/gpt-5', 'ultra', candidates, true)).toEqual({
      model: 'openai/gpt-5',
      reasoningEffort: 'medium',
    });

    // Collision-free satellite placement
    const anchor = {
      id: 'n1',
      type: 'write' as const,
      title: 'A',
      prompt: '',
      status: 'completed' as const,
      position: { x: 100, y: 200 },
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only' as const, budgetTokens: 8000 },
      activeTools: [],
      completedTools: [],
      tokensUsed: 0,
    };
    const satPos = computeLocalPlacement({ existingNodes: [anchor], anchorNodes: [anchor], hint: 'satellite' });
    expect(satPos.y).not.toBe(anchor.position.y);

    // Live SQLite database tool node runtime
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-dbtool-'));
    const dbFile = path.join(tmpDir, 'sample.db');
    try {
      const db = new DatabaseSync(dbFile);
      try {
        db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES (1, 'alpha'), (2, 'beta');");
      } finally {
        db.close();
      }

      const snap = executeDatabaseToolNode(
        { toolKind: 'database', dbPath: dbFile, sql: 'SELECT id, name FROM items ORDER BY id;' },
        tmpDir,
        dbFile,
      );
      expect(snap.status).toBe('ok');
      expect(snap.tables?.map((t) => t.name)).toContain('items');
      expect(snap.columns).toEqual(['id', 'name']);
      expect(snap.rows).toEqual([
        [1, 'alpha'],
        [2, 'beta'],
      ]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('guards internal default DB as read-only and blocks escaping dbPath', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-dbguard-'));
    const internalDb = path.join(tmpDir, 'orkeva.db');
    try {
      const db = new DatabaseSync(internalDb);
      try {
        db.exec("CREATE TABLE secrets (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO secrets VALUES (1, 'safe');");
      } finally {
        db.close();
      }

      // Default DB (empty dbPath) must refuse writes (readOnly: true)
      const writeSnap = executeDatabaseToolNode(
        { toolKind: 'database', sql: 'DROP TABLE secrets;' },
        tmpDir,
        internalDb,
      );
      expect(writeSnap.status).toBe('error');

      // Escaping dbPath must return structured error instead of throwing uncaught
      const escapeSnap = executeDatabaseToolNode(
        { toolKind: 'database', dbPath: '../outside.db', sql: 'SELECT 1;' },
        tmpDir,
        internalDb,
      );
      expect(escapeSnap.status).toBe('error');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('edit_file preserves special replacement tokens ($&, $$, $\') without corruption', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-edit-'));
    const file = path.join(tmpDir, 'sample.ts');
    try {
      await fs.writeFile(file, 'const x = oldExpr;\n', 'utf8');
      const res = await editFileTool.execute(
        editFileTool.inputSchema.parse({
          path: 'sample.ts',
          target: 'oldExpr',
          replacement: "str.replace(/[.*+?]/g, '\\\\$&') + '$$'",
        }),
        { repoPath: tmpDir },
      );
      expect(res.ok).not.toBe(false);
      const updated = await fs.readFile(file, 'utf8');
      expect(updated).toBe("const x = str.replace(/[.*+?]/g, '\\\\$&') + '$$';\n");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('sanitizes leading/consecutive assistant turns and encodes multimodal images for Anthropic & Gemini', () => {
    const msgs: LlmMessage[] = [
      { role: 'assistant', content: 'Leading assistant turn from slice' },
      {
        role: 'user',
        content: 'Inspect this screenshot',
        images: [{ mimeType: 'image/png', base64: 'AAAA', label: 'shot.png' }],
      },
      { role: 'assistant', content: 'First assistant block' },
      { role: 'assistant', content: 'Second consecutive assistant block' },
    ];

    const anth = buildAnthropicMessages(msgs);
    expect(anth[0]?.role).toBe('user');
    expect(anth).toHaveLength(2);
    expect(Array.isArray(anth[0]?.content)).toBe(true);
    expect(JSON.stringify(anth[0]?.content)).toContain('"type":"image"');
    expect(anth[1]?.role).toBe('assistant');
    expect(Array.isArray(anth[1]?.content)).toBe(true);

    const gem = buildGeminiContents(msgs);
    expect(gem[0]?.role).toBe('user');
    expect(gem).toHaveLength(2);
    expect(JSON.stringify(gem[0]?.parts)).toContain('"inlineData"');
    expect(gem[1]?.role).toBe('model');
    expect(gem[1]?.parts).toHaveLength(2);
  });

  it('resolveWorkspacePath accepts children inside drive/filesystem root', () => {
    const root = path.parse(process.cwd()).root;
    const child = path.join(root, 'sample-dir', 'file.ts');
    const resolved = resolveWorkspacePath(root, child);
    expect(resolved.absPath.toLowerCase()).toBe(path.resolve(child).toLowerCase());
  });

  it('preserves Anthropic thinking blocks with signatures ahead of tool_use blocks across multi-turn tool calls', () => {
    const msgs: LlmMessage[] = [
      { role: 'user', content: 'Analyze bug' },
      {
        role: 'assistant',
        content: 'Let me inspect',
        thinkingBlocks: [
          { type: 'thinking', thinking: 'step 1 reasoning', signature: 'sig_abc123' },
          { type: 'redacted_thinking', data: 'opaque_xyz' },
        ],
        toolCalls: [{ id: 'tu_1', name: 'read_file', argumentsJson: '{"path":"a.ts"}' }],
      },
      { role: 'tool', toolCallId: 'tu_1', toolName: 'read_file', content: 'ok' },
    ];
    const wire = buildAnthropicMessages(msgs);
    expect(wire).toHaveLength(3);
    const assistantBlocks = wire[1]?.content as Array<Record<string, unknown>>;
    expect(assistantBlocks[0]).toEqual({
      type: 'thinking',
      thinking: 'step 1 reasoning',
      signature: 'sig_abc123',
    });
    expect(assistantBlocks[1]).toEqual({
      type: 'redacted_thinking',
      data: 'opaque_xyz',
    });
    expect(assistantBlocks[2]).toEqual({ type: 'text', text: 'Let me inspect' });
    expect(assistantBlocks[3]?.type).toBe('tool_use');
  });
});
