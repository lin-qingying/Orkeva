import { ProjectSchema } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { useLayoutStore } from '../../stores/layoutStore';
import {
  ownsProjectSettingsOpening, prepareProjectSettingsPatch, projectSettingsDraft, rebaseProjectSettingsDraft,
} from './project-settings-draft';

const project = ProjectSchema.parse({ id: 'synthetic', name: 'Opening', repoPath: '/fixture/project',
  description: '  existing description ', instructions: 'existing instructions', defaultModel: 'old/model',
  createdAt: 100, updatedAt: 100 });
const opening = projectSettingsDraft(project);

describe('project settings drafts', () => {
  it('writes only explicit changed settings, keeping untouched and intentional raw instructions separate', () => {
    expect(prepareProjectSettingsPatch(opening, opening)).toEqual({});
    expect(prepareProjectSettingsPatch(opening, { ...opening, name: ' New name  ', instructions: '  Exact\n  ' }))
      .toEqual({ name: 'New name', instructions: '  Exact\n  ' });
    expect(prepareProjectSettingsPatch(opening, { ...opening, description: '', defaultModel: '' }))
      .toEqual({ description: '', defaultModel: '' });
  });

  it('rebases accepted fields while retaining distinct newer text and model selection', () => {
    const submitted = { ...opening, name: '  Acknowledged Name  ' };
    const later = { ...submitted, instructions: 'New unsent instructions', defaultModel: 'later/model' };
    const confirmed = { ...opening, name: 'Acknowledged Name', description: 'Other authoritative description' };
    const current = rebaseProjectSettingsDraft(submitted, later, confirmed);
    expect(current).toEqual({ ...confirmed, instructions: later.instructions, defaultModel: later.defaultModel });
    expect(prepareProjectSettingsPatch(confirmed, current)).toEqual({ instructions: later.instructions, defaultModel: later.defaultModel });
  });

  it('changes project editor ownership immediately even when close/reopen is batched', () => {
    const initial = useLayoutStore.getState();
    try {
      initial.closeProjectSettings();
      initial.openProjectSettings('settings-a');
      const a = useLayoutStore.getState().projectSettingsOpening;
      expect(ownsProjectSettingsOpening('settings-a', a, useLayoutStore.getState())).toBe(true);
      initial.openProjectSettings('settings-a');
      expect(ownsProjectSettingsOpening('settings-a', a, useLayoutStore.getState())).toBe(true);
      initial.closeProjectSettings();
      initial.openProjectSettings('settings-a');
      expect(ownsProjectSettingsOpening('settings-a', a, useLayoutStore.getState())).toBe(false);
      const reopened = useLayoutStore.getState().projectSettingsOpening;
      initial.openProjectSettings('settings-b');
      initial.openProjectSettings('settings-a');
      expect(ownsProjectSettingsOpening('settings-a', reopened, useLayoutStore.getState())).toBe(false);
    } finally {
      useLayoutStore.setState({ projectSettingsId: initial.projectSettingsId, projectSettingsOpening: initial.projectSettingsOpening });
    }
  });
});
