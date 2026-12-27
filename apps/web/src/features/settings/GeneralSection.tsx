import { useEffect, useState } from 'react';
import { CheckCircle2, Info } from 'lucide-react';
import type { FilePickerProvider, LocalePreference, ThemePreference } from '@orkeva/shared';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Select } from '../../components/ui/Select';
import { Switch } from '../../components/ui/Switch';
import { useSettingsStore } from '../../stores/settingsStore';
import { checkSystemWorkspacePicker, type SystemWorkspacePickerCapability } from '../../subsystems/file-chooser';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';

const MONO_FONTS = [
  { value: 'JetBrains Mono', label: 'JetBrains Mono' },
  { value: 'Cascadia Code', label: 'Cascadia Code' },
  { value: 'Fira Code', label: 'Fira Code' },
  { value: 'ui-monospace', label: 'System Monospace' },
];

const systemPickerStatus: Record<SystemWorkspacePickerCapability | 'checking', TranslationKey> = {
  checking: 'settings.filePickerNativeChecking',
  available: 'settings.filePickerNativeAvailable',
  platform: 'settings.filePickerNativePlatform',
  'non-interactive': 'settings.filePickerNativeNonInteractive',
  unavailable: 'settings.filePickerNativeUnavailable',
};

function SystemWorkspacePickerStatus() {
  const { t } = useI18n();
  const [capability, setCapability] = useState<SystemWorkspacePickerCapability | 'checking'>('checking');
  useEffect(() => {
    const controller = new AbortController();
    void checkSystemWorkspacePicker(controller.signal).then(status => {
      if (!controller.signal.aborted) setCapability(status);
    });
    return () => controller.abort();
  }, []);
  const Icon = capability === 'available' ? CheckCircle2 : Info;
  return (
    <div role="status" className="flex items-start gap-2 px-4 py-2.5 text-ui-11-5px text-[var(--text-muted)]">
      <Icon size={14} aria-hidden className="mt-px shrink-0" />
      <span>{t(systemPickerStatus[capability])}</span>
    </div>
  );
}

export function GeneralSection() {
  const { t } = useI18n();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  if (!settings) return null;
  const app = settings.appearance;

  return (
    <div className="space-y-5">
      <SectionCard title={t('settings.langAndAppearance')}>
        <FieldRow
          label={t('settings.language')}
          description={t('settings.languageDesc')}
          control={
            <SegmentedControl<LocalePreference>
              value={settings.locale}
              onChange={(locale) => void patchSettings({ locale })}
              options={[
                { value: 'system', label: t('settings.languageSystem') },
                { value: 'zh-CN', label: '中文' },
                { value: 'en-US', label: 'English' },
              ]}
            />
          }
        />

        <FieldRow
          label={t('settings.theme')}
          description={t('settings.themeDesc')}
          control={
            <SegmentedControl<ThemePreference>
              value={app.theme}
              onChange={(theme) => void patchSettings({ appearance: { theme } })}
              options={[
                { value: 'system', label: t('settings.themeSystem') },
                { value: 'dark', label: t('settings.themeDark') },
                { value: 'light', label: t('settings.themeLight') },
              ]}
            />
          }
        />

        <FieldRow
          label={t('settings.density')}
          description={t('settings.densityDesc')}
          control={
            <SegmentedControl<'comfortable' | 'compact'>
              value={app.density}
              onChange={(density) => void patchSettings({ appearance: { density } })}
              options={[
                { value: 'comfortable', label: t('settings.densityComfortable') },
                { value: 'compact', label: t('settings.densityCompact') },
              ]}
            />
          }
        />

        <FieldRow
          label={t('settings.fontScale')}
          control={
            <SegmentedControl<'sm' | 'md' | 'lg'>
              value={app.fontScale}
              onChange={(fontScale) => void patchSettings({ appearance: { fontScale } })}
              options={[
                { value: 'sm', label: t('settings.fontSmall') },
                { value: 'md', label: t('settings.fontMedium') },
                { value: 'lg', label: t('settings.fontLarge') },
              ]}
            />
          }
        />

        <FieldRow
          label={t('settings.monoFont')}
          description={t('settings.monoFontDesc')}
          control={
            <Select
              size="sm"
              align="right"
              value={app.monoFont}
              options={MONO_FONTS}
              onChange={(monoFont) => void patchSettings({ appearance: { monoFont } })}
              className="w-[180px]"
            />
          }
        />

        <FieldRow
          label={t('settings.reduceMotion')}
          description={t('settings.reduceMotionDesc')}
          control={
            <Switch
              checked={app.reduceMotion}
              onChange={(reduceMotion) => void patchSettings({ appearance: { reduceMotion } })}
            />
          }
        />
      </SectionCard>

      <SectionCard title={t('settings.filePickerSection')}>
        <FieldRow
          label={t('settings.filePickerProvider')}
          description={t('settings.filePickerDesc')}
          control={
            <SegmentedControl<FilePickerProvider>
              ariaLabel={t('settings.filePickerProvider')}
              value={settings.filePickerProvider}
              onChange={(filePickerProvider) => void patchSettings({ filePickerProvider })}
              options={[
                { value: 'orkeva', label: t('fileChooser.orkeva') },
                { value: 'system', label: t('fileChooser.system') },
              ]}
            />
          }
        />
        {settings.filePickerProvider === 'system' && <SystemWorkspacePickerStatus />}
      </SectionCard>

      <SectionCard title={t('settings.startupSection')}>
        <FieldRow
          label={t('settings.startupBehavior')}
          description={t('settings.startupDesc')}
          control={
            <SegmentedControl<'new_task' | 'last_task'>
              value={app.startupBehavior}
              onChange={(startupBehavior) =>
                void patchSettings({ appearance: { startupBehavior } })
              }
              options={[
                { value: 'new_task', label: t('settings.startupNewTask') },
                { value: 'last_task', label: t('settings.startupLastTask') },
              ]}
            />
          }
        />
      </SectionCard>
    </div>
  );
}
