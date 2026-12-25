import { ProjectRegistrationResponseSchema, ProjectSchema, type CreateProjectRequest, type Project, type ProjectRegistrationResponse } from '@orkeva/shared';

const requiredProjectFields = ['id', 'name', 'repoPath', 'description', 'instructions', 'pinnedFiles',
  'defaultModel', 'detectedDocs', 'createdAt', 'updatedAt'] as const;

/** Reject partial/default-fabricated project receipts before changing any state. */
export function readRegistrationProject(data: unknown): Project | null {
  if (!data || typeof data !== 'object' || requiredProjectFields.some(field =>
    Object.getOwnPropertyDescriptor(data, field)?.value === undefined)) return null;
  const parsed = ProjectSchema.safeParse(data);
  if (!parsed.success || !parsed.data.id || !Number.isFinite(parsed.data.createdAt) ||
      !Number.isFinite(parsed.data.updatedAt) || parsed.data.updatedAt < parsed.data.createdAt) return null;
  return parsed.data;
}

export function readProjectRegistrationAcknowledgement(response: unknown, request: CreateProjectRequest): ProjectRegistrationResponse | null {
  const parsed = ProjectRegistrationResponseSchema.safeParse(response);
  if (!parsed.success || parsed.data.requestedPath !== request.repoPath) return null;
  const project = readRegistrationProject((response as { project?: unknown }).project);
  if (!project) return null;
  const receipt = parsed.data;
  // The server owns path normalization and physical identity. A newly added
  // record must use its authoritative selected path, not another project.
  if (receipt.disposition === 'created' && (
    project.repoPath !== receipt.resolvedPath ||
    (request.name?.trim() && project.name !== request.name.trim()) ||
    project.description !== (request.description?.trim() ?? '') ||
    (request.instructions?.trim() && project.instructions !== request.instructions.trim()) ||
    project.defaultModel !== (request.defaultModel?.trim() ?? '')
  )) return null;
  return { ...receipt, project };
}
