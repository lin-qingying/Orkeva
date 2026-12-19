import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  compileNodeContext, type PublishedVerification,
  estimateTokens,
  formatCompiledContextXml,
  type EventBusPort,
  type ToolExecutionContext,
  type ToolRegistry,
  type ToolResult,
} from '@orkeva/core';
import type {
  AppSettings, VerifySuccessReceipt, NodeInputManifest,
  Artifact,
  ArtifactFile, AutoFileReadOrigin,
  EdgeKind,
  EdgePayloadMode,
  Graph,
  GraphNode,
  NodeType,
  PlacementHint,
  Run,
  TestResult,
  ReviewProofFailure,
} from '@orkeva/shared';
import { isContextEdge } from '@orkeva/shared';
import type { WorktreeManager } from '../infrastructure/git/worktree-manager.js';
import type { LocalAssetStore } from '../infrastructure/assets/asset-store.js';
import {
  type CheckpointManager,
  type FileImage,
  fileVersion,
  readFileImage,
} from '../infrastructure/git/checkpoint-manager.js';
import {
  NoConfiguredModelError,
  providerReplacesExecutionInput,
  supportsTextToImage,
  toAssistantLlmMessage,
  type LlmMessage,
  type LlmToolSpec,
  type MultiProtocolLlmClient,
  type ResolvedModelTarget,
} from '../infrastructure/llm/llm-client.js';
import { needsActionApproval, scopeNodeTools } from './execution-permissions.js';
import { zodToJsonSchema } from '../infrastructure/llm/zod-schema.js';
import { logger } from '../infrastructure/logging/logger.js';
import { OutsideWorkspaceError, resolveWorkspacePath } from '../infrastructure/tools/path-guard.js';
import { buildUnifiedFileDiff } from './diff-utils.js';
import { resolveNodeWorkspace } from './fork-workspace.js';
import { readFileTool } from '../infrastructure/tools/read-search-tools.js';
import { readFileReceipt } from './read-file-receipt.js';
import { createInputManifest, imageTextCoverage, IMAGE_CONTEXT_PREFIX_LENGTH, recordInputObservation } from './input-manifest.js';
import { identifyReviewDocument, ReviewDocumentInputError } from './review-document-input.js';

const execFileAsync = promisify(execFile);

const WRITE_NODE_TYPES = new Set<NodeType>(['code', 'test', 'fix', 'docs', 'merge']);
const VERIFY_NODE_TYPES = new Set<NodeType>(['verify', 'shell']);

type ReadOrigin = Omit<AutoFileReadOrigin, 'file'>;

const ROLE_INSTRUCTIONS: Record<NodeType, string> = {
  goal: 'Clarify top-level intent.',
  explore:
    'You are a read-only Codebase Explorer node. Use list_dir, find_files, search_code, read_file, project_info, and git_inspect to map the relevant code paths, files, and architecture. Do NOT modify files. Call report_artifact with crisp findings, decisions, and keyFiles (including line ranges & relevant snippets).',
  plan:
    'You are an Architecture & Strategy Planner node. Analyze upstream context and structure, outline concrete design decisions, interfaces, and edge cases. Call report_artifact with decisions, openQuestions (if user clarification is needed), or documentContent.',
  decision: 'Present structured options for user decision.',
  code:
    'You are a Software Implementation node. Read necessary files first, then make minimal, clean, type-safe edits using edit_file / write_file. Avoid unrelated changes. Call report_artifact summarizing files modified and key decisions.',
  test:
    'You are a Test Engineering node. Write focused, deterministic unit/integration tests matching the repository test framework. Call report_artifact summarizing covered scenarios.',
  shell:
    'You are a Command Execution node. Execute the required build, script, or migration command via run_shell and report exact status and output.',
  docs:
    'You are a Documentation node. Update README, API docs, or inline comments accurately matching the actual implementation.',
  verify:
    'You are a Verification & QA node. Run the appropriate test suite, typecheck, or build command via run_shell to objectively verify upstream code changes. Never claim success if a command exits non-zero.',
  review:
    'You are a Read-Only Code Review node. Inspect upstream diffs and related files for bugs, edge cases, security issues, and regressions. Call report_artifact listing concrete findings.',
  fix:
    'You are a Surgical Fix node triggered by a failure or review finding. Focus strictly on the root cause shown in the incoming error/diff context, patch the minimal code required, and summarize the fix.',
  merge:
    'You are a Branch Synthesis node. Reconcile upstream outputs and verify consistency across modified files.',
  external:
    'You are an External Integration node. Use http_fetch, MCP tools, or workspace tools to gather external context cleanly.',
  write:
    'You are a Creative & Content Authoring node (articles, fiction chapters, specs, scripts, outlines, copywriting). Craft polished Markdown content based on upstream context. Always call report_artifact with the full deliverable in `documentContent` and a crisp `summary`.',
  image_gen: 'Generate visual image assets from the prompt and upstream context.',
  video_gen:
    'You are a Video Production & Storyboard node. Produce structured shot lists, visual prompts, or invoke connected MCP media tools, then call report_artifact.',
  audio_gen:
    'You are an Audio & Script Production node. Produce narration scripts or invoke connected MCP audio tools, then call report_artifact.',
  artifact: 'Artifact entity node.',
  tool: 'Interactive live software tool node.',
  group: 'Spatial group frame.',
};

function mapNodeTypeToRoleKey(type: NodeType): keyof AppSettings['roleModels'] {
  if (type === 'explore' || type === 'plan' || type === 'review') return 'explore';
  if (type === 'verify' || type === 'shell') return 'verify';
  if (type === 'fix') return 'fix';
  return 'code';
}

function parseNumstatDiff(diff: string): {
  files: ArtifactFile[];
  insertions: number;
  deletions: number;
} {
  const files: ArtifactFile[] = [];
  let insertions = 0;
  let deletions = 0;
  let current: ArtifactFile | null = null;

  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git "?a\/.+?"? "?b\/(.+?)"?$/.exec(line.trim());
      current = {
        path: m?.[1] ?? line.replace('diff --git ', ''),
        additions: 0,
        deletions: 0,
        role: 'modified',
      };
      files.push(current);
    } else if (current) {
      if (line.startsWith('new file mode')) current.role = 'created';
      else if (line.startsWith('deleted file mode')) current.role = 'deleted';
      else if (line.startsWith('+') && !line.startsWith('+++ ')) {
        current.additions = (current.additions ?? 0) + 1;
        insertions++;
      } else if (line.startsWith('-') && !line.startsWith('--- ')) {
        current.deletions = (current.deletions ?? 0) + 1;
        deletions++;
      }
    }
  }
  return { files, insertions, deletions };
}

