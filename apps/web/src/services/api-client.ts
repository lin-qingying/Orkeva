import type { DatabaseExecutionExpectation } from '@orkeva/shared';
import { sessionFetch } from './local-session';
import { readMcpCatalogSnapshot } from './mcp-tool-catalog';
import { readStorageOverview, readStorageCleanup, readStorageFolderOpen, type DisposableStorageCategory } from './storage-snapshot';
import { reviewDocumentStartError } from './review-document-start-error';
import {
  CHAT_TASK_INSTANCE_CHANGED, CHAT_TURN_CANCELLED, ModelPricingMutationResponseSchema, ProviderRateMutationResponseSchema, WorkspaceNativePickerResponseSchema,
} from '@orkeva/shared';
import type {
  AppSettings,
  AbortChatMessageRequest,
  ArtifactEntity,
  CatalogStatus,
  ChatHistorySnapshot,
  ChatMessage,
  CreateProjectRequest,
  CreateTaskRequest,
  DecisionState,
  EdgeKind,
  EdgePayloadMode,
  GraphEdge,
  GraphNode,
  ModelCapabilities,
  ModelLimits,
  ModelModalities,
  ModelPricing,
  ModelPricingMutationRequest,
  ModelPricingMutationResponse,
  ModelReasoningConfig,
  NetworkProbeResult,
  NetworkSettings,
  NodeKind,
  NodeType,
  PlacementHint,
  Position,
  Project,
  ProviderConfig,
  ProviderPreset,
  ProviderProbeResult,
  ProviderRateMutationRequest,
  RegenerateChatMessageRequest,
  SendChatMessageRequest,
  SetReviewDocumentInputRequest,
  TaskDetailResponse,
  TaskSummary,
  ToolNodeConfig,
  ToolNodeSnapshot,
  UpdateProjectRequest,
  UpdateSettingsRequest,
  UpdateTaskRequest,
  WorkspaceGitFileChange,
  WorkspaceNativePickerRequest,
  WorkspacePickerRequest,
  WorkspacePickerResponse,
} from '@orkeva/shared';

export class LockedReviewEdgeConflict extends Error {}
export class CanvasEdgeGraphChanged extends Error {}
const apiPricingFailureReasons = [
  'pricing_conflict', 'catalog_pricing_unavailable', 'model_pricing_not_found', 'invalid_model_pricing',
] as const;
type ApiPricingFailureReason = typeof apiPricingFailureReasons[number];

export class ModelPricingMutationError extends Error {
  constructor(
    readonly reason: ApiPricingFailureReason | 'pricing_in_progress',
    message: string,
    readonly current?: ModelPricingMutationResponse,
  ) {
    super(message);
    this.name = 'ModelPricingMutationError';
  }
}

export class ProviderRateConflict extends Error {
  constructor(message: string, readonly priceRate: number) {
    super(message);
    this.name = 'ProviderRateConflict';
  }
}

export class ChatTaskInstanceChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatTaskInstanceChangedError';
  }
}

export class ChatTurnCancelledError extends Error {}

/** Generic HTTP rejection retains its status for read-state recovery. */
export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export type OrdinaryEdgeHistoryScope = { graphId: string; graphCreatedAt: number };

