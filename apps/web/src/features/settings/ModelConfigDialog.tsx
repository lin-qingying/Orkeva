import { formatModelPrice } from '../../subsystems/providers/model-price-display';
import { ActionButton } from '../../components/ui/ActionButton';
import { useEffect, useId, useRef, useState } from 'react';
import type {
  InputModality,
  OutputModality,
  ProviderConfig,
  ProviderModelEntry,
  ProviderProbeResult,
  WireProtocol,
} from '@orkeva/shared';
import { CheckCircle2, DollarSign, Play, Plus, RefreshCw, X, XCircle } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { NumberInput } from '../../components/ui/NumberInput';
import { numericDraft, parseIntegerDraft, type NumericDraft } from '../../components/ui/numeric-draft';
import { Select } from '../../components/ui/Select';
import { FieldRow } from '../../components/ui/SectionCard';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { mergeCatalogModelDraft } from './model-catalog-draft';

interface ModelConfigDialogProps {
  provider: ProviderConfig;
  model: ProviderModelEntry;
  onClose: () => void;
  onApply: (updated: ProviderModelEntry) => void;
}

const INPUT_MODALITIES: Array<{ value: InputModality; zh: string; en: string }> = [
  { value: 'text', zh: '文本', en: 'Text' },
  { value: 'image', zh: '图像', en: 'Image' },
  { value: 'audio', zh: '音频', en: 'Audio' },
  { value: 'video', zh: '视频', en: 'Video' },
  { value: 'pdf', zh: 'PDF 文档', en: 'PDF' },
];

const OUTPUT_MODALITIES: Array<{ value: OutputModality; zh: string; en: string }> = [
  { value: 'text', zh: '文本', en: 'Text' },
  { value: 'image', zh: '图像生成', en: 'Image' },
  { value: 'audio', zh: '语音输出', en: 'Audio' },
  { value: 'video', zh: '视频生成', en: 'Video' },
];

const MODEL_INTEGER_RULES = { min: 1, max: Number.MAX_SAFE_INTEGER, optional: true };
type ModelNumberField = 'budgetTokens' | 'context' | 'input' | 'output';

