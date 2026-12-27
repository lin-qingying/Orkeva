import { Hono } from 'hono';
import { NodeRunner } from './engine/node-runner.js';
import { WaveScheduler } from './engine/wave-scheduler.js';
import { LocalAssetStore } from './infrastructure/assets/asset-store.js';
import { ModelsCatalogService } from './infrastructure/catalog/models-dev.js';
import { LocalSettingsStore } from './infrastructure/config/settings-store.js';
import { SqliteGraphRepository } from './infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from './infrastructure/db/project-repo.js';
import { openSqliteDatabase } from './infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from './infrastructure/db/task-repo.js';
import { LocalWorkspaceFs } from './infrastructure/fs/workspace-fs.js';
import { CheckpointManager } from './infrastructure/git/checkpoint-manager.js';
import { LocalGitClient } from './infrastructure/git/git-client.js';
import { WorktreeManager } from './infrastructure/git/worktree-manager.js';
import { MultiProtocolLlmClient } from './infrastructure/llm/llm-client.js';
import { logger } from './infrastructure/logging/logger.js';
import { McpManager } from './infrastructure/mcp/mcp-manager.js';
import { LocalProviderStore } from './infrastructure/providers/provider-store.js';
import { DiskStorageService } from './infrastructure/storage/disk-scanner.js';
import { createBuiltinToolRegistry } from './infrastructure/tools/index.js';
import { TerminalSessionManager } from './infrastructure/tools/live-tool-runtime.js';
import { createAssetRoutes } from './routes/assets.js';
import { createCatalogRoutes } from './routes/catalog.js';
import { createProjectRoutes } from './routes/projects.js';
import { createProviderRoutes } from './routes/providers.js';
import { createSettingsRoutes } from './routes/settings.js';
import { createStorageRoutes } from './routes/storage.js';
import { createTaskRoutes } from './routes/tasks.js';
import { createToolRoutes } from './routes/tools.js';
import { createWorkspaceRoutes } from './routes/workspace.js';
import { ChatOrchestratorService } from './services/chat-orchestrator.js';
import { GraphService } from './services/graph-service.js';
import { ProjectService } from './services/project-service.js';
import { TaskService } from './services/task-service.js';
import { WorkspaceBindingError } from './services/workspace-binding.js';
import { WsHub } from './ws/hub.js';

export async function createServerApp() {
  const { db, dbPath, dataDir } = openSqliteDatabase();
  logger.init(dataDir);
  logger.info('server', 'Starting Orkeva server', { dataDir });

  // Infrastructure layer
  const projectRepo = new SqliteProjectRepository(db);
  const taskRepo = new SqliteTaskRepository(db);
  const graphRepo = new SqliteGraphRepository(db);

  // Crash recovery: transition any graphs/nodes/runs stuck in running/planning from prior exit
  const recovered = graphRepo.recoverInterruptedGraphs();
  if (recovered > 0) {
    logger.warn('recovery', `Recovered ${recovered} interrupted graph/node states on startup`);
  }

  const fsPort = new LocalWorkspaceFs();
  const gitClient = new LocalGitClient();
  const assetStore = new LocalAssetStore(dataDir);
  const checkpointManager = new CheckpointManager(dataDir);
  const worktreeManager = new WorktreeManager(dataDir);
  const settingsStore = new LocalSettingsStore(dataDir);
  const catalogService = new ModelsCatalogService(dataDir, () => settingsStore.getSettings().network);
  catalogService.ensureWarmInBackground();
  const providerStore = new LocalProviderStore(
    dataDir,
    () => settingsStore.getSettings().network,
    catalogService,
  );
  const storageService = new DiskStorageService(dataDir, dbPath);
  const toolRegistry = createBuiltinToolRegistry();
  const mcpManager = new McpManager(toolRegistry);
  const wsHub = new WsHub();
  const terminalManager = new TerminalSessionManager(wsHub);

  // Connect enabled external MCP servers asynchronously on startup
  void mcpManager.syncWithSettings(settingsStore.getSettings().mcpServers);

  // Real LLM & Living Graph Execution Engine
  const llmClient = new MultiProtocolLlmClient(providerStore, () => settingsStore.getSettings());
  const nodeRunner = new NodeRunner(llmClient, toolRegistry, wsHub, checkpointManager, assetStore, worktreeManager);
  const waveScheduler = new WaveScheduler(
    nodeRunner,
    graphRepo,
    taskRepo,
    wsHub,
    () => settingsStore.getSettings(),
    projectRepo,
  );

  // Application services
  const projectService = new ProjectService(projectRepo, fsPort, gitClient);
  const graphService = new GraphService(
    graphRepo,
    taskRepo,
    wsHub,
    waveScheduler,
    () => settingsStore.getSettings(),
    worktreeManager,
    checkpointManager,
    projectRepo,
    assetStore,
    terminalManager,
  );
  const taskService = new TaskService(taskRepo, graphRepo, projectService, graphService, wsHub);
  const chatService = new ChatOrchestratorService(
    taskRepo,
    graphService,
    llmClient,
    wsHub,
    fsPort,
    toolRegistry,
    providerStore,
    () => settingsStore.getSettings(),
    assetStore,
    (id, at) => projectService.requireAttachmentRoot(id, at),
  );

  // Abort active chat turns and clean up live terminals before deleting any task
  wsHub.setChatActivityReader(taskId => chatService.getChatActivity(taskId));
  taskService.setBeforeDeleteHook((taskId) => {
    chatService.cleanupTask(taskId);
    terminalManager.stopByTask(taskId);
  });

  // Event-driven Wave Frontier & Decision Resolution -> Assistant Graph Manager Auto-Wakeup
  waveScheduler.setWaveFrontierHandler((ev) => {
    void chatService.handleWaveFrontier(ev);
  });
  graphService.setDecisionResolvedHandler((ev) => {
    void chatService.handleDecisionResolved(ev);
  });

  await projectService.ensureDefaultProject();

  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "frame-ancestors 'self'");
    c.header('Referrer-Policy', 'same-origin');
    await next();
  });
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof WorkspaceBindingError) return c.json({ error: err.message }, err.status);
    logger.error('http', 'Unhandled server error', {
      path: c.req.path,
      error: err.message,
    });
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  app.get('/api/health', (c) => {
    return c.json({
      ok: true,
      service: 'orkeva-server',
      dataDir,
      clients: wsHub.getClientCount(),
      mcpConnected: mcpManager.getStatuses().filter((s) => s.status === 'connected').length,
    });
  });

  app.route('/api/projects', createProjectRoutes(projectService, fsPort, gitClient));
  app.route(
    '/api/tasks',
    createTaskRoutes(taskService, chatService, graphService, {
      terminalManager,
      settingsStore,
      assetStore,
      defaultDbPath: dbPath,
    }),
  );
  app.route('/api/assets', createAssetRoutes(assetStore));
  app.route('/api/workspace', createWorkspaceRoutes(projectService));
  app.route(
    '/api/settings',
    createSettingsRoutes(settingsStore, (servers) => {
      void mcpManager.syncWithSettings(servers);
    }),
  );
  app.route('/api/providers', createProviderRoutes(providerStore));
  app.route('/api/catalog', createCatalogRoutes(catalogService, providerStore));
  app.route('/api/tools', createToolRoutes(toolRegistry, projectService, settingsStore, mcpManager));
  app.route('/api/storage', createStorageRoutes(storageService));

  return { app, wsHub, db, dbPath, mcpManager, terminalManager };
}
