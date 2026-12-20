import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RotateCcw, Search, Upload } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Kbd } from '../../components/ui/Kbd';
import { SectionCard } from '../../components/ui/SectionCard';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import {
  buildPresetOverrides,
  canonicalCombo,
  findBindingConflict,
  getEffectiveCombo,
  KEYBINDING_DEFINITIONS,
  KEYBINDING_PRESETS,
  mouseChordTokens,
  normalizeBindingValue,
  sequenceCombo,
  UNBOUND_COMBO,
  type CommandId,
  type KeybindingDefinition,
  type KeybindingPreset,
  type KeybindingScope,
} from '../../subsystems/keybindings/registry';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { MultiTapDetector } from '../../subsystems/keybindings/multi-tap';
import { setShortcutCaptureActive } from '../../subsystems/keybindings/recording';
import {
  canonicalizeHeld,
  hasBaseKey,
  heldKeyToken,
} from '../../subsystems/keybindings/reveal';

const SCOPE_ORDER: KeybindingScope[] = ['global', 'canvas', 'settings'];
const IMPORT_FORMAT = 'orkeva-keybindings';
const TAP_INTERVAL_MIN = 150;
const TAP_INTERVAL_MAX = 1500;
const DEFAULT_TAP_INTERVAL = 400;

function clampTapInterval(value: number): number {
  return Math.max(TAP_INTERVAL_MIN, Math.min(TAP_INTERVAL_MAX, Math.round(value)));
}

interface ConflictState {
  message: string;
  targetId: CommandId;
  normalized: string;
  conflictId: CommandId;
}

