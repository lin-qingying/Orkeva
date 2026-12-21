import { z } from 'zod';
import { isWorkspacePickerRelativePath } from './workspace-picker.js';

const localPickerPath = z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\ud800-\udfff]+$/u);
const projectId = z.string().min(1).max(128).regex(/^[^\0]+$/u);
const extensions = z.array(z.string().max(32).regex(/^\.?[a-z0-9][a-z0-9._+-]*$/i)).max(32);

export const WorkspaceNativePickerRequestSchema = z.union([
  z.object({ action: z.literal('capability') }).strict(),
  z.object({ action: z.literal('pick'), mode: z.literal('directory'), initialPath: localPickerPath.optional() }).strict(),
  z.object({
    action: z.literal('pick'), mode: z.literal('file'), projectId,
    initialPath: localPickerPath.optional(), extensions: extensions.optional(),
  }).strict(),
]);
export type WorkspaceNativePickerRequest = z.infer<typeof WorkspaceNativePickerRequestSchema>;

export const WorkspaceNativePickerCapabilityReasonSchema = z.enum(['platform', 'non-interactive', 'unavailable']);
export const WorkspaceNativePickerErrorReasonSchema = z.enum([
  'unavailable', 'busy', 'unsupported-location', 'not-selectable', 'permission',
]);

export const WorkspaceNativePickerResponseSchema = z.union([
  z.object({ status: z.literal('capability'), available: z.boolean(), reason: WorkspaceNativePickerCapabilityReasonSchema.optional() }).strict(),
  z.object({ status: z.literal('selected'), kind: z.literal('directory'), path: localPickerPath }).strict(),
  z.object({ status: z.literal('selected'), kind: z.literal('file'), relativePath: z.string().refine(isWorkspacePickerRelativePath) }).strict(),
  z.object({ status: z.literal('cancelled') }).strict(),
  z.object({ status: z.literal('error'), reason: WorkspaceNativePickerErrorReasonSchema }).strict(),
]);
export type WorkspaceNativePickerResponse = z.infer<typeof WorkspaceNativePickerResponseSchema>;
