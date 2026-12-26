import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppSettingsSchema, type AppSettings, type UpdateSettingsRequest } from '@orkeva/shared';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import { createSettingsRoutes } from '../routes/settings.js';

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'orkeva-settings-'));
  const store = new LocalSettingsStore(dataDir);
  const onMcpChanged = vi.fn();
  const app = new Hono().route('/settings', createSettingsRoutes(store, onMcpChanged));
  const readSettings = async (response: Response) => {
    expect(response.status).toBe(200);
    return (await response.json() as { settings: AppSettings }).settings;
  };

  const patchRaw = (delta: unknown) => app.request('/settings', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(delta),
  });
  return {
    dataDir,
    onMcpChanged,
    patchRaw,
    patch: async (delta: UpdateSettingsRequest) => readSettings(await patchRaw(delta)),
    reset: async () => readSettings(await app.request('/settings/reset', { method: 'POST' })),
    reopen: () => new LocalSettingsStore(dataDir).getSettings(),
    cleanup: () => rmSync(dataDir, { force: true, recursive: true }),
  };
}

const mcpServers = [{
  id: 'local-fixture', name: 'Fixture', command: 'not-run', enabled: false, args: [], env: {},
}];

describe('settings write semantics', () => {
  it('normalizes pre-keymap disk settings to a complete canonical GET without changing legacy bindings', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'orkeva-settings-legacy-'));
    try {
      // An older disk file is a supported migration input, not a sparse HTTP receipt.
      const legacy = { locale: 'zh-CN', keybindings: { toggleSidebar: 'F8' }, appearance: { startupBehavior: 'last_task' } };
      const file = join(dataDir, 'settings.json');
      writeFileSync(file, JSON.stringify(legacy), 'utf8');
      const onMcpChanged = vi.fn();
      const app = new Hono().route('/settings', createSettingsRoutes(new LocalSettingsStore(dataDir), onMcpChanged));
      const response = await app.request('/settings');
      expect(response.status).toBe(200);
      const defaults = AppSettingsSchema.parse({ dataDir });
      expect(await response.json()).toEqual({ settings: {
        ...defaults, locale: legacy.locale, keybindings: legacy.keybindings,
        appearance: { ...defaults.appearance, ...legacy.appearance },
      } });
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(legacy);
      expect(onMcpChanged).not.toHaveBeenCalled();
    } finally {
      rmSync(dataDir, { force: true, recursive: true });
    }
  });

  it('changes only present leaf fields and allows intentional clearing', async () => {
    const f = fixture();
    try {
      const original = await f.patch({
        network: { proxyMode: 'manual', proxyUrl: 'http://proxy.example.invalid:3128', noProxy: 'example.invalid' },
        roleModels: { assistant: 'fixture/a', code: 'fixture/b' },
        assistantRouting: { allowAutoModelSelection: true, modelPoolScope: 'custom', customModelPool: ['fixture/a'] },
        guardrails: { autopilotDefault: false, blockedCommandPatterns: ['reserved command'] },
        keybindings: { settings: 'ctrl+alt+s' },
        mcpServers,
      });
      f.onMcpChanged.mockClear();

      const updated = await f.patch({ network: { maxRetries: 4 }, appearance: {}, guardrails: { maxAutoFixRounds: 2 } });
      expect(updated).toEqual({
        ...original,
        network: { ...original.network, maxRetries: 4 },
        guardrails: { ...original.guardrails, maxAutoFixRounds: 2 },
      });
      expect(f.onMcpChanged).not.toHaveBeenCalled();

      const cleared = await f.patch({
        network: { proxyUrl: '' },
        roleModels: { assistant: '' },
        assistantRouting: { customModelPool: [] },
        keybindings: {},
        mcpServers: [],
      });
      expect(cleared).toEqual({
        ...updated,
        network: { ...updated.network, proxyUrl: '' },
        roleModels: { ...updated.roleModels, assistant: '' },
        assistantRouting: { ...updated.assistantRouting, customModelPool: [] },
        keybindings: {},
        mcpServers: [],
      });
      expect(f.onMcpChanged).toHaveBeenCalledExactlyOnceWith([]);
      expect(f.reopen()).toEqual(cleared);
    } finally {
      f.cleanup();
    }
  });

  it('persists a versioned keymap and rejects an invalid replacement without changing settings', async () => {
    const f = fixture();
    try {
      const keymap: AppSettings['keymap'] = {
        version: 1,
        activeProfileId: 'work',
        profiles: [{ id: 'work', name: 'Work', patches: [
          { op: 'bind', binding: { id: 'newTask', commandId: 'newTask', combo: 'F9', scope: 'global' } },
        ] }],
        user: [],
        workspaces: [],
      };
      const original = await f.patch({ keymap, keybindings: { toggleSidebar: 'F8' } });
      expect(f.reopen()).toEqual(original);
      const rejected = await f.patchRaw({ keymap: { ...keymap, activeProfileId: 'missing' }, keybindings: {} });
      expect(rejected.status).toBe(400);
      expect(f.reopen()).toEqual(original);
    } finally {
      f.cleanup();
    }
  });

  it('resets the declared preferences and tap interval while retaining durable macro plans, providers and MCP', async () => {
    const f = fixture();
    try {
      const initial = await f.patch({
        locale: 'zh-CN',
        filePickerProvider: 'system',
        keybindingTapIntervalMs: 1200,
        appearance: { theme: 'dark', density: 'compact', startupBehavior: 'last_task' },
        network: { proxyMode: 'direct', maxRetries: 0 },
        keybindings: { settings: 'ctrl+alt+s' },
        keymap: { version: 1, presetId: 'vscode', profiles: [], user: [
          { op: 'bind', binding: { id: 'macro-key.fixture-a', scope: 'global', commandId: 'shortcut.runMacro', combo: 'F6', args: { id: 'fixture-a' } } },
        ], workspaces: [], macros: [
          { id: 'fixture-a', name: 'Same name', steps: [{ id: 'toggleSidebar' }] },
          { id: 'fixture-b', name: 'Same name', steps: [{ id: 'toggleAssistant' }] },
        ] },
        canvas: { executionMode: 'plan_first', defaultNodeBudgetTokens: 9000 },
        roleModels: { assistant: 'fixture/a', code: 'fixture/b' },
        assistantRouting: { allowAutoModelSelection: true, modelPoolScope: 'custom', customModelPool: ['fixture/a'] },
        guardrails: { autopilotDefault: false, autoGitCheckpoint: false, blockedCommandPatterns: ['reserved command'] },
        mcpServers,
      });
      const providerFile = join(f.dataDir, 'providers.json');
      const providers = JSON.stringify([{ id: 'fixture', name: 'Fixture', enabled: false }]);
      writeFileSync(providerFile, providers);
      f.onMcpChanged.mockClear();
      const defaults = AppSettingsSchema.parse({});
      const after = await f.reset();
      expect(after).toEqual({
        ...initial,
        locale: defaults.locale,
        appearance: defaults.appearance,
        network: defaults.network,
        filePickerProvider: defaults.filePickerProvider,
        keybindings: defaults.keybindings,
        keymap: { ...defaults.keymap, macros: initial.keymap.macros },
        keybindingTapIntervalMs: defaults.keybindingTapIntervalMs,
      });
      expect(f.onMcpChanged).not.toHaveBeenCalled();
      expect(readFileSync(providerFile, 'utf8')).toBe(providers);
      expect(f.reopen()).toEqual(after);
    } finally {
      f.cleanup();
    }
  });
});