export function KeybindingsSection() {
  const { t } = useI18n();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [recordingId, setRecordingId] = useState<CommandId | null>(null);
  const [recordingLive, setRecordingLive] = useState('');
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [importMsg, setImportMsg] = useState<'ok' | 'error' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sequenceMode, setSequenceMode] = useState(false);
  const [seqSteps, setSeqSteps] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const keybindings = settings?.keybindings ?? {};
  const tapInterval = settings?.keybindingTapIntervalMs ?? DEFAULT_TAP_INTERVAL;
  const [intervalDraft, setIntervalDraft] = useState(String(tapInterval));
  useEffect(() => {
    setIntervalDraft(String(tapInterval));
  }, [tapInterval]);

  const finalizeBinding = useCallback(
    (normalized: string) => {
      if (!recordingId) return;
      const recordingDef = KEYBINDING_DEFINITIONS.find((d) => d.id === recordingId);
      if (!recordingDef) {
        setRecordingId(null);
        setSeqSteps([]);
        return;
      }
      const conflictDef = findBindingConflict(recordingDef.id, normalized, keybindings);
      if (conflictDef) {
        setConflict({
          message: `${t('settings.conflict')}: ${formatComboLabel(normalized, t)} (${t(conflictDef.labelKey)})`,
          targetId: recordingDef.id,
          normalized,
          conflictId: conflictDef.id,
        });
        setRecordingId(null);
        setSeqSteps([]);
        return;
      }
      setConflict(null);
      setImportMsg(null);
      const next = { ...keybindings };
      if (normalized === canonicalCombo(recordingDef.defaultCombo)) {
        delete next[recordingDef.id];
      } else {
        next[recordingDef.id] = normalized;
      }
      void patchSettings({ keybindings: next });
      setRecordingId(null);
      setSeqSteps([]);
    },
    [keybindings, patchSettings, recordingId, t],
  );

  useEffect(() => {
    if (!recordingId) return;
    setShortcutCaptureActive(true);
    setRecordingLive('');

    // Modifier chords record on release; bare taps go through the multi-tap detector;
    // mouse buttons (optionally with modifiers) record immediately. In sequence mode each
    // detected step is appended to the pending sequence instead of being committed.
    let rawHeld: string[] = [];
    let lastChord: string[] | null = null;

    const pushRecordedStep = (chord: string[]) => {
      const normalized = canonicalCombo(chord.join('+'));
      if (!normalized) return;
      if (sequenceMode) {
        setSeqSteps((prev) => [...prev, normalized]);
        setRecordingLive('');
        return;
      }
      finalizeBinding(normalized);
    };

    const multiTap = new MultiTapDetector({
      intervalMs: tapInterval,
      emitSingleTap: true,
      shouldWaitForMore: () => true,
      onGesture: (combo) => {
        setRecordingLive('');
        pushRecordedStep([combo]);
      },
    });

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      // Swallow the recorded key before any other window/document listener runs.
      e.stopImmediatePropagation();
      if (e.isComposing || e.key === 'Process') return;
      if (e.key === 'Escape') {
        multiTap.reset();
        setSeqSteps([]);
        setRecordingId(null);
        return;
      }
      multiTap.handleKeyDown(e, performance.now());
      const token = heldKeyToken(e.key);
      if (!token || rawHeld.includes(token)) return;
      rawHeld = [...rawHeld, token];
      const canonical = canonicalizeHeld(rawHeld);
      setRecordingLive(canonical.join('+'));
      if (hasBaseKey(canonical)) {
        lastChord = canonical;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const token = heldKeyToken(e.key);
      if (!token || !rawHeld.includes(token)) return;
      rawHeld = rawHeld.filter((t) => t !== token);
      if (rawHeld.length > 0) return;

      const chord = lastChord;
      lastChord = null;
      // A lone key is owned by the multi-tap detector (double/triple/… or single tap).
      if (!chord || chord.length === 1) return;
      setRecordingLive('');
      pushRecordedStep(chord);
    };

    const onMouseDown = (e: MouseEvent) => {
      const tokens = mouseChordTokens(e.button, e);
      // Left click stays available so other UI controls remain clickable while recording.
      if (!tokens) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      multiTap.reset();
      setRecordingLive('');
      pushRecordedStep(tokens);
    };

    // Losing focus mid-recording should not leave the next unrelated keypress captured.
    const onBlur = () => setRecordingId(null);

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('blur', onBlur);
      multiTap.reset();
      setShortcutCaptureActive(false);
      setRecordingLive('');
    };
  }, [finalizeBinding, recordingId, sequenceMode, tapInterval]);

  if (!settings) return null;

  const replaceConflict = () => {
    if (!conflict) return;
    const { targetId, normalized, conflictId } = conflict;
    const next = { ...keybindings };
    const targetDef = KEYBINDING_DEFINITIONS.find((d) => d.id === targetId);
    if (targetDef && normalized === canonicalCombo(targetDef.defaultCombo)) {
      delete next[targetId];
    } else {
      next[targetId] = normalized;
    }
    const conflictDef = KEYBINDING_DEFINITIONS.find((d) => d.id === conflictId);
    if (conflictDef && canonicalCombo(conflictDef.defaultCombo) === normalized) {
      next[conflictId] = UNBOUND_COMBO;
    } else {
      delete next[conflictId];
    }
    setConflict(null);
    setImportMsg(null);
    void patchSettings({ keybindings: next });
  };

  const finishSequence = () => {
    if (seqSteps.length === 0) return;
    const token = canonicalCombo(sequenceCombo(seqSteps));
    setSeqSteps([]);
    finalizeBinding(token);
  };

  const effectiveOverrides = (): Record<string, string> => {
    const current: Record<string, string> = {};
    for (const def of KEYBINDING_DEFINITIONS) {
      const eff = canonicalCombo(getEffectiveCombo(def.id, keybindings));
      if (eff !== canonicalCombo(def.defaultCombo)) current[def.id] = eff;
    }
    return current;
  };

  const isPresetActive = (preset: KeybindingPreset): boolean => {
    const target = buildPresetOverrides(preset);
    return JSON.stringify(Object.entries(effectiveOverrides()).sort()) ===
      JSON.stringify(Object.entries(target).sort());
  };

  const applyPreset = (preset: KeybindingPreset) => {
    setConflict(null);
    setImportMsg(null);
    void patchSettings({ keybindings: buildPresetOverrides(preset) });
  };

  const commitTapInterval = () => {
    const parsed = Number.parseInt(intervalDraft, 10);
    if (!Number.isFinite(parsed)) {
      setIntervalDraft(String(tapInterval));
      return;
    }
    const clamped = clampTapInterval(parsed);
    setIntervalDraft(String(clamped));
    if (clamped !== tapInterval) void patchSettings({ keybindingTapIntervalMs: clamped });
  };

  const handleExport = () => {
    const doc = {
      format: IMPORT_FORMAT,
      version: 1,
      preset: KEYBINDING_PRESETS.find((preset) => isPresetActive(preset))?.id ?? 'custom',
      keybindings,
      keybindingTapIntervalMs: tapInterval,
    };
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'orkeva-keybindings.json';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as {
        format?: unknown;
        keybindings?: unknown;
        keybindingTapIntervalMs?: unknown;
      };
      if (
        parsed.format !== IMPORT_FORMAT ||
        !parsed.keybindings ||
        typeof parsed.keybindings !== 'object' ||
        Array.isArray(parsed.keybindings)
      ) {
        throw new Error('invalid');
      }
      const validIds = new Set<string>(KEYBINDING_DEFINITIONS.map((d) => d.id));
      const next: Record<string, string> = {};
      for (const [id, rawValue] of Object.entries(parsed.keybindings as Record<string, unknown>)) {
        if (!validIds.has(id) || typeof rawValue !== 'string') throw new Error('invalid');
        const normalized = normalizeBindingValue(rawValue);
        if (normalized === null) throw new Error('invalid');
        const definition = KEYBINDING_DEFINITIONS.find((d) => d.id === id)!;
        if (normalized === canonicalCombo(definition.defaultCombo)) continue;
        next[id] = normalized;
      }
      // Reject imports that would leave conflicting or prefix-clashing bindings.
      for (const [id, value] of Object.entries(next)) {
        if (!value) continue;
        if (findBindingConflict(id as CommandId, value, next)) throw new Error('conflict');
      }
      const patch: { keybindings: Record<string, string>; keybindingTapIntervalMs?: number } = {
        keybindings: next,
      };
      if (typeof parsed.keybindingTapIntervalMs === 'number' && Number.isFinite(parsed.keybindingTapIntervalMs)) {
        patch.keybindingTapIntervalMs = clampTapInterval(parsed.keybindingTapIntervalMs);
      }
      setConflict(null);
      await patchSettings(patch);
      setImportMsg('ok');
    } catch {
      setImportMsg('error');
    }
  };

  const query = searchQuery.trim().toLowerCase();
  const matchesQuery = (def: KeybindingDefinition): boolean => {
    if (!query) return true;
    const combo = getEffectiveCombo(def.id, keybindings);
    return (
      t(def.labelKey).toLowerCase().includes(query) ||
      formatComboLabel(combo, t).toLowerCase().includes(query) ||
      combo.toLowerCase().includes(query)
    );
  };

  const renderRow = (def: KeybindingDefinition) => {
    const combo = getEffectiveCombo(def.id, keybindings);
    const comboLabel = formatComboLabel(combo, t);
    const isRecording = recordingId === def.id;
    const isOverridden = Object.prototype.hasOwnProperty.call(keybindings, def.id);

    return (
      <div key={def.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
        <span className="text-[12.5px] text-[var(--text-primary)]">{t(def.labelKey)}</span>
        <div className="flex items-center gap-2">
          {def.customizable && combo !== UNBOUND_COMBO && (
            <button
              type="button"
              onClick={() => {
                setConflict(null);
                setImportMsg(null);
                void patchSettings({ keybindings: { ...keybindings, [def.id]: UNBOUND_COMBO } });
              }}
              className="cursor-pointer text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              {t('settings.keybindings.unbind')}
            </button>
          )}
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
                setConflict(null);
                setSeqSteps([]);
                setRecordingId(isRecording ? null : def.id);
              }}
              className={`cursor-pointer rounded-lg px-2 py-1 text-[11.5px] transition ${
                isRecording
                  ? 'border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                  : 'border border-transparent hover:bg-[var(--bg-hover)]'
              }`}
            >
              {isRecording ? (
                recordingLive ? <Kbd>{formatComboLabel(recordingLive, t)}</Kbd> : t('settings.pressKeys')
              ) : (
                <Kbd>{comboLabel}</Kbd>
              )}
            </button>
          ) : (
            <Kbd>{comboLabel}</Kbd>
          )}
        </div>
      </div>
    );
  };

  const visibleScopes = SCOPE_ORDER.map((scope) => ({
    scope,
    defs: KEYBINDING_DEFINITIONS.filter((d) => d.scope === scope && matchesQuery(d)),
  })).filter((entry) => entry.defs.length > 0);

  return (
    <div className="space-y-4">
      {conflict && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-600 dark:text-amber-300">
          <span>{conflict.message}</span>
          <Button variant="ghost" size="xs" onClick={replaceConflict}>
            {t('settings.keybindings.replaceConflict')}
          </Button>
        </div>
      )}

      {importMsg && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-[12px] ${
            importMsg === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-300'
          }`}
        >
          {importMsg === 'ok'
            ? t('settings.keybindings.importSuccess')
            : t('settings.keybindings.importError')}
        </div>
      )}

      {recordingId && (
        <div className="space-y-2 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)]">
          <div>
            {sequenceMode
              ? t('settings.keybindings.sequenceHint')
              : t('settings.keybindings.recordingHint')}
          </div>
          {sequenceMode && (
            <div className="flex flex-wrap items-center gap-2">
              {seqSteps.map((step, index) => (
                <Kbd key={`${step}-${index}`}>{formatComboLabel(step, t)}</Kbd>
              ))}
              {seqSteps.length > 0 && (
                <Button variant="ghost" size="xs" onClick={finishSequence}>
                  {t('settings.keybindings.finishSequence')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      <p className="px-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
        {t('settings.keybindings.contextHint')}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('settings.keybindings.searchPlaceholder')}
            className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] py-1.5 pr-2.5 pl-8 text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
          />
        </div>

        <label
          className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]"
          title={t('settings.keybindings.tapIntervalHint')}
        >
          <span>{t('settings.keybindings.tapInterval')}</span>
          <input
            type="number"
            min={TAP_INTERVAL_MIN}
            max={TAP_INTERVAL_MAX}
            step={10}
            value={intervalDraft}
            onChange={(e) => setIntervalDraft(e.target.value)}
            onBlur={commitTapInterval}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            className="w-16 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
        </label>

        <button
          type="button"
          onClick={() => {
            setSequenceMode((v) => !v);
            setSeqSteps([]);
          }}
          className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
            sequenceMode
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
              : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          {sequenceMode
            ? t('settings.keybindings.sequenceModeActive')
            : t('settings.keybindings.sequenceMode')}
        </button>

        <Button variant="ghost" size="xs" onClick={handleExport}>
          <Download className="h-3 w-3" />
          <span>{t('settings.keybindings.export')}</span>
        </Button>
        <Button variant="ghost" size="xs" onClick={() => fileInputRef.current?.click()}>
          <Upload className="h-3 w-3" />
          <span>{t('settings.keybindings.import')}</span>
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleImportFile(file);
          }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11.5px] text-[var(--text-muted)]">
          {t('settings.keybindings.presets')}
        </span>
        {KEYBINDING_PRESETS.map((preset) => {
          const active = isPresetActive(preset);
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset)}
              className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {t(preset.labelKey)}
            </button>
          );
        })}
      </div>

      <SectionCard
        title={t('settings.keybindings.sectionTitle')}
        action={
          Object.keys(keybindings).length > 0 ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setConflict(null);
                setImportMsg(null);
                void patchSettings({ keybindings: {}, keybindingTapIntervalMs: DEFAULT_TAP_INTERVAL });
              }}
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t('settings.resetKeybindings')}</span>
            </Button>
          ) : null
        }
      >
        {visibleScopes.length === 0 && (
          <div className="px-4 py-6 text-center text-[12px] text-[var(--text-muted)]">
            {t('settings.keybindings.noMatches')}
          </div>
        )}
        {visibleScopes.map(({ scope, defs }) => {
          const scopeKey = `keybinding.scope.${scope}` as const;
          return (
            <div key={scope}>
              <div className="bg-[var(--bg-input)]/60 px-4 py-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                {t(scopeKey)}
              </div>
              {defs.map(renderRow)}
            </div>
          );
        })}
      </SectionCard>
    </div>
  );
}
