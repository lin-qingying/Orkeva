import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GraphSchema, type Graph } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../services/api-client';
import { ReviewDocumentStartError } from '../../services/review-document-start-error';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { NotificationToast } from '../../subsystems/notifications/NotificationCenter';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { captureReviewStartAttempt, reportReviewDocumentStartError, rerunWithReviewInputFeedback } from './review-document-start-notice';

const sessionFetch = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('../../services/local-session', () => ({ sessionFetch }));

const state = useGraphStore.getState;
const notifications = () => useNotificationStore.getState().items;
const code = 'review-document-input-unavailable';
const unused = 'DO-NOT-SHOW-LITERAL-RESPONSE';

function graph(): Graph {
  const node = (id: string, type: string, title: string) => (
    { id, type, title, position: { x: 0, y: 0 }, prompt: '', status: 'pending', userPositioned: true });
  const review = (id: string, version: number) => ({
    ...node(id, 'review', 'Same Review'), reviewDocumentBindingRevision: version,
    reviewDocumentInput: { contract: 'review-document-revision-v1', port: 'required-document',
      edgeId: `edge-${id}`, sourceNodeId: 'doc', revisionId: `saved-v${version}`,
      revisionVersion: version, materialIdentity: 'a'.repeat(64) },
  });
  return GraphSchema.parse({
    id: 'graph', taskId: 'task', title: 'Fixture graph', rootGoal: '', repoPath: 'fixture', createdAt: 10, updatedAt: 10,
    nodes: [node('prep', 'verify', 'Upstream check'), review('r1', 1), review('r2', 2),
      { ...node('doc', 'artifact', 'Notes'), artifactEntity: { kind: 'document', activeVersion: 3, revisions: [
        { id: 'saved-v1', version: 1, createdAt: 1, content: 'DO-NOT-SHOW-DOCUMENT' },
        { id: 'saved-v2', version: 2, createdAt: 2, content: 'DO-NOT-SHOW-DOCUMENT' },
        { id: 'active-v3', version: 3, createdAt: 3, content: 'DO-NOT-SHOW-DOCUMENT' },
      ] } }],
    edges: [
      { id: 'edge-r1', source: 'doc', target: 'r1', payloadMode: 'full' },
      { id: 'edge-upstream', source: 'prep', target: 'r2', payloadMode: 'summary' },
    ],
  });
}

function showCanvas(g = graph()) {
  useGraphStore.setState({ graph: g, activeTaskId: g.taskId, loadingTask: false, selectedNodeId: 'prep',
    selectedEdgeId: null, reviewInputInspection: null });
  useLayoutStore.getState().setRoute({ kind: 'task', taskId: g.taskId });
  return g;
}

async function rejection(operation: Promise<unknown>) {
  return operation.then(() => { throw new Error('Expected the synthetic request to be refused'); }, (error: unknown) => error);
}

function block(reason = 'revision-unavailable', nodeId = 'r2') {
  sessionFetch.mockResolvedValueOnce(Response.json({ code, reason, nodeId, error: unused }, { status: 409 }));
}

