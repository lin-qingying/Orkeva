import { renderToStaticMarkup } from 'react-dom/server';
import { GraphSchema, type Graph, type ReviewDocumentIssue } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { ReviewDocumentStartNotice } from './ReviewDocumentInput';
import {
  captureBlockedReviewModelInspection, captureReviewStartScope, exactReviewForInspection,
  reviewInputInspectionFor, reviewInspectionTitle, type ReviewModelStartBlock,
} from './review-input-inspection-scope';
import { hasInspectorFieldDraft, inspectBlockedReviewModelSettings, isReviewModelSettingsFocusTarget,
  preserveInspectorDraftOnActivation, reviewModelSettingsActionSelector } from './review-model-settings-navigation';

const sessionFetch = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('../../services/local-session', () => ({ sessionFetch }));

const state = useGraphStore.getState;
const noDraft = () => false;
const pin = (nodeId: string) => ({
  contract: 'review-document-revision-v1', port: 'required-document',
  sourceNodeId: 'document', edgeId: `doc-${nodeId}`, revisionId: 'v1', revisionVersion: 1,
  materialIdentity: 'a'.repeat(64),
});
const card = (id: string, title: string, type: string) => ({
  id, title, type, position: { x: 10, y: 10 }, prompt: '', status: 'pending', userPositioned: true,
});
function graph() {
  return GraphSchema.parse({
    taskId: 'task', id: 'graph', createdAt: 1, updatedAt: 1, status: 'idle',
    title: 'Model settings navigation', rootGoal: '', repoPath: 'not-shown',
    edges: [
      { id: 'doc-r1', source: 'document', target: 'r1', payloadMode: 'full' },
      { id: 'doc-r2', source: 'document', target: 'r2', payloadMode: 'full' },
    ],
    nodes: [
      { ...card('document', 'Fixture document', 'artifact'), artifactEntity: { kind: 'document', activeVersion: 2, revisions: [
        { id: 'v1', version: 1, createdAt: 1, content: 'Synthetic locked text' },
        { id: 'v2', version: 2, createdAt: 2, content: 'Synthetic active text' },
      ] } },
      { ...card('r1', 'Same Review', 'review'), reviewDocumentInput: pin('r1'), reviewDocumentBindingRevision: 1 },
      { ...card('r2', 'Same Review', 'review'), reviewDocumentInput: pin('r2'), reviewDocumentBindingRevision: 2 },
    ],
  });
}

function showCanvas(value = graph()) {
  useGraphStore.setState({ graph: value, activeTaskId: value.taskId, loadingTask: false, planningPendingTaskId: null,
    selectedNodeId: 'r1', selectedEdgeId: null, reviewInputInspection: null, runs: {} });
  useLayoutStore.getState().setRoute({ kind: 'task', taskId: value.taskId });
  return value;
}

function announceStatus(status: Graph['status'], timestamp: number) {
  state().applyEvent({ type: 'graph.patched', taskId: 'task', graphId: 'graph', timestamp, graphMeta: { status } });
}

function announceBlock(reason: ReviewDocumentIssue, timestamp: number) {
  const node = state().graph!.nodes[2]!;
  state().applyEvent({ type: 'graph.patched', taskId: 'task', graphId: 'graph', timestamp,
    upsertNodes: [{ ...node, status: 'stale', reviewDocumentStartBlock: reason }] });
}

function currentRequest(snapshot = state().graph!) {
  return captureBlockedReviewModelInspection(snapshot, snapshot.nodes[2]!, state().activeTaskId, state().getTaskVisit());
}

function blockedFixture(reason: ReviewModelStartBlock = 'model-unavailable') {
  showCanvas();
  announceStatus('running', 2);
  announceBlock(reason, 3);
  announceStatus('blocked', 4);
  return state().graph!;
}

