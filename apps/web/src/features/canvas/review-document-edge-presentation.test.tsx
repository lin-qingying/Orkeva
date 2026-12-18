import { GraphSchema } from '@orkeva/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReviewDocumentEdgeBadge, ReviewDocumentEdgeRail } from './ReviewDocumentEdgeBadge';
import {
  reviewDocumentEdgeLabels, reviewDocumentEdgePresentation,
} from './review-document-edge-presentation';

function fixture() {
  const position = { x: 0, y: 0 };
  const document = {
    id: 'doc', title: 'Specification', type: 'artifact', nodeKind: 'artifact', prompt: '', position,
    artifactEntity: { kind: 'document', activeVersion: 2, revisions: [
      { id: 'saved-one', version: 1, createdAt: 1, content: 'Fictional locked body' },
      { id: 'active-two', version: 2, createdAt: 2, content: 'Fictional active body' },
    ] },
  };
  return GraphSchema.parse({
    id: 'graph', taskId: 'task', title: 'Fixture', repoPath: 'synthetic folder', rootGoal: '', createdAt: 1, updatedAt: 1,
    nodes: [
      document, { ...document, id: 'ordinary-doc', title: 'Another specification' },
      { id: 'review', title: 'Review both', type: 'review', nodeKind: 'process', prompt: '', position, reviewDocumentInput: {
        contract: 'review-document-revision-v1', port: 'required-document', edgeId: 'pinned', sourceNodeId: 'doc',
        revisionId: 'saved-one', revisionVersion: 1, materialIdentity: '1'.repeat(64),
      } },
      { id: 'other-review', title: 'Unrelated Review', type: 'review', prompt: '', position },
    ],
    edges: [
      { id: 'pinned', source: 'doc', target: 'review', edgeKind: 'context', payloadMode: 'full' },
      { id: 'ordinary', source: 'ordinary-doc', target: 'review', edgeKind: 'context', payloadMode: 'full' },
      { id: 'different-target', source: 'doc', target: 'other-review', edgeKind: 'context', payloadMode: 'full' },
    ],
  });
}

const pinned = (g = fixture()) => reviewDocumentEdgePresentation(g, g.edges[0]!, g.nodes[2], g.taskId);
const saved = { version: 1, status: 'saved' } as const;
const badLink = { version: 1, status: 'connection-unavailable' } as const;
const badRevision = { version: 1, status: 'revision-unavailable' } as const;

