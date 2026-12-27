import type {
  ChatAttachment,
  ChatHistorySnapshot,
  ChatMessage,
  DirectoryEntry,
  Graph,
  GraphEdge,
  GraphNode,
  Project,
  ProjectGitStatus,
  Run,
  TaskSummary,
  WorkspaceGitFileChange,
  WsServerEvent,
} from '@orkeva/shared';

export interface ProjectRepository {
  list(): Project[];
  getById(id: string): Project | null;
  getByRepoPath(repoPath: string): Project | null;
  save(project: Project): void;
  delete(id: string): boolean;
}

/** Registration is the only project operation that owns physical directory identity. */
export interface ProjectRegistrationRepository extends ProjectRepository {
  /** Private index of physical directories, separate from the displayed repoPath. */
  getAttachmentRootIdentity(project: Project): WorkspaceDirectoryIdentity | null;
  findByDirectoryIdentity(identity: WorkspaceDirectoryIdentity): Project[];
  findLegacyByCasePath(repoPath: string): Project[];
  listUnindexedDirectories(limit: number, afterId?: string): Project[];
  hasDirectoryIdentity(project: Project): boolean;
  indexDirectory(project: Project, identity: WorkspaceDirectoryIdentity): void;
  /** Atomic insertion; false means another registration owns the path/identity. */
  insertRegisteredProject(project: Project, identity: WorkspaceDirectoryIdentity): boolean;
}

export interface TaskListOptions {
  /** When true, return archived tasks instead of active ones. */
  archived?: boolean;
}

export interface TaskRepository {
  list(projectId?: string | null, options?: TaskListOptions): TaskSummary[];
  getById(id: string): TaskSummary | null;
  save(task: TaskSummary): void;
  delete(id: string): boolean;
  listMessages(taskId: string): ChatMessage[];
  appendMessage(message: ChatMessage): number | void;
  /** Includes retired messages and other tasks: an ordinary submission ID must never be reused. */
  hasMessageId?(id: string): boolean;
  getCurrentUserAttachment?(taskId: string, taskCreatedAt: number, messageId: string, index: number): ChatAttachment | null;
  getChatHistory?(taskId: string, revision?: number): ChatHistorySnapshot | null;
  replaceChatHistoryTail?(
    taskId: string,
    expectedRevision: number,
    fromMessageId: string | null,
    replacement: readonly ChatMessage[],
  ): ChatHistorySnapshot | null;
}

export interface GraphNodePositionPatch {
  nodeId: string;
  x: number;
  y: number;
  userPositioned?: boolean;
}

export interface ReviewDocumentBindingWrite {
  nodeId: string;
  expectedRevision: number;
  input: GraphNode['reviewDocumentInput'];
  unchanged?: boolean;
  staleNodeIds: readonly string[];
  edgePreviews: readonly Pick<GraphEdge, 'id' | 'source' | 'target' | 'tokenEstimate' | 'preview'>[];
  updatedAt: number;
  // Re-evaluate the explicitly selected material against the same SQLite snapshot
  // as the write, not against a display preview or stale service cache.
  verifyStoredMaterial: (graph: Graph) => boolean;
}

/** Conservative write observation, comparable only on the originating SQLite connection. */
export interface ReviewEdgeWriteStamp {
  local: number;
  peers: number;
}

export interface LockedReviewEdgeWrite {
  operation: 'cut' | 'restore';
  edge: GraphEdge;
  nodes: readonly GraphNode[];
  preview: Run;
  updatedAt: number;
}

export interface GraphRepository {
  getByTaskId(taskId: string): Graph | null;
  saveGraph(graph: Graph): void;
  updateReviewDocumentBinding?(scope: Pick<Graph, 'id' | 'taskId' | 'createdAt'>, patch: ReviewDocumentBindingWrite): boolean;
  writeLockedReviewEdge?(
    scope: Pick<Graph, 'id' | 'taskId' | 'createdAt'>,
    expected: ReviewEdgeWriteStamp | undefined,
    prepare: (stored: Graph) => LockedReviewEdgeWrite | undefined,
  ): ReviewEdgeWriteStamp | null;
  /** Apply a normalized layout batch and return committed positions for existing rows. */
  updateNodePositions?(
    graph: Pick<Graph, 'id' | 'taskId' | 'createdAt'>,
    positions: readonly GraphNodePositionPatch[],
    updatedAt: number,
  ): { changed: boolean; positions: GraphNodePositionPatch[]; updatedAt: number } | null;
  listRuns(graphId: string): Record<string, Run>;
  saveRun(graphId: string, run: Run): void;
  deleteByTaskId(taskId: string): void;
  recoverInterruptedGraphs?(): number;
}

export interface WorkspaceDirectoryIdentity {
  canonicalPath: string;
  /** Only when the filesystem reports stable, nonzero device and file identity. */
  fileIdentity?: string;
}

export interface WorkspaceFilePreview {
  content: string;
  /** True if the returned text omits content due to its character or line budget. */
  truncated: boolean;
}

export interface WorkspaceFsPort {
  existsDirectory(dirPath: string): Promise<boolean>;
  resolveDirectoryIdentity(dirPath: string): Promise<WorkspaceDirectoryIdentity | null>;
  listDirectory(dirPath: string, relativeSubpath?: string): Promise<DirectoryEntry[]>;
  searchFiles(rootPath: string, query: string, limit?: number): Promise<string[]>;
  detectInstructionDocs(rootPath: string): Promise<string[]>;
  /** UTF-8 preview: optional maxChars caps UTF-16 units (65,536 ceiling), never half a scalar. */
  readFileSnippet(rootPath: string, relativePath: string, maxLines?: number, maxChars?: number): Promise<string | null>;
  readFilePreview?(rootPath: string, relativePath: string, maxLines?: number, maxChars?: number): Promise<WorkspaceFilePreview | null>;
}

export interface GitPort {
  getStatus(repoPath: string): Promise<ProjectGitStatus>;
  listChangedFiles(repoPath: string): Promise<WorkspaceGitFileChange[]>;
  getUnifiedDiff(repoPath: string): Promise<string>;
}

export interface EventBusPort {
  emit(event: WsServerEvent): void;
}