const COMMON_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function ModelOptionChip({ text, label, pressed, onClick, mono, removable }: {
  text: string;
  label?: string;
  pressed: boolean;
  onClick: () => void;
  mono?: boolean;
  removable?: boolean;
}) {
  return (
    <ActionButton label={label ?? text} icon={removable && <X aria-hidden="true" className="h-2.5 w-2.5" />} iconPosition="after" variant="plain" aria-label={label} aria-pressed={pressed} onClick={onClick}
      className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 transition ${mono ? 'font-mono text-ui-11px' : 'text-ui-11-5px'} ${
        pressed
          ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
          : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
      }`}>
      <span>{text}</span>

    </ActionButton>
  );
}

export function ModelConfigDialog({
  provider,
  model,
  onClose,
  onApply,
}: ModelConfigDialogProps) {
  const capabilityLabelId = useId();
  const { locale, t } = useI18n();
  const isZh = locale === 'zh-CN';
  const setSettingsSection = useLayoutStore((s) => s.setSettingsSection);

  // This instance owns a single opening and must never present another model's draft.
  const [draft, setDraft] = useState(() => structuredClone(model));
  const [numericEdits, setNumericEdits] = useState<Partial<Record<ModelNumberField, NumericDraft>>>({});
  const [customEffortInput, setCustomEffortInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const pendingLookup = useRef<symbol | null>(null);
  useEffect(() => () => { pendingLookup.current = null; }, []);
  const [testResult, setTestResult] = useState<ProviderProbeResult | null>(null);
  const [confirmPricing, setConfirmPricing] = useState(false);
  const invalidNumbers = Object.values(numericEdits).some(edit => !parseIntegerDraft(edit, MODEL_INTEGER_RULES).valid);
  const hasUnappliedChanges = invalidNumbers || JSON.stringify(draft) !== JSON.stringify(model) || customEffortInput.trim().length > 0;
  const navigateToPricing = () => {
    onClose();
    // Remain subject to the Settings guard for a separately edited provider.
    setSettingsSection('pricing');
  };

  const modelNumber = (field: ModelNumberField) => numericEdits[field] ??
    numericDraft(field === 'budgetTokens' ? draft.reasoningConfig.budgetTokens : draft.limit[field]);
  const changeNumber = (field: ModelNumberField, edit: NumericDraft) => {
    setNumericEdits(previous => ({ ...previous, [field]: edit }));
    const parsed = parseIntegerDraft(edit, MODEL_INTEGER_RULES);
    if (!parsed.valid) return;
    const value = parsed.value;
    setDraft(current => field === 'budgetTokens'
      ? { ...current, reasoningConfig: { ...current.reasoningConfig, budgetTokens: value } }
      : { ...current, limit: { ...current.limit, [field]: value } });
  };
  const finishNumber = (field: ModelNumberField) => {
    setNumericEdits(previous => {
      if (!previous[field] || !parseIntegerDraft(previous[field], MODEL_INTEGER_RULES).valid) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  };
  const numberInput = (id: string, field: ModelNumberField, placeholder: string) =>
    <NumberInput id={id} mono {...MODEL_INTEGER_RULES} draft={modelNumber(field)} placeholder={placeholder}
      onDraftChange={edit => changeNumber(field, edit)} onBlur={() => finishNumber(field)} />;

  const toggleInputModality = (mod: InputModality) => {
    setDraft(current => {
      const currentInput = current.modalities.input;
      const next = currentInput.includes(mod) ? currentInput.filter(item => item !== mod) : [...currentInput, mod];
      return { ...current, modalities: { ...current.modalities, input: next.length ? next : ['text'] } };
    });
  };

  const toggleOutputModality = (mod: OutputModality) => {
    setDraft(current => {
      const currentOutput = current.modalities.output;
      const next = currentOutput.includes(mod) ? currentOutput.filter(item => item !== mod) : [...currentOutput, mod];
      return { ...current, modalities: { ...current.modalities, output: next.length ? next : ['text'] } };
    });
  };

  const toggleEffortOption = (level: string) => {
    setDraft(current => {
      const { supportedEfforts, defaultEffort } = current.reasoningConfig;
      const next = supportedEfforts.includes(level) ? supportedEfforts.filter(item => item !== level) : [...supportedEfforts, level];
      return {
        ...current,
        reasoningConfig: {
          ...current.reasoningConfig, supportedEfforts: next,
          defaultEffort: next.includes(defaultEffort) ? defaultEffort : next[0] ?? '',
        },
      };
    });
  };

  const addCustomEffort = () => {
    const level = customEffortInput.trim();
    if (!level || draft.reasoningConfig.supportedEfforts.includes(level)) return;
    setDraft(current => {
      const { supportedEfforts, defaultEffort } = current.reasoningConfig;
      if (supportedEfforts.includes(level)) return current;
      return {
        ...current,
        reasoningConfig: {
          ...current.reasoningConfig,
          supportedEfforts: [...supportedEfforts, level], defaultEffort: defaultEffort || level,
        },
      };
    });
    setCustomEffortInput('');
  };

  const handleLookupCatalog = async () => {
    if (pendingLookup.current) return;
    const request = Symbol('catalog lookup');
    const opening = draft;
    pendingLookup.current = request;
    setLookingUp(true);
    try {
      const { fact } = await apiClient.lookupCatalogModel(opening.id, provider.presetId);
      if (fact && pendingLookup.current === request) setDraft(current => mergeCatalogModelDraft(current, opening, fact));
    } catch {
      // Ignore catalog lookup failure silently.
    } finally {
      if (pendingLookup.current === request) {
        pendingLookup.current = null;
        setLookingUp(false);
      }
    }
  };

  const handleTest = async () => {
    if (invalidNumbers) return;
    setTesting(true);
    try {
      const { result } = await apiClient.testProviderModel(provider.id, draft.id, {
        ...provider,
        models: provider.models.map((m) => (m.id === draft.id ? draft : m)),
      });
      setTestResult(result);
    } catch {
      setTestResult({
        ok: false,
        protocol: draft.protocolOverride || provider.primaryProtocol,
        endpointTested: '',
        latencyMs: 0,
        message: 'Test failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const allEffortChips = Array.from(
    new Set([...COMMON_EFFORT_LEVELS, ...draft.reasoningConfig.supportedEfforts]),
  );

  return (
    <Dialog
      open
      onClose={onClose}
      title={isZh ? '模型参数与能力配置' : 'Model Configuration'}
      description={draft.id}
      maxWidthClass="max-w-[660px]"
    >
      <div className="max-h-[74vh] space-y-5 overflow-y-auto p-5">
        {/* Top Metadata + Auto-Fill from Catalog */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
          <div className="text-ui-11-5px text-[var(--text-secondary)]">
            {isZh ? '元数据来源：' : 'Metadata source: '}
            <span className="font-mono text-[var(--text-primary)]">{draft.metadataSource}</span>
            {draft.releaseDate && (
              <span className="ml-2 font-mono text-[var(--text-muted)]">
                · {draft.releaseDate}
              </span>
            )}
          </div>
          <ActionButton label={isZh ? '从目录自动匹配元数据' : 'Match from catalog'} icon={<RefreshCw className={`h-3 w-3 ${lookingUp ? 'animate-spin' : ''}`} />} variant="secondary" size="xs" disabled={lookingUp} onClick={() => void handleLookupCatalog()} />
        </div>

        {/* Identity & Protocol */}
        <div className="grid grid-cols-3 gap-3">
          <FieldRow layout="stacked" label={isZh ? '显示别名' : 'Display name'} control={id =>
            <Input id={id}
              value={draft.displayName ?? ''}
              onChange={e => {
                const displayName = e.target.value;
                setDraft(current => ({ ...current, displayName }));
              }}
              placeholder={draft.id}
            />
          } />
          <FieldRow layout="stacked" label={isZh ? '厂商分组' : 'Maker'} control={id =>
            <Input id={id}
              value={draft.maker ?? ''}
              onChange={e => {
                const maker = e.target.value;
                setDraft(current => ({ ...current, maker }));
              }}
              placeholder="Other"
            />
          } />
          <FieldRow layout="stacked" label={isZh ? '协议覆盖' : 'Protocol override'} control={
            <Select
              value={draft.protocolOverride ?? ''}
              onChange={(val) =>
                setDraft(current => ({ ...current, protocolOverride: val ? (val as WireProtocol) : undefined }))
              }
              options={[
                { value: '', label: isZh ? '跟随供应商' : 'Inherit' },
                { value: 'chat', label: 'Chat Completions' },
                { value: 'responses', label: 'Responses' },
                { value: 'anthropic', label: 'Anthropic Messages' },
                { value: 'gemini', label: 'Gemini' },
              ]}
              className="w-full"
            />
          } />
        </div>

        {/* 1. Standard Input / Output Modalities */}
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-ui-12px font-medium text-[var(--text-primary)]">
            {isZh ? '输入与输出模态（Modalities）' : 'Input & Output Modalities'}
          </div>

          <fieldset className="min-w-0">
            <legend className="mb-2 text-ui-11px text-[var(--text-muted)]">
              {isZh ? '输入模态（Input）' : 'Input modalities'}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {INPUT_MODALITIES.map(m => <ModelOptionChip key={m.value} text={isZh ? m.zh : m.en}
                label={isZh ? `输入：${m.zh}` : `${m.en} input`}
                pressed={draft.modalities.input.includes(m.value)} onClick={() => toggleInputModality(m.value)} />)}
            </div>
          </fieldset>

          <fieldset className="min-w-0">
            <legend className="mb-2 text-ui-11px text-[var(--text-muted)]">
              {isZh ? '输出模态（Output）' : 'Output modalities'}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {OUTPUT_MODALITIES.map(m => <ModelOptionChip key={m.value} text={isZh ? m.zh : m.en}
                label={isZh ? `输出：${m.zh}` : `${m.en} output`}
                pressed={draft.modalities.output.includes(m.value)} onClick={() => toggleOutputModality(m.value)} />)}
            </div>
          </fieldset>
        </div>

        {/* 2. Functional Capabilities */}
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-ui-12px font-medium text-[var(--text-primary)]">
            {isZh ? '功能能力（Capabilities）' : 'Capabilities'}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['reasoning', isZh ? '深度思考 / 推理 (Reasoning)' : 'Reasoning / Thinking'],
                ['toolCall', isZh ? '工具调用 (Tool Call)' : 'Tool / Function Calling'],
                ['structuredOutput', isZh ? '结构化输出 (JSON Schema)' : 'Structured Output'],
                ['attachment', isZh ? '文件附件解析 (Attachment)' : 'File Attachments'],
                ['promptCache', isZh ? '提示词缓存 (Prompt Cache)' : 'Prompt Caching'],
                ['webSearch', isZh ? '原生联网搜索 (Web Search)' : 'Native Web Search'],
                ['temperature', isZh ? '支持 Temperature 参数' : 'Supports Temperature'],
              ] as const
            ).map(([key, label]) => (
              <div
                key={key}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2"
              >
                <span id={capabilityLabelId + '-' + key} className="text-ui-11-5px text-[var(--text-secondary)]">{label}</span>
                <Switch aria-labelledby={capabilityLabelId + '-' + key}
                  checked={Boolean(draft.capabilities[key])}
                  onChange={(val) =>
                    setDraft(current => ({ ...current, capabilities: { ...current.capabilities, [key]: val } }))
                  }
                />
              </div>
            ))}
          </div>
        </div>

        {/* 3. Configurable Reasoning Effort Levels & Budget */}
        {draft.capabilities.reasoning && (
          <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="text-ui-12px font-medium text-[var(--text-primary)]">
              {isZh ? '思考强度档位配置（Reasoning Effort）' : 'Reasoning Effort Configuration'}
            </div>

            <fieldset className="min-w-0">
              <legend className="mb-1.5 text-ui-11px text-[var(--text-muted)]">
                {isZh ? '支持的思考强度档位' : 'Supported effort levels'}
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {allEffortChips.map(level => {
                  const active = draft.reasoningConfig.supportedEfforts.includes(level);
                  return <ModelOptionChip key={level} text={level} pressed={active} mono
                    removable={active && !COMMON_EFFORT_LEVELS.includes(level)} onClick={() => toggleEffortOption(level)} />;
                })}
              </div>
            </fieldset>

            <FieldRow layout="stacked" label={isZh ? '自定义思考强度' : 'Custom effort level'} control={
              <div className="flex gap-2">
                <Input
                  mono
                  value={customEffortInput}
                  onChange={(e) => setCustomEffortInput(e.target.value)}
                  onCommit={addCustomEffort}
                  placeholder={isZh ? '自定义强度标识（如 ultra）' : 'Custom effort level (e.g. ultra)'}
                />
                <ActionButton label={isZh ? '添加档位' : 'Add'} icon={<Plus aria-hidden="true" className="h-3.5 w-3.5" />} variant="secondary" size="sm" onClick={addCustomEffort} />
              </div>
            } />

            <div className="grid grid-cols-2 gap-3 pt-1">
              <FieldRow layout="stacked" label={isZh ? '默认思考强度' : 'Default effort'} control={
                <Select
                  value={draft.reasoningConfig.defaultEffort}
                  onChange={(val) =>
                    setDraft(current => ({
                      ...current,
                      reasoningConfig: { ...current.reasoningConfig, defaultEffort: val },
                    }))
                  }
                  options={[
                    { value: '', label: isZh ? '不显式指定（交由模型默认）' : 'Model default' },
                    ...draft.reasoningConfig.supportedEfforts.map((v) => ({ value: v, label: v })),
                  ]}
                  className="w-full"
                />
              } />

              <FieldRow layout="stacked" label={isZh ? '思考 Token 预算（可选）' : 'Thinking budget tokens (optional)'}
                control={id => numberInput(id, 'budgetTokens', '16000')} />
            </div>
          </div>
        )}

        {/* Keep a still-invalid budget visible even if the user toggles the
            reasoning capability off; otherwise Apply would be blocked by a
            hidden control and the user could not correct it. */}
        {!draft.capabilities.reasoning && numericEdits.budgetTokens && (
          <FieldRow layout="stacked" label={isZh ? '思考 Token 预算（可选）' : 'Thinking budget tokens (optional)'}
            control={id => numberInput(id, 'budgetTokens', '16000')} />
        )}

        {/* 4. Context & Token Limits */}
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-ui-12px font-medium text-[var(--text-primary)]">
            {isZh ? '上下文容量与 Token 上限' : 'Context & Token Limits'}
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <FieldRow layout="stacked" label={isZh ? '总上下文窗口' : 'Context window'} control={id => numberInput(id, 'context', '200000')} />
            <FieldRow layout="stacked" label={isZh ? '最大输入 Token' : 'Max input'} control={id => numberInput(id, 'input', '180000')} />
            <FieldRow layout="stacked" label={isZh ? '最大输出 Token' : 'Max output'} control={id => numberInput(id, 'output', '16384')} />
          </div>
        </div>

        {/* 5. Pricing Quick View (Links to Dedicated Pricing Page) */}
        <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="tabular-nums text-ui-12px text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">
              {isZh ? '当前定价：' : 'Pricing: '}
            </span>
            {draft.pricing?.input !== undefined || draft.pricing?.output !== undefined ? (
              <span className="font-mono">
                {isZh ? '输入' : 'In'} {formatModelPrice(draft.pricing?.input, draft.pricing?.currency)}
                {' · '}{isZh ? '输出' : 'Out'} {formatModelPrice(draft.pricing?.output, draft.pricing?.currency)} / 1M
              </span>
            ) : (
              <span className="text-[var(--text-muted)]">
                {isZh ? '未匹配到公开定价' : 'No catalog pricing'}
              </span>
            )}
          </div>
          <ActionButton label={isZh ? '前往模型定价管理' : 'Manage pricing'} icon={<DollarSign aria-hidden="true" className="h-3 w-3" />}
            variant="ghost"
            size="xs"
            aria-haspopup={hasUnappliedChanges ? 'dialog' : undefined}
            onClick={() => {
              if (hasUnappliedChanges) setConfirmPricing(true);
              else navigateToPricing();
            }} />
        </div>

        {testResult && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-ui-11-5px ${
              testResult.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300'
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {testResult.ok ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <XCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">{testResult.message}</span>
            </div>
            <span className="tabular-nums shrink-0 font-mono text-ui-10-5px">
              {testResult.latencyMs}ms
            </span>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-5 py-3">
        <ActionButton label={testing ? (isZh ? '正在探测…' : 'Testing…') : isZh ? '测试此模型' : 'Test model'} icon={<Play className="h-3 w-3" />} variant="secondary" size="sm" disabled={testing || invalidNumbers} onClick={() => void handleTest()} />

        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {isZh ? '取消' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={invalidNumbers}
            onClick={() => {
              if (invalidNumbers) return;
              onApply({
                ...draft,
                userEdited: true,
                metadataSource: draft.metadataSource === 'catalog' ? 'catalog' : 'manual',
              });
              onClose();
            }}
          >
            {isZh ? '应用配置' : 'Apply'}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmPricing}
        title={isZh ? '放弃尚未应用的模型更改？' : 'Discard unapplied model changes?'}
        description={isZh ? '打开定价设置不会保存此模型的更改。' : 'Opening pricing settings will not save your model changes.'}
        cancelLabel={t('common.cancel')}
        confirmLabel={isZh ? '放弃并打开定价' : 'Discard and open pricing'}
        danger
        onClose={() => setConfirmPricing(false)}
        onConfirm={navigateToPricing}
      />
    </Dialog>
  );
}
