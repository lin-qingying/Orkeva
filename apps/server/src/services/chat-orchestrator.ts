import crypto from 'node:crypto';
import { CHAT_TASK_INSTANCE_CHANGED, CHAT_TURN_CANCELLED, ordinaryChatMessageId, attachmentSourceKey, boundedChatText, CHAT_FILE_CONTEXT_CHARS, CHAT_FILE_PREVIEW_CHARS, equalChatAttachments, isChatProjectPath, attachmentLimitViolation, CHAT_ATTACHMENT_LIMITS } from '@orkeva/shared';
import {
  compileNodeContext,
  isLiveToolNode,
  parseOrchestratorIntent,
  projectToolSnapshotForModel,
  type EventBusPort,
  type TaskRepository,
  type ToolRegistry,
  type WorkspaceFsPort,
} from '@orkeva/core';
import type {
  AppSettings,
  AbortChatMessageRequest,
  AbortChatMessageReceipt,
  ChatActionCard,
  ChatActivity,
  ChatAttachment,
  ChatHistorySnapshot,
  ChatMessage,
  ChatMessageUsage,
  ChatToolStep,
  EdgeKind,
  EdgePayloadMode,
  NodeKind,
  NodeType,
  PlacementHint,
  SendChatMessageRequest,
  ToolNodeKind,
} from '@orkeva/shared';
import {
  formatCandidatePoolForPrompt,
  getAssistantCandidatePool,
  validateAssistantModelChoice,
  type CandidateModelProfile,
} from '../engine/model-routing.js';
import { isInspection } from '../engine/execution-permissions.js';
import { needsPlanReview } from '../engine/plan-approval.js';
import type { WaveFrontierEvent } from '../engine/wave-scheduler.js';
import { ChatWakeups, type DecisionWakeup } from './chat-wakeups.js';
import type { LocalAssetStore } from '../infrastructure/assets/asset-store.js';
import {
  NoConfiguredModelError,
  toAssistantLlmMessage,
  type LlmImagePart,
  type LlmMessage,
  type LlmToolSpec,
  type MultiProtocolLlmClient,
} from '../infrastructure/llm/llm-client.js';
import { logger } from '../infrastructure/logging/logger.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import type {
  BatchCreateEdgeSpec,
  BatchCreateNodeSpec,
  GraphService,
} from './graph-service.js';

// Keep the original file reference for existing graph artifact consumers. The
// separate display heading identifies material within the current message.
type PreparedAttachment = { path: string; content: string; heading?: string };
type TextSource = 'project-file' | 'browser-text' | 'legacy-inline';

function attachmentHeading(index: number, source: TextSource, truncated: boolean, path: string) {
  // Local and legacy labels are user metadata, not repository-relative paths.
  // Never disclose an absolute path merely to differentiate two attachments.
  const name = source === 'project-file' ? path : path.split(/[\\/]/).filter(Boolean).at(-1) || 'attachment';
  const scope = source === 'legacy-inline'
    ? (truncated ? 'partial stored text; original completeness unknown' : 'complete stored text; original completeness unknown')
    : (truncated ? 'partial' : 'complete read result');
  return `Attachment #${index + 1} [${source}; ${scope}] ${name.replace(/[\u0000-\u001f\u007f]/g, ' ')}`;
}

const MAX_AUTO_WAVES_PER_USER_TURN = 8;
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * The Assistant's 9 dedicated Graph Manager tools (strictly graph orchestration & lightweight
 * metadata observation — NEVER directly reading source files, editing code, or running shell commands).
 */
const ASSISTANT_GRAPH_MANAGER_TOOLS: LlmToolSpec[] = [
  {
    name: 'create_nodes',
    description:
      'Atomically create 1 to 6 nodes (coding workers, creative/media workers, artifact entities, interactive decision cards, spatial groups, or live software tool nodes) and typed directed edges between them or existing nodes. Lazily initializes the graph if none exists yet.',
    parameters: {
      type: 'object',
      properties: {
        rootGoal: { type: 'string', description: 'Concise top-level task goal (used if creating the initial graph)' },
        nodes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              tempId: { type: 'string', description: 'Temporary local reference ID used in edges[] (e.g. "n1")' },
              type: {
                type: 'string',
                enum: [
                  'explore', 'plan', 'decision', 'code', 'test', 'shell', 'docs',
                  'verify', 'review', 'fix', 'merge', 'external',
                  'write', 'image_gen', 'video_gen', 'audio_gen', 'artifact', 'tool', 'group',
                ],
              },
              title: { type: 'string' },
              prompt: { type: 'string', description: 'Clear actionable instructions for the node worker' },
              placementHint: { type: 'string', enum: ['flow', 'satellite', 'parallel', 'converge', 'sidecar'] },
              model: { type: 'string', description: 'Optional exact model ref from <allowed_node_models> when smart routing is enabled' },
              reasoningEffort: { type: 'string', description: 'Optional effort level (e.g. low, medium, high) when smart routing is enabled' },
              lifecycleMode: { type: 'string', enum: ['keep', 'morph', 'dissolve'] },
              toolKind: { type: 'string', enum: ['terminal', 'browser', 'http_client', 'database', 'live_preview'] },
              toolCommand: { type: 'string' },
              toolUrl: { type: 'string' },
              decisionQuestion: { type: 'string' },
              decisionOptions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string' },
                    description: { type: 'string' },
                    recommended: { type: 'boolean' },
                  },
                  required: ['id', 'label'],
                },
              },
            },
            required: ['type', 'title'],
          },
        },
        edges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              source: { type: 'string', description: 'Existing node ID (e.g. "n_goal") or a tempId from nodes[]' },
              target: { type: 'string', description: 'Existing node ID or a tempId from nodes[]' },
              edgeKind: { type: 'string', enum: ['context', 'produces', 'derives', 'feedback'] },
              payloadMode: { type: 'string', enum: ['summary', 'diff', 'files', 'error', 'full'] },
              label: { type: 'string' },
            },
            required: ['source', 'target'],
          },
        },
      },
      required: ['nodes'],
    },
  },
  {
    name: 'update_node',
    description: 'Update an existing node title, prompt, model override, or reasoningEffort. Tool permissions are user-controlled.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        title: { type: 'string' },
        prompt: { type: 'string' },
        model: { type: 'string' },
        reasoningEffort: { type: 'string' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'delete_node',
    description: 'Remove a non-goal node from the graph. Set rewireBypass=true to cleanly bridge upstream edges to downstream when dissolving an obsolete process node.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        rewireBypass: { type: 'boolean' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'manage_edge',
    description: 'Create, update, enable/disable, or delete a directed edge between nodes.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'delete'] },
        edgeId: { type: 'string' },
        sourceNodeId: { type: 'string' },
        targetNodeId: { type: 'string' },
        edgeKind: { type: 'string', enum: ['context', 'produces', 'derives', 'feedback'] },
        payloadMode: { type: 'string', enum: ['summary', 'diff', 'files', 'error', 'full'] },
        enabled: { type: 'boolean' },
      },
      required: ['action'],
    },
  },
  {
    name: 'fork_node',
    description: 'Fork an existing node into a parallel alternative branch (git worktree isolated for code nodes).',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        prompt: { type: 'string' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'run_graph',
    description: 'Start executing ready pending/stale nodes in the graph, or rerun a specific node (cascading downstream). In plan_first mode, ONLY call this after user confirms the graph.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'Optional specific node ID to rerun; omit to run all ready pending/stale nodes' },
      },
    },
  },
  {
    name: 'control_graph',
    description: 'Pause, resume, or hard-stop the execution graph.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['pause', 'resume', 'stop'] },
      },
      required: ['action'],
    },
  },
  {
    name: 'inspect_node_artifact',
    description: 'Fetch detailed diff, key file snippets, document text, tool snapshot, or full error trace for a specific node on demand.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'inspect_workspace_meta',
    description: 'Lightweight read-only inspection of the bound repository metadata (package manager, scripts, top-level 2-depth directory layout). Does NOT read source code files.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
];

interface AutoWaveTracker {
  waves: number;
  consecutiveFailures: number;
}

type ChatTurnOptions = {
  model?: string;
  reasoningEffort?: string;
  executionMode?: 'autopilot' | 'plan_first';
  modeHint?: SendChatMessageRequest['modeHint'];
  selectedNodeId?: string | null;
  expectedChatRevision?: number;
  expectedTaskCreatedAt?: number;
  chatTurnId?: string;
};
type ChatTurnIdentity = { taskCreatedAt: number; chatTurnId: string };
type ChatTurnAbort = { aborted: boolean; identity?: ChatTurnIdentity; stopRequested?: boolean };
type AssistantReply = {
  replyContent: string;
  thinking?: string;
  thinkingDurationMs?: number;
  toolSteps?: ChatToolStep[];
  actionCards: ChatActionCard[];
  modelUsed: string;
  durationMs?: number;
  triggeredRun?: boolean;
  usage?: ChatMessageUsage;
};

export class ChatHistoryChangeError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 502, message: string, readonly code?: typeof CHAT_TASK_INSTANCE_CHANGED | typeof CHAT_TURN_CANCELLED) {
    super(message);
  }
}

export class ChatOrchestratorService {
  private readonly wakeups = new ChatWakeups(
    (event) => this.processWaveFrontier(event),
    (event) => this.processDecision(event),
  );
  private readonly waveTrackers = new Map<string, AutoWaveTracker>();
  private readonly activeAborts = new Map<string, ChatTurnAbort>();
  private readonly activityEpoch = crypto.randomBytes(16).toString('hex');
  private activitySequence = 0;
  private readonly activities = new Map<string, ChatActivity>();

  constructor(
    private readonly taskRepo: TaskRepository,
    private readonly graphService: GraphService,
    private readonly llmClient: MultiProtocolLlmClient,
    private readonly eventBus: EventBusPort,
    private readonly fsPort: WorkspaceFsPort | undefined,
    private readonly toolRegistry: ToolRegistry,
    private readonly providerStore: LocalProviderStore,
    private readonly getSettings: () => AppSettings,
    private readonly assetStore?: LocalAssetStore,
    private readonly requireAttachmentRoot?: (projectId: string, projectCreatedAt: number) => Promise<string>,
  ) {}

