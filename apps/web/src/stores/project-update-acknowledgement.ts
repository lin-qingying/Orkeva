import { ProjectSchema, type Project, type UpdateProjectRequest } from '@orkeva/shared';

const mutableFields = ['name', 'description', 'instructions', 'defaultModel', 'pinnedFiles'] as const;

export function sameProjectRecord(a: Project, b: Project): boolean {
  return a.id === b.id && a.createdAt === b.createdAt && a.repoPath === b.repoPath;
}

export function projectContainsUpdate(project: Project, patch: UpdateProjectRequest): boolean {
  return mutableFields.every(field => {
    const requested = patch[field];
    const stored = project[field];
    if (requested === undefined) return true;
    if (field === 'name' && typeof requested === 'string') return stored === requested.trim();
    if (Array.isArray(requested) && Array.isArray(stored)) {
      return requested.length === stored.length && requested.every((file, index) => file === stored[index]);
    }
    return requested === stored;
  });
}

/** The HTTP route returns the exact persisted, hydrated project, not a generic OK. */
export function readProjectUpdateAcknowledgement(
  response: unknown, requested: Project, patch: UpdateProjectRequest,
): Project | null {
  if (!response || typeof response !== 'object' || !('project' in response)) return null;
  const data = response.project;
  if (!data || typeof data !== 'object' || mutableFields.some(field =>
    patch[field] !== undefined && Object.getOwnPropertyDescriptor(data, field)?.value === undefined)) {
    return null;
  }
  const parsed = ProjectSchema.safeParse(data);
  if (!parsed.success || !sameProjectRecord(requested, parsed.data) ||
      parsed.data.updatedAt < requested.updatedAt || !projectContainsUpdate(parsed.data, patch)) return null;
  return parsed.data;
}