async function listGitPorcelainPaths(cwd: string): Promise<Set<string>> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'],
      {
        cwd,
        timeout: 4000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      },
    );
    const set = new Set<string>();
    for (const line of stdout.split(/\r?\n/)) {
      if (line.length < 4) continue;
      let raw = line.slice(3).trim();
      const arrowIdx = raw.indexOf(' -> ');
      if (arrowIdx >= 0) raw = raw.slice(arrowIdx + 4).trim();
      const rel = raw.replace(/^"|"$/g, '').replace(/\\/g, '/');
      if (rel) set.add(rel);
    }
    return set;
  } catch {
    return new Set();
  }
}

async function readTextOrNull(absPath: string): Promise<string | null> {
  try {
    const buf = await fs.readFile(absPath);
    if (buf.subarray(0, 4096).includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

type FileChange = { before: FileImage; after: FileImage };

// A source that is only read by copy must never be restored or deleted.
function mutationPaths(name: string, args: Record<string, unknown>): string[] {
  if (typeof args.path !== 'string' || !args.path) return [];
  if (name === 'write_file' || name === 'edit_file') return [args.path];
  if (name !== 'manage_file') return [];
  if (args.action === 'delete') return [args.path];
  if (typeof args.destination !== 'string' || !args.destination) return [];
  if (args.action === 'move') return [args.path, args.destination];
  if (args.action === 'copy') return [args.destination];
  return [];
}

// null is reserved for absence. Binary data has no textual diff.
function diffText(image: FileImage): string | null | undefined {
  if (image.kind === 'missing') return null;
  const bytes = Buffer.from(image.bytes, 'base64');
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export interface ProposedSubnodeSpec {
  title: string;
  type: NodeType;
  prompt: string;
  payloadMode: EdgePayloadMode;
  edgeKind?: EdgeKind;
  placementHint?: PlacementHint;
}

interface StructuredReportData {
  summary: string;
  decisions: string[];
  openQuestions: string[];
  keyFiles: Array<{ path: string; lineRange?: string; snippet?: string }>;
  documentContent?: string;
}

export interface NodeExecutionHooks {
  publishedProof?: PublishedVerification;
  orderRelease?: VerifySuccessReceipt;
  waitIfPaused: () => Promise<boolean>;
  executionCurrent?: () => boolean;
  /** A stop retains recovery ownership until another attempt claims or queues this node. */
  ownsNodeAttempt?: () => boolean;
  waitForGuard: (nodeId: string, action: string, reason: string) => Promise<boolean>;
  onProposeSubnodes: (parentNodeId: string, subnodes: ProposedSubnodeSpec[]) => void;
  onPersist: (graph: Graph, run: Run, verifyFailure?: ReviewProofFailure['reason']) => void;
  abortSignal: { aborted: boolean };
}

export class NodeRunner {
  constructor(
    private readonly llmClient: MultiProtocolLlmClient,
    private readonly toolRegistry: ToolRegistry,
    private readonly eventBus: EventBusPort,
    private readonly checkpointManager?: CheckpointManager,
    private readonly assetStore?: LocalAssetStore,
    private readonly worktreeManager?: WorktreeManager,
  ) {}

  public async executeNode(params: {
    taskId: string;
    graph: Graph;
    runs: Record<string, Run>;
    node: GraphNode;
    settings: AppSettings;
    projectInstructions?: string;
    defaultModel?: string;
    hooks: NodeExecutionHooks;
  }): Promise<'completed' | 'failed' | 'aborted'> {
    const { taskId, graph, runs, node, settings, projectInstructions, defaultModel, hooks } = params;
    const startedAt = Date.now();
    const runId = `run_${node.id}_${crypto.randomUUID().slice(0, 8)}`;
    const execRepoPath = await resolveNodeWorkspace(graph, node, this.worktreeManager);
    if (hooks.abortSignal.aborted) return 'aborted';

    if (node.reviewDocumentInput && hooks.executionCurrent?.() === false) return 'aborted';

    // Prepare the actual input, and fail before any run record, pulse or worker
    // effects. A material/project change can land while acquiring the checkout.
    const inputManifest = createInputManifest(graph, node, hooks.orderRelease);
    const compiledContext = compileNodeContext(graph, node.id, runs, (resolution) => {
      inputManifest.resolved.push(resolution);
    }, identifyReviewDocument, hooks.publishedProof, hooks.orderRelease);
    if (compiledContext.reviewDocumentIssue) {
      throw new ReviewDocumentInputError(node.id, compiledContext.reviewDocumentIssue);
    }

    const resolveModelTarget = () => {
      const assignedModel = node.config.model?.trim();
      const inheritedModel = defaultModel?.trim();
      const locked = node.config.modelLockedByUser === true;
      if (locked && !assignedModel) {
        throw new NoConfiguredModelError('节点已锁定模型，但没有可用的模型引用。请重新选择模型；本次请求未发出。');
      }
      const role = mapNodeTypeToRoleKey(node.type);
      const configuredRole = role ? settings.roleModels[role]?.trim() : undefined;
      const configuredDefault = settings.roleModels.defaultModel?.trim();
      const allowAutomatic = settings.assistantRouting?.allowAutoModelSelection === true && !locked;
      // A legacy/unmarked assignment is fixed, even if it was not locked in the UI.
      const automatic = allowAutomatic && (assignedModel
        ? node.config.automaticModelRef === assignedModel
        : !inheritedModel && !configuredRole && !configuredDefault);
      return node.type === 'image_gen'
        ? this.resolveImageNodeTarget(assignedModel, inheritedModel || configuredRole || configuredDefault, allowAutomatic)
        : this.llmClient.resolveTarget(assignedModel || inheritedModel, role, automatic ? 'automatic' : 'fixed');
    };
    let preparedReviewTarget: ResolvedModelTarget | undefined;
    if (node.reviewDocumentInput) {
      try {
        preparedReviewTarget = resolveModelTarget();
      } catch (error) {
        if (error instanceof NoConfiguredModelError) throw new ReviewDocumentInputError(node.id, 'model-unavailable');
        throw error;
      }
    }
    if (preparedReviewTarget && providerReplacesExecutionInput(preparedReviewTarget)) {
      throw new ReviewDocumentInputError(node.id, 'adapter-input-overridden');
    }

    // Pulse only once this attempt has a valid local input.
    const incomingEdges = graph.edges.filter((e) => e.target === node.id && isContextEdge(e));
    for (const edge of incomingEdges) {
      if (node.reviewDocumentInput?.waitFor?.edgeId === edge.id) continue;
      this.eventBus.emit({
        type: 'edge.pulse',
        taskId,
        graphId: graph.id,
        timestamp: Date.now(),
        edgeId: edge.id,
        tokens: node.reviewDocumentInput?.proof || node.reviewDocumentInput?.waitFor
          ? compiledContext.slices.find((slice) => slice.edgeId === edge.id)?.tokens ?? 0 : edge.tokenEstimate,
        mode: edge.payloadMode,
      });
    }

    const contextXml = formatCompiledContextXml(compiledContext);

    const run: Run = {
      id: runId,
      nodeId: node.id,
      status: 'running',
      compiledContext,
      inputManifest,
      steps: [],
      output: '',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 },
      startedAt,
    };
    runs[runId] = run;

    node.status = 'running';
    node.latestRunId = runId;
    node.activeTools = [];
    node.completedTools = [];
    node.streamPreview = '';
    node.streamKind = 'thinking';
    node.guardRequest = undefined;
    const executionStillCurrent = () =>
      !hooks.abortSignal.aborted && (hooks.executionCurrent?.() ?? true);
    // Keep observations tied to their own run, even if a cooperative producer replies
    // after Stop and the same node has already started another run.
    const ownsLiveRun = () => !hooks.abortSignal.aborted && run.status === 'running' && node.latestRunId === runId;
    const acceptsObservations = () =>
      ownsLiveRun() && graph.nodes.includes(node) && executionStillCurrent();
    const scope = scopeNodeTools(this.toolRegistry, graph, node, runId, executionStillCurrent);

    hooks.onPersist(graph, run);
    this.eventBus.emit({
      type: 'node.state',
      taskId,
      graphId: graph.id,
      timestamp: Date.now(),
      nodeId: node.id,
      status: 'running',
      runId,
      run,
    });

    const changes = new Map<string, FileChange>();
    let checkpointRoot: string | undefined;
    let gitRefCheckpoint: string | undefined;
    let saving: Promise<string> | undefined;
    const saveChanges = () => {
      if (!this.checkpointManager || !settings.guardrails.autoGitCheckpoint || !checkpointRoot || !changes.size) {
        return undefined;
      }
      // The normal and interrupted paths can meet at an await; save only once.
      return saving ??= this.checkpointManager.saveCheckpoint({
        version: 2,
        id: `ck_${crypto.randomUUID()}`,
        taskId,
        nodeId: node.id,
        nodeTitle: node.title,
        repoPath: checkpointRoot,
        gitRef: gitRefCheckpoint,
        createdAt: Date.now(),
        files: Array.from(changes, ([path, { before, after }]) => ({
          path, before, after: fileVersion(after),
        })),
      });
    };

    const interruptedArtifact = async (summary: string): Promise<Artifact> => {
      let checkpointId: string | undefined;
      try {
        checkpointId = await saveChanges();
      } catch (error) {
        summary += `；保存快照失败：${error instanceof Error ? error.message : String(error)}`;
      }
      // No repository-wide fallback: only successful mutations by this run belong here.
      const { artifact } = await this.synthesizeArtifact(
        execRepoPath, node, summary, new Map(), changes, new Set(),
        undefined, checkpointId, undefined, false,
      );
      return artifact;
    };

    const markAborted = async (): Promise<'aborted'> => {
      delete run.autoFileReadOrigins;
      run.status = 'stale';
      run.endedAt = Date.now();
      for (const step of run.steps) {
        if (step.kind === 'tool' && step.status === 'running') {
          step.status = 'error';
          step.preview = '本次执行已中止，未记录工具结果。';
        }
      }
      if (changes.size) {
        const artifact = await interruptedArtifact('执行已中止，以下文件在中止前已有修改。');
        run.artifact = artifact;
        run.output = artifact.summary;
        // Keep the old run's checkpoint without replacing the current node's state.
        const ownsRecovery = node.latestRunId === runId && node.status !== 'pending' &&
          (hooks.ownsNodeAttempt?.() ?? true);
        if (ownsRecovery) {
          node.artifact = artifact;
          node.status = 'stale';
          node.activeTools = [];
          this.eventBus.emit({
            type: 'artifact.ready', taskId, graphId: graph.id, nodeId: node.id,
            timestamp: run.endedAt, runId, artifact, summary: artifact.summary,
            filesChanged: artifact.filesChanged, insertions: artifact.insertions, deletions: artifact.deletions,
          });
        }
      }
      hooks.onPersist(graph, run);
      return 'aborted';
    };

    try {
      // 3. Resolve configured provider/model without overwriting `node.config.model`
      const target = preparedReviewTarget ?? resolveModelTarget();
      const resolvedModelRef = `${target.provider.id}/${target.model.id}`;
      run.modelUsed = resolvedModelRef;
      node.meta = { ...node.meta, lastModelUsed: resolvedModelRef };

      // Special native multimodal path: Image Generation node -> Morph into native Image Artifact Entity!
      if (node.type === 'image_gen') {
        const promptParts = [
          node.prompt,
          compiledContext.slices.length > 0
            ? `\nContext:\n${compiledContext.slices.map((s) => s.content).join('\n').slice(0, IMAGE_CONTEXT_PREFIX_LENGTH)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n');
        const handoff = {
          turn: 1,
          adapter: 'image' as const,
          adapterReturned: false,
          roleInstruction: false,
          projectInstructions: false,
          taskGoal: false,
          edgeFormat: '1200-character-prefix' as const,
          imageTextCoverage: imageTextCoverage(compiledContext.slices),
        };
        inputManifest.handoffs.push(handoff);
        const img = await this.llmClient.generateImage({
          target,
          prompt: promptParts,
          abortSignal: hooks.abortSignal,
        });
        handoff.adapterReturned = true;
        if (!executionStillCurrent()) return markAborted();
        const saved = this.assetStore
          ? await this.assetStore.saveBuffer({
              taskId,
              buffer: img.buffer,
              mimeType: img.mimeType,
              fileName: node.id,
            })
          : null;

        // Saving an output can outlast the reviewed inputs. Do not publish it as current.
        if (!executionStillCurrent()) return markAborted();
        const endedAt = Date.now();
        const revId = `rev_${endedAt.toString(36)}_${crypto.randomUUID().slice(0, 4)}`;
        const prevRevs = node.artifactEntity?.revisions ?? [];
        const nextVersion = prevRevs.length + 1;
        node.nodeKind = 'artifact';
        node.artifactEntity = {
          kind: 'image',
          assetUrl: saved?.assetUrl,
          mimeType: img.mimeType,
          fileName: saved?.fileName,
          content: img.revisedPrompt || node.prompt,
          revisions: [
            ...prevRevs,
            {
              id: revId,
              version: nextVersion,
              createdAt: endedAt,
              editedBy: 'ai',
              summary: img.revisedPrompt || node.title,
              assetUrl: saved?.assetUrl,
              mimeType: img.mimeType,
              prompt: node.prompt,
              modelUsed: resolvedModelRef,
            },
          ],
          activeVersion: nextVersion,
          provenance: {
            sourceNodeId: node.id,
            prompt: node.prompt,
            modelUsed: resolvedModelRef,
            durationMs: endedAt - startedAt,
            createdAt: endedAt,
          },
        };
        const imgArtifact: Artifact = {
          summary: img.revisedPrompt || `已生成图像：${node.title}`,
          decisions: [],
          openQuestions: [],
          files: [],
          filesChanged: 0,
          insertions: 0,
          deletions: 0,
        };
        node.artifact = imgArtifact;
        node.status = 'completed';
        node.durationMs = endedAt - startedAt;
        node.activeTools = [];
        run.artifact = imgArtifact;
        run.status = 'completed';
        run.output = imgArtifact.summary;
        run.endedAt = endedAt;

        hooks.onPersist(graph, run);
        this.eventBus.emit({
          type: 'graph.patched',
          taskId,
          graphId: graph.id,
          timestamp: endedAt,
          upsertNodes: [node],
        });
        this.eventBus.emit({
          type: 'node.state',
          taskId,
          graphId: graph.id,
          timestamp: endedAt,
          nodeId: node.id,
          status: 'completed',
          runId,
          run,
          durationMs: node.durationMs,
        });
        return 'completed';
      }

      // 4. Baseline workspace state + pre-edit snapshots for accurate per-node diff & checkpoints
      const baselineDirtySet = WRITE_NODE_TYPES.has(node.type)
        ? await listGitPorcelainPaths(execRepoPath)
        : new Set<string>();

      if (WRITE_NODE_TYPES.has(node.type) && settings.guardrails.autoGitCheckpoint) {
        const ck = scope.level === 'read-only' ? undefined : await this.toolRegistry.execute(
          'git_checkpoint',
          { action: 'create' },
          {
            repoPath: execRepoPath, guardrails: settings.guardrails, network: settings.network,
            authorizeTool: scope.allows,
          },
        );
        if (ck?.ok && ck.data && typeof (ck.data as { checkpointRef?: string }).checkpointRef === 'string') {
          gitRefCheckpoint = (ck.data as { checkpointRef: string }).checkpointRef;
        }
      }

      // Called only after manual approval; a guarded retry captures a fresh preimage.
      const executeTool = async (
        name: string,
        args: Record<string, unknown>,
        ctx: ToolExecutionContext,
      ): Promise<ToolResult> => {
        const targets = mutationPaths(name, args);
        const execute = () => this.toolRegistry.execute(name, args, ctx);
        if (!targets.length) return execute();

        const pending = new Map<string, FileImage>();
        try {
          const root = await fs.realpath(execRepoPath);
          if (checkpointRoot && checkpointRoot !== root) throw new Error('工作区在执行期间发生变化');
          checkpointRoot = root;
          if (name === 'manage_file' && args.action === 'copy') {
            const src = resolveWorkspacePath(execRepoPath, args.path as string, ctx.allowOutsideWorkspace);
            if (!(await fs.lstat(src.absPath)).isFile()) {
              throw new Error('自动快照仅支持复制普通文件');
            }
          }
          for (const target of targets) {
            let resolved;
            try {
              resolved = resolveWorkspacePath(execRepoPath, target);
            } catch (err) {
              // A one-sided move cannot be rolled back safely, even with path approval:
              // removing the destination could destroy the only remaining copy.
              if (err instanceof OutsideWorkspaceError && name === 'manage_file' && args.action === 'move') {
                throw new Error('自动快照不能保护工作区外的移动操作，请改用复制');
              }
              if (err instanceof OutsideWorkspaceError && ctx.allowOutsideWorkspace) continue;
              throw err;
            }
            const { absPath, relPath } = resolved;
            if (path.resolve(execRepoPath, relPath) !== absPath) throw new Error('快照路径有歧义');
            const before = await readFileImage(root, relPath);
            const previous = changes.get(relPath);
            if (previous && fileVersion(previous.after) !== fileVersion(before)) {
              throw new Error(`文件已被其他操作修改：${relPath}`);
            }
            pending.set(relPath, previous?.before ?? before);
          }
        } catch (err) {
          // Leave outside-workspace approval to the registry. Never turn a read error
          // into "missing" or let an unprotected write bypass automatic checkpoints.
          if (err instanceof OutsideWorkspaceError || !settings.guardrails.autoGitCheckpoint) {
            return execute();
          }
          const reason = err instanceof Error ? err.message : String(err);
          const error = `无法安全创建快照，已取消写入：${reason}`;
          return { ok: false, error, preview: error, durationMs: 0 };
        }

        const result = await execute();
        if (!result.ok || result.guardRequired) return result;
        for (const [rel, before] of pending) {
          const after = await readFileImage(checkpointRoot, rel);
          if (fileVersion(before) === fileVersion(after)) changes.delete(rel);
          else changes.set(rel, { before, after });
        }
        return result;
      };

      // 5. Build permission-scoped tool specs (preserve raw JSON Schema for MCP tools)
      const toolSpecs: LlmToolSpec[] = scope.tools.map((def) => ({
        name: def.name,
        description: def.description,
        parameters: def.rawJsonSchema ?? zodToJsonSchema(def.inputSchema),
      }));

      // 6. Compose Graph-as-Context prompt messages
      const isCreativeWrite = node.type === 'write' || node.type === 'video_gen' || node.type === 'audio_gen';
      const systemPrompt = [
        `You are an execution node inside Orkeva, a Coding-First Universal Living Graph Studio.`,
        ROLE_INSTRUCTIONS[node.type] ?? ROLE_INSTRUCTIONS.code,
        !isCreativeWrite ? `Workspace root: ${execRepoPath}` : '',
        node.meta?.worktreePath
          ? `Note: You are executing inside an isolated Git worktree branch (${node.meta.branchLabel ?? 'Fork'}) so your changes do not collide with sibling branches.`
          : '',
        projectInstructions?.trim() && !isCreativeWrite
          ? `\n<project_instructions>\n${projectInstructions.trim()}\n</project_instructions>`
          : '',
        !isCreativeWrite
          ? `Always prefer built-in tools (read_file, search_code, find_files, edit_file, write_file, git_inspect) over run_shell for file/search/git operations.`
          : '',
        `When finished, call report_artifact to submit structured conclusions (decisions, openQuestions, keyFiles, or full documentContent) and then give a concise final answer.`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const includeTaskGoal = Boolean(node.config.inheritGoal && graph.rootGoal);
      const userContent = [
        includeTaskGoal ? `<root_goal>${graph.rootGoal}</root_goal>` : '',
        contextXml,
        `<node_task type="${node.type}" title="${node.title}">\n${node.prompt}\n</node_task>`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const graphMessage: Extract<LlmMessage, { role: 'user' }> = { role: 'user', content: userContent };
      const messages: LlmMessage[] = [
        { role: 'system', content: systemPrompt },
        graphMessage,
      ];

      const returnedTextFiles = new Map<string, ReadOrigin | undefined>();
      let lastShellResult: TestResult | undefined;
      // Keep the first failing command as evidence even when later checks pass.
      // A command that did not start has no process exit code; -1 marks that case.
      const requiresEvidence = VERIFY_NODE_TYPES.has(node.type);
      const recordShell = (
        command: string, exitCode: number, output: string, durationMs: number, error?: string,
      ): TestResult => {
        const previous = requiresEvidence ? lastShellResult : undefined;
        const evidence = previous?.failed ? previous : {
          command, exitCode, output,
          errorSummary: exitCode === 0 ? undefined : (
            error || output.split(/\r?\n/).filter((line) => /error|fail|assert|exception/i.test(line))
              .slice(0, 2).join(' · ') || `Command exited with code ${exitCode}`
          ),
        };
        return {
          ...evidence,
          passed: (previous?.passed ?? 0) + Number(exitCode === 0),
          failed: (previous?.failed ?? 0) + Number(exitCode !== 0),
          durationMs: (previous?.durationMs ?? 0) + durationMs,
        };
      };
      let structuredReport: StructuredReportData | undefined;
      let finalAssistantText = '';
      const maxTurns = 16;
      const contextLimit = target.model.limit.context ?? 128_000;
      const failureCounts = new Map<string, number>();

      for (let turn = 0; turn < maxTurns; turn++) {
        if (!(await hooks.waitIfPaused()) || !acceptsObservations()) {
          return markAborted();
        }

        // Context-window compaction above 75% threshold to prevent 400 overflow on long runs
        if (turn > 1) {
          this.compactOldToolOutputsIfNeeded(messages, contextLimit);
        }

        let streamBuf = '';
        let streamKind: 'thinking' | 'text' = 'thinking';
        let lastFlush = 0;
        let canReceiveDeltas = true;

        const emitBuffered = () => {
          if (!streamBuf) return true;
          // Review validation can traverse the whole graph. Check the plan before
          // publishing a batch, not for each small provider delta.
          const accepted = acceptsObservations();
          if (accepted) this.emitStream(taskId, graph.id, node, run, streamKind, streamBuf);
          streamBuf = '';
          return accepted;
        };

        const flushDelta = (kind: 'thinking' | 'text', delta: string) => {
          if (!canReceiveDeltas || !ownsLiveRun()) return;
          if (streamKind !== kind && !emitBuffered()) {
            canReceiveDeltas = false;
            return;
          }
          streamKind = kind;
          streamBuf += delta;
          const now = Date.now();
          if (now - lastFlush >= 110 || streamBuf.length >= 64) {
            canReceiveDeltas = emitBuffered();
            lastFlush = now;
          }
        };

        const handoff: NodeInputManifest['handoffs'][number] = {
          turn: turn + 1,
          adapter: 'text' as const,
          adapterReturned: false,
          roleInstruction: true,
          projectInstructions: Boolean(projectInstructions?.trim()) && !isCreativeWrite,
          taskGoal: includeTaskGoal || Boolean(compiledContext.rootGoal),
          edgeFormat: 'xml' as const,
        };
        inputManifest.handoffs.push(handoff);
        let responsesRequestObserved = false;
        const turnRes = await this.llmClient.streamTurn({
          target,
          messages,
          ...(preparedReviewTarget && { preserveFixedReviewInput: true }),
          ...(target.protocol === 'chat' && inputManifest.resolved.length > 0 && {
            chatAssemblyProbe: {
              userMessage: graphMessage,
              originalContent: userContent,
              observe: (state) => {
                if (handoff.firstChatRequest === undefined && acceptsObservations()) handoff.firstChatRequest = state;
              },
            },
          }),
          ...(target.protocol === 'responses' && inputManifest.resolved.length > 0 && {
            responsesAssemblyProbe: {
              userMessage: graphMessage,
              originalContent: userContent,
              observe: (state) => {
                if (responsesRequestObserved) return;
                responsesRequestObserved = true;
                if (state !== 'out-of-scope' && acceptsObservations()) handoff.firstResponsesRequest = state;
              },
            },
          }),
          tools: toolSpecs,
          reasoningEffortOverride: node.config.reasoningEffort || undefined,
          abortSignal: hooks.abortSignal,
          onThinkingDelta: (d) => flushDelta('thinking', d),
          onTextDelta: (d) => flushDelta('text', d),
        });

        handoff.adapterReturned = true;
        if (!acceptsObservations()) return markAborted();
        if (streamBuf) {
          this.emitStream(taskId, graph.id, node, run, streamKind, streamBuf);
          streamBuf = '';
        }

        const nextCost =
          turnRes.usage.costUsd !== undefined
            ? Math.round(((run.usage.costUsd ?? 0) + turnRes.usage.costUsd) * 1_000_000) / 1_000_000
            : run.usage.costUsd;

        run.usage = {
          promptTokens: run.usage.promptTokens + turnRes.usage.promptTokens,
          completionTokens: run.usage.completionTokens + turnRes.usage.completionTokens,
          totalTokens: run.usage.totalTokens + turnRes.usage.totalTokens,
          costUsd: nextCost,
        };
        node.tokensUsed = run.usage.totalTokens;
        node.costUsd = run.usage.costUsd;

        if (turnRes.text) finalAssistantText = turnRes.text;

        messages.push(toAssistantLlmMessage(turnRes));

        if (turnRes.toolCalls.length === 0) break;

        for (const tc of turnRes.toolCalls) {
          if (!(await hooks.waitIfPaused()) || !acceptsObservations()) {
            return markAborted();
          }

          const parsedArgs = safeJsonParse(tc.argumentsJson);
          const def = this.toolRegistry.get(tc.name);
          if (!def || !scope.allows(def)) {
            // Do not inspect file arguments, request execution approval or collect
            // snapshots for a tool outside this run's effective scope.
            const error = 'Tool unavailable for the current execution.';
            if (tc.name === 'run_shell') lastShellResult = recordShell(tc.name, -1, error, 0, error);
            node.completedTools.push({
              callId: tc.id, tool: tc.name, argsSummary: tc.name, ok: false, preview: error, durationMs: 0,
            });
            run.steps.push({
              id: `step_${tc.id}`, kind: 'tool', callId: tc.id, tool: tc.name,
              argsSummary: tc.name, status: 'error', preview: error, durationMs: 0, timestamp: Date.now(),
            });
            messages.push({
              role: 'tool', toolCallId: tc.id, toolName: tc.name, content: JSON.stringify({ error }),
            });
            continue;
          }
          const argsSummary = safeSummarize(def.summarizeArgs, parsedArgs);
          const callTs = Date.now();
          const failKey = `${tc.name}:${tc.argumentsJson}`;

          // Duplicate-failure loop circuit breaker (stops burning turns on identical failing calls)
          if ((failureCounts.get(failKey) ?? 0) >= 2) {
            const loopMsg = `Circuit breaker: "${tc.name}" already failed repeatedly with identical arguments. Change your approach or summarize the blocker via report_artifact.`;
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: tc.name,
              content: JSON.stringify({ error: loopMsg }),
            });
            continue;
          }

          node.activeTools = [
            ...node.activeTools,
            { callId: tc.id, tool: tc.name, argsSummary, startedAt: callTs },
          ];
          const toolStepIndex = run.steps.length;
          run.steps.push({
            id: `step_${tc.id}`,
            kind: 'tool',
            callId: tc.id,
            tool: tc.name,
            argsSummary,
            status: 'running',
            timestamp: callTs,
          });
          this.eventBus.emit({
            type: 'tool.call',
            taskId,
            graphId: graph.id,
            timestamp: callTs,
            nodeId: node.id,
            runId,
            callId: tc.id,
            tool: tc.name,
            argsSummary,
          });

          const needsManualApproval =
            needsActionApproval(scope.level, def, settings.guardrails.autopilotDefault);

          let result: Awaited<ReturnType<ToolRegistry['execute']>>;
          if (needsManualApproval) {
            const approved = await hooks.waitForGuard(
              node.id,
              tc.name === 'run_shell' && typeof parsedArgs.command === 'string'
                ? `run_shell: ${parsedArgs.command}`
                : `${tc.name}: ${argsSummary}`,
              '请确认是否允许本次写入、命令或网络操作。此授权仅对当前操作有效。',
            );
            if (!acceptsObservations()) return markAborted();
            result = !approved
              ? {
                  ok: false,
                  error: 'User rejected this action in manual approval mode.',
                  preview: 'Rejected by user',
                  durationMs: 0,
                }
              : await executeTool(tc.name, parsedArgs, {
                  repoPath: execRepoPath,
                  guardrails: settings.guardrails,
                  network: settings.network,
                  authorizeTool: scope.allows,
                  abortSignal: hooks.abortSignal,
                });
          } else {
            result = await executeTool(tc.name, parsedArgs, {
              repoPath: execRepoPath,
              guardrails: settings.guardrails,
              network: settings.network,
              authorizeTool: scope.allows,
              abortSignal: hooks.abortSignal,
            });
          }

          // The tool wrapper has already collected any completed file changes. Keep
          // those in the stopped run's recovery record, not the late tool observation.
          if (!acceptsObservations()) return markAborted();
          if (result.guardRequired) {
            const outside = result.guardRequired.kind === 'outside-workspace';
            const approved = !(outside && scope.level === 'read-only') && await hooks.waitForGuard(
              node.id,
              result.guardRequired.action,
              result.guardRequired.reason,
            );
            if (!acceptsObservations()) return markAborted();
            if (approved) {
              result = await executeTool(tc.name, parsedArgs, {
                repoPath: execRepoPath,
                guardrails: {
                  ...settings.guardrails,
                  ...(result.guardRequired.kind === 'protected-command' && { confirmDestructiveShell: false }),
                },
                allowOutsideWorkspace: outside,
                network: settings.network,
                authorizeTool: scope.allows,
                abortSignal: hooks.abortSignal,
              });
              if (!acceptsObservations()) return markAborted();
            } else {
              result = {
                ok: false,
                error: 'User rejected this protected action.',
                preview: 'Rejected by user',
                durationMs: 0,
              };
            }
          }

          if (!result.ok) {
            failureCounts.set(failKey, (failureCounts.get(failKey) ?? 0) + 1);
          } else {
            failureCounts.delete(failKey);
          }

          logger.info('tool', `Executed ${tc.name}`, {
            taskId,
            nodeId: node.id,
            ok: result.ok,
            durationMs: result.durationMs,
            preview: result.preview.slice(0, 120),
          });

          // Capture structured report_artifact submission
          if (tc.name === 'report_artifact' && result.ok && result.data) {
            structuredReport = result.data as StructuredReportData;
          }

          // Guarded local downstream growth hook
          if (tc.name === 'propose_subnodes' && result.ok && result.data) {
            const proposed = (result.data as { proposed?: ProposedSubnodeSpec[] }).proposed;
            if (proposed?.length) {
              hooks.onProposeSubnodes(node.id, proposed);
            }
          }

          if (tc.name === 'run_shell' && (requiresEvidence || result.data)) {
            const data = result.data as { exitCode?: number; stdout?: string; stderr?: string } | undefined;
            const code = data?.exitCode;
            const output = [data?.stdout, data?.stderr].filter(Boolean).join('\n').trim();
            // Only verify/shell require a real exit code. Preserve other roles' tool summaries.
            const incomplete = requiresEvidence && (
              !Number.isInteger(code) || !!result.guardRequired || (!result.ok && code === 0)
            );
            const exitCode = incomplete ? -1 : code ?? (result.ok ? 0 : 1);
            const error = incomplete ? result.error || 'Command did not return a valid exit status' : undefined;
            lastShellResult = recordShell(
              String(parsedArgs.command ?? ''), exitCode, output || error || `(exit ${exitCode})`, result.durationMs, error,
            );
          }

          node.activeTools = node.activeTools.filter((t) => t.callId !== tc.id);
          node.completedTools = [
            ...node.completedTools,
            {
              callId: tc.id,
              tool: tc.name,
              argsSummary,
              ok: result.ok,
              durationMs: result.durationMs,
              preview: result.preview,
            },
          ];
          const runStep = run.steps.find((s) => s.kind === 'tool' && s.callId === tc.id);
          if (runStep && runStep.kind === 'tool') {
            runStep.status = result.ok ? 'ok' : 'error';
            runStep.durationMs = result.durationMs;
            runStep.preview = result.preview;
          }

          this.eventBus.emit({
            type: 'tool.result',
            taskId,
            graphId: graph.id,
            timestamp: Date.now(),
            nodeId: node.id,
            runId,
            callId: tc.id,
            ok: result.ok,
            durationMs: result.durationMs,
            preview: result.preview,
          });

          const toolContent = JSON.stringify(
            result.ok ? result.data ?? { ok: true } : { error: result.error ?? 'Tool failed' },
          );
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: toolContent.length > 24_000 ? `${toolContent.slice(0, 24_000)}... [truncated]` : toolContent,
          });
          // Only the genuine tool's returned project file is an automatic artifact
          // reference. A requested path, or metadata without text, is not one.
          const returnedItems: { path: string; origin: ReadOrigin }[] = [];
          const readFile = Object.is(def, readFileTool) ? readFileReceipt(result, (file, index) => {
            if (path.isAbsolute(file) || file === '..' || file.startsWith('../')) return;
            const batch = parsedArgs.files;
            const requested: unknown = Array.isArray(batch) && batch.length ? batch[index]?.path : parsedArgs.path;
            // The tool reports slash-normalized display paths. Only publish one if it
            // still denotes this requested item on the host (a POSIX name can contain a backslash).
            if (typeof requested === 'string' && path.resolve(execRepoPath, file) === path.resolve(execRepoPath, requested)) {
              returnedItems.push({ path: file, origin: { stepIndex: toolStepIndex, item: index + 1 } });
            }
          }) : undefined;
          const recorded = recordInputObservation(inputManifest, {
            stepId: `step_${tc.id}`,
            stepIndex: toolStepIndex,
            recordedAfterTurn: turn + 1,
            result: result.ok ? 'ok' : 'error',
            truncatedBeforeAppend: toolContent.length > 24_000,
            ...(readFile ? { readFile } : {}),
          });
          for (const { path: file, origin } of returnedItems) {
            // Only the first actual addition owns this row. Do not point to a
            // later duplicate read or an observation the history did not save.
            if (returnedTextFiles.size >= 12) break;
            if (!returnedTextFiles.has(file)) returnedTextFiles.set(file, recorded ? origin : undefined);
          }
        }
      }

      // 7. Save only the net changes made by successful tools.
      const checkpointId = await saveChanges();
      if (!executionStillCurrent()) return markAborted();

      // 8. Objective, strictly per-node Artifact Synthesis
      const { artifact, autoFileReadOrigins } = await this.synthesizeArtifact(
        execRepoPath,
        node,
        finalAssistantText,
        returnedTextFiles,
        changes,
        baselineDirtySet,
        lastShellResult,
        checkpointId,
        structuredReport,
      );
      if (!executionStillCurrent()) return markAborted();

      const finalStatus: 'completed' | 'failed' =
        requiresEvidence && lastShellResult?.exitCode !== 0 ? 'failed' : 'completed';
      if (finalStatus === 'failed') {
        // A model's free-form text cannot turn missing or failed evidence green.
        artifact.summary = lastShellResult
          ? `验证失败：${lastShellResult.passed} 条命令通过，${lastShellResult.failed} 条命令失败。${lastShellResult.errorSummary?.slice(0, 500) ?? ''}`
          : '验证失败：未执行任何验证命令。';
      }

      const endedAt = Date.now();
      node.artifact = artifact;
      node.status = finalStatus;
      node.durationMs = endedAt - startedAt;
      node.tokensUsed = run.usage.totalTokens;
      node.costUsd = run.usage.costUsd;
      node.activeTools = [];

      // Hybrid Smart Lifecycle: morph single-deliverable creative/document nodes into native Document Artifact Entity cards
      // (Coding nodes ALWAYS keep their process audit card — Coding-First Guarantee!)
      const docBody = structuredReport?.documentContent || (node.type === 'write' ? finalAssistantText.trim() : '');
      const shouldMorphToDoc =
        finalStatus === 'completed' &&
        Boolean(docBody) &&
        (node.type === 'write' || node.config.lifecycleMode === 'morph');

      let morphed = false;
      if (shouldMorphToDoc) {
        const prevRevs = node.artifactEntity?.revisions ?? [];
        const nextVer = prevRevs.length + 1;
        node.nodeKind = 'artifact';
        node.artifactEntity = {
          kind: 'document',
          content: docBody,
          revisions: [
            ...prevRevs,
            {
              id: `rev_${endedAt.toString(36)}`,
              version: nextVer,
              createdAt: endedAt,
              editedBy: 'ai',
              summary: artifact.summary.slice(0, 140),
              content: docBody,
              prompt: node.prompt,
              modelUsed: resolvedModelRef,
            },
          ],
          activeVersion: nextVer,
          provenance: {
            sourceNodeId: node.id,
            prompt: node.prompt,
            modelUsed: resolvedModelRef,
            reasoningEffort: node.config.reasoningEffort || undefined,
            durationMs: node.durationMs,
            tokensUsed: node.tokensUsed,
            costUsd: node.costUsd,
            createdAt: endedAt,
          },
        };
        morphed = true;
      }

      run.artifact = artifact;
      if (finalStatus === 'completed' && autoFileReadOrigins.length > 0) run.autoFileReadOrigins = autoFileReadOrigins;
      run.status = finalStatus;
      run.output = artifact.summary;
      run.endedAt = endedAt;

      hooks.onPersist(graph, run, node.type === 'verify' && finalStatus === 'failed'
        ? lastShellResult ? 'command-unsuccessful' : 'no-command-result' : undefined);
      if (morphed) {
        this.eventBus.emit({
          type: 'graph.patched',
          taskId,
          graphId: graph.id,
          timestamp: endedAt,
          upsertNodes: [node],
        });
      }
      this.eventBus.emit({
        type: 'artifact.ready',
        taskId,
        graphId: graph.id,
        timestamp: endedAt,
        nodeId: node.id,
        runId,
        summary: artifact.summary,
        filesChanged: artifact.filesChanged,
        insertions: artifact.insertions,
        deletions: artifact.deletions,
        artifact,
      });
      this.eventBus.emit({
        type: 'node.state',
        taskId,
        graphId: graph.id,
        timestamp: endedAt,
        nodeId: node.id,
        status: finalStatus,
        runId,
        run,
        durationMs: node.durationMs,
        tokensUsed: node.tokensUsed,
        costUsd: node.costUsd,
      });

      return finalStatus;
    } catch (err) {
      if (!executionStillCurrent()) return markAborted();
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error('node-runner', `Node execution failed: ${node.id}`, {
        taskId,
        nodeId: node.id,
        error: errMsg,
      });
      const endedAt = Date.now();
      const failArtifact: Artifact = {
        ...await interruptedArtifact(`执行失败：${errMsg}`),
        testResult: {
          command: node.title,
          exitCode: 1,
          passed: 0,
          failed: 1,
          output: errMsg,
          errorSummary: errMsg,
        },
      };
      if (!executionStillCurrent()) return markAborted();

      node.status = 'failed';
      node.artifact = failArtifact;
      node.durationMs = endedAt - startedAt;
      node.activeTools = [];

      delete run.autoFileReadOrigins;
      run.status = 'failed';
      run.output = failArtifact.summary;
      run.artifact = failArtifact;
      run.endedAt = endedAt;

      hooks.onPersist(graph, run, node.type === 'verify' ? 'execution-failed' : undefined);
      this.eventBus.emit({
        type: 'artifact.ready',
        taskId,
        graphId: graph.id,
        timestamp: endedAt,
        nodeId: node.id,
        runId,
        summary: failArtifact.summary,
        filesChanged: failArtifact.filesChanged,
        insertions: failArtifact.insertions,
        deletions: failArtifact.deletions,
        artifact: failArtifact,
      });
      this.eventBus.emit({
        type: 'node.state',
        taskId,
        graphId: graph.id,
        timestamp: endedAt,
        nodeId: node.id,
        status: 'failed',
        runId,
        run,
        durationMs: node.durationMs,
        tokensUsed: node.tokensUsed,
        costUsd: node.costUsd,
      });
      return 'failed';
    }
  }

  private resolveImageNodeTarget(
    assignedModel: string | undefined,
    inheritedModel: string | undefined,
    allowAutomatic: boolean,
  ): ResolvedModelTarget {
    const preferred = assignedModel || inheritedModel;
    let mayChooseImage = !assignedModel && allowAutomatic;
    if (preferred) {
      // A missing explicit reference cannot establish whether it was a text
      // default. Keep the strict failure rather than guessing another provider.
      const target = this.llmClient.resolveTarget(preferred);
      if (supportsTextToImage(target.model)) return target;
      const { input, output } = target.model.modalities;
      // An image-output model that can't take text is an incompatible image
      // selection, not a generic text model that can be replaced automatically.
      mayChooseImage = mayChooseImage && input.includes('text') &&
        output.length > 0 && output.every((kind) => kind === 'text');
    }
    // A generic text default or an unassigned node may select only from the
    // user-authorized image pool, never from an implicit unrestricted fallback.
    if (mayChooseImage) {
      const ref = this.llmClient.findFirstImageModelRef();
      if (ref) {
        const target = this.llmClient.resolveTarget(ref);
        if (supportsTextToImage(target.model)) return target;
      }
    }
    throw new NoConfiguredModelError('请为图像节点选择已启用且支持文生图的模型；本次请求未发出。');
  }

  private compactOldToolOutputsIfNeeded(messages: LlmMessage[], contextLimit: number) {
    const threshold = Math.floor(contextLimit * 0.75);
    const totalEst = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    if (totalEst <= threshold) return;

    const toolIndices: number[] = [];
    messages.forEach((m, idx) => {
      if (m.role === 'tool' && m.content.length > 600) toolIndices.push(idx);
    });
    // Preserve the 2 most recent tool results intact, compact older bulky results
    for (const idx of toolIndices.slice(0, -2)) {
      const m = messages[idx]!;
      if (m.role === 'tool') {
        m.content = `${m.content.slice(0, 380)}... [earlier tool output compacted for context budget]`;
      }
    }
  }

  private async synthesizeArtifact(
    repoPath: string,
    node: GraphNode,
    finalText: string,
    returnedTextFiles: ReadonlyMap<string, ReadOrigin | undefined>,
    changes: ReadonlyMap<string, FileChange>,
    baselineDirtySet: Set<string>,
    lastShellResult: TestResult | undefined,
    checkpointRef: string | undefined,
    structuredReport: StructuredReportData | undefined,
    includeGitFallback = true,
  ): Promise<{ artifact: Artifact; autoFileReadOrigins: AutoFileReadOrigin[] }> {
    const autoFileReadOrigins: AutoFileReadOrigin[] = [];
    const patches: string[] = [];
    const files: ArtifactFile[] = [];
    let insertions = 0;
    let deletions = 0;
    const processedPaths = new Set<string>();

    for (const [rel, change] of changes) {
      processedPaths.add(rel);
      const before = diffText(change.before);
      const after = diffText(change.after);
      const binary = before === undefined || after === undefined;
      const fileDiff = binary ? null : buildUnifiedFileDiff(rel, before, after);
      if (fileDiff) {
        patches.push(fileDiff.patch);
        files.push(fileDiff.file);
        insertions += fileDiff.insertions;
        deletions += fileDiff.deletions;
      } else {
        const role = before === null ? 'created' : after === null ? 'deleted' : 'modified';
        files.push({ path: rel, role, additions: 0, deletions: 0 });
        const detail = binary ? 'Binary files differ' : 'File metadata or line endings changed';
        patches.push(`diff --git a/${rel} b/${rel}\n${detail}`);
      }
    }

    if (includeGitFallback && WRITE_NODE_TYPES.has(node.type)) {
      const afterDirty = await listGitPorcelainPaths(repoPath);
      const newlyDirty = Array.from(afterDirty).filter(
        (p) => !processedPaths.has(p) && !baselineDirtySet.has(p),
      );
      for (const rel of newlyDirty.slice(0, 25)) {
        try {
          const { stdout } = await execFileAsync('git', ['diff', '--no-color', '--', rel], {
            cwd: repoPath,
            timeout: 4000,
            windowsHide: true,
            maxBuffer: 2 * 1024 * 1024,
          });
          if (stdout.trim()) {
            patches.push(stdout.trimEnd());
            const parsed = parseNumstatDiff(stdout);
            files.push(...parsed.files);
            insertions += parsed.insertions;
            deletions += parsed.deletions;
          } else {
            const after = await readTextOrNull(path.resolve(repoPath, rel));
            if (after !== null) {
              const created = buildUnifiedFileDiff(rel, null, after);
              if (created) {
                patches.push(created.patch);
                files.push(created.file);
                insertions += created.insertions;
              }
            }
          }
        } catch {
          // ignore
        }
      }
    }

    const joinedDiff = patches.join('\n\n');
    const diff = joinedDiff
      ? joinedDiff.length > 60_000
        ? `${joinedDiff.slice(0, 60_000)}\n... [truncated]`
        : joinedDiff
      : undefined;

    if (files.length === 0 && structuredReport?.keyFiles?.length) {
      for (const kf of structuredReport.keyFiles.slice(0, 12)) {
        files.push({
          path: kf.path,
          lineRange: kf.lineRange,
          snippet: kf.snippet,
          role: 'read',
        });
      }
    } else if (files.length === 0) {
      for (const [path, origin] of returnedTextFiles) {
        files.push({ path, role: 'read' });
        if (origin) autoFileReadOrigins.push({ file: files.length, ...origin });
      }
    }

    const cleanSummary = structuredReport?.summary?.trim()
      ? structuredReport.summary.trim().slice(0, 900)
      : finalText.trim()
        ? finalText.trim().slice(0, 700)
        : lastShellResult
          ? `${lastShellResult.command} => exit ${lastShellResult.exitCode}`
          : `Completed ${node.title}`;

    return {
      autoFileReadOrigins,
      artifact: {
        summary: cleanSummary,
        decisions: structuredReport?.decisions ?? [],
        openQuestions: structuredReport?.openQuestions ?? [],
        diff,
        files,
        filesChanged: diff ? files.length : 0,
        insertions,
        deletions,
        testResult: lastShellResult,
        gitCheckpoint: checkpointRef,
      },
    };
  }

  private emitStream(
    taskId: string,
    graphId: string,
    node: GraphNode,
    run: Run,
    kind: 'thinking' | 'text',
    delta: string,
  ) {
    const prev = node.streamKind === kind ? (node.streamPreview ?? '') : '';
    node.streamKind = kind;
    node.streamPreview = (prev + delta).slice(-280);

    const last = run.steps[run.steps.length - 1];
    if (last && last.kind === kind) {
      last.content += delta;
    } else {
      run.steps.push({
        id: `step_${kind}_${Date.now().toString(36)}`,
        kind,
        content: delta,
        timestamp: Date.now(),
      });
    }

    this.eventBus.emit({
      type: 'node.stream',
      taskId,
      graphId,
      timestamp: Date.now(),
      nodeId: node.id,
      runId: run.id,
      kind,
      delta,
    });
  }
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function safeSummarize(fn: (arg: unknown) => string, arg: unknown): string {
  try {
    return fn(arg);
  } catch {
    return '';
  }
}
