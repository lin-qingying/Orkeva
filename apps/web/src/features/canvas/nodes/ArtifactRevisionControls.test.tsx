import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactEntitySchema, NodeSchema } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import { ArtifactRevisionControls, type useArtifactRevisionNavigation } from './ArtifactRevisionControls';
import { artifactRevisionMoveView, artifactRevisionNeighbors, captureArtifactRevisionMove } from './artifact-revision-target';

vi.mock('../../../subsystems/i18n', async original => ({
  ...await original<typeof import('../../../subsystems/i18n')>(),
  useI18n: () => ({ locale: 'en-US', t: (key: string) => key }),
}));

const revision = (version: number, id = `revision-${version}`) => ({ id, version, createdAt: version, editedBy: 'ai' as const });
const entity = (activeVersion = 1) => ArtifactEntitySchema.parse({
  kind: 'document', activeVersion, revisions: [revision(1), revision(4), revision(2)],
});
const artifact = (activeVersion = 1) => NodeSchema.parse({
  id: 'opaque-asset', title: 'Plan brief', type: 'artifact', nodeKind: 'artifact', prompt: '',
  position: { x: 0, y: 0 }, artifactEntity: entity(activeVersion),
});
const nav: ReturnType<typeof useArtifactRevisionNavigation> = {
  blocked: false, busy: false, flight: null, issue: null, finish: vi.fn(), step: vi.fn(),
};
const actionMarkup = (html: string, label: string) =>
  [...html.matchAll(/<button\b[^>]*>/g)].find(match => match[0].includes(`aria-label="${label}"`))?.[0] ?? '';

describe('artifact revision identity and boundaries', () => {
  it('uses real adjacent history versions in revision order, not a clamped no-op or a storage array index', () => {
    expect(artifactRevisionNeighbors(entity(1))).toMatchObject({ previous: undefined, next: { version: 2 } });
    expect(artifactRevisionNeighbors(entity(2))).toMatchObject({ previous: { version: 1 }, next: { version: 4 } });
    expect(artifactRevisionNeighbors(entity(4))).toMatchObject({ previous: { version: 2 }, next: undefined });
    expect(captureArtifactRevisionMove(entity(1), 'previous')).toBeNull();
    expect(captureArtifactRevisionMove(entity(4), 'next')).toBeNull();
  });

  it('fences replaced revision identities, a newer active version, a changed entity kind, and ambiguous adjacent versions', () => {
    const opening = entity(1);
    const move = captureArtifactRevisionMove(opening, 'next')!;
    expect(artifactRevisionMoveView(opening, move)).toBe('opening');
    expect(artifactRevisionMoveView(entity(2), move)).toBe('target');
    expect(artifactRevisionMoveView(entity(4), move)).toBeUndefined();
    expect(artifactRevisionMoveView({ ...entity(2), revisions: [revision(1), revision(2, 'replacement')] }, move)).toBeUndefined();
    expect(artifactRevisionMoveView({ ...entity(2), kind: 'image' }, move)).toBeUndefined();
    expect(captureArtifactRevisionMove({ ...opening, revisions: [...opening.revisions, revision(2, 'another-2')] }, 'next')).toBeNull();
    expect(captureArtifactRevisionMove(entity(3), 'next')).toBeNull();
  });

  it.each(['image', 'document'] as const)('uses named real boundaries and short hover labels in the %s variant', variant => {
    const start = renderToStaticMarkup(<ArtifactRevisionControls node={artifact()} navigation={nav} variant={variant} />);
    expect(start).toContain('role="group" aria-label="Revisions: Plan brief"');
    const previous = actionMarkup(start, 'Previous revision: Plan brief');
    const next = actionMarkup(start, 'Next revision: Plan brief');
    expect(previous).toMatch(/\sdisabled=""/);
    expect(previous).toContain('data-tooltip-content="Previous revision"');
    expect(next).toContain('data-tooltip-content="Next revision"');
    expect(next).not.toMatch(/\sdisabled=""/);
    const last = renderToStaticMarkup(<ArtifactRevisionControls node={artifact(4)} navigation={nav} variant={variant} />);
    expect(actionMarkup(last, 'Previous revision: Plan brief')).not.toMatch(/\sdisabled=""/);
    expect(actionMarkup(last, 'Next revision: Plan brief')).toMatch(/\sdisabled=""/);
  });

  it('exposes a short, visible failure message without changing the displayed revision', () => {
    const html = renderToStaticMarkup(<ArtifactRevisionControls node={artifact()} navigation={{ ...nav, issue: 'switch-failed' }} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Could not switch revision.');
    expect(html).toContain('>v1</span>');
  });
});
