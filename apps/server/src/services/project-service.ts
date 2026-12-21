import path from 'node:path';
import type { GitPort, ProjectRepository, WorkspaceFsPort } from '@orkeva/core';
import type { CreateProjectRequest, Project, UpdateProjectRequest } from '@orkeva/shared';
import { WorkspaceBindingError } from './workspace-binding.js';

export class ProjectService {
  constructor(
    private readonly projectRepo: ProjectRepository,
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
    return Promise.all(projects.map((p) => this.hydrateGit(p)));
  }

  public requireRegisteredProject(id: string): Project {
    const project = this.projectRepo.getById(id);
    if (!project) throw new WorkspaceBindingError('Project not found', 404);
    return project;
  }

  public async getProject(id: string): Promise<Project | null> {
    const project = this.projectRepo.getById(id);
    if (!project) return null;
    return this.hydrateGit(project);
  }

  public async createProject(input: CreateProjectRequest): Promise<Project> {
    // An already-absolute picked path can contain literal trailing whitespace on POSIX.
    const suppliedPath = path.isAbsolute(input.repoPath) ? input.repoPath : input.repoPath.trim();
    const resolvedPath = path.resolve(suppliedPath);
    const exists = await this.fsPort.existsDirectory(resolvedPath);
    if (!exists) {
      throw new Error(`本地目录不存在或无法访问：${resolvedPath}`);
    }

    const duplicate = this.projectRepo.getByRepoPath(resolvedPath);
    if (duplicate) {
      return this.hydrateGit(duplicate);
    }

    const detectedDocs = await this.fsPort.detectInstructionDocs(resolvedPath);
    let initialInstructions = input.instructions?.trim() ?? '';
    if (!initialInstructions && detectedDocs.length > 0) {
      const firstDoc = detectedDocs[0]!;
      const snippet = await this.fsPort.readFileSnippet(resolvedPath, firstDoc, 24);
      if (snippet) {
        initialInstructions = `自动参考 ${firstDoc}：\n${snippet.slice(0, 600)}`;
      }
    }

    const now = Date.now();
    const project: Project = {
      id: `proj_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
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

    this.projectRepo.save(project);
    return this.hydrateGit(project);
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
