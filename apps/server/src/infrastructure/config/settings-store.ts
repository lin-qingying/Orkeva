import fs from 'node:fs';
import path from 'node:path';
import { AppSettingsSchema, type AppSettings } from '@orkeva/shared';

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
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<string, unknown>;
        return AppSettingsSchema.parse({
          ...defaults,
          ...raw,
          appearance: { ...defaults.appearance, ...((raw.appearance as object) ?? {}) },
          network: { ...defaults.network, ...((raw.network as object) ?? {}) },
          canvas: { ...defaults.canvas, ...((raw.canvas as object) ?? {}) },
          roleModels: { ...defaults.roleModels, ...((raw.roleModels as object) ?? {}) },
          guardrails: { ...defaults.guardrails, ...((raw.guardrails as object) ?? {}) },
          dataDir: this.dataDir,
        });
      }
    } catch {
      // fall back cleanly
    }
    fs.writeFileSync(this.filePath, JSON.stringify(defaults, null, 2), 'utf8');
    return defaults;
  }
}
