import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { GitPort, ProjectRegistrationRepository, WorkspaceDirectoryIdentity, WorkspaceFsPort } from '@orkeva/core';
import type { CreateProjectRequest, Project, ProjectRegistrationResponse, UpdateProjectRequest } from '@orkeva/shared';
import { WorkspaceBindingError } from './workspace-binding.js';

function sameDirectory(a: WorkspaceDirectoryIdentity, b: WorkspaceDirectoryIdentity) {
  return a.fileIdentity && b.fileIdentity
    ? a.fileIdentity === b.fileIdentity
    : a.canonicalPath === b.canonicalPath;
}

export class ProjectService {
  private legacyBackfillStarted = false;
  private readonly identityFlights = new Map<string, Promise<WorkspaceDirectoryIdentity | null>>();
  constructor(
    private readonly projectRepo: ProjectRegistrationRepository,
    private readonly fsPort: WorkspaceFsPort,
    private readonly gitPort: GitPort,
  ) {}

  public async ensureDefaultProject(): Promise<Project> {
    const existing = this.projectRepo.list();
    if (existing.length > 0) {
      return this.hydrateGit(existing[0]!);
    }

    const cwd = path.resolve(process.cwd());
    // If launched from apps/server via pnpm filter, step up to monorepo root if needed
    const repoPath =
      path.basename(cwd) === 'server' && path.basename(path.dirname(cwd)) === 'apps'
        ? path.resolve(cwd, '..', '..')
        : cwd;

    return this.createProject({
      name: path.basename(repoPath) || 'Local Workspace',
      repoPath,
      description: '当前本地代码仓库（自动探测绑定）',
    });
  }

  public async listProjects(): Promise<Project[]> {
    const projects = this.projectRepo.list();
    this.scheduleLegacyBackfill();
    return Promise.all(projects.map((p) => this.hydrateGit(p)));
  }

  public requireRegisteredProject(id: string): Project {
    const project = this.projectRepo.getById(id);
    if (!project) throw new WorkspaceBindingError('Project not found', 404);
    return project;
  }

  /** A read may confirm the registered directory, but must never rebind it. */
  public async requireAttachmentRoot(projectId: string, projectCreatedAt: number): Promise<string> {
    const project = this.requireRegisteredProject(projectId);
    const unavailable = () => new WorkspaceBindingError('无法确认附件原项目目录。');
    if (project.createdAt !== projectCreatedAt) throw unavailable();
    const stored = this.projectRepo.getAttachmentRootIdentity(project);
    if (!stored) throw unavailable();
    const live = await this.fsPort.resolveDirectoryIdentity(project.repoPath);
    const confirmed = this.projectRepo.getAttachmentRootIdentity(project);
    if (!live || !confirmed || live.canonicalPath !== stored.canonicalPath ||
        confirmed.canonicalPath !== stored.canonicalPath || confirmed.fileIdentity !== stored.fileIdentity ||
        (stored.fileIdentity !== undefined && live.fileIdentity !== stored.fileIdentity)) throw unavailable();
    return live.canonicalPath;
  }

  public async getProject(id: string): Promise<Project | null> {
    const project = this.projectRepo.getById(id);
    if (!project) return null;
    // An explicitly accessed old project can gain an index entry without
    // delaying the ordinary project response.
    if (!this.projectRepo.hasDirectoryIdentity(project)) void this.indexLegacy(project);
    return this.hydrateGit(project);
  }

  public async createProject(input: CreateProjectRequest): Promise<Project> {
    return (await this.registerProject(input)).project;
  }

  public async registerProject(input: CreateProjectRequest): Promise<ProjectRegistrationResponse> {
    const result = await this.commitRegistration(input);
    return { ...result, project: await this.hydrateGit(result.project) };
  }

  private registeredIdentity(project: Project): Promise<WorkspaceDirectoryIdentity | null> {
    // Coalesce actual disk resolution; a stalled UNC path never spawns
    // repeated background reads or additional pending verification promises.
    const key = JSON.stringify([project.id, project.createdAt, project.repoPath]);
    const active = this.identityFlights.get(key);
    if (active) return active;
    const flight = Promise.resolve().then(() => this.fsPort.resolveDirectoryIdentity(project.repoPath))
      .catch(() => null).finally(() => { this.identityFlights.delete(key); });
    this.identityFlights.set(key, flight);
    return flight;
  }

  private async indexLegacy(project: Project): Promise<void> {
    try {
      const identity = await this.registeredIdentity(project);
      if (identity) this.projectRepo.indexDirectory(project, identity);
    } catch { /* Migration is opportunistic and cannot block registration. */ }
  }

  private scheduleLegacyBackfill() {
    if (this.legacyBackfillStarted) return;
    this.legacyBackfillStarted = true;
    // A bounded cursor batch only when the existing collection is requested,
    // not when a directory is chosen. Two workers share the cursor; one
    // stalled UNC cannot stop the other from draining later online batches.
    let batch: Project[] = [];
    let next = 0;
    let cursor: string | undefined;
    let finished = false;
    const take = () => {
      if (finished) return undefined;
      if (next === batch.length) {
        batch = this.projectRepo.listUnindexedDirectories(64, cursor);
        next = 0;
        if (!batch.length) { finished = true; return undefined; }
        cursor = batch[batch.length - 1]!.id;
      }
      return batch[next++];
    };
    const worker = async () => {
      for (let project = take(); project; project = take()) await this.indexLegacy(project);
    };
    void Promise.all([worker(), worker()]).catch(() => { /* A later explicit project read can retry migration. */ });
  }

