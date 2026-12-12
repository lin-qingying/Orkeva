import {
  compileNodeContext,
  estimateTokens,
  extractEdgePayload,
  getDownstreamChain,
  wouldCreateCycle,
  type EventBusPort,
  type GraphRepository,
  type TaskRepository,
} from '@orkeva/core';
import type {
  Artifact,
  EdgePayloadMode,
  Graph,
  GraphEdge,
  GraphNode,
  NodeType,
  Run,
} from '@orkeva/shared';
import {
  EXPLORE_ARTIFACT,
  FIX_ARTIFACT,
  LIMITER_ARTIFACT,
  TESTS_ARTIFACT,
  VERIFY_FAIL_ARTIFACT,
  VERIFY_PASS_ARTIFACT,
} from './sample-artifacts.js';

interface TaskRuntime {
  generation: number;
  paused: boolean;
  pauseWaiters: Array<() => void>;
}

interface ScriptToolStep {
  tool: string;
  argsSummary: string;
  delayMs: number;
  durationMs: number;
  ok?: boolean;
  preview: string;
}

export class GraphService {
  private readonly runtimes = new Map<string, TaskRuntime>();
  private readonly graphCache = new Map<string, Graph>();
  private readonly runsCache = new Map<string, Record<string, Run>>();

  constructor(
    private readonly graphRepo: GraphRepository,
    private readonly taskRepo: TaskRepository,
    private readonly eventBus: EventBusPort,
  ) {}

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