describe('live fixed document edge presentation', () => {
  it('labels only the matching version on one of several otherwise equivalent full edges', () => {
    const g = fixture();
    expect(pinned(g)).toEqual(saved);
    expect(reviewDocumentEdgePresentation(g, g.edges[1]!, g.nodes[2], g.taskId)).toBeUndefined();
    expect(reviewDocumentEdgePresentation(g, g.edges[2]!, g.nodes[3], g.taskId)).toBeUndefined();
  });

  it('never reads the active revision, file contents, identity hash, or prior run errors', () => {
    const g = fixture();
    const block = () => { throw new Error('A presentation is not input verification'); };
    Object.defineProperty(g.nodes[0]!.artifactEntity!, 'activeVersion', { get: block });
    Object.defineProperty(g.nodes[0]!.artifactEntity!.revisions[0]!, 'content', { get: block });
    Object.defineProperty(g.nodes[2]!.reviewDocumentInput!, 'materialIdentity', { get: block });
    Object.defineProperty(g.nodes[2]!, 'reviewDocumentStartBlock', { get: block });
    Object.defineProperty(g, 'repoPath', { get: block });
    expect(pinned(g)).toEqual(saved);
  });

  it('does not project a lock onto a different endpoint or unchanged IDs from a different graph visit', () => {
    const g = fixture();
    const other = { ...fixture(), createdAt: 2 };
    expect(reviewDocumentEdgePresentation(g, g.edges[0]!, g.nodes[2], 'foreign-task')).toBeUndefined();
    expect(reviewDocumentEdgePresentation(other, g.edges[0]!, other.nodes[2], other.taskId)).toBeUndefined();
    expect(reviewDocumentEdgePresentation(other, other.edges[0]!, g.nodes[2], other.taskId)).toBeUndefined();
    const detached = g.edges[0]!;
    g.edges = g.edges.slice(1);
    expect(reviewDocumentEdgePresentation(g, detached, g.nodes[2], g.taskId)).toBeUndefined();
    const wrongSource = fixture();
    wrongSource.edges[0]!.source = 'ordinary-doc';
    expect(pinned(wrongSource)).toBeUndefined();
    const wrongTarget = fixture();
    wrongTarget.edges[0]!.target = 'other-review';
    expect(pinned(wrongTarget)).toBeUndefined();
  });

  it.each([
    { enabled: false }, { payloadMode: 'summary' as const }, { edgeKind: 'derives' as const },
  ])('shows a saved lock with a known incompatible connection for %j', (patch) => {
    const g = fixture();
    Object.assign(g.edges[0]!, patch);
    expect(pinned(g)).toEqual(badLink);
    expect(reviewDocumentEdgePresentation(g, g.edges[1]!, g.nodes[2], g.taskId)).toBeUndefined();
  });

  it('recognizes ambiguity in an endpoint or parallel data dependency without rejecting unused lineage', () => {
    const g = fixture();
    const extra = { ...g.edges[0]!, id: 'second-from-same-source', edgeKind: 'feedback' as const };
    g.edges.push(extra);
    expect(pinned(g)).toEqual(badLink);
    extra.enabled = false;
    expect(pinned(g)).toEqual(saved);
    g.edges.push({ ...g.edges[0]!, id: 'previous-attempt', edgeKind: 'derives' });
    expect(pinned(g)).toEqual(saved);
    g.edges.push({ ...g.edges[0]! });
    expect(pinned(g)).toEqual(badLink);
  });

  it('shows an unavailable selected revision instead of announcing the currently active V2', () => {
    const g = fixture();
    const doc = g.nodes[0]!.artifactEntity!;
    doc.revisions = doc.revisions.filter((r) => r.version !== 1);
    expect(pinned(g)).toEqual(badRevision);
    expect(reviewDocumentEdgeLabels(pinned(g)!, false).description).not.toContain('V2');
    const duplicate = fixture();
    duplicate.nodes[0]!.artifactEntity!.revisions.push({
      id: 'other-r1', version: 1, createdAt: 3, editedBy: 'user',
    });
    expect(pinned(duplicate)).toEqual(badRevision);
  });

  it.each([true, false])('renders a passive bilingual label, zh=%s', (isZh) => {
    const readyText = reviewDocumentEdgeLabels(saved, isZh);
    const brokenText = reviewDocumentEdgeLabels(badLink, isZh);
    const badge = renderToStaticMarkup(<ReviewDocumentEdgeBadge presentation={badRevision} isZh={isZh} />);
    expect(readyText.notice).toContain(isZh ? '已保存，运行前核验' : 'Saved; checked before Review starts');
    expect(brokenText.description).toContain(isZh ? '当前连线不符合固定输入条件' : 'This connection cannot supply the fixed input');
    expect(badge).toContain(isZh ? '固定 V1 · 不可用' : 'Fixed V1 · Unavailable');
    expect(badge).toContain('aria-hidden="true"');
    expect(badge).toContain('pointer-events-none');
    expect(badge).not.toMatch(/<button|tabindex|role=|Fictional|synthetic folder|11111111/);
  });

  it('draws shared-midpoint routes without placing a label or a fill over their intersection', () => {
    const firstPath = 'M 0,0 C 20,20 60,60 80,80';
    const secondPath = 'M 0,80 C 20,60 60,20 80,0';
    const svg = renderToStaticMarkup(<svg>
      <ReviewDocumentEdgeRail path={firstPath} presentation={saved} dimmed={false} strokeWidth={1.5} opacity={0.52} />
      <ReviewDocumentEdgeRail path={secondPath} presentation={badLink} dimmed={false} strokeWidth={1.5} opacity={0.2} />
    </svg>);
    expect(svg).toContain(`d="${firstPath}"`);
    expect(svg).toContain(`d="${secondPath}"`);
    expect(svg).toContain('stroke-dasharray="4 4"');
    expect(svg).toContain('stroke-dasharray="1.5 4.5"');
    expect(svg.match(/fill="none"/g)).toHaveLength(2);
    expect(svg.match(/pointer-events="none"/g)).toHaveLength(2);
    expect(svg).not.toMatch(/foreignObject|<div|<text|<button|aria-label=|Fixed V1/);
  });

  it.each([0.25, 0.52, 0.63, 0.9])('the short-edge cue at zoom %s is only the narrow path with butt endpoints', (zoom) => {
    const path = 'M 4,4 L 11,4';
    const svg = renderToStaticMarkup(<svg><g transform={`scale(${zoom})`}>
      <ReviewDocumentEdgeRail path={path} presentation={saved} dimmed={false} strokeWidth={1.5} opacity={0.52} />
    </g></svg>);
    expect(svg).toContain(`d="${path}"`);
    expect(svg).toContain('stroke-linecap="butt"');
    expect(svg).toContain('stroke-width="3.7"');
    expect(svg).not.toMatch(/marker-|foreignObject|<div|<text|<button/);
  });

  it('adds nothing to an unrelated dimmed edge or a normal unpinned one', () => {
    const markup = renderToStaticMarkup(<svg>
      <ReviewDocumentEdgeRail path="dimmed-route" presentation={saved} dimmed={true} strokeWidth={1.5} opacity={0.16} />
      <ReviewDocumentEdgeRail path="ordinary-route" dimmed={false} strokeWidth={1.5} opacity={0.52} />
    </svg>);
    expect(markup).toBe('<svg></svg>');
  });
});
