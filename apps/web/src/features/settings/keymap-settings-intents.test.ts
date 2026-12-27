import { describe, expect, it } from 'vitest';
import { AppSettingsSchema, applySettingsPatch } from '@orkeva/shared';
import { keymapLayerIntent, type KeymapEditScope } from './keymap-settings-intents';
import { removeKeybinding } from './keybinding-edit-layer';

const scope: KeymapEditScope = { layer: 'user', workspaceId: null, profileId: undefined, environment: { platform: 'linux' } };
const unbind = (id: string, owner = scope) => keymapLayerIntent(owner,
  (current, { inheritedIds }) => removeKeybinding(current, id, inheritedIds));

describe('keymap layer settings intents', () => {
  it('rebases independent actions over the last confirmed map, not the optimistic failed write', () => {
    const base = AppSettingsSchema.parse({});
    const first = unbind('openSettings'), second = unbind('toggleSidebar');
    const optimistic = applySettingsPatch(base, first(base)!);
    expect(second(optimistic)?.keymap?.user).toEqual([{ op: 'disable', id: 'openSettings' }, { op: 'disable', id: 'toggleSidebar' }]);
    expect(second(base)?.keymap?.user).toEqual([{ op: 'disable', id: 'toggleSidebar' }]);
  });
  it('rejects an edit on an unconfirmed selected profile instead of writing to the old active one', () => {
    const base = AppSettingsSchema.parse({ keymap: { version: 1, activeProfileId: 'p1',
      profiles: [{ id: 'p1', name: 'First', patches: [] }, { id: 'p2', name: 'Second', patches: [] }] } });
    const action = unbind('openSettings', { ...scope, layer: 'profile', profileId: 'p2' });
    expect(action(base)).toBeNull();
    const confirmed = AppSettingsSchema.parse({ ...base, keymap: { ...base.keymap, activeProfileId: 'p2' } });
    expect(action(confirmed)?.keymap?.profiles).toEqual([
      { id: 'p1', name: 'First', patches: [] }, { id: 'p2', name: 'Second', patches: [{ op: 'disable', id: 'openSettings' }] },
    ]);
  });
  it('writes to the exact captured workspace; layer reset clears confirmed legacy keys only in user layer', () => {
    const base = AppSettingsSchema.parse({ keybindings: { openSettings: 'F8', toggleSidebar: 'F9' },
      keymap: { version: 1, workspaces: [{ workspaceId: 'B', patches: [{ op: 'disable', id: 'openSettings' }] }] } });
    expect(unbind('toggleSidebar', { ...scope, layer: 'workspace', workspaceId: 'A' })(base)?.keymap?.workspaces).toEqual([
      { workspaceId: 'B', patches: [{ op: 'disable', id: 'openSettings' }] },
      { workspaceId: 'A', patches: [{ op: 'disable', id: 'toggleSidebar' }] },
    ]);
    const reset = keymapLayerIntent(scope, () => [], 'all')(base);
    expect(reset?.keybindings).toEqual({});
    expect(reset?.keymap?.workspaces).toEqual(base.keymap.workspaces);
  });
});