async function request<T>(url: string, init?: RequestInit, reviewStart = false, preserveStatus = false): Promise<T> {
  const res = await sessionFetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const fixedInput = reviewStart ? reviewDocumentStartError(res.status, data) : undefined;
    if (fixedInput) throw fixedInput;
    if (res.status === 409 && data?.code === 'locked-review-edge-changed') {
      throw new LockedReviewEdgeConflict(data.error);
    }
    const message = typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`;
    if (res.status === 409 && data?.code === 'canvas-edge-graph-changed') throw new CanvasEdgeGraphChanged(message);
    if (res.status === 409 && data?.code === CHAT_TASK_INSTANCE_CHANGED) throw new ChatTaskInstanceChangedError(message);
    if (res.status === 409 && data?.code === CHAT_TURN_CANCELLED) throw new ChatTurnCancelledError(message);
    if (res.status === 409 && data?.code === 'provider_rate_conflict') {
      const current = ProviderRateMutationResponseSchema.safeParse(data.current);
      if (current.success) throw new ProviderRateConflict(message, current.data.priceRate);
    }
    if (apiPricingFailureReasons.includes(data?.code)) {
      const current = ModelPricingMutationResponseSchema.safeParse(data.current);
      throw new ModelPricingMutationError(data.code, message, current.success ? current.data : undefined);
    }
    throw preserveStatus ? new ApiRequestError(message, res.status) : new Error(message);
  }
  return data as T;
}

export const apiClient = {
  // Health
  health: () =>
    request<{ ok: boolean; service: string; dataDir: string; clients: number; mcpConnected?: number }>(
      '/api/health',
    ),

  // Projects
  listProjects: () => request<{ projects: Project[] }>('/api/projects'),
  getProject: (id: string) => request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}`, undefined, false, true),
  createProject: (body: CreateProjectRequest) =>
    request<unknown>('/api/projects', {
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
  openProjectFolder: (id: string) =>
    request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/open-folder`, { method: 'POST' }),
  searchProjectFiles: (id: string, query: string) =>
    request<{ files: string[] }>(
      `/api/projects/${encodeURIComponent(id)}/files?q=${encodeURIComponent(query)}`,
    ),
  getProjectFileContent: (id: string, relPath: string, expectedProjectCreatedAt?: number) =>
    request<{ path: string; content: string; truncated?: boolean }>(
      `/api/projects/${encodeURIComponent(id)}/file-content?path=${encodeURIComponent(relPath)}${expectedProjectCreatedAt === undefined ? '' : '&expectedProjectCreatedAt=' + expectedProjectCreatedAt}`,
    ),
  getProjectGitChanges: (id: string) =>
    request<{ changes: WorkspaceGitFileChange[]; diff: string }>(
      `/api/projects/${encodeURIComponent(id)}/git-changes`,
    ),

  // Metadata-only local selection. Files are always scoped to a registered project.
  workspacePicker: (input: WorkspacePickerRequest, signal?: AbortSignal) =>
    request<WorkspacePickerResponse>('/api/workspace/picker', {
      method: 'POST',
      headers: { 'X-Orkeva-Workspace-Picker': '1' },
      body: JSON.stringify(input),
      signal,
    }),
  workspaceNativePicker: (input: WorkspaceNativePickerRequest, signal?: AbortSignal) =>
    request<unknown>('/api/workspace/native-picker', {
      method: 'POST',
      headers: { 'X-Orkeva-Workspace-Picker': '1' },
      body: JSON.stringify(input),
      signal,
    }).then(data => WorkspaceNativePickerResponseSchema.parse(data)),

  // Tasks
  listTasks: (projectId?: string, options?: { archived?: boolean }) => {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    if (options?.archived) params.set('archived', '1');
    const query = params.toString();
    return request<{ tasks: TaskSummary[] }>(`/api/tasks${query ? `?${query}` : ''}`);
  },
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
  getChatActivity: (taskId: string) => request<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/messages/activity`),
  getChatAttachmentPreview: (ref: { taskId: string; expectedTaskCreatedAt: number; messageId: string; index: number }) =>
    request<{ path: string; content: string; truncated?: boolean }>(`/api/tasks/${encodeURIComponent(ref.taskId)}/messages/${encodeURIComponent(ref.messageId)}/attachments/${ref.index}?expectedTaskCreatedAt=${ref.expectedTaskCreatedAt}`),
  getChatHistory: (taskId: string) =>
    request<ChatHistorySnapshot>(`/api/tasks/${encodeURIComponent(taskId)}/messages`),
  sendChatMessage: (taskId: string, body: SendChatMessageRequest) =>
    request<{ userMessage: ChatMessage; assistantMessage: ChatMessage; messages?: ChatMessage[]; chatRevision?: number; cancelled?: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/messages`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  abortChatMessage: (taskId: string, body: AbortChatMessageRequest) =>
    request<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/messages/abort`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  regenerateChatMessage: (
    taskId: string,
    messageId: string,
    body: RegenerateChatMessageRequest,
  ) =>
    request<{ messages: ChatMessage[]; chatRevision: number; assistantMessage: ChatMessage }>(
      `/api/tasks/${encodeURIComponent(taskId)}/messages/${encodeURIComponent(messageId)}/regenerate`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    ),

  // Graph Playback & Context Mutations
  pauseGraph: (taskId: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/graph/pause`, {
      method: 'POST',
    }),
  resumeGraph: (taskId: string, reviewedRevision?: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/graph/resume`, {
      method: 'POST',
      body: JSON.stringify({ reviewedRevision }),
    }, true),
  stopGraph: (taskId: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/graph/stop`, {
      method: 'POST',
    }),
  runGraph: (taskId: string, reviewedRevision?: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/graph/run`, {
      method: 'POST',
      body: JSON.stringify({ reviewedRevision }),
    }, true),
  setReviewDocumentInput: (taskId: string, nodeId: string, change: SetReviewDocumentInputRequest) =>
    request<{ node: GraphNode }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/review-document-input`,
      { method: 'PUT', body: JSON.stringify(change) },
    ),
  updateNodePositions: (
    taskId: string,
    positions: Array<{ nodeId: string; x: number; y: number; userPositioned?: boolean }>,
  ) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/graph/positions`, {
      method: 'PATCH',
      body: JSON.stringify({ positions }),
    }),
  createEdge: (
    taskId: string,
    source: string,
    target: string,
    payloadMode: EdgePayloadMode = 'summary',
    edgeKind: EdgeKind = 'context',
    options?: { label?: string; enabled?: boolean; expectedGraph?: OrdinaryEdgeHistoryScope },
  ) =>
    request<{ edge: GraphEdge }>(`/api/tasks/${encodeURIComponent(taskId)}/edges`, {
      method: 'POST',
      body: JSON.stringify({ source, target, payloadMode, edgeKind, ...options }),
    }),
  updateEdge: (
    taskId: string,
    edgeId: string,
    patch: { edgeKind?: EdgeKind; payloadMode?: EdgePayloadMode; label?: string; enabled?: boolean },
  ) =>
    request<{ edge: GraphEdge }>(
      `/api/tasks/${encodeURIComponent(taskId)}/edges/${encodeURIComponent(edgeId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  deleteEdge: (taskId: string, edgeId: string, history?: OrdinaryEdgeHistoryScope, expectedGraph?: OrdinaryEdgeHistoryScope) => {
    const scope = history ?? expectedGraph;
    const query = scope ? `?${new URLSearchParams({ ...(history ? { history: 'unlocked' } : {}), graphId: scope.graphId,
      graphCreatedAt: String(scope.graphCreatedAt) })}` : '';
    return request<{ ok: boolean; lockedReviewUndo?: string | null }>(
      `/api/tasks/${encodeURIComponent(taskId)}/edges/${encodeURIComponent(edgeId)}${query}`, { method: 'DELETE' },
    );
  },
  applyLockedReviewEdgeUndo: (taskId: string, token: string) =>
    request<{ ok: boolean; token: string }>(`/api/tasks/${encodeURIComponent(taskId)}/edges/locked-review-undo`, {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  createNode: (
    taskId: string,
    body: {
      title: string;
      prompt?: string;
      type: NodeType;
      nodeKind?: NodeKind;
      position?: Position;
      placementHint?: PlacementHint;
      artifactEntity?: ArtifactEntity;
      toolConfig?: ToolNodeConfig;
      decisionState?: DecisionState;
      groupSize?: { width: number; height: number };
      autoRun?: boolean;
    },
  ) =>
    request<{ node: GraphNode }>(`/api/tasks/${encodeURIComponent(taskId)}/nodes`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteNode: (taskId: string, nodeId: string) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}`,
      { method: 'DELETE' },
    ),
  applyWorktree: (taskId: string, nodeId: string) =>
    request<{ ok: boolean; appliedFiles: string[]; deletedFiles: string[] }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/apply-worktree`,
      { method: 'POST' },
    ),
  restoreCheckpoint: (taskId: string, nodeId: string) =>
    request<{ ok: boolean; checkpointId: string; restoredFiles: string[]; deletedFiles: string[] }>(
      `/api/tasks/${encodeURIComponent(taskId)}/checkpoints/${encodeURIComponent(nodeId)}/restore`,
      { method: 'POST' },
    ),
  updateNode: (
    taskId: string,
    nodeId: string,
    patch: {
      title?: string;
      prompt?: string;
      model?: string;
      reasoningEffort?: string;
      modelLockedByUser?: boolean;
      budgetTokens?: number;
      toolPermissions?: 'read-only' | 'workspace-write' | 'full';
      inheritGoal?: boolean;
      collapsed?: boolean;
      toolConfig?: ToolNodeConfig;
      expectedDatabase?: DatabaseExecutionExpectation;
      groupSize?: { width: number; height: number };
    },
  ) =>
    request<{ node: GraphNode }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  editArtifactContent: (taskId: string, nodeId: string, content: string, summary?: string) =>
    request<{ node: GraphNode }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/artifact-content`,
      { method: 'PATCH', body: JSON.stringify({ content, summary }) },
    ),
  switchArtifactRevision: (taskId: string, nodeId: string, version: number) =>
    request<{ node: GraphNode }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/artifact-revision`,
      { method: 'POST', body: JSON.stringify({ version }) },
    ),
  resolveDecision: (
    taskId: string,
    nodeId: string,
    body: { selectedOptionId?: string; customAnswer?: string },
  ) =>
    request<{ node: GraphNode }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/decision`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  runToolNode: (taskId: string, nodeId: string, toolConfigPatch?: Partial<ToolNodeConfig> & { expectedDatabase?: DatabaseExecutionExpectation }) =>
    request<{ snapshot: ToolNodeSnapshot }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/tool/run`,
      { method: 'POST', body: JSON.stringify(toolConfigPatch ?? {}) },
    ),
  sendToolInput: (taskId: string, nodeId: string, sessionId: string, data: string) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/tool/input`,
      { method: 'POST', body: JSON.stringify({ sessionId, data }) },
    ),
  stopToolNode: (taskId: string, nodeId: string) =>
    request<{ ok: boolean; snapshot?: ToolNodeSnapshot }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/tool/stop`,
      { method: 'POST' },
    ),
  uploadTaskAsset: (taskId: string, body: { dataUrl: string; fileName?: string; mimeType?: string }) =>
    request<{ asset: { assetUrl: string; fileName: string; mimeType: string } }>(
      `/api/assets/${encodeURIComponent(taskId)}`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  rerunNode: (taskId: string, nodeId: string) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/rerun`,
      { method: 'POST' },
      true,
    ),
  forkNode: (taskId: string, nodeId: string, prompt?: string) =>
    request<{ node: GraphNode }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/fork`,
      { method: 'POST', body: JSON.stringify({ prompt }) },
    ),
  appendNode: (
    taskId: string,
    parentNodeId: string,
    body: {
      expectedBrowserObservationId?: string;
      title: string;
      prompt?: string;
      type: NodeType;
      nodeKind?: NodeKind;
      edgeKind?: EdgeKind;
      payloadMode: EdgePayloadMode;
      placementHint?: PlacementHint;
      artifactEntity?: ArtifactEntity;
      toolConfig?: ToolNodeConfig;
      decisionState?: DecisionState;
      autoRun?: boolean;
    },
  ) =>
    request<{ node: GraphNode }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(parentNodeId)}/append`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  resolveGuard: (taskId: string, nodeId: string, requestId: string, approved: boolean) =>
    request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeId)}/guard`,
      { method: 'POST', body: JSON.stringify({ requestId, approved }) },
    ),

  // Settings (Instant Auto-Save)
  getSettings: () => request<{ settings: AppSettings }>('/api/settings'),
  updateSettings: (patch: UpdateSettingsRequest) =>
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
  updateProvider: (id: string, patch: Partial<ProviderConfig>, preserveModelPricing?: true) =>
    request<{ provider: ProviderConfig }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(preserveModelPricing ? { ...patch, preserveModelPricing } : patch),
    }),
  patchProviderRate: (id: string, input: ProviderRateMutationRequest) =>
    request<unknown>(`/api/providers/${encodeURIComponent(id)}/price-rate`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then(data => ProviderRateMutationResponseSchema.parse(data)),
  patchModelPricing: (id: string, input: ModelPricingMutationRequest) =>
    request<unknown>(`/api/providers/${encodeURIComponent(id)}/model-pricing`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then(data => ModelPricingMutationResponseSchema.parse(data)),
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

  // Both reads and deliberate reconnects publish the same complete catalog.
  listBuiltinTools: () =>
    request<unknown>('/api/tools').then(readMcpCatalogSnapshot),
  reloadMcpServers: () =>
    request<unknown>('/api/tools/mcp/reload', { method: 'POST' }).then(readMcpCatalogSnapshot),

  // Real Disk Storage Overview & Cleanup
  getStorageOverview: () => request<unknown>('/api/storage/overview').then(readStorageOverview),
  cleanStorageCategory: (category: DisposableStorageCategory) =>
    request<unknown>(
      `/api/storage/clean/${encodeURIComponent(category)}`,
      { method: 'POST' },
    ).then(readStorageCleanup),
  openStorageFolder: () => request<unknown>('/api/storage/open-folder', { method: 'POST' }).then(readStorageFolderOpen),
};
