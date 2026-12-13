import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Kbd } from '../../components/ui/Kbd';
import { SectionCard } from '../../components/ui/SectionCard';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import {
  formatCombo,
  getEffectiveCombo,
  KEYBINDING_DEFINITIONS,
  keyEventToCombo,
  type CommandId,
} from '../../subsystems/keybindings/registry';

export function KeybindingsSection() {
  const { t } = useI18n();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [recordingId, setRecordingId] = useState<CommandId | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);

  const keybindings = settings?.keybindings ?? {};

  useEffect(() => {
    if (!recordingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingId(null);
        return;
      }
      const combo = keyEventToCombo(e);
      if (!combo) return;

      const conflict = KEYBINDING_DEFINITIONS.find(
        (d) => d.id !== recordingId && getEffectiveCombo(d.id, keybindings) === combo,
      );
      if (conflict) {
        setConflictMsg(`${t('settings.conflict')}: ${formatCombo(combo)} (${t(conflict.labelKey)})`);
        setRecordingId(null);
        return;
      }

      setConflictMsg(null);
      void patchSettings({ keybindings: { ...keybindings, [recordingId]: combo } });
      setRecordingId(null);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [keybindings, patchSettings, recordingId, t]);

  if (!settings) return null;

  return (
    <div className="space-y-4">
      {conflictMsg && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-600 dark:text-amber-300">
          {conflictMsg}
        </div>
      )}

      <SectionCard
        title={t('settings.keybindings.sectionTitle')}
        action={
          Object.keys(keybindings).length > 0 ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setConflictMsg(null);
                void patchSettings({ keybindings: {} });
              }}
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t('settings.resetKeybindings')}</span>
            </Button>
          ) : null
        }
      >
        {KEYBINDING_DEFINITIONS.map((def) => {
          const combo = getEffectiveCombo(def.id, keybindings);
          const isRecording = recordingId === def.id;
          const isOverridden = Boolean(keybindings[def.id]);

          return (
            <div key={def.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
              <span className="text-[12.5px] text-[var(--text-primary)]">{t(def.labelKey)}</span>
              <div className="flex items-center gap-2">
                {isOverridden && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = { ...keybindings };
                      delete next[def.id];
                      void patchSettings({ keybindings: next });
                    }}
                    className="cursor-pointer text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    {t('common.reset')}
                  </button>
                )}

                {def.customizable ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConflictMsg(null);
                      setRecordingId(isRecording ? null : def.id);
                    }}
                    className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                      isRecording
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] hover:border-[var(--border-default)]'
                    }`}
                  >
                    {isRecording ? t('settings.pressKeys') : <Kbd>{formatCombo(combo)}</Kbd>}
                  </button>
                ) : (
                  <Kbd>{formatCombo(combo)}</Kbd>
                )}
              </div>
            </div>
          );
        })}
      </SectionCard>
    </div>
  );
}