describe('persisted Review model blockers', () => {
  beforeEach(() => sessionFetch.mockReset());
  afterEach(() => {
    state().clearActiveTask();
    useLayoutStore.getState().setRoute({ kind: 'new_task', projectId: null });
    vi.unstubAllGlobals();
  });

  it.each([
    ['model-unavailable', true], ['model-unavailable', false],
    ['adapter-input-overridden', true], ['adapter-input-overridden', false],
  ] as const)('leads from an accepted start and a later %s to exact Config, isZh=%s', async (reason, isZh) => {
    const initial = showCanvas();
    expect(currentRequest(initial)).toBeUndefined();
    sessionFetch.mockResolvedValueOnce(Response.json({ ok: true }));
    expect(await apiClient.runGraph('task', 'accepted-plan')).toEqual({ ok: true });
    announceStatus('running', 2);
    announceBlock(reason, 3);
    expect(currentRequest()).toBeUndefined();
    expect(state().selectedNodeId).toBe('r1');
    announceStatus('blocked', 4);
    const blocked = state().graph!;
    const review = blocked.nodes[2]!;
    Object.defineProperty(blocked.nodes[0]!.artifactEntity!.revisions[0]!, 'content', {
      get() { throw Error('Must not read document body to open Config'); },
    });
    Object.defineProperty(review.reviewDocumentInput!, 'materialIdentity', {
      get() { throw Error('Must not read document hash to open Config'); },
    });
    const request = currentRequest(blocked)!;
    expect(request).toMatchObject({ nodeId: 'r2', reason, destination: 'config', pin: { revisionVersion: 1 } });
    const title = reviewInspectionTitle(blocked, review, isZh);
    const open = () => inspectBlockedReviewModelSettings(request, blocked, noDraft);
    const html = renderToStaticMarkup(<ReviewDocumentStartNotice node={review} isZh={isZh} modelRepair={{
      reviewLabel: title, readDraft: noDraft, open,
    }} />);
    expect(html).toContain(isZh ? '查看此审查的模型设置' : 'View this Review&#x27;s model settings');
    expect(html).toContain(isZh ? 'Same Review（同名审查 2/2）' : 'Same Review (same-name Review 2/2)');
    expect(html).toContain(reason === 'model-unavailable'
      ? (isZh ? '没有可用的审查模型' : 'No Review model is available')
      : (isZh ? '供应商自定义设置会替换执行输入' : 'The provider overrides the request input'));
    expect(html).toContain('data-canvas-read-only-preview="true" class="nokey ');
    expect(html).toContain('<button type="button"');
    expect(html).toContain('data-review-model-settings-action="true"');
    expect(html).not.toMatch(/autofocus|not-shown|Synthetic locked text|doc-r2|\bV1\b/i);
    expect(state().selectedNodeId).toBe('r1');
    expect(state().reviewInputInspection).toBeNull();
    const model = review.config.model;
    expect(open()).toBe(true);
    expect(state().selectedNodeId).toBe('r2');
    expect(state().reviewInputInspection?.destination).toBe('config');
    expect(state().graph).toBe(blocked);
    expect(review.config.model).toBe(model);
    expect(state().runs).toEqual({});
    expect(sessionFetch.mock.calls).toEqual([
      ['/api/tasks/task/graph/run', expect.objectContaining({ method: 'POST' })],
    ]);
  });

  it.each(['connection-changed', 'revision-unavailable', 'budget-insufficient'] as const)(
    'does not put a model settings action on %s or on a generic planning failure',
    (reason) => {
      showCanvas();
      announceBlock(reason, 2);
      announceStatus('blocked', 3);
      const current = state().graph!;
      expect(currentRequest(current)).toBeUndefined();
      const existing = renderToStaticMarkup(<ReviewDocumentStartNotice node={current.nodes[2]!} isZh={false}
        modelRepair={{ reviewLabel: 'unexpected override', readDraft: noDraft, open: vi.fn() }} />);
      expect(existing).not.toMatch(/<button|unexpected override/);
      const blocked = blockedFixture();
      expect(currentRequest({ ...blocked, planningError: 'Synthetic planner failure' })).toBeUndefined();
      expect(currentRequest({ ...blocked, nodes: [...blocked.nodes, blocked.nodes[2]!] })).toBeUndefined();
    },
  );

  it.each(['restart', 'route', 'reopen', 'new-generation', 'replacement-observed', 'other-reason', 'same-event-new-pin',
    'reason-cleared', 'pending-planning'] as const)('does not follow a stale action after %s', (change) => {
    const blocked = blockedFixture();
    const request = currentRequest(blocked)!;
    expect(request).toBeDefined();
    if (change === 'restart') announceStatus('running', 5);
    if (change === 'route') useLayoutStore.getState().setRoute({ kind: 'task', taskId: 'other' });
    if (change === 'reopen') {
      state().clearActiveTask();
      showCanvas(blocked);
    }
    if (change === 'new-generation') useGraphStore.setState({ graph: { ...blocked, createdAt: 2 } });
    if (change === 'replacement-observed') useGraphStore.setState({ graph: { ...blocked } });
    // Prove the exact reason and pin are checked, even without a replacement object.
    if (change === 'other-reason') blocked.nodes[2]!.reviewDocumentStartBlock = 'adapter-input-overridden';
    if (change === 'same-event-new-pin') blocked.nodes[2]!.reviewDocumentBindingRevision = 3;
    if (change === 'reason-cleared') delete blocked.nodes[2]!.reviewDocumentStartBlock;
    if (change === 'pending-planning') state().setPlanningPending('task');
    expect(inspectBlockedReviewModelSettings(request, blocked, noDraft)).toBe(false);
    expect(state().selectedNodeId).toBe('r1');
    expect(state().reviewInputInspection).toBeNull();
    expect(sessionFetch).not.toHaveBeenCalled();
  });

  it('keeps the configuration action separate from synchronous 409 input inspection', () => {
    const g = showCanvas();
    const scope = captureReviewStartScope(g, g.taskId, state().getTaskVisit())!;
    const original = reviewInputInspectionFor(scope, 'r2')!;
    expect(original.destination).toBe('context');
    expect(exactReviewForInspection(original, g, g.taskId, state().getTaskVisit())).toBe(g.nodes[2]);
    expect(currentRequest(g)).toBeUndefined();
    const blocked = blockedFixture();
    const modelAction = currentRequest(blocked)!;
    expect(inspectBlockedReviewModelSettings(modelAction, blocked, noDraft)).toBe(true);
    announceStatus('running', 5);
    expect(exactReviewForInspection(modelAction, state().graph, 'task', state().getTaskVisit())).toBeUndefined();
    expect(sessionFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['title', { title: 'Untouched? No.', prompt: 'Saved prompt', budget: '2000' }],
    ['prompt', { title: 'Saved title', prompt: 'Uncommitted note', budget: '2000' }],
    ['budget', { title: 'Saved title', prompt: 'Saved prompt', budget: '2400' }],
  ] as const)('preserves an unrelated dirty %s through pointer, mouse and keyboard activation and does not navigate', (_field, draft) => {
    const blocked = blockedFixture();
    const request = currentRequest(blocked)!;
    const saved = { title: 'Saved title', prompt: 'Saved prompt', budget: 2000 };
    const dirty = () => hasInspectorFieldDraft(saved, draft);
    for (const action of ['pointerdown', 'mousedown', 'click']) {
      const event = new Event(action, { cancelable: true });
      expect(preserveInspectorDraftOnActivation(dirty, event)).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(inspectBlockedReviewModelSettings(request, blocked, dirty)).toBe(false);
    }
    expect(state().selectedNodeId).toBe('r1');
    expect(state().reviewInputInspection).toBeNull();
    expect(sessionFetch).not.toHaveBeenCalled();
    const restored = () => hasInspectorFieldDraft(saved, { title: saved.title, prompt: saved.prompt, budget: '2000' });
    const click = new Event('click', { cancelable: true });
    expect(preserveInspectorDraftOnActivation(restored, click)).toBe(false);
    expect(click.defaultPrevented).toBe(false);
    expect(inspectBlockedReviewModelSettings(request, blocked, restored)).toBe(true);
    expect(state().selectedNodeId).toBe('r2');
    expect(state().reviewInputInspection?.destination).toBe('config');
    expect(sessionFetch).not.toHaveBeenCalled();
  });

  it('skips the existing blur-save only for direct keyboard focus transfer to the specific header action', () => {
    class TestElement extends EventTarget {
      constructor(readonly isSettingsAction: boolean) { super(); }
      closest(selector: string): TestElement | null {
        expect(selector).toBe(reviewModelSettingsActionSelector);
        return this.isSettingsAction ? this : null;
      }
    }
    vi.stubGlobal('Element', TestElement);
    // null is the existing explicit Title Enter → blur; an ordinary element
    // means a regular click/Tab elsewhere. Neither is the action boundary.
    expect(isReviewModelSettingsFocusTarget(null)).toBe(false);
    expect(isReviewModelSettingsFocusTarget(new TestElement(false))).toBe(false);
    expect(isReviewModelSettingsFocusTarget(new TestElement(true))).toBe(true);
    expect(hasInspectorFieldDraft({ title: 'T', prompt: 'P', budget: 3000 }, { title: 'T', prompt: 'P' })).toBe(false);
  });
});
