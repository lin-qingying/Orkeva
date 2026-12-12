import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { LocalSettingsStore } from './infrastructure/config/settings-store.js';
import { ModelsCatalogService } from './infrastructure/catalog/models-dev.js';
import { SqliteGraphRepository } from './infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from './infrastructure/db/project-repo.js';
import { openSqliteDatabase } from './infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from './infrastructure/db/task-repo.js';
import { LocalWorkspaceFs } from './infrastructure/fs/workspace-fs.js';
import { LocalGitClient } from './infrastructure/git/git-client.js';
import { LocalProviderStore } from './infrastructure/providers/provider-store.js';
import { DiskStorageService } from './infrastructure/storage/disk-scanner.js';
import { createCatalogRoutes } from './routes/catalog.js';
import { createProjectRoutes } from './routes/projects.js';
import { createProviderRoutes } from './routes/providers.js';
import { createSettingsRoutes } from './routes/settings.js';
import { createStorageRoutes } from './routes/storage.js';
import { createTaskRoutes } from './routes/tasks.js';
import { createWorkspaceRoutes } from './routes/workspace.js';
import { ChatOrchestratorService } from './services/chat-orchestrator.js';
import { GraphService } from './services/graph-service.js';
import { ProjectService } from './services/project-service.js';
import { TaskService } from './services/task-service.js';
import { WsHub } from './ws/hub.js';

export async function createServerApp() {
  const { db, dbPath, dataDir } = openSqliteDatabase();

  const projectRepo = new SqliteProjectRepository(db);
  const taskRepo = new SqliteTaskRepository(db);
  const graphRepo = new SqliteGraphRepository(db);
  const fsPort = new LocalWorkspaceFs();
  const gitClient = new LocalGitClient();
  const settingsStore = new LocalSettingsStore(dataDir);
  const catalogService = new ModelsCatalogService(dataDir, () => settingsStore.getSettings().network);
  catalogService.ensureWarmInBackground();
  const providerStore = new LocalProviderStore(
    dataDir,
    () => settingsStore.getSettings().network,
    catalogService,
  );
  const storageService = new DiskStorageService(dataDir, dbPath);
  const wsHub = new WsHub();

  const projectService = new ProjectService(projectRepo, fsPort, gitClient);
  const graphService = new GraphService(graphRepo, taskRepo, wsHub);
  const taskService = new TaskService(taskRepo, graphRepo, projectService, graphService, wsHub);
  const chatService = new ChatOrchestratorService(taskRepo, projectService, graphService, wsHub);

  await projectService.ensureDefaultProject();

  const app = new Hono();
  app.use('/api/*', cors());

  app.onError((err, c) => {
    console.error('[orkeva:server] unhandled error:', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  app.get('/api/health', (c) => {
    return c.json({
      ok: true,
      service: 'orkeva-server',
      dataDir,
      clients: wsHub.getClientCount(),
    });
  });

  app.route('/api/projects', createProjectRoutes(projectService, fsPort, gitClient));
  app.route('/api/tasks', createTaskRoutes(taskService, chatService, graphService));
  app.route('/api/workspace', createWorkspaceRoutes(fsPort));
  app.route('/api/settings', createSettingsRoutes(settingsStore));
  app.route('/api/providers', createProviderRoutes(providerStore));
  app.route('/api/catalog', createCatalogRoutes(catalogService, providerStore));
  app.route('/api/storage', createStorageRoutes(storageService));

  return { app, wsHub, db, dbPath };
}
