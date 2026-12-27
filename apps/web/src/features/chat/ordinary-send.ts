import { ChatHistorySnapshotSchema, ChatMessageSchema, equalChatAttachments, ordinaryChatMessageId,
  type ChatMessage, type SendChatMessageRequest } from '@orkeva/shared';
import { createActionLeases } from '../../components/ui/action-leases';
import { apiClient, ChatTaskInstanceChangedError, ChatTurnCancelledError } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { isChatTaskInstanceConflicted } from './chat-task-instance-conflict';
import { chatTurnOwner } from './chat-turn-control';

type Input = Omit<SendChatMessageRequest, 'replaceFromMessageId' | 'expectedChatRevision' | 'expectedTaskCreatedAt' | 'submissionId' | 'chatTurnId'>;
export type OrdinaryRetry = Readonly<{ taskId: string; createdAt: number; projectId: string | null;
  wire: SendChatMessageRequest & { submissionId: string } }>;
export type OrdinarySendResult = { accepted: boolean; retry?: OrdinaryRetry; assistantMessage?: ChatMessage; recordedOnly?: boolean; cancelled?: boolean };
type Scope = Readonly<{ taskId: string; createdAt: number; projectId: string | null; visit: number;
  revision: number; priorIds: readonly string[] }>;
type Store = ReturnType<typeof useGraphStore.getState>;

export function captureOrdinarySend(state: Store): Scope | undefined {
  const task = state.activeTask;
  if (!task || task.id !== state.activeTaskId || state.loadingTask || isChatTaskInstanceConflicted(task)) return;
  return { taskId: task.id, createdAt: task.createdAt, projectId: task.projectId, visit: state.getTaskVisit(),
    revision: state.chatRevision, priorIds: state.messages.map(message => message.id) };
}

function owns(scope: Scope, state = useGraphStore.getState()): boolean {
  return !state.loadingTask && state.activeTaskId === scope.taskId && state.activeTask?.id === scope.taskId &&
    state.activeTask.createdAt === scope.createdAt && state.getTaskVisit() === scope.visit &&
    !isChatTaskInstanceConflicted(state.activeTask);
}

function newSubmissionId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function message(raw: unknown, taskId: string, role: ChatMessage['role']): ChatMessage | undefined {
  const value = raw as Partial<ChatMessage> | null;
  // A direct ordinary receipt is a complete message, not just a transport ACK.
  if (!value || !Array.isArray(value.attachments) || !Array.isArray(value.actionCards) || !Array.isArray(value.toolSteps)) return;
  const parsed = ChatMessageSchema.safeParse(raw);
  return parsed.success && parsed.data.id.trim() && parsed.data.taskId === taskId && parsed.data.role === role &&
    Number.isFinite(parsed.data.createdAt) && parsed.data.eventKind !== 'orchestration' ? parsed.data : undefined;
}

function matchesUser(user: ChatMessage, wire: OrdinaryRetry['wire']): boolean {
  return user.content === wire.content.trim() && equalChatAttachments(user.attachments, wire.attachments ?? []);
}

type Pair = Readonly<{ userMessage: ChatMessage; assistantMessage: ChatMessage }>;
export function readOrdinaryReceipt(scope: Scope, wire: OrdinaryRetry['wire'], raw: unknown): Pair | undefined {
  const value = raw as Partial<Pair> | null;
  const userMessage = message(value?.userMessage, scope.taskId, 'user');
  const assistantMessage = message(value?.assistantMessage, scope.taskId, 'assistant');
  if (!userMessage || !assistantMessage || userMessage.id === assistantMessage.id || !matchesUser(userMessage, wire)) return;
  const userId = ordinaryChatMessageId(wire.submissionId, 'user');
  const assistantId = ordinaryChatMessageId(wire.submissionId, 'assistant');
  const correlated = userMessage.id === userId && assistantMessage.id === assistantId;
  // Older local servers legitimately return only their generated IDs. Accept
  // a full, matching new HTTP pair, but never infer legacy receipts from text
  // in a later read, or accept another correlated submission's IDs.
  if (!correlated && (userMessage.id.startsWith('msg_send_') || assistantMessage.id.startsWith('msg_send_') ||
      scope.priorIds.includes(userMessage.id) || scope.priorIds.includes(assistantMessage.id))) return;
  return { userMessage, assistantMessage };
}

function confirmedHistory(taskId: string, messages: unknown, revision: unknown) {
  const parsed = ChatHistorySnapshotSchema.safeParse({ messages, revision });
  if (!parsed.success || parsed.data.messages.some(item => item.taskId !== taskId || !item.id.trim()) ||
      new Set(parsed.data.messages.map(item => item.id)).size !== parsed.data.messages.length) return;
  return parsed.data;
}

function containsPair(messages: readonly ChatMessage[], pair: Pair): boolean {
  return messages.some(item => item.id === pair.userMessage.id) && messages.some(item => item.id === pair.assistantMessage.id);
}

/** A valid HTTP pair is enough to show the confirmed turn even without WS.
 * Never replace another revision with it: only merge onto the captured prefix
 * plus the exact expected partial WS append. Revisionless legacy pairs wait
 * for an authoritative read/WS receipt rather than inventing a revision. */