  public cleanupTask(taskId: string): void {
    this.abortChat(taskId);
    this.activeAborts.delete(taskId);
    this.wakeups.discard(taskId);
    this.waveTrackers.delete(taskId);
    this.activities.delete(taskId);
  }

  public abortChat(taskId: string): boolean {
    const sig = this.activeAborts.get(taskId);
    if (!sig) return false;
    sig.aborted = true;
    this.publishStopRequested(taskId, sig);
    return true;
  }

  /** External cancellation must own the exact live user turn. The unscoped
   * internal interrupt above remains for cleanup/preemption only. */
  public requestChatAbort(taskId: string, request: AbortChatMessageRequest): AbortChatMessageReceipt | null {
    const active = this.activeAborts.get(taskId);
    const identity = active?.identity;
    if (!active || !identity || identity.chatTurnId !== request.chatTurnId ||
        identity.taskCreatedAt !== request.expectedTaskCreatedAt ||
        this.taskRepo.getById(taskId)?.createdAt !== identity.taskCreatedAt) return null;
    active.stopRequested = true;
    active.aborted = true;
    this.publishStopRequested(taskId, active);
    return { ok: true, status: 'requested', taskId, ...identity };
  }

  public getChatActivity(taskId: string): ChatActivity | null {
    const task = this.taskRepo.getById(taskId);
    if (!task) return null;
    const existing = this.activities.get(taskId);
    return existing?.taskCreatedAt === task.createdAt ? existing : {
      taskId, taskCreatedAt: task.createdAt, epoch: this.activityEpoch, revision: 0, turn: null, endedTurnId: null,
    };
  }

  private publishChatActivity(taskId: string, identity: ChatTurnIdentity, phase: 'running' | 'stop-requested' | 'ended'): void {
    if (this.taskRepo.getById(taskId)?.createdAt !== identity.taskCreatedAt) return;
    const prior = this.activities.get(taskId);
    const same = prior?.taskCreatedAt === identity.taskCreatedAt ? prior : undefined;
    const retired = same?.turn && same.turn.chatTurnId !== identity.chatTurnId ? same.turn.chatTurnId : same?.endedTurnId ?? null;
    const activity: ChatActivity = {
      taskId, taskCreatedAt: identity.taskCreatedAt, epoch: this.activityEpoch, revision: ++this.activitySequence,
      turn: phase === 'ended' ? null : { chatTurnId: identity.chatTurnId, phase },
      endedTurnId: phase === 'ended' ? identity.chatTurnId : retired,
    };
    this.activities.set(taskId, activity);
    this.eventBus.emit({ type: 'chat.activity', taskId, timestamp: Date.now(), chatActivity: activity });
  }

  private publishStopRequested(taskId: string, turn: ChatTurnAbort): void {
    if (turn.identity && this.activeAborts.get(taskId) === turn &&
        this.activities.get(taskId)?.turn?.phase !== 'stop-requested') {
      this.publishChatActivity(taskId, turn.identity, 'stop-requested');
    }
  }

  private finishChatTurn(taskId: string, turn: ChatTurnAbort): void {
    if (this.activeAborts.get(taskId) !== turn) return;
    this.activeAborts.delete(taskId);
    if (turn.identity) this.publishChatActivity(taskId, turn.identity, 'ended');
  }

  private instanceChanged(): ChatHistoryChangeError {
    return new ChatHistoryChangeError(409, '任务实例已变更，请重新打开任务后再重试。', CHAT_TASK_INSTANCE_CHANGED);
  }

  private requireChatTask(taskId: string, expectedTaskCreatedAt?: number) {
    const task = this.taskRepo.getById(taskId);
    if (!task) throw new Error('Task not found');
    if (expectedTaskCreatedAt !== undefined && task.createdAt !== expectedTaskCreatedAt) throw this.instanceChanged();
    return task;
  }

  private chatTaskOwner(taskId: string, expectedTaskCreatedAt?: number): (() => boolean) | undefined {
    return expectedTaskCreatedAt === undefined ? undefined :
      () => this.taskRepo.getById(taskId)?.createdAt === expectedTaskCreatedAt;
  }

  private requireCurrentChatOwner(isCurrent?: () => boolean): void {
    if (isCurrent?.() === false) throw this.instanceChanged();
  }

  public async regenerateMessage(
    taskId: string,
    assistantMessageId: string,
    options: ChatTurnOptions = {},
  ): Promise<{ messages: ChatMessage[]; chatRevision: number; assistantMessage: ChatMessage }> {
    // Reject before even reserving a wakeup or interrupting a background turn.
    if (options.expectedTaskCreatedAt !== undefined) this.requireChatTask(taskId, options.expectedTaskCreatedAt);
    return this.wakeups.user(taskId,
      accept => this.performRegenerateMessage(taskId, assistantMessageId, options, accept),
      () => this.abortChat(taskId),
    );
  }

  private async performRegenerateMessage(
    taskId: string,
    assistantMessageId: string,
    options: ChatTurnOptions,
    accept: () => void,
  ): Promise<{ messages: ChatMessage[]; chatRevision: number; assistantMessage: ChatMessage }> {
    // Recheck at execution, independently of the public request admission.
    const task = this.requireChatTask(taskId, options.expectedTaskCreatedAt);
    const isCurrent = this.chatTaskOwner(taskId, task.createdAt);
    const { project, repoPath } = this.graphService.requireWorkspace(taskId);

    const original = this.requireChatHistory(taskId, options.expectedChatRevision);
    const targetIdx = original.messages.findIndex((m) => m.id === assistantMessageId);
    const target = original.messages[targetIdx];
    if (!target) throw new ChatHistoryChangeError(404, '未找到仍在当前聊天中的消息。');
    if (target.role === 'system') throw new ChatHistoryChangeError(400, '不能重新生成系统消息。');

    const start = target.role === 'user' ? targetIdx + 1 : targetIdx;
    const history = original.messages.slice(0, start);
    const prompt = [...history].reverse().find((message) => message.role === 'user');
    if (!prompt) throw new ChatHistoryChangeError(400, '未找到可以重新生成的原始提问。');
    this.requireAttachmentLimit(prompt.attachments);
    this.requireCurrentChatOwner(isCurrent);
    accept();
    this.waveTrackers.set(taskId, { waves: 0, consecutiveFailures: 0 });

    return this.completeChatHistoryChange({
      taskId, taskCreatedAt: task.createdAt, original, start, history, prompt, repoPath, options,
      preferredModel: options.model?.trim() || task.model?.trim() || '',
      projectName: project?.name,
      projectInstructions: project?.instructions,
    });
  }

