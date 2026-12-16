import fs from 'node:fs';
import path from 'node:path';
import { AppSettingsSchema, type AppSettings } from '@orkeva/shared';
import { logger } from '../logging/logger.js';

function createDefaultSettings(dataDir: string): AppSettings {
  return AppSettingsSchema.parse({ dataDir });
}

export class LocalSettingsStore {
  private readonly filePath: string;
  private cached: AppSettings;

  constructor(private readonly dataDir: string) {
    this.filePath = path.join(dataDir, 'settings.json');
    this.cached = this.loadFromDisk();
  }

  public getSettings(): AppSettings {
    return { ...this.cached, dataDir: this.dataDir };
  }

  public update(patch: Partial<AppSettings>): AppSettings {
    const next: AppSettings = AppSettingsSchema.parse({
      ...this.cached,
      ...patch,
      appearance: { ...this.cached.appearance, ...(patch.appearance ?? {}) },
      network: { ...this.cached.network, ...(patch.network ?? {}) },
      canvas: { ...this.cached.canvas, ...(patch.canvas ?? {}) },
      roleModels: { ...this.cached.roleModels, ...(patch.roleModels ?? {}) },
      assistantRouting: { ...this.cached.assistantRouting, ...(patch.assistantRouting ?? {}) },
      guardrails: { ...this.cached.guardrails, ...(patch.guardrails ?? {}) },
      keybindings: patch.keybindings !== undefined ? patch.keybindings : this.cached.keybindings,
      mcpServers: patch.mcpServers !== undefined ? patch.mcpServers : this.cached.mcpServers,
      dataDir: this.dataDir,
    });

    this.cached = next;
    fs.writeFileSync(this.filePath, JSON.stringify(next, null, 2), 'utf8');
    return this.getSettings();
  }

  public resetToDefaults(): AppSettings {
    const defaults = createDefaultSettings(this.dataDir);
    this.cached = defaults;
    fs.writeFileSync(this.filePath, JSON.stringify(defaults, null, 2), 'utf8');
    return this.getSettings();
  }

  private loadFromDisk(): AppSettings {
    const defaults = createDefaultSettings(this.dataDir);
    if (!fs.existsSync(this.filePath)) {
      fs.writeFileSync(this.filePath, JSON.stringify(defaults, null, 2), 'utf8');
      return defaults;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<string, unknown>;
      return AppSettingsSchema.parse({
        ...defaults,
        ...raw,
        appearance: { ...defaults.appearance, ...((raw.appearance as object) ?? {}) },
        network: { ...defaults.network, ...((raw.network as object) ?? {}) },
        canvas: { ...defaults.canvas, ...((raw.canvas as object) ?? {}) },
        roleModels: { ...defaults.roleModels, ...((raw.roleModels as object) ?? {}) },
        assistantRouting: { ...defaults.assistantRouting, ...((raw.assistantRouting as object) ?? {}) },
        guardrails: { ...defaults.guardrails, ...((raw.guardrails as object) ?? {}) },
        dataDir: this.dataDir,
      });
    } catch {
      // Parser/validation errors can quote credentials from settings such as proxy URLs.
      logger.error('settings', 'Failed to parse settings.json; backing up corrupt file');
      try {
        fs.copyFileSync(this.filePath, `${this.filePath}.corrupt.${Date.now()}`);
      } catch {
        // ignore
      }
      return defaults;
    }
  }
}
