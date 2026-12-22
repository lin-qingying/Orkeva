import type { Project, UpdateProjectRequest } from '@orkeva/shared';

const fields = ['name', 'description', 'instructions', 'defaultModel'] as const;
export type ProjectSettingsDraft = Readonly<Pick<Project, (typeof fields)[number]>>;

export function projectSettingsDraft(project: Project): ProjectSettingsDraft {
  const { name, description, instructions, defaultModel } = project;
  return { name, description, instructions, defaultModel };
}

export function prepareProjectSettingsPatch(opening: ProjectSettingsDraft, draft: ProjectSettingsDraft): UpdateProjectRequest {
  const patch: UpdateProjectRequest = {};
  for (const field of fields) {
    const normalize = field === 'name' || field === 'description' ? (value: string) => value.trim() : (value: string) => value;
    const value = normalize(draft[field]);
    if (normalize(opening[field]) !== value) patch[field] = value;
  }
  return patch;
}

export function rebaseProjectSettingsDraft(
  submitted: ProjectSettingsDraft, current: ProjectSettingsDraft, acknowledged: ProjectSettingsDraft,
): ProjectSettingsDraft {
  const rebased = { ...current };
  for (const field of fields) {
    if (submitted[field] === current[field]) rebased[field] = acknowledged[field];
  }
  return rebased;
}

type OpeningState = { projectSettingsId: string | null; projectSettingsOpening: number };
export function ownsProjectSettingsOpening(id: string, generation: number, state: OpeningState): boolean {
  return state.projectSettingsId === id && state.projectSettingsOpening === generation;
}