  public async sendMessage(
    taskId: string,
    input: SendChatMessageRequest,
  ): Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage; messages?: ChatMessage[]; chatRevision?: number; cancelled?: boolean }> {
    this.requireAttachmentLimit(input.attachments ?? []);
    if (input.expectedTaskCreatedAt !== undefined) this.requireChatTask(taskId, input.expectedTaskCreatedAt);
    return this.wakeups.user(taskId, accept => this.performSendMessage(taskId, input, accept), () => this.abortChat(taskId));
  }

  private async performSendMessage(
    taskId: string,
    input: SendChatMessageRequest,
    accept: () => void,
  ): Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage; messages?: ChatMessage[]; chatRevision?: number; cancelled?: boolean }> {
    this.requireAttachmentLimit(input.attachments ?? []);
    const task = this.requireChatTask(taskId, input.expectedTaskCreatedAt);
    const isCurrent = this.chatTaskOwner(taskId, task.createdAt);
    const submission = !input.replaceFromMessageId && input.submissionId;
    // The request's semantic fields, in a stable order independent of DTO
    // property order/defaults (including direct callers and nested attachments).
    const submissionFingerprint = submission ? crypto.createHash('sha256').update(JSON.stringify([
      taskId, task.createdAt, task.projectId, input.content.trim(), input.model?.trim() || '',
      input.reasoningEffort ?? null, input.executionMode ?? null, input.modeHint ?? null, input.selectedNodeId ?? null,
      (input.attachments ?? []).map(item => [item.kind, item.label, item.value, item.assetUrl ?? null, item.mimeType ?? null, item.content ?? null, ...(item.source ? [attachmentSourceKey(item.source)] : [])]),
    ])).digest('hex') : undefined;
    if (submission) {
      const userId = ordinaryChatMessageId(submission, 'user');
      const assistantId = ordinaryChatMessageId(submission, 'assistant');
      const lookup = this.taskRepo.hasMessageId;
      const collision = lookup ? lookup.call(this.taskRepo, userId) || lookup.call(this.taskRepo, assistantId) : undefined;
      const messages = collision === false ? [] : this.taskRepo.listMessages(taskId);
      const recorded = messages.find(message => message.id === userId);
      if (recorded) {
        if (recorded.role !== 'user' || recorded.taskId !== taskId || recorded.submissionFingerprint !== submissionFingerprint) {
          throw new ChatHistoryChangeError(409, 'Chat submission identity is already in use.');
        }
        const assistant = messages.find(message => message.id === assistantId && message.role === 'assistant' && message.taskId === taskId);
        // The user record is durable even if generation failed or is still in
        // flight. Never re-run it just because the original receipt was lost.
        if (!assistant) throw new ChatHistoryChangeError(409, 'The message is already recorded. Check the conversation.');
        const history = this.taskRepo.getChatHistory?.(taskId);
        return { userMessage: recorded, assistantMessage: assistant,
          ...(history ? { messages: history.messages, chatRevision: history.revision } : {}) };
      }
      if (collision || messages.some(message => message.id === assistantId)) {
        throw new ChatHistoryChangeError(409, 'Chat submission identity is already in use.');
      }
    }
    const { project, repoPath } = this.graphService.requireWorkspace(taskId);

    const original = input.replaceFromMessageId
      ? this.requireChatHistory(taskId, input.expectedChatRevision)
      : undefined;
    const editStart = original?.messages.findIndex((m) => m.id === input.replaceFromMessageId) ?? -1;
    if (original && original.messages[editStart]?.role !== 'user') {
      throw new ChatHistoryChangeError(409, '当前历史已变更，或选中的不是用户消息。');
    }

    if ((input.attachments ?? []).some(item => item.source?.kind === 'project-file'))
      await this.authorizeProjectFiles(input.attachments ?? [], taskId, task.createdAt, repoPath);
    this.requireCurrentChatOwner(isCurrent);
    accept();
    // Reset auto-wave safety budget whenever user sends a fresh message
    this.waveTrackers.set(taskId, { waves: 0, consecutiveFailures: 0 });

    const now = Date.now();
    const userMessage: ChatMessage = {
      id: submission ? ordinaryChatMessageId(submission, 'user') : `msg_${now.toString(36)}_u_${crypto.randomUUID().slice(0, 6)}`,
      taskId,
      role: 'user',
      content: input.content.trim(),
      toolSteps: [],
      eventKind: 'message',
      attachments: input.attachments ?? [],
      actionCards: [],
      ...(submissionFingerprint ? { submissionFingerprint } : {}),
      createdAt: now,
    };
    if (original) {
      const result = await this.completeChatHistoryChange({
        taskId, taskCreatedAt: task.createdAt, original, start: editStart, history: [...original.messages.slice(0, editStart), userMessage],
        prompt: userMessage, replacementUser: userMessage, repoPath, options: input,
        preferredModel: input.model?.trim() || task.model?.trim() || '',
        projectName: project?.name,
        projectInstructions: project?.instructions,
      });
      return { userMessage, ...result };
    }
    const abortSignal = this.beginChatTurn(taskId, isCurrent, input.chatTurnId ?
      { taskCreatedAt: task.createdAt, chatTurnId: input.chatTurnId } : undefined);
    const assistantMsgId = submission ? ordinaryChatMessageId(submission, 'assistant') : `msg_${Date.now().toString(36)}_a_${crypto.randomUUID().slice(0, 6)}`;
    const modelUsed = input.model?.trim() || task.model?.trim() || '';
    const cancelled = () => new ChatHistoryChangeError(409, 'Chat turn cancelled.', CHAT_TURN_CANCELLED);
    try {
      this.appendChatMessage(userMessage);

      const nextModel = input.model !== undefined && input.model.trim() ? input.model.trim() : task.model;
      const shouldAutoTitle = task.title === '新任务';
      if (shouldAutoTitle || nextModel !== task.model) {
        const autoTitle =
          userMessage.content.length > 28
            ? `${userMessage.content.slice(0, 28)}…`
            : userMessage.content;
        const updated = {
          ...task,
          title: shouldAutoTitle ? autoTitle : task.title,
          model: nextModel,
          updatedAt: now,
        };
        this.taskRepo.save(updated);
        this.eventBus.emit({ type: 'task.updated', timestamp: now, task: updated });
      }

      const attachedFiles = await this.readAttachedFiles(repoPath, userMessage.attachments, taskId, task.createdAt, isCurrent);
      this.requireCurrentChatOwner(isCurrent);
      if (abortSignal.aborted) throw cancelled();
      const attachedImages = await this.readAttachedImages(taskId, userMessage.attachments, isCurrent);
      this.requireCurrentChatOwner(isCurrent);
      if (abortSignal.aborted) throw cancelled();
      const playback = this.playbackReply(taskId, userMessage.content, input, project?.instructions, modelUsed);
      if (playback) {
        this.requireCurrentChatOwner(isCurrent);
        return this.completeOrdinaryReply(userMessage, assistantMsgId, playback);
      }

      // Unified Assistant Graph Manager turn
      const turn = await this.runGraphManagerTurn({
        taskId,
        assistantMsgId,
        preferredModel: modelUsed,
        reasoningEffortOverride: input.reasoningEffort,
        executionModeOverride: input.executionMode,
        modeHint: input.modeHint,
        repoPath,
        projectName: project?.name,
        projectInstructions: project?.instructions,
        selectedNodeId: input.selectedNodeId,
        recheckAttachmentScope: this.attachmentRecheck(userMessage.attachments, taskId, task.createdAt, repoPath),
        attachedFiles,
        attachedImages,
        abortSignal,
        isCurrent,
        eventKind: 'message',
      });

      this.requireCurrentChatOwner(isCurrent);
      if (abortSignal.aborted) {
        // Never fabricate an assistant answer for a preempted/retired turn.
        // Preserve actual partial output only for this user's explicit stop
        // while the same turn still owns the session (no synthetic prose).
        if (!abortSignal.stopRequested || !turn.hasReply || this.activeAborts.get(taskId) !== abortSignal) throw cancelled();
        const partial = this.completeOrdinaryReply(userMessage, assistantMsgId, turn, true);
        return { ...partial, cancelled: true };
      }
      return this.completeOrdinaryReply(userMessage, assistantMsgId, turn);
    } finally {
      this.finishChatTurn(taskId, abortSignal);
    }
  }

  private requireChatHistory(taskId: string, expectedRevision: number | undefined): ChatHistorySnapshot {
    const history = this.taskRepo.getChatHistory?.(taskId);
    if (!history || history.revision !== expectedRevision) {
      throw new ChatHistoryChangeError(409, '聊天记录已更新。请查看最新消息后，再重试编辑或重新生成。');
    }
    return history;
  }

  private async completeChatHistoryChange(params: {
    taskId: string;
    taskCreatedAt: number;
    original: ChatHistorySnapshot;
    start: number;
    history: ChatMessage[];
    prompt: ChatMessage;
    replacementUser?: ChatMessage;
    preferredModel: string;
    repoPath: string;
    projectName?: string;
    projectInstructions?: string;
    options: ChatTurnOptions;
  }): Promise<{ messages: ChatMessage[]; chatRevision: number; assistantMessage: ChatMessage }> {
    const { taskId, original, start, history, prompt, replacementUser, preferredModel, repoPath, options } = params;
    const cancel = () => new ChatHistoryChangeError(409, 'Chat turn cancelled; original history retained.', CHAT_TURN_CANCELLED);
    if (!this.taskRepo.replaceChatHistoryTail) {
      throw new ChatHistoryChangeError(409, '当前聊天历史不可编辑。');
    }
    const assistantMsgId = `msg_${Date.now().toString(36)}_a_${crypto.randomUUID().slice(0, 6)}`;
    // Make cancellation and task-instance replacement effective even before attachment reads and streaming.
    const isCurrent = this.chatTaskOwner(taskId, params.taskCreatedAt);
    this.requireCurrentChatOwner(isCurrent);
    const abortSignal = this.beginChatTurn(taskId, isCurrent, options.chatTurnId ?
      { taskCreatedAt: params.taskCreatedAt, chatTurnId: options.chatTurnId } : undefined);
    try {
      const attachedFiles = await this.readAttachedFiles(repoPath, prompt.attachments, taskId, params.taskCreatedAt, isCurrent);
      this.requireCurrentChatOwner(isCurrent);
      if (abortSignal.aborted) throw cancel();
      const attachedImages = await this.readAttachedImages(taskId, prompt.attachments, isCurrent);
      this.requireCurrentChatOwner(isCurrent);
      if (abortSignal.aborted) throw cancel();
      const direct = replacementUser
        ? this.playbackReply(taskId, replacementUser.content, options, params.projectInstructions, preferredModel)
        : undefined;
      const turn = direct ?? await this.runGraphManagerTurn({
        taskId, assistantMsgId, preferredModel, repoPath, history, abortSignal, isCurrent,
        projectName: params.projectName,
        projectInstructions: params.projectInstructions,
        reasoningEffortOverride: options.reasoningEffort,
        executionModeOverride: options.executionMode,
        modeHint: options.modeHint,
        selectedNodeId: options.selectedNodeId ?? null,
        recheckAttachmentScope: this.attachmentRecheck(prompt.attachments, taskId, params.taskCreatedAt, repoPath),
        attachedFiles,
        attachedImages,
        eventKind: 'message',
      });
      this.requireCurrentChatOwner(isCurrent);
      if (abortSignal.aborted) throw cancel();
      if ('outcome' in turn && turn.outcome !== 'completed') {
        const message = turn.outcome === 'model-unavailable'
          ? `${turn.replyContent}原聊天记录未更改。`
          : turn.outcome === 'empty'
            ? '生成没有返回有效内容，原聊天记录未更改。'
            : '生成失败，原聊天记录未更改。';
        throw new ChatHistoryChangeError(502, message);
      }

      const assistantMessage = this.createAssistantMessage(taskId, assistantMsgId, turn, 'message');
      const replacement = replacementUser ? [replacementUser, assistantMessage] : [assistantMessage];
      const committed = this.taskRepo.replaceChatHistoryTail(
        taskId, original.revision, original.messages[start]?.id ?? null, replacement,
      );
      if (!committed) throw new ChatHistoryChangeError(409, '聊天记录已更新，未切换到此次生成的版本。');
      this.eventBus.emit({
        type: 'chat.history.changed', taskId, revision: committed.revision, timestamp: Date.now(),
      });
      return { messages: committed.messages, chatRevision: committed.revision, assistantMessage };
    } finally {
      this.finishChatTurn(taskId, abortSignal);
    }
  }

  private playbackReply(
    taskId: string,
    content: string,
    options: ChatTurnOptions,
    projectInstructions: string | undefined,
    modelUsed: string,
  ): AssistantReply | undefined {
    const graph = this.graphService.getGraph(taskId);
    const intent = parseOrchestratorIntent(content, graph, { selectedNodeId: options.selectedNodeId });
    let replyContent = '';
    const actionCards: ChatActionCard[] = [];
    if (intent.kind === 'pause_graph' || intent.kind === 'resume_graph' || intent.kind === 'stop_graph') {
      if (intent.kind === 'pause_graph') {
        this.graphService.pause(taskId);
        replyContent = '已暂停执行图。';
        actionCards.push({
          id: `card_${Date.now().toString(36)}`,
          kind: 'graph_paused',
          title: '已暂停',
          detail: '等待继续指令',
          targetNodeIds: [],
          targetEdgeIds: [],
        });
      } else if (intent.kind === 'resume_graph' && (
        options.executionMode === 'plan_first' || needsPlanReview(graph, this.getSettings())
      )) {
        replyContent = '请先在画布审阅当前方案，再点击「运行」或「继续」。';
      } else if (intent.kind === 'resume_graph') {
        this.graphService.resume(taskId, projectInstructions);
        replyContent = '已恢复执行图运行。';
        actionCards.push({
          id: `card_${Date.now().toString(36)}`,
          kind: 'graph_resumed',
          title: '已恢复运行',
          detail: '继续推进未完成节点',
          targetNodeIds: [],
          targetEdgeIds: [],
        });
      } else {
        this.graphService.stop(taskId);
        replyContent = '已停止当前执行图运行。';
        actionCards.push({
          id: `card_${Date.now().toString(36)}`,
          kind: 'graph_paused',
          title: '已停止',
          detail: '已中止进行中的节点任务',
          targetNodeIds: [],
          targetEdgeIds: [],
        });
      }

      return { replyContent, actionCards, modelUsed, durationMs: 0 };
    }
    return undefined;
  }

  /**
   * Event-driven Wave Frontier Auto-Wakeup:
   * Whenever a wave completes, fails, reports openQuestions, or holds parallel proposals,
   * wake the Assistant Graph Manager to decide next steps (with hard safety circuit breakers).
   */
  public handleWaveFrontier(event: WaveFrontierEvent): Promise<void> {
    return this.wakeups.enqueue(event);
  }

  private async processWaveFrontier(event: WaveFrontierEvent): Promise<void> {
    const tracker = this.waveTrackers.get(event.taskId) ?? {
      waves: 0,
      consecutiveFailures: 0,
    };

    tracker.waves += 1;
    if (event.failedIds.length > 0 && event.completedIds.length === 0) {
      tracker.consecutiveFailures += 1;
    } else if (event.completedIds.length > 0 && event.failedIds.length === 0) {
      tracker.consecutiveFailures = 0;
    }
    this.waveTrackers.set(event.taskId, tracker);

    if (tracker.waves > MAX_AUTO_WAVES_PER_USER_TURN) {
      this.finalizeAssistantMessage(
        event.taskId,
        `msg_${Date.now().toString(36)}_a_cap`,
        {
          replyContent: `已连续自动推进 ${MAX_AUTO_WAVES_PER_USER_TURN} 个波次，已暂停自动编排以防止失控。请查看当前画布产物并指示下一步。`,
          thinking: '',
          toolSteps: [],
          actionCards: [],
          modelUsed: '',
          triggeredRun: false,
          durationMs: 0,
        },
        'orchestration',
      );
      return;
    }

    if (tracker.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.finalizeAssistantMessage(
        event.taskId,
        `msg_${Date.now().toString(36)}_a_failcap`,
        {
          replyContent: `节点已连续失败 ${tracker.consecutiveFailures} 次，自动推进已熔断停止。请检查失败节点日志或指示调整思路。`,
          thinking: '',
          toolSteps: [],
          actionCards: [],
          modelUsed: '',
          triggeredRun: false,
          durationMs: 0,
        },
        'message',
      );
      return;
    }

    const task = this.taskRepo.getById(event.taskId);
    if (!task) return;
    const completedSummaries = event.completedIds
      .map((id) => {
        const n = event.graph.nodes.find((x) => x.id === id);
        if (!n) return '';
        const diffInfo = n.artifact?.filesChanged
          ? ` (+${n.artifact.insertions} -${n.artifact.deletions}, ${n.artifact.filesChanged}f)`
          : '';
        return `- COMPLETED [${n.id}] (${n.type}) ${n.title}${diffInfo}: ${n.artifact?.summary?.slice(0, 260) ?? 'done'}`;
      })
      .filter(Boolean);

    const failedSummaries = event.failedIds
      .map((id) => {
        const n = event.graph.nodes.find((x) => x.id === id);
        if (!n) return '';
        return `- FAILED [${n.id}] (${n.type}) ${n.title}: ${n.artifact?.testResult?.errorSummary ?? n.artifact?.summary?.slice(0, 260) ?? 'failed'}`;
      })
      .filter(Boolean);

    const openQBlock = event.openQuestions.length
      ? [
          'Open questions raised by nodes (ask the user or spawn a decision node if clarification is required):',
          ...event.openQuestions.map((oq) => `- [${oq.nodeId}] ${oq.title}: ${oq.questions.join('; ')}`),
        ].join('\n')
      : '';

    const proposalBlock = event.pendingProposals.length
      ? `Held parallel spawned nodes waiting for your review/dedup/run_graph: ${event.pendingProposals.join(', ')}`
      : '';

    const frontierPrompt = [
      `<wave_frontier_report wave="${tracker.waves}/${MAX_AUTO_WAVES_PER_USER_TURN}">`,
      ...completedSummaries,
      ...failedSummaries,
      openQBlock,
      proposalBlock,
      '</wave_frontier_report>',
      'Decide the next step based on this evidence: (1) inspect_node_artifact if you need deeper details; (2) grow/adjust nodes & run_graph if more work is needed (or fix real root causes on failure); (3) ask the user / create a decision node if ambiguous; or (4) present a crisp final summary if the user goal is satisfied.',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const assistantMsgId = `msg_${Date.now().toString(36)}_a_${crypto.randomUUID().slice(0, 6)}`;
      const { project, repoPath } = this.graphService.requireWorkspace(event.taskId, event.graph.repoPath);
      const turn = await this.runGraphManagerTurn({
        taskId: event.taskId,
        assistantMsgId,
        preferredModel: task.model || '',
        repoPath,
        projectName: project?.name,
        projectInstructions: project?.instructions,
        selectedNodeId: null,
        attachedFiles: [],
        attachedImages: [],
        syntheticPrompt: frontierPrompt,
        isCurrent: event.stillActive ?? event.isCurrent,
        eventKind: 'orchestration',
      });

      // Skip persisting a spurious "已停止生成。" message if superseded by a fresh user turn or deleted task
      if (turn.aborted || (event.stillActive ?? event.isCurrent)?.() === false) return;

      const isFinalOrQuestion = turn.actionCards.length === 0 || !turn.triggeredRun;
      this.finalizeAssistantMessage(
        event.taskId,
        assistantMsgId,
        turn,
        isFinalOrQuestion ? 'message' : 'orchestration',
      );
    } catch (err) {
      logger.error('orchestrator', 'Wave frontier auto-wakeup failed', {
        taskId: event.taskId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  public handleDecisionResolved(event: DecisionWakeup): Promise<void> {
    return this.wakeups.enqueue(event);
  }

  private async processDecision(ev: DecisionWakeup): Promise<void> {
    const task = this.taskRepo.getById(ev.taskId);
    if (!task) return;
    const assistantMsgId = `msg_${Date.now().toString(36)}_a_${crypto.randomUUID().slice(0, 6)}`;
    try {
      const { project, repoPath } = this.graphService.requireWorkspace(ev.taskId);
      const turn = await this.runGraphManagerTurn({
        taskId: ev.taskId,
        assistantMsgId,
        preferredModel: task.model || '',
        repoPath,
        projectName: project?.name,
        projectInstructions: project?.instructions,
        selectedNodeId: ev.nodeId,
        isCurrent: ev.isCurrent,
        attachedFiles: [],
        attachedImages: [],
        syntheticPrompt: `<user_decision_resolved nodeId="${ev.nodeId}">\n${ev.summary}\n</user_decision_resolved>\nThe user has just resolved this decision card on the canvas. Proceed with the next graph nodes (create_nodes + run_graph) or respond clearly based on their choice.`,
        eventKind: 'orchestration',
      });
      if (turn.aborted || !ev.isCurrent()) return;
      const isFinalOrQuestion = turn.actionCards.length === 0 || !turn.triggeredRun;
      this.finalizeAssistantMessage(
        ev.taskId,
        assistantMsgId,
        turn,
        isFinalOrQuestion ? 'message' : 'orchestration',
      );
    } catch (err) {
      logger.error('orchestrator', 'Decision resolved wakeup failed', {
        taskId: ev.taskId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private beginChatTurn(taskId: string, isCurrent?: () => boolean, identity?: ChatTurnIdentity): ChatTurnAbort {
    // Preserve the transport's existing abort contract, including after asynchronous waits.
    let interrupted = false;
    const task = this.taskRepo.getById(taskId);
    const turnIdentity = identity ?? (task ? { taskCreatedAt: task.createdAt, chatTurnId: crypto.randomBytes(16).toString('hex') } : undefined);
    const abortSignal: ChatTurnAbort = {
      identity: turnIdentity,
      get aborted() { return interrupted ||= isCurrent?.() === false; },
      set aborted(value: boolean) { interrupted ||= value; },
    };
    const previous = this.activeAborts.get(taskId);
    if (previous) previous.aborted = true;
    this.activeAborts.set(taskId, abortSignal);
    if (turnIdentity) this.publishChatActivity(taskId, turnIdentity, 'running');
    return abortSignal;
  }

  private async runGraphManagerTurn(params: {
    taskId: string;
    assistantMsgId: string;
    preferredModel: string;
    reasoningEffortOverride?: string;
    executionModeOverride?: 'autopilot' | 'plan_first';
    modeHint?: 'explore' | 'image_gen' | 'write' | 'review';
    repoPath: string;
    projectName?: string;
    projectInstructions?: string;
    selectedNodeId?: string | null;
    attachedFiles: PreparedAttachment[];
    attachedImages?: LlmImagePart[];
    recheckAttachmentScope?: () => Promise<void>;
    syntheticPrompt?: string;
    history?: readonly ChatMessage[];
    abortSignal?: ChatTurnAbort;
    isCurrent?: () => boolean;
    eventKind: 'message' | 'orchestration';
  }): Promise<{
    replyContent: string;
    thinking: string;
    thinkingDurationMs?: number;
    toolSteps: ChatToolStep[];
    actionCards: ChatActionCard[];
    modelUsed: string;
    triggeredRun: boolean;
    aborted: boolean;
    hasReply: boolean;
    outcome: 'completed' | 'failed' | 'cancelled' | 'empty' | 'model-unavailable';
    durationMs: number;
    usage?: ChatMessageUsage;
  }> {
    if (params.eventKind === 'message') this.requireCurrentChatOwner(params.isCurrent);
    const { project } = this.graphService.requireWorkspace(params.taskId, params.repoPath);
    const startedAt = Date.now();
    const settings = this.getSettings();
    const candidates = getAssistantCandidatePool(this.providerStore, settings);
    const allowAutoModels = Boolean(settings.assistantRouting?.allowAutoModelSelection && candidates.length > 0);
    if (params.eventKind === 'message' && params.executionModeOverride === 'autopilot' &&
        settings.canvas.executionMode === 'autopilot') {
      this.graphService.setPlanReview(params.taskId, false);
    }
    const planFirst = params.executionModeOverride === 'plan_first' ||
      needsPlanReview(this.graphService.getGraph(params.taskId), settings);
    const executionMode = planFirst ? 'plan_first' : 'autopilot';

    const abortSignal = params.abortSignal ?? this.beginChatTurn(params.taskId, params.isCurrent);
    const deltaOwner = () => {
      const identity = abortSignal.identity;
      if (!identity) return {};
      const activity = this.getChatActivity(params.taskId);
      return { ...identity,
        ...(activity?.turn?.chatTurnId === identity.chatTurnId ? { chatActivity: activity } : {}) };
    };
    const emitDone = () => {
      if (params.isCurrent?.() === false) return;
      this.eventBus.emit({
        type: 'chat.delta', ...deltaOwner(), taskId: params.taskId, messageId: params.assistantMsgId,
        timestamp: Date.now(), delta: '', done: true,
      });
    };
    let failed = false;
    let modelUnavailable = false;
    let hasReply = false;

    let replyContent = '';
    let partialText = '';
    let thinkingContent = '';
    let thinkingStart: number | null = null;
    let thinkingEnd: number | null = null;
    const toolSteps: ChatToolStep[] = [];
    const actionCards: ChatActionCard[] = [];
    let modelUsed = '';
    let triggeredRun = false;
    const totalUsage: ChatMessageUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 };

    try {
      const preferredModel = params.preferredModel.trim() || project?.defaultModel?.trim();
      const automatic = !preferredModel && settings.assistantRouting?.allowAutoModelSelection === true;
      const target = this.llmClient.resolveTarget(preferredModel || undefined, 'assistant', automatic ? 'automatic' : 'fixed');
      modelUsed = `${target.provider.id}/${target.model.id}`;

      const buildGraphSnapshot = () => {
        const g = this.graphService.getGraph(params.taskId);
        const r = this.graphService.getRuns(params.taskId);
        if (!g || g.nodes.length === 0) return '(No graph created yet for this task)';
        return [
          `Graph status: ${g.status} | Root goal: ${g.rootGoal}`,
          `Nodes (${g.nodes.length}):`,
          ...g.nodes.map((n) => {
            const ctx = compileNodeContext(g, n.id, r);
            // Tool prompts can contain copies of local queries, commands or endpoint URLs.
            const sum = isLiveToolNode(n) ? '' : n.artifact?.summary?.slice(0, 180) ?? n.prompt.slice(0, 120);
            const extras = [
              n.nodeKind ? `kind=${n.nodeKind}` : '',
              n.toolConfig ? `tool=${n.toolConfig.toolKind}` : '',
              n.artifactEntity ? `asset=${n.artifactEntity.kind}@v${n.artifactEntity.activeVersion}` : '',
              n.meta?.lastModelUsed ? `model=${n.meta.lastModelUsed}` : '',
            ]
              .filter(Boolean)
              .join(', ');
            return `- [${n.id}] (${n.type}, ${n.status}${extras ? `, ${extras}` : ''}) ${n.title}: ${sum} (in: ${ctx.slices.length} edges, ~${ctx.totalTokens} tok)`;
          }),
          `Edges (${g.edges.length}):`,
          ...g.edges.map(
            (e) =>
              `- [${e.id}] ${e.source} --(${e.edgeKind ?? 'context'}:${e.payloadMode})--> ${e.target} (enabled=${e.enabled !== false}, ~${e.tokenEstimate} tok)`,
          ),
        ].join('\n');
      };

      const systemPrompt = [
        'You are the Graph Manager (总控助手) of Orkeva — a Coding-First Universal Living Graph Studio.',
        'Your core architecture:',
        '- You hold an independent conversational context and manage the living execution graph on behalf of the user.',
        '- You NEVER edit code, read source file bodies, or run shell commands directly. Instead, you orchestrate specialized nodes on the canvas using your Graph Manager tools.',
        '- Software engineering is our flagship capability, and the same graph naturally supports writing, image/media creation, live tool nodes (terminal, browser, http_client, database, live_preview), and interactive decision cards.',
        '',
        'Strict Orchestration Principles:',
        '1. **Restraint (No Unnecessary Graphs)**: If the user says hello ("你好"), chats casually, or asks a general conceptual question that does NOT require touching the repository or creating deliverables, answer directly in prose with ZERO tool calls and DO NOT create a graph.',
        '2. **Minimal Right-Sized Graphs**: For a simple read-only codebase question ("where is auth?"), create 1 `explore` node and run it. For a trivial single-point edit or single creative deliverable, create 1 node. NEVER force a 3-node boilerplate pipeline.',
        '3. **Evidence-First for Complex Tasks**: For complex/unfamiliar coding tasks, first inspect_workspace_meta (if needed) and create 1–2 `explore` nodes to map real code before designing `code` / `test` / `verify` nodes. Once exploration finishes, you will automatically wake up at the wave frontier to grow targeted implementation nodes.',
        '4. **Real Failure Triage**: When a verify/code node fails, call `inspect_node_artifact` if needed and diagnose the real root cause (spawn `fix`, `shell`, `test`, or ask the user) rather than blindly retrying.',
        '5. **Ambiguity & Trade-offs**: When requirements are ambiguous or multiple architectural choices exist, either ask directly in chat or create an interactive `decision` node with concrete options.',
        `6. **Execution Mode**: Current mode is \`${executionMode}\`. ${
          executionMode === 'plan_first'
            ? 'In plan_first mode, propose the graph and explain the plan. Only the user can start this revision from the canvas.'
            : 'In autopilot mode, after calling create_nodes for actionable steps, immediately call run_graph so execution begins right away.'
        }`,
        '7. **Spatial & Edge Semantics**: Use `placementHint` thoughtfully (`flow` for main progression, `satellite` for materialized artifacts/tools, `parallel` for A/B forks, `converge` for multi-source merges, `sidecar` for review/critique). Use `edgeKind`: `context` (inputs), `produces` (materialized assets), `derives` (variants), `feedback` (errors/reviews).',
        '',
        params.projectName ? `Bound Project: ${params.projectName} (${params.repoPath})` : `Workspace: ${params.repoPath}`,
        params.modeHint
          ? `<user_selected_mode>${
              params.modeHint === 'image_gen'
                ? 'User explicitly enabled Image Generation mode via the + menu. Create and run an `image_gen` node on the canvas for their request.'
                : params.modeHint === 'write'
                  ? 'User explicitly enabled Canvas Document Writing mode via the + menu. Create and run a `write` node (which morphs into an editable Document Artifact card).'
                  : params.modeHint === 'explore'
                    ? 'User explicitly enabled Deep Explore mode via the + menu. Create read-only `explore` node(s) to thoroughly analyze the codebase before taking any write action.'
                    : 'User explicitly enabled Code Review mode via the + menu. Create a `review` node to inspect changes or targeted code for bugs, security issues, and regressions.'
            }</user_selected_mode>`
          : '',
        params.projectInstructions?.trim()
          ? `<project_instructions>\n${params.projectInstructions.trim()}\n</project_instructions>`
          : '',
        allowAutoModels ? formatCandidatePoolForPrompt(candidates) : '',
        params.selectedNodeId ? `Node focus for this turn: ${params.selectedNodeId}` : '',
        `Current Graph State:\n${buildGraphSnapshot()}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const attachedBlock =
        params.attachedFiles.length > 0
          ? `\n\n<attached_files>\n${params.attachedFiles
              .map((f) => `--- ${f.heading ?? f.path} ---\n${f.content}`)
              .join('\n\n')}\n</attached_files>`
          : '';

      const history = (params.history ?? this.taskRepo.listMessages(params.taskId)).slice(-14);
      const supportsVision = target.model.modalities.input.includes('image');
      const imagesNote =
        !supportsVision && params.attachedImages && params.attachedImages.length > 0
          ? `\n\n[Attached ${params.attachedImages.length} image(s): ${params.attachedImages
              .map((img) => img.label || 'image')
              .join(', ')}. Note: current model does not advertise vision input.]`
          : '';
      const llmMsgs: LlmMessage[] = [
        { role: 'system', content: systemPrompt },
        ...history.map((m, i): LlmMessage => {
          const isCurrentUserTurn =
            !params.syntheticPrompt && i === history.length - 1 && m.role === 'user';
          if (m.role === 'assistant') {
            return { role: 'assistant', content: m.content };
          }
          return {
            role: 'user',
            content: isCurrentUserTurn ? `${m.content}${attachedBlock}${imagesNote}` : m.content,
            images:
              isCurrentUserTurn && supportsVision && params.attachedImages?.length
                ? params.attachedImages
                : undefined,
          };
        }),
      ];

      if (params.syntheticPrompt) {
        llmMsgs.push({ role: 'user', content: params.syntheticPrompt });
      }

      const toolsToOffer = target.model.capabilities.toolCall === false
        ? undefined
        : ASSISTANT_GRAPH_MANAGER_TOOLS.filter((tool) => !planFirst ||
          (tool.name !== 'run_graph' && tool.name !== 'fork_node'));

      for (let step = 0; step < 6; step++) {
        if (abortSignal.aborted) break;

        partialText = '';
        let textBuf = '';
        let thinkBuf = '';
        let lastTextEmit = 0;
        let lastThinkEmit = 0;

        const flushDelta = (kind: 'text' | 'thinking', delta: string, force = false) => {
          if (params.isCurrent && abortSignal.aborted) return;
          const tNow = Date.now();
          if (kind === 'thinking') {
            if (delta) {
              if (thinkingStart === null) thinkingStart = tNow;
              thinkingEnd = tNow;
              thinkingContent += delta;
              thinkBuf += delta;
            }
            if (thinkBuf && (force || tNow - lastThinkEmit >= 80 || thinkBuf.length >= 48)) {
              this.eventBus.emit({
                type: 'chat.delta', ...deltaOwner(),
                taskId: params.taskId,
                messageId: params.assistantMsgId,
                timestamp: tNow,
                kind: 'thinking',
                delta: thinkBuf,
              });
              thinkBuf = '';
              lastThinkEmit = tNow;
            }
          } else {
            if (delta) { textBuf += delta; partialText += delta; }
            if (textBuf && (force || tNow - lastTextEmit >= 65 || textBuf.length >= 36)) {
              this.eventBus.emit({
                type: 'chat.delta', ...deltaOwner(),
                taskId: params.taskId,
                messageId: params.assistantMsgId,
                timestamp: tNow,
                kind: 'text',
                delta: textBuf,
              });
              textBuf = '';
              lastTextEmit = tNow;
            }
          }
        };

        // Keep prepared project text bound through the last asynchronous boundary
        // before each provider dispatch (including tool follow-up steps).
        if (params.recheckAttachmentScope) {
          await params.recheckAttachmentScope();
          this.requireCurrentChatOwner(params.isCurrent);
          if (abortSignal.aborted) break;
        }
        const res = await this.llmClient.streamTurn({
          target,
          messages: llmMsgs,
          tools: toolsToOffer,
          maxTokens: 2048,
          reasoningEffortOverride: params.reasoningEffortOverride || undefined,
          abortSignal,
          onThinkingDelta: (d) => flushDelta('thinking', d),
          onTextDelta: (d) => flushDelta('text', d),
        });

        if (params.isCurrent && abortSignal.aborted) break;
        flushDelta('thinking', '', true);
        flushDelta('text', '', true);

        totalUsage.promptTokens += res.usage.promptTokens;
        totalUsage.completionTokens += res.usage.completionTokens;
        totalUsage.totalTokens += res.usage.totalTokens;
        if (res.usage.costUsd !== undefined) {
          totalUsage.costUsd =
            Math.round(((totalUsage.costUsd ?? 0) + res.usage.costUsd) * 1_000_000) / 1_000_000;
        }

        if (res.text) replyContent += (replyContent ? '\n' : '') + res.text;
        partialText = '';

        llmMsgs.push(toAssistantLlmMessage(res));

        if (res.toolCalls.length === 0 || abortSignal.aborted) break;

        for (const tc of res.toolCalls) {
          if (abortSignal.aborted) break;
          const args = safeParseRecord(tc.argumentsJson);
          const tCallStart = Date.now();
          const argsSummary = summarizeGraphToolArgs(tc.name, args);
          const liveStep: ChatToolStep = {
            callId: tc.id,
            tool: tc.name,
            argsSummary,
            status: 'running',
            timestamp: tCallStart,
          };
          toolSteps.push(liveStep);
          this.eventBus.emit({
            type: 'chat.delta', ...deltaOwner(),
            taskId: params.taskId,
            messageId: params.assistantMsgId,
            timestamp: tCallStart,
            delta: '',
            toolStep: { ...liveStep },
          });

          const outcome = await this.executeGraphManagerTool({
            taskId: params.taskId,
            toolName: tc.name,
            isCurrent: params.isCurrent ? () => !abortSignal.aborted : undefined,
            args,
            planFirst,
            repoPath: params.repoPath,
            projectInstructions: params.projectInstructions,
            attachedFiles: params.attachedFiles,
            candidates,
            allowAutoModels,
            actionCards,
          });
          if (params.isCurrent && abortSignal.aborted) break;
          if (tc.name === 'run_graph' && outcome.ok) triggeredRun = true;

          liveStep.status = outcome.ok === false ? 'error' : 'ok';
          liveStep.durationMs = Date.now() - tCallStart;
          liveStep.preview =
            typeof outcome.error === 'string'
              ? outcome.error
              : summarizeGraphToolOutcome(tc.name, outcome);

          this.eventBus.emit({
            type: 'chat.delta', ...deltaOwner(),
            taskId: params.taskId,
            messageId: params.assistantMsgId,
            timestamp: Date.now(),
            delta: '',
            toolStep: { ...liveStep },
          });

          llmMsgs.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify(outcome),
          });
        }
      }

      if (abortSignal.stopRequested && partialText.trim()) replyContent += (replyContent ? '\n' : '') + partialText;
      hasReply = Boolean(replyContent.trim() || actionCards.length > 0);
      replyContent =
        replyContent.trim() ||
        (abortSignal.aborted
          ? (hasReply ? '' : '已停止生成。')
          : actionCards.length > 0
            ? '已完成画布编排操作。'
            : '已完成。');
      emitDone();
    } catch (err) {
      failed = !abortSignal.aborted;
      if (abortSignal.aborted) {
        if (abortSignal.stopRequested && partialText.trim()) replyContent += (replyContent ? '\n' : '') + partialText;
        hasReply = Boolean(replyContent.trim() || actionCards.length > 0);
        replyContent = replyContent.trim() || (hasReply ? '' : '已停止生成。');
        emitDone();
      } else {
        logger.error('chat', 'Assistant Graph Manager turn failed', {
          taskId: params.taskId,
          error: err instanceof Error ? err.message : String(err),
        });
        if (err instanceof NoConfiguredModelError) {
          modelUnavailable = true;
          replyContent = err.message;
        } else {
          replyContent = `执行请求失败：${err instanceof Error ? err.message : String(err)}`;
        }
        emitDone();
      }
    } finally {
      if (!params.abortSignal) this.finishChatTurn(params.taskId, abortSignal);
    }

    return {
      replyContent,
      thinking: thinkingContent.trim(),
      thinkingDurationMs:
        thinkingStart !== null && thinkingEnd !== null
          ? Math.max(100, thinkingEnd - thinkingStart)
          : undefined,
      toolSteps,
      actionCards,
      modelUsed,
      triggeredRun,
      aborted: abortSignal.aborted, hasReply,
      outcome: abortSignal.aborted ? 'cancelled'
        : modelUnavailable ? 'model-unavailable' : failed ? 'failed' : hasReply ? 'completed' : 'empty',
      durationMs: Date.now() - startedAt,
      usage: totalUsage.totalTokens > 0 ? totalUsage : undefined,
    };
  }

  private async executeGraphManagerTool(params: {
    taskId: string;
    isCurrent?: () => boolean;
    toolName: string;
    args: Record<string, unknown>;
    planFirst: boolean;
    repoPath: string;
    projectInstructions?: string;
    attachedFiles: PreparedAttachment[];
    candidates: CandidateModelProfile[];
    allowAutoModels: boolean;
    actionCards: ChatActionCard[];
  }): Promise<Record<string, unknown>> {
    if (params.isCurrent?.() === false) return { ok: false, error: 'Chat turn is no longer current.' };
    const review = params.planFirst || needsPlanReview(this.graphService.getGraph(params.taskId), this.getSettings());
    if (review) {
      if (params.toolName === 'run_graph' || params.toolName === 'fork_node' ||
          (params.toolName === 'control_graph' && String(params.args.action) === 'resume')) {
        return { ok: false, error: 'Awaiting review. Only the user can start this plan from the canvas.' };
      }
    }

    const { taskId, toolName, args, repoPath, projectInstructions, attachedFiles, candidates, allowAutoModels, actionCards } = params;

    this.graphService.requireWorkspace(taskId, repoPath);
    switch (toolName) {
      case 'create_nodes': {
        const rawNodes = Array.isArray(args.nodes) ? (args.nodes as Array<Record<string, unknown>>) : [];
        if (rawNodes.length === 0) return { ok: false, error: 'nodes[] must contain at least 1 node' };

        const specs: BatchCreateNodeSpec[] = rawNodes.slice(0, 6).map((rn) => {
          const type = String(rn.type ?? 'code') as NodeType;
          const validated = validateAssistantModelChoice(
            typeof rn.model === 'string' ? rn.model : undefined,
            typeof rn.reasoningEffort === 'string' ? rn.reasoningEffort : undefined,
            candidates,
            allowAutoModels,
          );

          const toolKind = typeof rn.toolKind === 'string' ? (rn.toolKind as ToolNodeKind) : undefined;
          const nodeKind: NodeKind | undefined =
            type === 'tool' || toolKind
              ? 'tool'
              : type === 'decision'
                ? 'decision'
                : type === 'artifact'
                  ? 'artifact'
                  : type === 'group'
                    ? 'group'
                    : 'process';

          const rawDecOpts = Array.isArray(rn.decisionOptions)
            ? (rn.decisionOptions as Array<Record<string, unknown>>)
            : undefined;

          return {
            tempId: typeof rn.tempId === 'string' ? rn.tempId : undefined,
            type: toolKind ? 'tool' : type,
            nodeKind,
            title: String(rn.title ?? '新节点'),
            prompt: typeof rn.prompt === 'string' ? rn.prompt : '',
            placementHint: typeof rn.placementHint === 'string' ? (rn.placementHint as PlacementHint) : undefined,
            model: validated.model,
            reasoningEffort: validated.reasoningEffort,
            lifecycleMode:
              typeof rn.lifecycleMode === 'string'
                ? (rn.lifecycleMode as 'keep' | 'morph' | 'dissolve')
                : undefined,
            toolConfig: toolKind
              ? {
                  toolKind,
                  command: typeof rn.toolCommand === 'string' ? rn.toolCommand : undefined,
                  url: typeof rn.toolUrl === 'string' ? rn.toolUrl : undefined,
                }
              : undefined,
            decisionState:
              nodeKind === 'decision'
                ? {
                    question:
                      typeof rn.decisionQuestion === 'string'
                        ? rn.decisionQuestion
                        : String(rn.prompt ?? rn.title ?? '请选择执行方案'),
                    options: (rawDecOpts ?? []).map((o, i) => ({
                      id: String(o.id ?? `opt_${i + 1}`),
                      label: String(o.label ?? `方案 ${i + 1}`),
                      description: typeof o.description === 'string' ? o.description : undefined,
                      recommended: Boolean(o.recommended),
                    })),
                    allowCustom: true,
                  }
                : undefined,
          };
        });

        const rawEdges = Array.isArray(args.edges) ? (args.edges as Array<Record<string, unknown>>) : [];
        const edgeSpecs: BatchCreateEdgeSpec[] = rawEdges.map((re) => ({
          source: String(re.source ?? ''),
          target: String(re.target ?? ''),
          edgeKind: typeof re.edgeKind === 'string' ? (re.edgeKind as EdgeKind) : 'context',
          payloadMode: typeof re.payloadMode === 'string' ? (re.payloadMode as EdgePayloadMode) : 'summary',
          label: typeof re.label === 'string' ? re.label : undefined,
        }));

        const { createdNodes, createdEdges } = this.graphService.batchCreateNodes(taskId, {
          rootGoal: typeof args.rootGoal === 'string' ? args.rootGoal : undefined,
          repoPath,
          attachedFiles,
          nodes: specs,
          edges: edgeSpecs,
          requirePlanReview: review,
        });

        actionCards.push({
          id: `card_${Date.now().toString(36)}_${actionCards.length}`,
          kind: 'graph_planned',
          title: `已编排 ${createdNodes.length} 个节点`,
          detail: createdNodes.map((n) => n.title).join(' · ').slice(0, 64),
          targetNodeIds: createdNodes.map((n) => n.id),
          targetEdgeIds: createdEdges.map((e) => e.id),
        });

        return {
          ok: true,
          createdNodes: createdNodes.map((n) => ({
            id: n.id,
            title: n.title,
            type: n.type,
            model: n.config.model || '(default)',
            reasoningEffort: n.config.reasoningEffort || '(default)',
          })),
          createdEdgeCount: createdEdges.length,
        };
      }

      case 'update_node': {
        if (review) this.graphService.setPlanReview(taskId, true);
        if (args.toolPermissions !== undefined) {
          return { ok: false, error: 'Only the user can change tool permissions on the canvas.' };
        }
        const nodeId = String(args.nodeId ?? '');
        const existing = this.graphService.getGraph(taskId)?.nodes.find((n) => n.id === nodeId);
        if (!existing) return { ok: false, error: 'Node not found' };

        const validated =
          typeof args.model === 'string' || typeof args.reasoningEffort === 'string'
            ? validateAssistantModelChoice(
                typeof args.model === 'string' ? args.model : undefined,
                typeof args.reasoningEffort === 'string' ? args.reasoningEffort : undefined,
                candidates,
                allowAutoModels,
              )
            : null;

        // A known, automatic choice may be revised; a manual or legacy
        // assignment must not be replaced by a model tool.
        const assignedModel = existing.config.model?.trim();
        const fixedAssignment = existing.config.modelLockedByUser ||
          (assignedModel && assignedModel !== existing.config.automaticModelRef);
        const modelPatch =
          allowAutoModels && validated && !fixedAssignment && typeof args.model === 'string'
            ? validated.model
            : undefined;
        const effortPatch =
          validated && typeof args.reasoningEffort === 'string'
            ? validated.reasoningEffort
            : undefined;

        const updated = this.graphService.updateNode(taskId, nodeId, {
          title: typeof args.title === 'string' ? args.title : undefined,
          prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
          model: modelPatch,
          automaticModelRef: modelPatch || undefined,
          reasoningEffort: effortPatch,
        });
        if (!updated) return { ok: false, error: 'Update failed' };
        return { ok: true, nodeId: updated.id, title: updated.title };
      }

      case 'delete_node': {
        if (review) this.graphService.setPlanReview(taskId, true);
        const nodeId = String(args.nodeId ?? '');
        const res = await this.graphService.deleteNode(taskId, nodeId, {
          rewireBypass: Boolean(args.rewireBypass),
        });
        if (!res.ok) return { ok: false, error: res.error };
        actionCards.push({
          id: `card_${Date.now().toString(36)}_${actionCards.length}`,
          kind: 'edge_deleted',
          title: '已移除节点',
          detail: nodeId,
          targetNodeIds: [],
          targetEdgeIds: [],
        });
        return { ok: true, deletedNodeId: nodeId };
      }

      case 'manage_edge': {
        if (review) this.graphService.setPlanReview(taskId, true);
        const action = String(args.action ?? 'create');
        const graph = this.graphService.getGraph(taskId);
        if (!graph) return { ok: false, error: 'Graph not found' };

        if (action === 'create') {
          const src = String(args.sourceNodeId ?? '');
          const dst = String(args.targetNodeId ?? '');
          const mode = (args.payloadMode as EdgePayloadMode | undefined) ?? 'summary';
          const edgeKind = (args.edgeKind as EdgeKind | undefined) ?? 'context';
          const res = this.graphService.createEdge(taskId, src, dst, mode, edgeKind);
          if ('error' in res) return { ok: false, error: res.error };
          actionCards.push({
            id: `card_${Date.now().toString(36)}_${actionCards.length}`,
            kind: 'edge_updated',
            title: `新建连线 (${edgeKind}:${mode})`,
            detail: `${src} → ${dst}`,
            targetNodeIds: [dst],
            targetEdgeIds: [res.edge.id],
            payloadMode: mode,
          });
          return { ok: true, edgeId: res.edge.id };
        }

        const edgeId = typeof args.edgeId === 'string' ? args.edgeId : undefined;
        const src = typeof args.sourceNodeId === 'string' ? args.sourceNodeId : undefined;
        const dst = typeof args.targetNodeId === 'string' ? args.targetNodeId : undefined;
        const found = edgeId
          ? graph.edges.find((e) => e.id === edgeId)
          : graph.edges.find((e) => (!src || e.source === src) && (!dst || e.target === dst));
        if (!found) return { ok: false, error: 'Edge not found' };

        if (action === 'delete') {
          this.graphService.deleteEdge(taskId, found.id);
          return { ok: true, deletedEdgeId: found.id };
        }

        const updated = this.graphService.updateEdge(taskId, found.id, {
          edgeKind: typeof args.edgeKind === 'string' ? (args.edgeKind as EdgeKind) : undefined,
          payloadMode:
            typeof args.payloadMode === 'string' ? (args.payloadMode as EdgePayloadMode) : undefined,
          enabled: typeof args.enabled === 'boolean' ? args.enabled : undefined,
        });
        return { ok: Boolean(updated), edgeId: found.id };
      }

      case 'fork_node': {
        const nodeId = String(args.nodeId ?? '');
        const prompt = typeof args.prompt === 'string' ? args.prompt : undefined;
        const forked = await this.graphService.forkNode(taskId, nodeId, prompt, projectInstructions, params.isCurrent);
        if (!forked) return { ok: false, error: 'Node not found' };
        actionCards.push({
          id: `card_${Date.now().toString(36)}_${actionCards.length}`,
          kind: 'node_forked',
          title: forked.title,
          detail: `分叉自 ${nodeId}`,
          targetNodeIds: [forked.id],
          targetEdgeIds: [],
        });
        return { ok: true, nodeId: forked.id, worktreePath: forked.meta?.worktreePath };
      }

      case 'run_graph': {
        const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined;
        const ok = nodeId
          ? await this.graphService.rerunNode(taskId, nodeId, projectInstructions)
          : this.graphService.runPendingOrStale(taskId, projectInstructions);
        if (!ok) return { ok: false, error: 'No pending/stale nodes ready to run' };
        actionCards.push({
          id: `card_${Date.now().toString(36)}_${actionCards.length}`,
          kind: 'graph_resumed',
          title: nodeId ? `触发重跑 · ${nodeId}` : '已启动执行波次',
          detail: '推进就绪节点',
          targetNodeIds: nodeId ? [nodeId] : [],
          targetEdgeIds: [],
        });
        return { ok: true };
      }

      case 'control_graph': {
        const action = String(args.action ?? 'pause');
        if (action === 'pause') this.graphService.pause(taskId);
        else if (action === 'resume') this.graphService.resume(taskId, projectInstructions);
        else if (action === 'stop') this.graphService.stop(taskId);
        return { ok: true, action };
      }

      case 'inspect_node_artifact': {
        const nodeId = String(args.nodeId ?? '');
        const graph = this.graphService.getGraph(taskId);
        const node = graph?.nodes.find((n) => n.id === nodeId);
        if (!node) return { ok: false, error: 'Node not found' };
        return {
          ok: true,
          nodeId: node.id,
          type: node.type,
          status: node.status,
          artifact: !isLiveToolNode(node) && node.artifact
            ? {
                summary: node.artifact.summary,
                decisions: node.artifact.decisions,
                openQuestions: node.artifact.openQuestions,
                filesChanged: node.artifact.filesChanged,
                insertions: node.artifact.insertions,
                deletions: node.artifact.deletions,
                files: node.artifact.files.slice(0, 12),
                diff: node.artifact.diff?.slice(0, 8000),
                testResult: node.artifact.testResult
                  ? {
                      command: node.artifact.testResult.command,
                      exitCode: node.artifact.testResult.exitCode,
                      errorSummary: node.artifact.testResult.errorSummary,
                      output: node.artifact.testResult.output.slice(0, 5000),
                    }
                  : undefined,
              }
            : null,
          artifactEntity: !isLiveToolNode(node) && node.artifactEntity
            ? {
                kind: node.artifactEntity.kind,
                activeVersion: node.artifactEntity.activeVersion,
                assetUrl: node.artifactEntity.assetUrl,
                content: node.artifactEntity.content?.slice(0, 5000),
              }
            : null,
          toolSnapshot: projectToolSnapshotForModel(node.toolConfig, node.toolSnapshot, 'inspect') ?? null,
        };
      }

      case 'inspect_workspace_meta': {
        const [projInfo, dirList] = await Promise.all([
          this.toolRegistry.execute('project_info', {}, { repoPath, authorizeTool: isInspection }),
          this.toolRegistry.execute('list_dir', { path: '.', depth: 2, maxEntries: 70 }, {
            repoPath, authorizeTool: isInspection,
          }),
        ]);
        return {
          ok: true,
          project: projInfo.data ?? {},
          entries: (dirList.data as { entries?: unknown } | undefined)?.entries ?? [],
        };
      }

      default:
        return { ok: false, error: `Unknown graph manager tool: ${toolName}` };
    }
  }

  private createAssistantMessage(
    taskId: string,
    id: string,
    turn: AssistantReply,
    eventKind: 'message' | 'orchestration',
  ): ChatMessage {
    return {
      id,
      taskId,
      role: 'assistant',
      content: turn.replyContent,
      thinking: turn.thinking || undefined,
      thinkingDurationMs: turn.thinkingDurationMs,
      toolSteps: turn.toolSteps ?? [],
      durationMs: turn.durationMs,
      usage: turn.usage,
      eventKind,
      attachments: [],
      actionCards: turn.actionCards,
      model: turn.modelUsed || undefined,
      createdAt: Date.now(),
    };
  }

  private finalizeAssistantMessage(
    taskId: string,
    id: string,
    turn: AssistantReply,
    eventKind: 'message' | 'orchestration',
  ): ChatMessage {
    const message = this.createAssistantMessage(taskId, id, turn, eventKind);
    if (this.taskRepo.getById(taskId)) this.appendChatMessage(message);
    return message;
  }

  private completeOrdinaryReply(userMessage: ChatMessage, assistantId: string, turn: AssistantReply, cancelled = false) {
    const assistantMessage = this.createAssistantMessage(userMessage.taskId, assistantId, turn, 'message');
    if (cancelled) assistantMessage.completion = 'cancelled';
    const revision = this.appendChatMessage(assistantMessage);
    return { userMessage, assistantMessage, ...(typeof revision === 'number' ? { chatRevision: revision } : {}) };
  }

  private appendChatMessage(message: ChatMessage): number | void {
    const revision = this.taskRepo.appendMessage(message);
    this.eventBus.emit({
      type: 'chat.message', taskId: message.taskId, timestamp: message.createdAt, message,
      revision: typeof revision === 'number' ? revision : undefined,
    });
    return revision;
  }

  private requireAttachmentLimit(items: ChatAttachment[]) {
    const kind = attachmentLimitViolation(items);
    if (kind) throw new ChatHistoryChangeError(400, `At most ${CHAT_ATTACHMENT_LIMITS[kind]} ${kind} attachments per message.`);
  }

  private async projectAttachmentRoot(att: ChatAttachment, taskId: string, createdAt: number, expectedRoot?: string) {
    const source = att.source;
    const unavailable = () => new ChatHistoryChangeError(409, 'Attachment source is no longer available.');
    if (att.kind !== 'file' || source?.kind !== 'project-file' || !isChatProjectPath(att.value) || !this.requireAttachmentRoot)
      throw unavailable();
    const currentRoot = () => {
      const task = this.taskRepo.getById(taskId);
      if (!task || task.createdAt !== createdAt || task.projectId !== source.projectId) throw unavailable();
      const { project, repoPath } = this.graphService.requireWorkspace(taskId, expectedRoot);
      if (!project || project.id !== source.projectId || project.createdAt !== source.projectCreatedAt) throw unavailable();
      return repoPath;
    };
    const root = currentRoot();
    if (await this.requireAttachmentRoot(source.projectId, source.projectCreatedAt) !== root || currentRoot() !== root) throw unavailable();
    return root;
  }

  private async authorizeProjectFiles(items: ChatAttachment[], taskId: string, createdAt: number, root: string) {
    // A message may contain six references; validate every path, but fetch the
    // physical project grant only once for an identical registration.
    const first = items.find(item => item.source?.kind === 'project-file');
    if (!first) return;
    if (items.some(item => item.source?.kind === 'project-file' &&
        (item.kind !== 'file' || !isChatProjectPath(item.value) || attachmentSourceKey(item.source) !== attachmentSourceKey(first.source))))
      throw new ChatHistoryChangeError(409, 'Attachment sources differ from the task project.');
    await this.projectAttachmentRoot(first, taskId, createdAt, root);
  }

  private attachmentRecheck(items: ChatAttachment[], taskId: string, createdAt: number, root: string) {
    return items.some(item => item.source?.kind === 'project-file')
      ? () => this.authorizeProjectFiles(items, taskId, createdAt, root) : undefined;
  }

  /** A historical read takes no caller-supplied path or project. Both are
   * derived from the currently visible, persisted user message. */
  public async previewHistoryAttachment(taskId: string, messageId: string, index: number, createdAt: number) {
    const recorded = () => {
      const task = this.taskRepo.getById(taskId);
      if (!task) throw new ChatHistoryChangeError(404, 'Task not found.');
      if (task.createdAt !== createdAt) throw this.instanceChanged();
      const item = this.taskRepo.getCurrentUserAttachment?.(taskId, createdAt, messageId, index);
      if (!item || item.kind !== 'file' || item.source?.kind !== 'project-file') throw new ChatHistoryChangeError(404, 'Attachment not available.');
      return item;
    };
    const item = recorded();
    const root = await this.projectAttachmentRoot(item, taskId, createdAt);
    const preview = await this.fsPort?.readFilePreview?.(root, item.value, 300, CHAT_FILE_PREVIEW_CHARS);
    await this.projectAttachmentRoot(item, taskId, createdAt, root);
    if (!equalChatAttachments([item], [recorded()])) throw new ChatHistoryChangeError(409, 'Attachment changed.');
    if (!preview) throw new ChatHistoryChangeError(404, 'Attachment not available.');
    return { path: item.value, content: boundedChatText(preview.content, CHAT_FILE_PREVIEW_CHARS),
      truncated: preview.truncated || preview.content.length > CHAT_FILE_PREVIEW_CHARS };
  }

  private async readAttachedFiles(
    repoPath: string, attachments: ChatAttachment[], taskId: string, createdAt: number, isCurrent?: () => boolean,
  ): Promise<PreparedAttachment[]> {
    const out: PreparedAttachment[] = [];
    for (const [index, att] of attachments.entries()) {
      if (att.kind !== 'file') continue;
      if (isCurrent?.() === false) return [];
      if (att.source?.kind === 'project-file') {
        const root = await this.projectAttachmentRoot(att, taskId, createdAt, repoPath);
        const preview = await this.fsPort?.readFilePreview?.(root, att.value, 180, CHAT_FILE_CONTEXT_CHARS);
        await this.projectAttachmentRoot(att, taskId, createdAt, root);
        if (!preview) throw new ChatHistoryChangeError(409, 'Attachment file could not be read.');
        out.push({ path: att.value, content: boundedChatText(preview.content, CHAT_FILE_CONTEXT_CHARS),
          heading: attachmentHeading(index, 'project-file', preview.truncated || preview.content.length > CHAT_FILE_CONTEXT_CHARS, att.value) });
      } else if (att.source?.kind !== 'browser-file' && att.content !== undefined) {
        const path = att.label || att.value;
        const source = att.source?.kind === 'browser-text' ? 'browser-text' : 'legacy-inline';
        const truncated = att.content.length > CHAT_FILE_CONTEXT_CHARS ||
          (att.source?.kind === 'browser-text' && att.source.contextTruncated);
        out.push({ path, content: boundedChatText(att.content, CHAT_FILE_CONTEXT_CHARS),
          heading: attachmentHeading(index, source, truncated, path) });
      }
      // A legacy name without inline content is not permission to read any file.
    }
    if (isCurrent?.() === false) return [];
    // 2. Referenced graph node attachments
    const nodeAtts = attachments.filter((a) => a.kind === 'node');
    if (nodeAtts.length > 0 && taskId) {
      const graph = this.graphService.getGraph(taskId);
      for (const att of nodeAtts) {
        const node = graph?.nodes.find((n) => n.id === att.value);
        if (!node) continue;
        const summary = [
          `Node [${node.id}] (${node.type}/${node.status}): ${node.title}`,
          node.artifact?.summary ? `Summary: ${node.artifact.summary}` : '',
          node.artifactEntity?.content ? `Content:\n${node.artifactEntity.content.slice(0, 4000)}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        out.push({ path: `node:${node.title}`, content: summary });
      }
    }

    return out;
  }

  private async readAttachedImages(
    taskId: string,
    attachments: ChatAttachment[],
    isCurrent?: () => boolean,
  ): Promise<LlmImagePart[]> {
    const imgAtts = attachments.filter((a) => a.kind === 'image');
    if (imgAtts.length === 0) return [];
    const out: LlmImagePart[] = [];
    for (const att of imgAtts) {
      if (isCurrent?.() === false) return out;
      const rawUrl = att.assetUrl || att.value;
      if (!rawUrl) continue;
      if (rawUrl.startsWith('data:')) {
        const m = /^data:([^;,]+)(?:;[^,]+)*;base64,(.+)$/s.exec(rawUrl);
        if (m) {
          out.push({ mimeType: m[1]!, base64: m[2]!, label: att.label });
        }
        continue;
      }
      const apiMatch = /^\/api\/assets\/([^/]+)\/([^/?#]+)/.exec(rawUrl);
      if (apiMatch && this.assetStore) {
        try {
          const assetTask = decodeURIComponent(apiMatch[1]!);
          const fileName = decodeURIComponent(apiMatch[2]!);
          const loaded = await this.assetStore.readAsset(assetTask || taskId, fileName);
          if (loaded) {
            out.push({
              mimeType: att.mimeType || loaded.mimeType || 'image/png',
              base64: loaded.buffer.toString('base64'),
              label: att.label,
            });
          }
        } catch {
          // ignore unreadable asset
        }
      }
    }
    return out;
  }
}

function safeParseRecord(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function summarizeGraphToolArgs(tool: string, args: Record<string, unknown>): string {
  if (tool === 'create_nodes') {
    const list = Array.isArray(args.nodes) ? (args.nodes as Array<{ title?: string }>) : [];
    return `${list.length} 个节点：${list.map((n) => n.title).filter(Boolean).slice(0, 3).join(' · ')}`;
  }
  if (tool === 'inspect_workspace_meta') return '扫描工作区包管理与顶层目录';
  if (tool === 'inspect_node_artifact') return `检视节点 ${String(args.nodeId ?? '')}`;
  if (tool === 'run_graph') return args.nodeId ? `重跑节点 ${String(args.nodeId)}` : '启动画布待执行波次';
  if (tool === 'manage_edge') return `${String(args.action ?? 'update')} edge`;
  if (tool === 'fork_node') return `分叉节点 ${String(args.nodeId ?? '')}`;
  if (tool === 'delete_node') return `移除节点 ${String(args.nodeId ?? '')}`;
  if (tool === 'update_node') return `调整节点 ${String(args.nodeId ?? '')}`;
  if (tool === 'control_graph') return String(args.action ?? 'control');
  return tool;
}

function summarizeGraphToolOutcome(tool: string, outcome: Record<string, unknown>): string {
  if (tool === 'create_nodes' && Array.isArray(outcome.createdNodes)) {
    return `已创建 ${outcome.createdNodes.length} 个节点`;
  }
  if (tool === 'inspect_workspace_meta') {
    const p = outcome.project as { packageManager?: string; name?: string } | undefined;
    return p?.packageManager ? `${p.name ?? ''} (${p.packageManager})` : '已读取工作区元信息';
  }
  return outcome.ok ? '已完成' : String(outcome.error ?? '失败');
}
