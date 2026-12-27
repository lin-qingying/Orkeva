import fs from 'node:fs';
import path from 'node:path';
import { AppSettingsSchema, applySettingsPatch, type AppSettings, type AppSettingsPatch } from '@orkeva/shared';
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

  public update(patch: AppSettingsPatch): AppSettings {
    const next = AppSettingsSchema.parse(applySettingsPatch(this.cached, patch));
    fs.writeFileSync(this.filePath, JSON.stringify(next, null, 2), 'utf8');
    this.cached = next;
    return this.getSettings();
  }

  public resetPreferences(): AppSettings {
    const defaults = createDefaultSettings(this.dataDir);
    // Only the sections listed in the confirmation dialog may be reset here.
    return this.update({
      locale: defaults.locale,
      filePickerProvider: defaults.filePickerProvider,
      appearance: defaults.appearance,
      network: defaults.network,
      keybindings: defaults.keybindings,
      // Macros are durable user-authored command plans, not shortcut
      // assignments. Reset the latter without deleting the former.
      keymap: this.cached.keymap.macros === undefined ? defaults.keymap : {
        ...defaults.keymap, macros: this.cached.keymap.macros,
      },
      keybindingTapIntervalMs: defaults.keybindingTapIntervalMs,
    });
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
