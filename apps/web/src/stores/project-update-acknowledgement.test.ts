import { ProjectSchema, type Project } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useProjectStore } from './projectStore';
import { projectContainsUpdate, readProjectUpdateAcknowledgement } from './project-update-acknowledgement';

const alpha = ProjectSchema.parse({ id: 'test-a', name: 'Alpha', repoPath: '/synthetic/a', createdAt: 100, updatedAt: 100, taskCount: 4 });
const beta = ProjectSchema.parse({ id: 'test-b', name: 'Beta', repoPath: '/synthetic/b', createdAt: 200, updatedAt: 200 });
const saved = (project: Project, fields: Partial<Project>): { project: Project } => ({ project: { ...project, ...fields } });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};
const get = (id: string) => useProjectStore.getState().projects.find(project => project.id === id);
afterEach(() => {
  vi.restoreAllMocks();
  useProjectStore.setState({ projects: [] });
});

describe('project update acknowledgement', () => {
  it('rejects wrong, missing, regressive and unconfirmed payloads, accepting exactly the saved target and requested fields', () => {
    const patch = { name: ' New ', instructions: '' };
    const valid = saved(alpha, { name: 'New', instructions: '', updatedAt: 102 });
    expect(readProjectUpdateAcknowledgement(valid, alpha, patch)).toEqual(valid.project);
    expect(readProjectUpdateAcknowledgement({ project: { ...valid.project, instructions: undefined } }, alpha, patch)).toBeNull();
    for (const bad of [
      null, { ok: true }, saved(beta, { name: 'New' }), saved(alpha, { createdAt: 101, name: 'New' }),
      saved(alpha, { repoPath: '/other', name: 'New' }), saved(alpha, { name: 'Stale', updatedAt: 102 }),
      saved(alpha, { name: 'New', updatedAt: 99 }), { project: { id: alpha.id, name: 'New' } },
    ]) expect(readProjectUpdateAcknowledgement(bad, alpha, patch)).toBeNull();
    const { instructions: _, ...missing } = valid.project;
    expect(readProjectUpdateAcknowledgement({ project: missing }, alpha, patch)).toBeNull();
    expect(projectContainsUpdate({ ...alpha, pinnedFiles: ['README.md'] }, { pinnedFiles: ['README.md'] })).toBe(true);
  });

  it('updates only the intended project for the existing sidebar-style rename, preserving task count and confirmed project fields', async () => {
    useProjectStore.setState({ projects: [alpha, beta] });
    const ack = saved(alpha, { name: 'Renamed Alpha', updatedAt: 123, description: 'Live authority', taskCount: undefined });
    const patch = vi.spyOn(apiClient, 'updateProject').mockResolvedValue(ack);
    await expect(useProjectStore.getState().updateProject(alpha.id, { name: 'Renamed Alpha' }))
      .resolves.toMatchObject({ ...ack.project, taskCount: 4 });
    expect(patch).toHaveBeenCalledExactlyOnceWith(alpha.id, { name: 'Renamed Alpha' });
    expect(get(beta.id)).toBe(beta);
  });

  it('admits a newer authoritative record and does not let an older full response regress it', async () => {
    useProjectStore.setState({ projects: [alpha, beta] });
    const delayed = deferred<{ project: Project }>();
    const first = saved(alpha, { name: 'Older rename', updatedAt: 101 });
    const latest = saved(first.project, { description: 'Newer settings', updatedAt: 102 });
    vi.spyOn(apiClient, 'updateProject').mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(latest);
    const earlier = useProjectStore.getState().updateProject(alpha.id, { name: 'Older rename' });
    await useProjectStore.getState().updateProject(alpha.id, { description: 'Newer settings' });
    delayed.resolve(first);
    await expect(earlier).resolves.toEqual(latest.project);
    expect(get(alpha.id)).toEqual(latest.project);
    expect(get(beta.id)).toBe(beta);
  });

  it('does not overwrite a later already-observed same-tick ack or resurrect removed records', async () => {
    useProjectStore.setState({ projects: [alpha, beta] });
    const later = saved(alpha, { name: 'Current same-tick', updatedAt: 101 });
    const first = deferred<{ project: Project }>();
    const removed = deferred<{ project: Project }>();
    vi.spyOn(apiClient, 'updateProject').mockReturnValueOnce(first.promise).mockResolvedValueOnce(later).mockReturnValueOnce(removed.promise);
    const earlier = useProjectStore.getState().updateProject(alpha.id, { name: 'Older same-tick' });
    await useProjectStore.getState().updateProject(alpha.id, { name: 'Current same-tick' });
    first.resolve(saved(alpha, { name: 'Older same-tick', updatedAt: 101 }));
    await expect(earlier).resolves.toEqual(later.project);
    const pendingRemoval = useProjectStore.getState().updateProject(alpha.id, { name: 'Requested' });
    useProjectStore.setState({ projects: [beta] });
    removed.resolve(saved(alpha, { name: 'Requested', updatedAt: 102 }));
    await expect(pendingRemoval).resolves.toBeNull();
    expect(get(alpha.id)).toBeUndefined();
  });
});
