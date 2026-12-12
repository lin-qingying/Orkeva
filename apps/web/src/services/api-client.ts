import type {
  AppSettings,
  CatalogStatus,
  ChatMessage,
  CreateProjectRequest,
  CreateTaskRequest,
  DiskStorageOverview,
  EdgePayloadMode,
  ModelCapabilities,
  ModelLimits,
  ModelModalities,
  ModelPricing,
  ModelReasoningConfig,
  NetworkProbeResult,
  NetworkSettings,
  NodeType,
  Project,
  ProviderConfig,
  ProviderPreset,
  ProviderProbeResult,
  SendChatMessageRequest,
  StorageCategoryId,
  TaskDetailResponse,
  TaskSummary,
  UpdateProjectRequest,
  UpdateTaskRequest,
  WorkspaceGitFileChange,
} from '@orkeva/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const apiClient = {
  // Health
  health: () =>
    request<{ ok: boolean; service: string; storage: string; clients: number }>('/api/health'),

  // Projects
  listProjects: () => request<{ projects: Project[] }>('/api/projects'),
  getProject: (id: string) => request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (body: CreateProjectRequest) =>
    request<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateProject: (id: string, body: UpdateProjectRequest) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteProject: (id: string) =>
    request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  searchProjectFiles: (id: string, query: string) =>
    request<{ files: string[] }>(
      `/api/projects/${encodeURIComponent(id)}/files?q=${encodeURIComponent(query)}`,
    ),
  getProjectFileContent: (id: string, relPath: string) =>
    request<{ path: string; content: string }>(
      `/api/projects/${encodeURIComponent(id)}/file-content?path=${encodeURIComponent(relPath)}`,
    ),
  getProjectGitChanges: (id: string) =>
    request<{ changes: WorkspaceGitFileChange[]; diff: string }>(
      `/api/projects/${encodeURIComponent(id)}/git-changes`,
    ),

  // Local folder picker
  browseFolders: (dirPath?: string) =>
    request<{
      currentPath: string;
      parentPath: string | null;
      folders: Array<{ name: string; path: string }>;
    }>(`/api/workspace/folders${dirPath ? `?path=${encodeURIComponent(dirPath)}` : ''}`),

  // Tasks
  listTasks: (projectId?: string) =>
    request<{ tasks: TaskSummary[] }>(
      `/api/tasks${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
    ),
  createTask: (body: CreateTaskRequest) =>
    request<{ task: TaskSummary }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getTaskDetail: (taskId: string) =>
    request<TaskDetailResponse>(`/api/tasks/${encodeURIComponent(taskId)}`),
  updateTask: (taskId: string, body: UpdateTaskRequest) =>
    request<{ task: TaskSummary }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteTask: (taskId: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' }),

  // Conversational Orchestrator
  sendChatMessage: (taskId: string, body: SendChatMessageRequest) =>
    request<{ userMessage: ChatMessage; assistantMessage: ChatMessage }>(
      `/api/tasks/${encodeURIComponent(taskId)}/messages`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  // Graph Playback & Context Mutations
  pauseGraph: (taskId: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/graph/pause`, {
      method: 'POST',
    }),
  resumeGraph: (taskId: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/graph/resume`, {
      method: 'POST',
    }),
  createEdge: (taskId: string, source: string, target: string, payloadMode: EdgePayloadMode = 'summary') =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/edges`, {
      method: 'POST',
      body: JSON.stringify({ source, target, payloadMode }),
    }),
  updateEdge: (taskId: string, edgeId: string, patch: { payloadMode?: EdgePayloadMode; enabled?: boolean }) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/edges/${encodeURIComponent(edgeId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  deleteEdge: (taskId: string, edgeId: string) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/edges/${encodeURIComponent(edgeId)}`,
      { method: 'DELETE' },
    ),
  updateNode: (taskId: string, nodeId: string, patch: { title?: string; prompt?: string; model?: string }) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  rerunNode: (taskId: string, nodeId: string) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/rerun`,
      { method: 'POST' },
    ),
  forkNode: (taskId: string, nodeId: string, prompt?: string) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/fork`,
      { method: 'POST', body: JSON.stringify({ prompt }) },
    ),
  appendNode: (
    taskId: string,
    parentNodeId: string,
    body: { title: string; prompt: string; type: NodeType; payloadMode: EdgePayloadMode },
  ) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(parentNodeId)}/append`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  resolveGuard: (taskId: string, nodeId: string, approved: boolean) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/guard`,
      { method: 'POST', body: JSON.stringify({ approved }) },
    ),

  // Settings (Instant Auto-Save)
  getSettings: () => request<{ settings: AppSettings }>('/api/settings'),
  updateSettings: (patch: Partial<AppSettings>) =>
    request<{ settings: AppSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  resetSettings: () => request<{ settings: AppSettings }>('/api/settings/reset', { method: 'POST' }),
  testNetwork: (payload: { targetUrl?: string; network?: Partial<NetworkSettings> }) =>
    request<{ result: NetworkProbeResult }>('/api/settings/network/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Providers & Live Model Discovery
  listProviderPresets: () => request<{ presets: ProviderPreset[] }>('/api/providers/presets'),
  listProviders: () => request<{ providers: ProviderConfig[] }>('/api/providers'),
  createProvider: (body: Omit<ProviderConfig, 'id'> & { id?: string }) =>
    request<{ provider: ProviderConfig }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateProvider: (id: string, patch: Partial<ProviderConfig>) =>
    request<{ provider: ProviderConfig }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteProvider: (id: string) =>
    request<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  fetchProviderModels: (id: string, override?: Partial<ProviderConfig>) =>
    request<{ result: ProviderProbeResult; provider?: ProviderConfig }>(
      `/api/providers/${encodeURIComponent(id)}/fetch-models`,
      { method: 'POST', body: JSON.stringify(override ?? {}) },
    ),
  testProviderModel: (id: string, modelId: string, override?: Partial<ProviderConfig>) =>
    request<{ result: ProviderProbeResult }>(
      `/api/providers/${encodeURIComponent(id)}/test-model`,
      { method: 'POST', body: JSON.stringify({ modelId, override }) },
    ),

  // Live Model Catalog & Pricing Sync (models.dev)
  getCatalogStatus: () => request<{ status: CatalogStatus }>('/api/catalog/status'),
  syncCatalog: () =>
    request<{ status: CatalogStatus; providers: ProviderConfig[] }>('/api/catalog/sync', {
      method: 'POST',
    }),
  lookupCatalogModel: (modelId: string, presetId?: string) =>
    request<{
      fact: {
        id: string;
        displayName?: string;
        family?: string;
        releaseDate?: string;
        modalities: ModelModalities;
        capabilities: ModelCapabilities;
        reasoningConfig: ModelReasoningConfig;
        limit: ModelLimits;
        pricing?: ModelPricing;
      } | null;
    }>(
      `/api/catalog/lookup?modelId=${encodeURIComponent(modelId)}${
        presetId ? `&presetId=${encodeURIComponent(presetId)}` : ''
      }`,
    ),

  // Real Disk Storage Overview & Cleanup
  getStorageOverview: () => request<{ storage: DiskStorageOverview }>('/api/storage/overview'),
  cleanStorageCategory: (category: StorageCategoryId) =>
    request<{ freedBytes: number; overview: DiskStorageOverview }>(
      `/api/storage/clean/${encodeURIComponent(category)}`,
      { method: 'POST' },
    ),
  openStorageFolder: () => request<{ ok: boolean }>('/api/storage/open-folder', { method: 'POST' }),
};
