import {
  WorkspaceNativePickerRequestSchema, WorkspacePickerRequestSchema,
  type WorkspaceNativePickerResponse, type WorkspacePickerRequest, type WorkspacePickerResponse,
} from '@orkeva/shared';
import { Hono, type Context } from 'hono';
import { nativeWorkspacePicker, type NativeWorkspacePicker } from '../infrastructure/fs/native-workspace-picker.js';
import { pickWorkspacePath } from '../infrastructure/fs/workspace-picker.js';
import { WorkspaceBindingError } from '../services/workspace-binding.js';

const MAX_REQUEST_BYTES = 32 * 1024;
const loopbackHost = /^(?:127\.0\.0\.1|localhost)(?::([1-9]\d{0,4}))?$/i;
const jsonContentType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;

type PickPath = (request: WorkspacePickerRequest, projectRoot?: string, signal?: AbortSignal) => Promise<WorkspacePickerResponse>;
interface RegisteredProjects {
  requireRegisteredProject(id: string): { repoPath: string };
}

function isLocalSameOrigin(host?: string, origin?: string, fetchSite?: string): boolean {
  if (!host || !origin || (fetchSite !== undefined && fetchSite !== 'same-origin')) return false;
  const match = loopbackHost.exec(host);
  if (!match || (match[1] !== undefined && Number(match[1]) > 65_535)) return false;

  // Vite forwards the workbench's original Host, including the web port.
  // Do not accept forwarded replacement hosts or URLs from the request body.
  return origin.toLowerCase() === `http://${host.toLowerCase()}`;
}

class PickerPayloadTooLarge extends Error {}

async function readPickerJson(body: ReadableStream<Uint8Array> | null): Promise<unknown> {
  if (!body) return undefined;
  const buffer = new Uint8Array(MAX_REQUEST_BYTES);
  let size = 0;
  const reader = body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > MAX_REQUEST_BYTES - size) {
        // Do not wait for the sender to complete an oversized streaming body.
        void reader.cancel().catch(() => {});
        throw new PickerPayloadTooLarge();
      }
      buffer.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
}

async function readAuthorizedPickerRequest(c: Context): Promise<{ data: unknown } | Response> {
  c.header('Cache-Control', 'private, no-store');
  if (!isLocalSameOrigin(c.req.header('host'), c.req.header('origin'), c.req.header('sec-fetch-site'))
      || c.req.header('x-orkeva-workspace-picker') !== '1') {
    return c.json({ error: 'Forbidden' }, 403);
  }
  if (!jsonContentType.test(c.req.header('content-type') ?? '')) {
    return c.json({ error: 'Expected application/json' }, 415);
  }
  const length = c.req.header('content-length');
  if (length !== undefined && !/^\d+$/.test(length)) return c.json({ error: 'Invalid picker request' }, 400);
  if (length !== undefined && Number(length) > MAX_REQUEST_BYTES) {
    return c.json({ error: 'Picker request is too large' }, 413);
  }

  let raw: unknown;
  try {
    raw = await readPickerJson(c.req.raw.body);
  } catch (error) {
    return error instanceof PickerPayloadTooLarge
      ? c.json({ error: 'Picker request is too large' }, 413)
      : c.json({ error: 'Invalid picker request' }, 400);
  }
  return { data: raw };
}

export function createWorkspaceRoutes(
  projects: RegisteredProjects, pick: PickPath = pickWorkspacePath, nativePick: NativeWorkspacePicker = nativeWorkspacePicker,
) {
  const router = new Hono();

  router.post('/picker', async (c) => {
    const input = await readAuthorizedPickerRequest(c);
    if (input instanceof Response) return input;
    const parsed = WorkspacePickerRequestSchema.safeParse(input.data);
    if (!parsed.success) return c.json({ error: 'Invalid picker request' }, 400);

    const request = parsed.data;
    if (request.action === 'select' && !request.path && !request.relativePath) {
      return c.json<WorkspacePickerResponse>({ status: 'error', reason: 'invalid-path' });
    }
    if (request.mode === 'file' && !request.projectId) {
      return c.json<WorkspacePickerResponse>({ status: 'error', reason: 'not-selectable' });
    }

    try {
      const projectRoot = request.projectId ? projects.requireRegisteredProject(request.projectId).repoPath : undefined;
      return c.json(await pick(request, projectRoot, c.req.raw.signal));
    } catch (error) {
      const reason = error instanceof WorkspaceBindingError && error.status === 404 ? 'not-found' : 'unavailable';
      return c.json<WorkspacePickerResponse>({ status: 'error', reason });
    }
  });

  router.post('/native-picker', async (c) => {
    const input = await readAuthorizedPickerRequest(c);
    if (input instanceof Response) return input;
    const parsed = WorkspaceNativePickerRequestSchema.safeParse(input.data);
    if (!parsed.success) return c.json({ error: 'Invalid picker request' }, 400);

    const request = parsed.data;
    try {
      const projectRoot = request.action === 'pick' && request.mode === 'file'
        ? projects.requireRegisteredProject(request.projectId).repoPath : undefined;
      const result = await nativePick(request, projectRoot, c.req.raw.signal);
      // The browser may remain enabled during the OS dialog. Discard a now
      // obsolete selection if that project was removed or changed meantime.
      if (result.status === 'selected' && result.kind === 'file' && (request.action !== 'pick' ||
          request.mode !== 'file' || projects.requireRegisteredProject(request.projectId).repoPath !== projectRoot)) {
        return c.json<WorkspaceNativePickerResponse>({ status: 'error', reason: 'not-selectable' });
      }
      return c.json(result);
    } catch (error) {
      if (request.action === 'capability') {
        return c.json<WorkspaceNativePickerResponse>({ status: 'capability', available: false, reason: 'unavailable' });
      }
      const reason = error instanceof WorkspaceBindingError && error.status === 404 ? 'not-selectable' : 'unavailable';
      return c.json<WorkspaceNativePickerResponse>({ status: 'error', reason });
    }
  });

  return router;
}