function publishPair(scope: Scope, pair: Pair, revision: unknown): boolean {
  const state = useGraphStore.getState();
  if (!owns(scope, state)) return false;
  if (containsPair(state.messages, pair)) return true;
  const ids = state.messages.map(item => item.id);
  const tail = ids.slice(scope.priorIds.length);
  if (scope.priorIds.some((id, index) => ids[index] !== id) ||
      tail.length > 1 || (tail.length === 1 && tail[0] !== pair.userMessage.id) ||
      state.chatRevision !== scope.revision + tail.length) return false;
  const declared = typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
  if (declared !== undefined && declared !== scope.revision + 2) return false;
  state.replaceMessages([...state.messages.slice(0, scope.priorIds.length), pair.userMessage, pair.assistantMessage],
    declared ?? state.chatRevision);
  return true;
}

function recordedSubmission(messages: readonly ChatMessage[], retry: OrdinaryRetry): OrdinarySendResult | null {
  const userId = ordinaryChatMessageId(retry.wire.submissionId, 'user');
  const assistantId = ordinaryChatMessageId(retry.wire.submissionId, 'assistant');
  const recorded = messages.find(item => item.id === userId && item.role === 'user' &&
    item.taskId === retry.taskId && matchesUser(item, retry.wire));
  if (!recorded) return null;
  const assistant = messages.find(item => item.id === assistantId && item.role === 'assistant' && item.taskId === retry.taskId);
  return { accepted: true, assistantMessage: assistant, recordedOnly: !assistant, cancelled: assistant?.completion === 'cancelled' };
}

async function readBack(scope: Scope, retry: OrdinaryRetry, pair?: Pair): Promise<OrdinarySendResult | null> {
  if (!owns(scope)) return null;
  const local = () => owns(scope) ? recordedSubmission(useGraphStore.getState().messages, retry) : null;
  const witnessed = !pair && local();
  if (witnessed) return witnessed;
  try {
    // Full detail proves the exact task incarnation; a bare /messages read
    // cannot distinguish a reused task ID. Apply only its history, not editor,
    // graph, selections, or current task state.
    const detail = await apiClient.getTaskDetail(scope.taskId);
    if (!owns(scope) || detail.task?.id !== scope.taskId || detail.task.createdAt !== scope.createdAt) return null;
    const snapshot = confirmedHistory(scope.taskId, detail.messages, detail.chatRevision);
    if (!snapshot) return local();
    const current = useGraphStore.getState();
    if (snapshot.revision < current.chatRevision) return local();
    if (pair && !containsPair(snapshot.messages, pair) && snapshot.revision < scope.revision + 2) return local();
    current.replaceMessages(snapshot.messages, snapshot.revision);
    // Only the persisted identity proves an uncertain send was received.
    return recordedSubmission(snapshot.messages, retry);
  } catch { return local(); }
}

/** The exact recovery object exists only with an unresolved draft/explicit
 * retry. A new authoring intent receives a new ID, even for identical text. */
const ordinaryLeases = createActionLeases();
export async function sendOrdinaryChat(scope: Scope, input: Input, recovery?: OrdinaryRetry): Promise<OrdinarySendResult> {
  if (!owns(scope)) return { accepted: false, retry: recovery };
  const release = ordinaryLeases.begin(JSON.stringify([scope.taskId, scope.createdAt]));
  if (!release) return { accepted: false, retry: recovery };
  try { return await executeOrdinarySend(scope, input, recovery); }
  finally { release(); }
}

async function executeOrdinarySend(scope: Scope, input: Input, recovery?: OrdinaryRetry): Promise<OrdinarySendResult> {
  const retry = recovery ?? {
    taskId: scope.taskId, createdAt: scope.createdAt, projectId: scope.projectId,
    wire: { ...input, expectedTaskCreatedAt: scope.createdAt, submissionId: newSubmissionId() },
  };
  if (retry.taskId !== scope.taskId || retry.createdAt !== scope.createdAt) return { accepted: false };
  if (recovery) {
    // Reconcile before an explicit retry. A user record may have been committed
    // while the original response failed. No text matching or automatic POST.
    const recorded = await readBack(scope, retry);
    if (recorded) return recorded;
    if (!owns(scope) || retry.projectId !== scope.projectId) return { accepted: false, retry };
  }
  const turn = chatTurnOwner.begin(scope);
  if (!turn) return { accepted: false, retry };
  let raw: Awaited<ReturnType<typeof apiClient.sendChatMessage>> | undefined;
  let cancelled = false;
  try {
    raw = await apiClient.sendChatMessage(scope.taskId, { ...retry.wire, chatTurnId: turn.chatTurnId });
  } catch (error) {
    if (error instanceof ChatTaskInstanceChangedError) throw error;
    cancelled = error instanceof ChatTurnCancelledError;
  } finally {
    chatTurnOwner.finish(turn, cancelled || Boolean(readOrdinaryReceipt(scope, retry.wire, raw)));
  }
  const pair = readOrdinaryReceipt(scope, retry.wire, raw);
  if (pair) {
    if (owns(scope)) {
      const snapshot = confirmedHistory(scope.taskId, raw?.messages, raw?.chatRevision);
      if (snapshot && containsPair(snapshot.messages, pair)) {
        useGraphStore.getState().replaceMessages(snapshot.messages, snapshot.revision);
      } else {
        const published = publishPair(scope, pair, raw?.chatRevision);
        // A missed WS append or an interleaving history update needs authority.
        // Don't make an already confirmed send wait for a possibly unavailable read.
        if (!published || raw?.chatRevision === undefined) void readBack(scope, retry, pair);
      }
    }
    return { accepted: true, assistantMessage: pair.assistantMessage, cancelled: raw?.cancelled === true || pair.assistantMessage.completion === 'cancelled' };
  }
  const recorded = await readBack(scope, retry);
  if (cancelled) return { ...(recorded ?? { accepted: false, retry }), cancelled: true };
  return recorded ?? { accepted: false, retry };
}