describe('fixed document preflight at normal Web entry points', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionFetch.mockReset();
    useNotificationStore.setState({ items: [] });
  });
  afterEach(() => {
    state().clearActiveTask();
    useLayoutStore.getState().setRoute({ kind: 'new_task', projectId: null });
    useNotificationStore.setState({ items: [] });
    vi.useRealTimers();
  });

  it.each([
    ['run', () => apiClient.runGraph('task', 'reviewed-plan'), '/api/tasks/task/graph/run'],
    ['resume', () => apiClient.resumeGraph('task', 'reviewed-plan'), '/api/tasks/task/graph/resume'],
    ['rerun upstream', () => apiClient.rerunNode('task', 'prep'), '/api/tasks/task/nodes/prep/rerun'],
  ] as const)('preserves the structured existing 409 from %s', async (_name, operation, path) => {
    block();
    const error = await rejection(operation());
    expect(sessionFetch).toHaveBeenCalledOnce();
    expect(sessionFetch).toHaveBeenCalledWith(path, expect.objectContaining({ method: 'POST' }));
    expect(error).toBeInstanceOf(ReviewDocumentStartError);
    expect(error).toMatchObject({ reason: 'revision-unavailable', nodeId: 'r2' });
    expect(String(error)).not.toContain(unused);
  });

  it('keeps ordinary 409s and non-start requests on their existing error path', async () => {
    sessionFetch.mockResolvedValueOnce(Response.json({ error: 'Review the new plan first' }, { status: 409 }));
    const plan = await rejection(apiClient.runGraph('task', 'obsolete-plan'));
    expect(plan).toEqual(new Error('Review the new plan first'));
    expect(reportReviewDocumentStartError(plan, undefined, true)).toBe(false);
    block();
    const nonStart = await rejection(apiClient.pauseGraph('task'));
    expect(nonStart).not.toBeInstanceOf(ReviewDocumentStartError);
    expect(String(nonStart)).toContain(unused);
    sessionFetch.mockResolvedValueOnce(Response.json({ code, reason: 'connection-changed', nodeId: 'r2',
      error: 'Ordinary server failure' }, { status: 500 }));
    expect(await rejection(apiClient.runGraph('task'))).toEqual(new Error('Ordinary server failure'));
    expect(notifications()).toEqual([]);
  });

  it.each([{ reason: 'unknown', nodeId: 'r2' }, { reason: 'connection-changed', nodeId: '' },
    { reason: 'connection-changed', nodeId: 1 }])('keeps a malformed claimed diagnostic neutral: %j', async (body) => {
    sessionFetch.mockResolvedValueOnce(Response.json({ code, ...body, error: unused }, { status: 409 }));
    const error = await rejection(apiClient.runGraph('task'));
    expect(error).not.toBeInstanceOf(ReviewDocumentStartError);
    expect(String(error)).not.toContain(unused);
  });

  it.each([true, false])('opens the server-identified downstream Review only after the explicit action, isZh=%s', async (isZh) => {
    const g = showCanvas();
    // A and B are identically titled AND pin the same revision. Only B's
    // document edge is missing. The response does not attest either version.
    g.nodes[2]!.reviewDocumentInput!.revisionVersion = 1;
    g.nodes[2]!.reviewDocumentInput!.revisionId = 'saved-v1';
    Object.defineProperty(g.nodes[3]!.artifactEntity!.revisions[0]!, 'content', {
      get: () => { throw Error('The diagnostic must not read document text'); },
    });
    Object.defineProperty(g.nodes[2]!.reviewDocumentInput!, 'materialIdentity', {
      get: () => { throw Error('The diagnostic must not read the material hash'); },
    });
    const scope = captureReviewStartAttempt('task', g);
    block('connection-changed', 'r2'); // r2 has no original document edge.
    const error = await rejection(apiClient.rerunNode('task', 'prep'));
    expect(reportReviewDocumentStartError(error, scope, isZh)).toBe(true);
    expect(state().selectedNodeId).toBe('prep');
    expect(state().reviewInputInspection).toBeNull();
    vi.advanceTimersByTime(30_000);
    expect(notifications()).toHaveLength(1);
    const item = notifications()[0]!;
    expect(item.message).toContain(isZh ? '审查未启动 · Same Review（同名审查 2/2） · 文档连线已变更' :
      'Review did not start · Same Review (same-name Review 2/2) · The connection changed');
    expect(item.actionLabel).toBe(isZh ? '查看固定文档输入' : 'View fixed document input');
    expect(item.message).not.toContain(unused);
    expect(item.message).not.toMatch(/\bV\d+\b|edge-r2|saved-v1/);
    const markup = renderToStaticMarkup(createElement(NotificationToast, { item, dismiss: vi.fn() }));
    expect(markup).toContain('data-canvas-read-only-preview="true" class="nokey ');
    expect(markup).toContain(`id="${item.id}-message" role="alert"`);
    // Inspect the action itself rather than depending on attribute ordering in
    // the shared native Button wrapper; it must still reference this message.
    const actionMarkup = (markup.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [])
      .find(button => button.includes(item.actionLabel!));
    expect(actionMarkup).toContain('type="button"');
    expect(actionMarkup).toContain(`aria-describedby="${item.id}-message"`);
    expect(actionMarkup).toContain('orkeva-action-button');
    expect(actionMarkup).not.toContain('aria-keyshortcuts=');
    expect(markup).not.toMatch(/autofocus/i);
    item.onAction?.();
    expect(state().graph).toBe(g);
    expect(state().selectedNodeId).toBe('r2');
    expect(state().reviewInputInspection).toMatchObject({ nodeId: 'r2', pin: { revisionVersion: 1 } });
    expect(sessionFetch).toHaveBeenCalledOnce();
  });

  it.each(['new-binding', 'graph-generation', 'task-route', 'reopen-task', 'removed-target', 'duplicate-id'] as const)(
    'does not navigate from an old notice after %s', async (change) => {
      const g = showCanvas();
      const scope = captureReviewStartAttempt('task', g);
      block();
      const error = await rejection(apiClient.runGraph('task'));
      reportReviewDocumentStartError(error, scope, false);
      const action = notifications()[0]?.onAction;
      expect(action).toBeDefined();
      if (change === 'new-binding') {
        const node = { ...g.nodes[2]!, reviewDocumentBindingRevision: 3 };
        useGraphStore.setState({ graph: { ...g, nodes: g.nodes.map((old) => old.id === node.id ? node : old) } });
      } else if (change === 'graph-generation') {
        useGraphStore.setState({ graph: { ...g, createdAt: 12 } });
      } else if (change === 'task-route') {
        useLayoutStore.getState().setRoute({ kind: 'task', taskId: 'another' });
      } else if (change === 'reopen-task') {
        state().clearActiveTask();
        showCanvas(g);
      } else if (change === 'removed-target') {
        useGraphStore.setState({ graph: { ...g, nodes: g.nodes.filter((node) => node.id !== 'r2') } });
      } else {
        useGraphStore.setState({ graph: { ...g, nodes: [...g.nodes, g.nodes[2]!] } });
      }
      action?.();
      expect(state().selectedNodeId).toBe('prep');
      expect(state().reviewInputInspection).toBeNull();
      expect(sessionFetch).toHaveBeenCalledOnce();
    },
  );

  it('handles a changed pin before receipt and does not show a late response on another canvas', async () => {
    const g = showCanvas();
    const scope = captureReviewStartAttempt('task', g);
    block();
    const error = await rejection(apiClient.resumeGraph('task'));
    const node = { ...g.nodes[2]!, reviewDocumentBindingRevision: 3, reviewDocumentInput: undefined };
    useGraphStore.setState({ graph: { ...g, nodes: g.nodes.map((old) => old.id === node.id ? node : old) } });
    expect(reportReviewDocumentStartError(error, scope, true)).toBe(true);
    expect(notifications()[0]).toMatchObject({ message: '审查未启动 · 无法确认当前固定输入，请在画布上重新查看。' });
    expect(notifications()[0]?.onAction).toBeUndefined();
    useLayoutStore.getState().setRoute({ kind: 'task', taskId: 'another' });
    expect(reportReviewDocumentStartError(error, scope, true)).toBe(true);
    expect(notifications()).toHaveLength(1);
  });

  it('does not guess a navigation basis when a reported Review has no recorded binding revision', async () => {
    const g = graph();
    delete g.nodes[2]!.reviewDocumentBindingRevision;
    showCanvas(g);
    const scope = captureReviewStartAttempt('task', g);
    block();
    expect(reportReviewDocumentStartError(await rejection(apiClient.runGraph('task')), scope, false)).toBe(true);
    expect(notifications()[0]?.message).toBe('Review did not start · The current fixed input could not be verified. Check it on the canvas.');
    expect(notifications()[0]?.onAction).toBeUndefined();
    expect(state().selectedNodeId).toBe('prep');
  });

  it('does not announce an existing server diagnostic if the submitting canvas was not captured', async () => {
    const g = showCanvas();
    expect(captureReviewStartAttempt('other-task', g)).toBeUndefined();
    expect(captureReviewStartAttempt('task', { ...g })).toBeUndefined();
    block();
    const startError = await rejection(apiClient.runGraph('task'));
    expect(reportReviewDocumentStartError(startError, undefined, true)).toBe(true);
    expect(notifications()).toEqual([]);
    expect(state().selectedNodeId).toBe('prep');
  });

  it('only provides the rejection reason, never an inferred version from the locally stale pin', async () => {
    const g = showCanvas();
    const scope = captureReviewStartAttempt('task', g);
    // No version in the server protocol, even if the current server graph
    // has moved to another revision while the browser still shows V2.
    block('material-changed');
    expect(reportReviewDocumentStartError(await rejection(apiClient.runGraph('task')), scope, false)).toBe(true);
    const item = notifications()[0]!;
    expect(item.message).toContain('The body of the selected revision changed.');
    expect(item.message).not.toMatch(/\bV\d+\b|saved-v2|edge-r2/);
    expect(item.actionLabel).toBe('View fixed document input');
  });

  it('gives all node rerun callers the actual acceptance result and handles ordinary and typed rejection once', async () => {
    const g = showCanvas();
    const scope = captureReviewStartAttempt('task', g);
    block();
    expect(await rerunWithReviewInputFeedback('task', 'prep', scope, false)).toBe(false);
    expect(notifications()).toHaveLength(1);
    expect(notifications()[0]?.canvasReadOnly).toBe(true);
    sessionFetch.mockResolvedValueOnce(Response.json({ error: 'The node cannot run yet' }, { status: 404 }));
    expect(await rerunWithReviewInputFeedback('task', 'prep', scope, false)).toBe(false);
    expect(notifications()[1]?.message).toBe('The node cannot run yet');
    const usual = renderToStaticMarkup(createElement(NotificationToast, { item: notifications()[1]!, dismiss: vi.fn() }));
    expect(usual).not.toMatch(/data-canvas-read-only-preview|nokey|role="alert"|aria-describedby/);
    let finish!: (value: Response) => void;
    sessionFetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = rerunWithReviewInputFeedback('task', 'prep', scope, false);
    const accepted = vi.fn();
    void pending.then(accepted);
    await Promise.resolve();
    expect(accepted).not.toHaveBeenCalled();
    finish(Response.json({ ok: true }));
    expect(await pending).toBe(true);
    expect(accepted).toHaveBeenCalledWith(true);
    expect(notifications()).toHaveLength(2);
    expect(sessionFetch).toHaveBeenCalledTimes(3);
  });
});