  private async verifyIndexedDirectory(project: Project): Promise<WorkspaceDirectoryIdentity> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Only a plausible indexed/case candidate merits a disk check. Bound
      // a disconnected matching alias; don't create a duplicate on uncertainty.
      const identity = await Promise.race([
        this.registeredIdentity(project),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1500); }),
      ]);
      if (!identity) throw new Error('An existing project directory could not be confirmed. Retry when it is accessible.');
      this.projectRepo.indexDirectory(project, identity);
      return identity;
    } finally { clearTimeout(timer); }
  }

  private async findRegisteredDirectory(resolvedPath: string, identity: WorkspaceDirectoryIdentity): Promise<Project | null> {
    // Both direct lookups already identify the actually selected OS directory.
    const exact = this.projectRepo.getByRepoPath(resolvedPath) ?? this.projectRepo.getByRepoPath(identity.canonicalPath);
    if (exact) {
      this.projectRepo.indexDirectory(exact, identity);
      return exact;
    }
    const candidates = this.projectRepo.findByDirectoryIdentity(identity);
    if (process.platform === 'win32') candidates.push(...this.projectRepo.findLegacyByCasePath(resolvedPath),
      ...this.projectRepo.findLegacyByCasePath(identity.canonicalPath));
    const distinct = [...new Map(candidates.map(project => [project.id, project])).values()];
    if (distinct.length > 8) throw new Error('Multiple existing project directories require confirmation.');
    for (const registered of distinct) {
      const current = await this.verifyIndexedDirectory(registered);
      if (sameDirectory(identity, current)) return registered;
    }
    return null;
  }

  private async commitRegistration(input: CreateProjectRequest): Promise<ProjectRegistrationResponse> {
    // Keep the exact user-facing path contract; physical identity is separate.
    const suppliedPath = path.isAbsolute(input.repoPath) ? input.repoPath : input.repoPath.trim();
    const resolvedPath = path.resolve(suppliedPath);
    const identity = await this.fsPort.resolveDirectoryIdentity(resolvedPath);
    if (!identity) throw new Error(`本地目录不存在或无法访问：${resolvedPath}`);
    const receipt = (disposition: ProjectRegistrationResponse['disposition'], project: Project): ProjectRegistrationResponse => ({
      disposition, requestedPath: input.repoPath, resolvedPath, project,
    });
    const duplicate = await this.findRegisteredDirectory(resolvedPath, identity);
    if (duplicate) return receipt('existing', duplicate);

    const detectedDocs = await this.fsPort.detectInstructionDocs(resolvedPath);
    let initialInstructions = input.instructions?.trim() ?? '';
    if (!initialInstructions && detectedDocs.length > 0) {
      const firstDoc = detectedDocs[0]!;
      const snippet = await this.fsPort.readFileSnippet(resolvedPath, firstDoc, 24);
      if (snippet) initialInstructions = `自动参考 ${firstDoc}：\n${snippet.slice(0, 600)}`;
    }
    const latest = await this.fsPort.resolveDirectoryIdentity(resolvedPath);
    if (!latest || !sameDirectory(identity, latest)) throw new Error('The selected directory changed during registration.');
    // Also recheck immediately before insertion in case another client/process
    // registered this directory during file metadata reads.
    const raced = await this.findRegisteredDirectory(resolvedPath, latest);
    if (raced) return receipt('existing', raced);

    const now = Date.now();
    const project: Project = {
      id: `proj_${randomUUID()}`,
      name: input.name?.trim() || path.basename(resolvedPath) || 'Untitled Project',
      repoPath: resolvedPath,
      description: input.description?.trim() ?? '',
      instructions: initialInstructions,
      pinnedFiles: detectedDocs.slice(0, 3),
      defaultModel: input.defaultModel?.trim() || '',
      detectedDocs,
      taskCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    if (!this.projectRepo.insertRegisteredProject(project, latest)) {
      // An atomic insert may lose to another process or another alias while
      // awaiting metadata. Read the winner through the same authority.
      const winner = await this.findRegisteredDirectory(resolvedPath, latest);
      if (winner) return receipt('existing', winner);
      throw new Error('Project registration could not be confirmed. Retry the selected directory.');
    }
    return receipt('created', project);
  }

  public async updateProject(id: string, patch: UpdateProjectRequest): Promise<Project | null> {
    const current = this.projectRepo.getById(id);
    if (!current) return null;

    const updated: Project = {
      ...current,
      name: patch.name?.trim() ?? current.name,
      description: patch.description !== undefined ? patch.description : current.description,
      instructions: patch.instructions !== undefined ? patch.instructions : current.instructions,
      pinnedFiles: patch.pinnedFiles ?? current.pinnedFiles,
      defaultModel: patch.defaultModel ?? current.defaultModel,
      updatedAt: Date.now(),
    };
    this.projectRepo.save(updated);
    return this.hydrateGit(updated);
  }

  public deleteProject(id: string): boolean {
    if (this.projectRepo.delete(id)) return true;
    if (this.projectRepo.getById(id)) {
      throw new WorkspaceBindingError('项目仍有关联的任务图（包括归档任务），不能直接移除。');
    }
    return false;
  }

  private async hydrateGit(project: Project): Promise<Project> {
    const gitStatus = await this.gitPort.getStatus(project.repoPath);
    return { ...project, gitStatus };
  }
}
