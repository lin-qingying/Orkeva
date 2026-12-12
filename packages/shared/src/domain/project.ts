import { z } from 'zod';

export const ProjectGitStatusSchema = z.object({
  isGitRepo: z.boolean(),
  branch: z.string().optional(),
  dirtyCount: z.number().int().nonnegative().default(0),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  remoteUrl: z.string().optional(),
});
export type ProjectGitStatus = z.infer<typeof ProjectGitStatusSchema>;

export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  repoPath: z.string().min(1),
  description: z.string().default(''),
  instructions: z.string().default(''),
  pinnedFiles: z.array(z.string()).default([]),
  defaultModel: z.string().default(''),
  detectedDocs: z.array(z.string()).default([]),
  gitStatus: ProjectGitStatusSchema.optional(),
  taskCount: z.number().int().nonnegative().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const DirectoryEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  relativePath: z.string(),
  kind: z.enum(['file', 'directory']),
  size: z.number().int().nonnegative().optional(),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;

export const WorkspaceGitFileChangeSchema = z.object({
  path: z.string(),
  status: z.enum(['M', 'A', 'D', 'R', '?']),
  staged: z.boolean(),
});
export type WorkspaceGitFileChange = z.infer<typeof WorkspaceGitFileChangeSchema>;
