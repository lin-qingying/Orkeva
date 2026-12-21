import { z } from 'zod';

export const WorkspacePickerModeSchema = z.enum(['directory', 'file']);
export type WorkspacePickerMode = z.infer<typeof WorkspacePickerModeSchema>;

/** Portable, project-relative file reference from an already selected quick result. */
export function isWorkspacePickerRelativePath(value: string): boolean {
  if (!value.length || value.length > 4096 || /[\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)) return false;
  const parts = value.split('/');
  return parts.length <= 128 && parts.every(part => part.length > 0 && part !== '.' && part !== '..');
}

export const WorkspacePickerRequestSchema = z.object({
  action: z.enum(['browse', 'select']),
  mode: WorkspacePickerModeSchema,
  projectId: z.string().min(1).max(128).regex(/^[^\0]+$/u).optional(),
  path: z.string().min(1).max(4096).regex(/^[^\0]+$/u).optional(),
  relativePath: z.string().refine(isWorkspacePickerRelativePath).optional(),
  query: z.string().max(256).regex(/^[^\0]*$/u).optional(),
  showHidden: z.boolean().optional(),
  refresh: z.boolean().optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
  sort: z.enum(['name-asc', 'name-desc']).optional(),
  extensions: z.array(z.string().max(32).regex(/^\.?[a-z0-9][a-z0-9._+-]*$/i)).max(32).optional(),
}).strict().refine(value => value.relativePath === undefined ||
  (value.action === 'select' && value.mode === 'file' && value.projectId !== undefined && value.path === undefined),
{ message: 'A relative selection is valid only for one registered project file' });
export type WorkspacePickerRequest = z.infer<typeof WorkspacePickerRequestSchema>;

export const WorkspacePickerEntrySchema = z.object({
  kind: WorkspacePickerModeSchema,
  name: z.string(),
  path: z.string(),
  hidden: z.boolean(),
});
export type WorkspacePickerEntry = z.infer<typeof WorkspacePickerEntrySchema>;

export const WorkspacePickerLocationSchema = z.object({
  kind: z.enum(['home', 'root', 'drive', 'project']),
  path: z.string(),
  name: z.string().optional(),
});
export type WorkspacePickerLocation = z.infer<typeof WorkspacePickerLocationSchema>;

export const WorkspacePickerErrorReasonSchema = z.enum([
  'invalid-path', 'unsupported-location', 'not-found', 'not-directory',
  'permission', 'not-selectable', 'unavailable',
]);
export type WorkspacePickerErrorReason = z.infer<typeof WorkspacePickerErrorReasonSchema>;

export const WorkspacePickerResponseSchema = z.union([
  z.object({
    status: z.literal('listing'),
    path: z.string(),
    parentPath: z.string().nullable(),
    breadcrumbs: z.array(z.object({ name: z.string(), path: z.string() })),
    locations: z.array(WorkspacePickerLocationSchema),
    entries: z.array(WorkspacePickerEntrySchema),
    nextOffset: z.number().int().nonnegative().nullable(),
    truncated: z.boolean(),
  }),
  z.discriminatedUnion('kind', [
    z.object({ status: z.literal('selected'), kind: z.literal('directory'), path: z.string() }),
    z.object({
      status: z.literal('selected'), kind: z.literal('file'), path: z.string(),
      relativePath: z.string().min(1),
    }),
  ]),
  z.object({
    status: z.literal('error'),
    reason: WorkspacePickerErrorReasonSchema,
  }),
]);
export type WorkspacePickerResponse = z.infer<typeof WorkspacePickerResponseSchema>;
