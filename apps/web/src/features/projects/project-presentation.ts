import type { Project } from '@orkeva/shared';

type ProjectOption = { project: Project; pathLabel?: string };

export const normalizeProjectSearch = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\\/g, '/');

export function projectPresentationOptions(projects: readonly Project[]): ProjectOption[] {
  const byName = new Map<string, Project[]>();
  for (const project of projects) {
    const name = normalizeProjectSearch(project.name);
    const siblings = byName.get(name);
    if (siblings) siblings.push(project);
    else byName.set(name, [project]);
  }
  return projects.map(project => {
    const { name, repoPath, gitStatus } = project;
    const sameName = byName.get(normalizeProjectSearch(name))!;
    if (sameName.length === 1) return { project };

    // Use the shortest distinguishing suffix; unrelated rows don't need path chrome.
    const parts = (path: string) => path.split(/[\\/]+/u).filter(Boolean);
    const current = parts(repoPath);
    const peers = sameName.filter(other => other.id !== project.id).map(other => parts(other.repoPath));
    for (let count = 1; count <= current.length; count++) {
      const suffix = current.slice(-count).join('/');
      if (peers.every(peer => peer.slice(-count).join('/') !== suffix)) return { project, pathLabel: suffix };
    }
    const full = current.join('/') || repoPath;
    return { project, pathLabel: gitStatus?.branch ? full + ' · ' + gitStatus.branch : full };
  });
}

export function composerProjectOptions(projects: readonly Project[], query: string): ProjectOption[] {
  const words = normalizeProjectSearch(query).trim().split(/\s+/u).filter(Boolean);
  return projectPresentationOptions(projects).filter(({ project: { name, repoPath, gitStatus } }) => {
    const searchable = normalizeProjectSearch([name, repoPath, gitStatus?.branch].join(' '));
    return words.every(word => searchable.includes(word));
  });
}