  public pause(taskId: string): boolean {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    const rt = this.getRuntime(taskId);
    rt.paused = true;
    graph.status = 'paused';
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      graphMeta: { status: 'paused' },
    });
    return true;
  }

  public resume(taskId: string): boolean {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    const rt = this.getRuntime(taskId);
    rt.paused = false;
    graph.status = 'running';
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      graphMeta: { status: 'running' },
    });
    const waiters = rt.pauseWaiters.splice(0, rt.pauseWaiters.length);
    for (const w of waiters) w();
    return true;
  }

  public async planAndExecute(taskId: string, goal: string, repoPath: string, model = ''): Promise<void> {
    const rt = this.getRuntime(taskId);
    const gen = ++rt.generation;
    rt.paused = false;
    for (const w of rt.pauseWaiters.splice(0)) w();

    const now = Date.now();
    const graphId = `graph_${taskId}`;
    const graph: Graph = {
      id: graphId,
      taskId,
      title: goal.length > 32 ? `${goal.slice(0, 32)}…` : goal,
      repoPath,
      rootGoal: goal,
      status: 'running',
      nodes: [],
      edges: [],
      createdAt: now,
      updatedAt: now,
    };

    const runs: Record<string, Run> = {};
    this.graphCache.set(taskId, graph);
    this.runsCache.set(taskId, runs);

    const goalNode = this.makeNode({
      id: 'n_goal',
      type: 'goal',
      title: '顶层目标',
      prompt: goal,
      status: 'completed',
      position: { x: 40, y: 220 },
      config: { model, inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
      artifact: {
        summary: `任务目标：${goal}`,
        decisions: ['按最小改动范围拆分并行开发与自动化验证'],
        openQuestions: [],
        files: [],
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      },
      tokensUsed: estimateTokens(goal),
      durationMs: 0,
    });

    graph.nodes = [goalNode];
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId,
      timestamp: Date.now(),
      reset: true,
      graphMeta: { title: graph.title, repoPath, rootGoal: goal, status: 'running' },
      upsertNodes: [goalNode],
      upsertEdges: [],
    });

    if (!(await this.sleep(450, taskId, gen))) return;

    // 1. Explore Node
    const exploreNode = this.makeNode({
      id: 'n_explore',
      type: 'explore',
      title: '检索相关模块与架构',
      prompt: `定位与「${goal.slice(0, 24)}」相关的核心模块、接口路由与现有测试结构。`,
      status: 'pending',
      position: { x: 380, y: 220 },
      config: { model, inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 12000 },
      meta: { keyFileCount: 3 },
    });
    const eGoalExplore = this.makeEdge(graph, runs, 'e_goal_explore', 'n_goal', 'n_explore', 'summary');
    this.upsertDelta(taskId, graph, [exploreNode], [eGoalExplore]);

    if (!(await this.sleep(380, taskId, gen))) return;

    const okExplore = await this.executeNodeScript(taskId, gen, exploreNode.id, {
      thinkingChunks: [
        '正在扫描仓库目录，定位核心业务入口、现有中间件链与测试套件结构…',
        '已完成关键文件定位，提炼精炼结论与关键代码切片供下游并行实现。',
      ],
      tools: [
        { tool: 'list_files', argsSummary: 'src/api/auth/', delayMs: 240, durationMs: 38, preview: 'login.ts, logout.ts, refresh.ts (3 files)' },
        { tool: 'search_code', argsSummary: 'grep "POST /login" src/', delayMs: 320, durationMs: 56, preview: 'src/api/auth/login.ts:14 authRouter.post("/login", handleLogin)' },
        { tool: 'read_file', argsSummary: 'src/api/auth/login.ts:1-44', delayMs: 280, durationMs: 24, preview: '44 lines read · Express Router + authService' },
      ],
      artifact: EXPLORE_ARTIFACT,
      completionTokens: 486,
      finalStatus: 'completed',
    });
    if (!okExplore) return;
    if (!(await this.sleep(420, taskId, gen))) return;

    // 2. Two Parallel Code Nodes
    const codeA = this.makeNode({
      id: 'n_code_limiter',
      type: 'code',
      title: '实现滑动窗口限流中间件',
      prompt: '编写 createRateLimiter 中间件并挂载至登录路由，输出标准限流响应头。',
      status: 'pending',
      position: { x: 740, y: 90 },
      config: { model, inheritGoal: true, toolPermissions: 'workspace-write', budgetTokens: 16000 },
      meta: { branchLabel: 'Core Impl' },
    });
    const codeB = this.makeNode({
      id: 'n_code_tests',
      type: 'code',
      title: '编写限流单元测试套件',
      prompt: '基于 Vitest + Supertest 覆盖 429 阈值拦截、跨 IP 隔离与滑动窗口恢复。',
      status: 'pending',
      position: { x: 740, y: 340 },
      config: { model, inheritGoal: true, toolPermissions: 'workspace-write', budgetTokens: 16000 },
      meta: { branchLabel: 'Tests' },
    });
    const eExpA = this.makeEdge(graph, runs, 'e_explore_limiter', 'n_explore', 'n_code_limiter', 'files');
    const eExpB = this.makeEdge(graph, runs, 'e_explore_tests', 'n_explore', 'n_code_tests', 'summary');
    this.upsertDelta(taskId, graph, [codeA, codeB], [eExpA, eExpB]);

    if (!(await this.sleep(420, taskId, gen))) return;

    const [okA, okB] = await Promise.all([
      this.executeNodeScript(taskId, gen, codeA.id, {
        thinkingChunks: [
          '按客户端 IP 隔离滑动窗口时间戳队列，设计可配置 windowMs / maxRequests 接口…',
          '已写入 src/middleware/rateLimit.ts 并挂载至 POST /api/auth/login。',
        ],
        tools: [
          { tool: 'edit_file', argsSummary: 'create src/middleware/rateLimit.ts', delayMs: 360, durationMs: 112, preview: '+58 lines created' },
          { tool: 'edit_file', argsSummary: 'patch src/api/auth/login.ts', delayMs: 400, durationMs: 76, preview: '+10 -4 lines mounted middleware' },
        ],
        artifact: LIMITER_ARTIFACT,
        completionTokens: 892,
        finalStatus: 'completed',
      }),
      (async () => {
        if (!(await this.sleep(200, taskId, gen))) return false;
        return this.executeNodeScript(taskId, gen, codeB.id, {
          thinkingChunks: [
            '参考现有 tests/auth/login.test.ts 构造 Supertest 测试夹具…',
            '使用 vi.useFakeTimers() 精确覆盖 60s 窗口边界与跨 IP 隔离断言。',
          ],
          tools: [
            { tool: 'read_file', argsSummary: 'tests/auth/login.test.ts:1-30', delayMs: 280, durationMs: 21, preview: 'Vitest + Supertest fixture loaded' },
            { tool: 'edit_file', argsSummary: 'create tests/auth/rateLimit.test.ts', delayMs: 440, durationMs: 124, preview: '+56 lines · 3 test cases' },
          ],
          artifact: TESTS_ARTIFACT,
          completionTokens: 740,
          finalStatus: 'completed',
        });
      })(),
    ]);
    if (!okA || !okB) return;
    if (!(await this.sleep(460, taskId, gen))) return;

    // 3. Verify #1 -> Fails!
    const verify1 = this.makeNode({
      id: 'n_verify_1',
      type: 'verify',
      title: '运行单测与类型检查',
      prompt: '执行 Vitest 限流测试套件与 tsc --noEmit。',
      status: 'pending',
      position: { x: 1100, y: 220 },
      config: { model, inheritGoal: false, toolPermissions: 'workspace-write', budgetTokens: 12000 },
    });
    const eAV1 = this.makeEdge(graph, runs, 'e_limiter_v1', 'n_code_limiter', 'n_verify_1', 'diff');
    const eBV1 = this.makeEdge(graph, runs, 'e_tests_v1', 'n_code_tests', 'n_verify_1', 'diff');
    this.upsertDelta(taskId, graph, [verify1], [eAV1, eBV1]);

    if (!(await this.sleep(400, taskId, gen))) return;

    const okV1 = await this.executeNodeScript(taskId, gen, verify1.id, {
      thinkingChunks: [
        '接收到 2 份上游代码 Diff，启动 Vitest 执行认证与限流测试用例…',
        '检测到 1 项断言失败（第 6 次请求返回 200 而非 429），正在提炼精简报错上下文。',
      ],
      tools: [
        { tool: 'run_shell', argsSummary: 'pnpm test tests/auth/rateLimit.test.ts', delayMs: 460, durationMs: 418, ok: false, preview: 'FAIL: expected 200 to be 429 (1 failed | 5 passed)' },
      ],
      artifact: VERIFY_FAIL_ARTIFACT,
      completionTokens: 312,
      finalStatus: 'failed',
    });
    if (!okV1) return;
    if (!(await this.sleep(620, taskId, gen))) return;

    // 4. Self-Healing Fix Node via crimson error edge
    const fixNode = this.makeNode({
      id: 'n_fix',
      type: 'fix',
      title: '修复限流边界与 IP 回退',
      prompt: '依据单测报错堆栈修复 rateLimit.ts 阈值比较边界（>=）与 req.ip 回退链。',
      status: 'pending',
      position: { x: 1450, y: 220 },
      config: { model, inheritGoal: true, toolPermissions: 'workspace-write', budgetTokens: 14000 },
      meta: { triggerErrorFrom: 'n_verify_1' },
    });
    const eV1Fix = this.makeEdge(graph, runs, 'e_v1_fix', 'n_verify_1', 'n_fix', 'error');
    const eAFix = this.makeEdge(graph, runs, 'e_limiter_fix', 'n_code_limiter', 'n_fix', 'diff');
    this.upsertDelta(taskId, graph, [fixNode], [eV1Fix, eAFix]);

    if (!(await this.sleep(440, taskId, gen))) return;

    const okFix = await this.executeNodeScript(taskId, gen, fixNode.id, {
      thinkingChunks: [
        '仅聚焦 Verify 报错堆栈与限流器 Diff：定位到 hits.length > maxRequests 边界偏差与缺失 req.ip 回退…',
        '已修正为 >= 并补齐 X-Forwarded-For → req.ip → socket.remoteAddress 回退链。',
      ],
      tools: [
        { tool: 'read_file', argsSummary: 'src/middleware/rateLimit.ts:10-35', delayMs: 260, durationMs: 19, preview: 'Located off-by-one at line 22' },
        { tool: 'edit_file', argsSummary: 'patch src/middleware/rateLimit.ts', delayMs: 420, durationMs: 88, preview: '+11 -4 lines fixed' },
      ],
      artifact: FIX_ARTIFACT,
      completionTokens: 540,
      finalStatus: 'completed',
    });
    if (!okFix) return;
    if (!(await this.sleep(420, taskId, gen))) return;

    // 5. Re-Verify -> Emerald Green
    const verify2 = this.makeNode({
      id: 'n_verify_2',
      type: 'verify',
      title: '重新运行测试验证',
      prompt: '对修复后的限流中间件重跑 Vitest 与 TypeScript 完整检查。',
      status: 'pending',
      position: { x: 1800, y: 220 },
      config: { model, inheritGoal: false, toolPermissions: 'workspace-write', budgetTokens: 12000 },
    });
    const eFixV2 = this.makeEdge(graph, runs, 'e_fix_v2', 'n_fix', 'n_verify_2', 'diff');
    const eTestsV2 = this.makeEdge(graph, runs, 'e_tests_v2', 'n_code_tests', 'n_verify_2', 'summary');
    this.upsertDelta(taskId, graph, [verify2], [eFixV2, eTestsV2]);

    if (!(await this.sleep(400, taskId, gen))) return;

    const okV2 = await this.executeNodeScript(taskId, gen, verify2.id, {
      thinkingChunks: [
        '拉取 Fix 节点最新 Diff，重跑全量登录与限流测试套件…',
        '6/6 单元测试全部通过，tsc --noEmit 零错误，任务闭环完成。',
      ],
      tools: [
        { tool: 'run_shell', argsSummary: 'pnpm test tests/auth/rateLimit.test.ts', delayMs: 420, durationMs: 362, ok: true, preview: 'PASS · 6 passed (6) in 362ms' },
        { tool: 'run_shell', argsSummary: 'pnpm tsc --noEmit', delayMs: 280, durationMs: 260, ok: true, preview: '0 type errors' },
      ],
      artifact: VERIFY_PASS_ARTIFACT,
      completionTokens: 295,
      finalStatus: 'completed',
    });
    if (!okV2) return;

    graph.status = 'completed';
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId,
      timestamp: Date.now(),
      graphMeta: { status: 'completed' },
    });
  }

  // ==========================================================================
  // Graph-as-Context Interactive Mutations (Used by BOTH Canvas UI & Chat Assistant)
  // ==========================================================================

  public updateEdge(
    taskId: string,
    edgeId: string,
    patch: { payloadMode?: EdgePayloadMode; enabled?: boolean },
  ): GraphEdge | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const runs = this.getRuns(taskId);
    const edge = graph.edges.find((e) => e.id === edgeId);
    if (!edge) return null;

    if (patch.payloadMode) edge.payloadMode = patch.payloadMode;
    if (typeof patch.enabled === 'boolean') edge.enabled = patch.enabled;

    this.rehydrateEdge(graph, runs, edge);
    const updatedRuns = this.recompileTargetRun(graph, runs, edge.target);
    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, edge.target, true);

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    for (const r of updatedRuns) this.graphRepo.saveRun(graph.id, r);

    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertEdges: [edge],
      upsertNodes: staleNodes,
      upsertRuns: updatedRuns,
      staleEdgeIds,
    });

    if (edge.enabled !== false) {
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

    const [removed] = graph.edges.splice(idx, 1);
    const updatedRuns = removed ? this.recompileTargetRun(graph, runs, removed.target) : [];
    const { staleNodes, staleEdgeIds } = removed
      ? this.markSubgraphStale(graph, removed.target, true)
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
      upsertNodes: staleNodes,
      upsertRuns: updatedRuns,
      staleEdgeIds,
    });
    return removed ?? null;
  }

  public createEdge(
    taskId: string,
    source: string,
    target: string,
    payloadMode: EdgePayloadMode = 'summary',
  ): { edge: GraphEdge } | { error: string } {
    const graph = this.getGraph(taskId);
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

    const edge = this.makeEdge(
      graph,
      runs,
      `e_${source}_${target}_${Date.now().toString(36).slice(-4)}`,
      source,
      target,
      payloadMode,
    );
    graph.edges.push(edge);
    const updatedRuns = this.recompileTargetRun(graph, runs, target);
    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, target, true);

    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    for (const r of updatedRuns) this.graphRepo.saveRun(graph.id, r);

    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertEdges: [edge],
      upsertNodes: staleNodes,
      upsertRuns: updatedRuns,
      staleEdgeIds,
    });
    this.eventBus.emit({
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

  public updateNode(
    taskId: string,
    nodeId: string,
    patch: { title?: string; prompt?: string; model?: string },
  ): GraphNode | null {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return null;

    if (patch.title) node.title = patch.title;
    if (patch.prompt) node.prompt = patch.prompt;
    if (patch.model) node.config = { ...node.config, model: patch.model };

    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, nodeId, true);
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

  public async rerunNode(taskId: string, nodeId: string): Promise<boolean> {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    const runs = this.getRuns(taskId);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node || node.type === 'goal') return false;

    const rt = this.getRuntime(taskId);
    const gen = rt.generation;

    const { staleNodes, staleEdgeIds } = this.markSubgraphStale(graph, nodeId, false);
    if (staleNodes.length > 0 || staleEdgeIds.length > 0) {
      this.eventBus.emit({
        type: 'graph.patched',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        upsertNodes: staleNodes,
        staleEdgeIds,
      });
    }

    const compiled = compileNodeContext(graph, nodeId, runs);
    const note =
      compiled.slices.length > 0
        ? `按最新 ${compiled.slices.length} 条入边上下文（${compiled.totalTokens} tok）重新执行完成。`
        : '无上游入边，基于当前节点 Prompt 独立重跑完成。';

    const nextArtifact: Artifact = node.artifact
      ? {
          ...node.artifact,
          summary: `${node.artifact.summary.replace(/（已按最新入边重跑）$/, '')}（已按最新入边重跑）`,
        }
      : {
          summary: note,
          decisions: ['使用最新图拓扑编译的上下文'],
          openQuestions: [],
          files: [],
          filesChanged: 0,
          insertions: 0,
          deletions: 0,
        };

    await this.executeNodeScript(taskId, gen, nodeId, {
      thinkingChunks: [
        `重新编译 ${compiled.slices.length} 条上游连线上下文（${compiled.totalTokens} tokens）…`,
        note,
      ],
      tools: [
        {
          tool: node.type === 'verify' ? 'run_shell' : 'read_file',
          argsSummary: node.type === 'verify' ? 'pnpm test' : 'src/middleware/rateLimit.ts',
          delayMs: 320,
          durationMs: 168,
          ok: true,
          preview: node.type === 'verify' ? 'PASS · 6 passed (6)' : 'Context refreshed cleanly',
        },
      ],
      artifact: nextArtifact,
      completionTokens: 310,
      finalStatus: 'completed',
    });

    const outgoing = graph.edges.filter((e) => e.source === nodeId);
    for (const e of outgoing) this.rehydrateEdge(graph, runs, e);
    this.persistGraphAndTask(taskId, graph);
    if (outgoing.length > 0) {
      this.eventBus.emit({
        type: 'graph.patched',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        upsertEdges: outgoing,
      });
    }
    return true;
  }

  public async forkNode(taskId: string, nodeId: string, customPrompt?: string): Promise<GraphNode | null> {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const runs = this.getRuns(taskId);
    const source = graph.nodes.find((n) => n.id === nodeId);
    if (!source) return null;

    const suffix = Date.now().toString(36).slice(-3);
    const forkId = `${source.id}_fork_${suffix}`;
    const forkNode = this.makeNode({
      id: forkId,
      type: source.type === 'goal' ? 'code' : source.type,
      title: `${source.title} · 方案 B`,
      prompt: customPrompt?.trim() || `分叉并行探索替代方案：${source.prompt}`,
      status: 'pending',
      position: { x: source.position.x + 20, y: source.position.y + 190 },
      config: { ...source.config },
      meta: { branchLabel: 'Fork · Worktree B' },
    });

    const incoming = graph.edges.filter((e) => e.target === nodeId);
    const newEdges: GraphEdge[] =
      incoming.length > 0
        ? incoming.map((e, i) => this.makeEdge(graph, runs, `e_fork_${suffix}_${i}`, e.source, forkId, e.payloadMode))
        : [this.makeEdge(graph, runs, `e_fork_${suffix}_0`, nodeId, forkId, 'summary')];

    this.upsertDelta(taskId, graph, [forkNode], newEdges);

    const rt = this.getRuntime(taskId);
    const gen = rt.generation;
    void (async () => {
      if (!(await this.sleep(320, taskId, gen))) return;
      await this.executeNodeScript(taskId, gen, forkId, {
        thinkingChunks: [
          '在独立上下文分支（git worktree 隔离）中探索替代方案…',
          '实现令牌桶（Token Bucket）平滑限流策略并生成可对比 Diff。',
        ],
        tools: [
          { tool: 'edit_file', argsSummary: 'create src/middleware/tokenBucket.ts', delayMs: 380, durationMs: 108, preview: '+49 lines · Token Bucket alternative' },
        ],
        artifact: {
          summary:
            '方案 B（令牌桶）实现完成：支持短时突发配额并均匀补充令牌，可与主分支滑动窗口方案直接对比 Diff 并一键择优合入。',
          decisions: ['使用单调时钟按需补桶，无需后台定时轮询'],
          openQuestions: [],
          filesChanged: 1,
          insertions: 49,
          deletions: 0,
          gitCheckpoint: `ckpt-fork-${suffix}`,
          files: [{ path: 'src/middleware/tokenBucket.ts', lineRange: '1-49', additions: 49, deletions: 0, role: 'created' }],
          diff: `diff --git a/src/middleware/tokenBucket.ts b/src/middleware/tokenBucket.ts
new file mode 100644
index 0000000..4e9a210
--- /dev/null
+++ b/src/middleware/tokenBucket.ts
@@ -0,0 +1,18 @@
+export interface TokenBucketOptions {
+  capacity: number;
+  refillPerSecond: number;
+}
+
+export function createTokenBucketLimiter(opts: TokenBucketOptions) {
+  const state = new Map<string, { tokens: number; lastRefill: number }>();
+  return (ip: string, now = Date.now()) => {
+    const entry = state.get(ip) ?? { tokens: opts.capacity, lastRefill: now };
+    const elapsedSec = Math.max(0, (now - entry.lastRefill) / 1000);
+    const nextTokens = Math.min(opts.capacity, entry.tokens + elapsedSec * opts.refillPerSecond);
+    if (nextTokens < 1) return { allowed: false, remaining: 0 };
+    state.set(ip, { tokens: nextTokens - 1, lastRefill: now });
+    return { allowed: true, remaining: Math.floor(nextTokens - 1) };
+  };
+}`,
        },
        completionTokens: 510,
        finalStatus: 'completed',
      });
    })();

    return forkNode;
  }

  public async appendNode(
    taskId: string,
    parentNodeId: string,
    input: { title: string; prompt: string; type: NodeType; payloadMode: EdgePayloadMode },
  ): Promise<GraphNode | null> {
    const graph = this.getGraph(taskId);
    if (!graph) return null;
    const runs = this.getRuns(taskId);
    const parent = graph.nodes.find((n) => n.id === parentNodeId);
    if (!parent) return null;

    const suffix = Date.now().toString(36).slice(-4);
    const nodeId = `n_step_${suffix}`;
    const newNode = this.makeNode({
      id: nodeId,
      type: input.type,
      title: input.title,
      prompt: input.prompt,
      status: 'pending',
      position: { x: parent.position.x + 350, y: parent.position.y + 30 },
    });
    const newEdge = this.makeEdge(graph, runs, `e_${parentNodeId}_${nodeId}`, parentNodeId, nodeId, input.payloadMode);
    this.upsertDelta(taskId, graph, [newNode], [newEdge]);

    const rt = this.getRuntime(taskId);
    const gen = rt.generation;
    void (async () => {
      if (!(await this.sleep(320, taskId, gen))) return;
      await this.executeNodeScript(taskId, gen, nodeId, {
        thinkingChunks: [
          `已沿入边接收「${parent.title}」的 ${input.payloadMode} 上下文，开始执行任务…`,
          `已完成「${input.title}」并产出结构化摘要。`,
        ],
        tools: [
          {
            tool: input.type === 'verify' ? 'run_shell' : input.type === 'explore' ? 'search_code' : 'edit_file',
            argsSummary: input.title.slice(0, 32),
            delayMs: 360,
            durationMs: 96,
            preview: 'Executed node step successfully',
          },
        ],
        artifact: {
          summary: `已完成节点「${input.title}」：基于上游 ${input.payloadMode} 载荷交付结果。`,
          decisions: [`响应指令：${input.prompt}`],
          openQuestions: [],
          files: [],
          filesChanged: input.type === 'code' ? 1 : 0,
          insertions: input.type === 'code' ? 18 : 0,
          deletions: input.type === 'code' ? 2 : 0,
        },
        completionTokens: 280,
        finalStatus: 'completed',
      });
    })();

    return newNode;
  }

  public resolveGuard(taskId: string, nodeId: string, approved: boolean): boolean {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return false;
    node.guardRequest = undefined;
    node.status = approved ? 'completed' : 'stale';
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertNodes: [node],
    });
    return true;
  }

  // ==========================================================================
  // Internal Execution Helpers
  // ==========================================================================

  private async executeNodeScript(
    taskId: string,
    gen: number,
    nodeId: string,
    script: {
      thinkingChunks: string[];
      tools: ScriptToolStep[];
      artifact: Artifact;
      completionTokens: number;
      finalStatus: 'completed' | 'failed';
    },
  ): Promise<boolean> {
    const graph = this.getGraph(taskId);
    if (!graph) return false;
    const runs = this.getRuns(taskId);
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return false;

    const startedAt = Date.now();
    const runId = `run_${nodeId}_${startedAt.toString(36).slice(-4)}`;

    const incoming = graph.edges.filter((e) => e.target === nodeId && e.enabled !== false);
    for (const edge of incoming) {
      this.rehydrateEdge(graph, runs, edge);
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
    if (incoming.length > 0) {
      this.eventBus.emit({
        type: 'graph.patched',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        upsertEdges: incoming,
      });
    }

    if (!(await this.sleep(320, taskId, gen))) return false;

    const compiledContext = compileNodeContext(graph, nodeId, runs);
    const run: Run = {
      id: runId,
      nodeId,
      status: 'running',
      compiledContext,
      steps: [],
      output: '',
      usage: {
        promptTokens: compiledContext.totalTokens + 240,
        completionTokens: 0,
        totalTokens: compiledContext.totalTokens + 240,
      },
      startedAt,
    };
    runs[runId] = run;
    this.graphRepo.saveRun(graph.id, run);

    node.status = 'running';
    node.latestRunId = runId;
    node.activeTools = [];
    node.completedTools = [];
    node.streamPreview = '';
    node.streamKind = 'thinking';
    node.guardRequest = undefined;
    this.persistGraphAndTask(taskId, graph);

    this.eventBus.emit({
      type: 'node.state',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      nodeId,
      status: 'running',
      runId,
      run,
    });

    if (script.thinkingChunks[0]) {
      if (!(await this.streamText(taskId, graph, gen, node, run, 'thinking', script.thinkingChunks[0]))) {
        return false;
      }
    }

    for (let i = 0; i < script.tools.length; i++) {
      const step = script.tools[i]!;
      if (!(await this.sleep(step.delayMs, taskId, gen))) return false;

      const callId = `call_${nodeId}_${i}_${Date.now().toString(36).slice(-3)}`;
      const toolTs = Date.now();
      node.activeTools = [...node.activeTools, { callId, tool: step.tool, argsSummary: step.argsSummary, startedAt: toolTs }];
      run.steps.push({
        id: `step_${callId}`,
        kind: 'tool',
        callId,
        tool: step.tool,
        argsSummary: step.argsSummary,
        status: 'running',
        timestamp: toolTs,
      });
      this.eventBus.emit({
        type: 'tool.call',
        taskId,
        graphId: graph.id,
        timestamp: toolTs,
        nodeId,
        runId,
        callId,
        tool: step.tool,
        argsSummary: step.argsSummary,
      });

      if (!(await this.sleep(Math.max(320, step.durationMs * 1.8), taskId, gen))) return false;

      const ok = step.ok ?? true;
      node.activeTools = node.activeTools.filter((t) => t.callId !== callId);
      node.completedTools = [
        ...node.completedTools,
        { callId, tool: step.tool, argsSummary: step.argsSummary, ok, durationMs: step.durationMs, preview: step.preview },
      ];
      const runStep = run.steps.find((s) => s.kind === 'tool' && s.callId === callId);
      if (runStep && runStep.kind === 'tool') {
        runStep.status = ok ? 'ok' : 'error';
        runStep.durationMs = step.durationMs;
        runStep.preview = step.preview;
      }
      this.eventBus.emit({
        type: 'tool.result',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        nodeId,
        runId,
        callId,
        ok,
        durationMs: step.durationMs,
        preview: step.preview,
      });
    }

    if (script.thinkingChunks[1]) {
      if (!(await this.streamText(taskId, graph, gen, node, run, 'text', script.thinkingChunks[1]))) {
        return false;
      }
    }

    if (!(await this.sleep(200, taskId, gen))) return false;

    const endedAt = Date.now();
    const durationMs = endedAt - startedAt;
    const totalTokens = run.usage.promptTokens + script.completionTokens;

    node.artifact = script.artifact;
    node.status = script.finalStatus;
    node.durationMs = durationMs;
    node.tokensUsed = totalTokens;
    node.activeTools = [];

    run.artifact = script.artifact;
    run.status = script.finalStatus;
    run.output = script.artifact.summary;
    run.endedAt = endedAt;
    run.usage = {
      promptTokens: run.usage.promptTokens,
      completionTokens: script.completionTokens,
      totalTokens,
    };

    this.graphRepo.saveRun(graph.id, run);
    this.persistGraphAndTask(taskId, graph);

    this.eventBus.emit({
      type: 'artifact.ready',
      taskId,
      graphId: graph.id,
      timestamp: endedAt,
      nodeId,
      runId,
      summary: script.artifact.summary,
      filesChanged: script.artifact.filesChanged,
      insertions: script.artifact.insertions,
      deletions: script.artifact.deletions,
      artifact: script.artifact,
    });
    this.eventBus.emit({
      type: 'node.state',
      taskId,
      graphId: graph.id,
      timestamp: endedAt,
      nodeId,
      status: script.finalStatus,
      runId,
      run,
      durationMs,
      tokensUsed: totalTokens,
    });
    return true;
  }

  private async streamText(
    taskId: string,
    graph: Graph,
    gen: number,
    node: GraphNode,
    run: Run,
    kind: 'thinking' | 'text',
    fullText: string,
  ): Promise<boolean> {
    const step = { id: `step_${kind}_${Date.now().toString(36)}`, kind, content: '', timestamp: Date.now() };
    run.steps.push(step);
    node.streamKind = kind;
    node.streamPreview = '';

    const chunkSize = Math.max(12, Math.ceil(fullText.length / 4));
    for (let offset = 0; offset < fullText.length; offset += chunkSize) {
      const delta = fullText.slice(offset, offset + chunkSize);
      step.content += delta;
      node.streamPreview = (node.streamPreview ?? '') + delta;
      this.eventBus.emit({
        type: 'node.stream',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        nodeId: node.id,
        runId: run.id,
        kind,
        delta,
      });
      if (!(await this.sleep(100, taskId, gen))) return false;
    }
    return true;
  }

  private upsertDelta(taskId: string, graph: Graph, nodes: GraphNode[], edges: GraphEdge[]) {
    const runs = this.getRuns(taskId);
    for (const n of nodes) {
      const idx = graph.nodes.findIndex((x) => x.id === n.id);
      if (idx >= 0) graph.nodes[idx] = n;
      else graph.nodes.push(n);
    }
    for (const e of edges) {
      this.rehydrateEdge(graph, runs, e);
      const idx = graph.edges.findIndex((x) => x.id === e.id);
      if (idx >= 0) graph.edges[idx] = e;
      else graph.edges.push(e);
    }
    graph.updatedAt = Date.now();
    this.persistGraphAndTask(taskId, graph);
    this.eventBus.emit({
      type: 'graph.patched',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      upsertNodes: nodes,
      upsertEdges: edges,
    });
  }

  private persistGraphAndTask(taskId: string, graph: Graph) {
    this.graphRepo.saveGraph(graph);
    const task = this.taskRepo.getById(taskId);
    if (task) {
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
  }

  private rehydrateEdge(graph: Graph, runs: Record<string, Run>, edge: GraphEdge) {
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
    const compiledContext = compileNodeContext(graph, targetNodeId, runs);
    const existing = target.latestRunId ? runs[target.latestRunId] : undefined;
    if (existing) {
      existing.compiledContext = compiledContext;
      return [existing];
    }
    const previewRunId = `run_preview_${targetNodeId}`;
    const previewRun: Run = {
      id: previewRunId,
      nodeId: targetNodeId,
      status: target.status,
      compiledContext,
      steps: [],
      output: target.artifact?.summary ?? '',
      artifact: target.artifact,
      usage: { promptTokens: compiledContext.totalTokens, completionTokens: 0, totalTokens: compiledContext.totalTokens },
      startedAt: Date.now(),
    };
    runs[previewRunId] = previewRun;
    target.latestRunId = previewRunId;
    return [previewRun];
  }

  private markSubgraphStale(graph: Graph, startNodeId: string, includeStart: boolean) {
    const downstream = getDownstreamChain(graph.edges, startNodeId);
    const staleIds = new Set<string>(downstream.nodeIds);
    if (includeStart) staleIds.add(startNodeId);
    const staleNodes: GraphNode[] = [];
    for (const id of staleIds) {
      const node = graph.nodes.find((n) => n.id === id);
      if (node && (node.status === 'completed' || node.status === 'failed')) {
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
      config: { model: '', inheritGoal: true, toolPermissions: 'workspace-write', budgetTokens: 16000 },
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
  ): GraphEdge {
    const edge: GraphEdge = { id, source, target, payloadMode, tokenEstimate: 0, enabled: true };
    this.rehydrateEdge(graph, runs, edge);
    return edge;
  }

  private getRuntime(taskId: string): TaskRuntime {
    let rt = this.runtimes.get(taskId);
    if (!rt) {
      rt = { generation: 0, paused: false, pauseWaiters: [] };
      this.runtimes.set(taskId, rt);
    }
    return rt;
  }

  private async sleep(ms: number, taskId: string, gen: number): Promise<boolean> {
    const rt = this.getRuntime(taskId);
    if (gen !== rt.generation) return false;
    await new Promise<void>((r) => setTimeout(r, ms));
    while (rt.paused && gen === rt.generation) {
      await new Promise<void>((r) => rt.pauseWaiters.push(r));
    }
    return gen === rt.generation;
  }
}
