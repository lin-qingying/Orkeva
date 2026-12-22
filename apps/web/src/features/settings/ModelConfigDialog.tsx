import { useEffect, useId, useState } from 'react';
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
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { Select } from '../../components/ui/Select';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';

interface ModelConfigDialogProps {
  open: boolean;
  provider: ProviderConfig;
  model: ProviderModelEntry | null;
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

const COMMON_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function ModelConfigDialog({
  open,
  provider,
  model,
  onClose,
  onApply,
}: ModelConfigDialogProps) {
  const capabilityLabelId = useId();
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const setSettingsSection = useLayoutStore((s) => s.setSettingsSection);

  const [draft, setDraft] = useState<ProviderModelEntry | null>(null);
  const [customEffortInput, setCustomEffortInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [testResult, setTestResult] = useState<ProviderProbeResult | null>(null);

  useEffect(() => {
    if (open && model) {
      setDraft(structuredClone(model));
      setTestResult(null);
      setCustomEffortInput('');
    }
  }, [open, model]);

  if (!draft) return null;

  const parseOptionalInt = (raw: string): number | undefined => {
    const cleaned = raw.trim();
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
  };

  const toggleInputModality = (mod: InputModality) => {
    const has = draft.modalities.input.includes(mod);
    const next = has
      ? draft.modalities.input.filter((x) => x !== mod)
      : [...draft.modalities.input, mod];
    setDraft({
      ...draft,
      modalities: { ...draft.modalities, input: next.length > 0 ? next : ['text'] },
    });
  };

  const toggleOutputModality = (mod: OutputModality) => {
    const has = draft.modalities.output.includes(mod);
    const next = has
      ? draft.modalities.output.filter((x) => x !== mod)
      : [...draft.modalities.output, mod];
    setDraft({
      ...draft,
      modalities: { ...draft.modalities, output: next.length > 0 ? next : ['text'] },
    });
  };

  const toggleEffortOption = (level: string) => {
    const cur = draft.reasoningConfig.supportedEfforts;
    const has = cur.includes(level);
    const next = has ? cur.filter((x) => x !== level) : [...cur, level];
    const nextDefault = next.includes(draft.reasoningConfig.defaultEffort)
      ? draft.reasoningConfig.defaultEffort
      : next[0] ?? '';
    setDraft({
      ...draft,
      reasoningConfig: {
        ...draft.reasoningConfig,
        supportedEfforts: next,
        defaultEffort: nextDefault,
      },
    });
  };

  const addCustomEffort = () => {
    const lvl = customEffortInput.trim();
    if (!lvl || draft.reasoningConfig.supportedEfforts.includes(lvl)) return;
    const next = [...draft.reasoningConfig.supportedEfforts, lvl];
    setDraft({
      ...draft,
      reasoningConfig: {
        ...draft.reasoningConfig,
        supportedEfforts: next,
        defaultEffort: draft.reasoningConfig.defaultEffort || lvl,
      },
    });
    setCustomEffortInput('');
  };

  const handleLookupCatalog = async () => {
    setLookingUp(true);
    try {
      const { fact } = await apiClient.lookupCatalogModel(draft.id, provider.presetId);
      if (fact) {
        setDraft({
          ...draft,
          displayName: fact.displayName || draft.displayName,
          family: fact.family || draft.family,
          releaseDate: fact.releaseDate || draft.releaseDate,
          modalities: fact.modalities,
          capabilities: fact.capabilities,
          reasoningConfig: fact.reasoningConfig,
          limit: fact.limit,
          pricing: fact.pricing ?? draft.pricing,
          metadataSource: 'catalog',
        });
      }
    } catch {
      // ignore catalog lookup failure silently
    } finally {
      setLookingUp(false);
    }
  };

  const handleTest = async () => {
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
      open={open}
      onClose={onClose}
      title={isZh ? '模型参数与能力配置' : 'Model Configuration'}
      description={draft.id}
      maxWidthClass="max-w-[660px]"
    >
      <div className="max-h-[74vh] space-y-5 overflow-y-auto p-5">
        {/* Top Metadata + Auto-Fill from Catalog */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
          <div className="text-[11.5px] text-[var(--text-secondary)]">
            {isZh ? '元数据来源：' : 'Metadata source: '}
            <span className="font-mono text-[var(--text-primary)]">{draft.metadataSource}</span>
            {draft.releaseDate && (
              <span className="ml-2 font-mono text-[var(--text-muted)]">
                · {draft.releaseDate}
              </span>
            )}
          </div>
          <Button variant="secondary" size="xs" disabled={lookingUp} onClick={() => void handleLookupCatalog()}>
            <RefreshCw className={`h-3 w-3 ${lookingUp ? 'animate-spin' : ''}`} />
            <span>{isZh ? '从目录自动匹配元数据' : 'Match from catalog'}</span>
          </Button>
        </div>

        {/* Identity & Protocol */}
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
              {isZh ? '显示别名' : 'Display name'}
            </label>
            <Input
              value={draft.displayName ?? ''}
              onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
              placeholder={draft.id}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
              {isZh ? '厂商分组' : 'Maker'}
            </label>
            <Input
              value={draft.maker ?? ''}
              onChange={(e) => setDraft({ ...draft, maker: e.target.value })}
              placeholder="Other"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
              {isZh ? '协议覆盖' : 'Protocol override'}
            </label>
            <Select
              value={draft.protocolOverride ?? ''}
              onChange={(val) =>
                setDraft({ ...draft, protocolOverride: val ? (val as WireProtocol) : undefined })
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
          </div>
        </div>

        {/* 1. Standard Input / Output Modalities */}
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-[12px] font-medium text-[var(--text-primary)]">
            {isZh ? '输入与输出模态（Modalities）' : 'Input & Output Modalities'}
          </div>

          <div className="space-y-2">
            <div className="text-[11px] text-[var(--text-muted)]">
              {isZh ? '输入模态（Input）' : 'Input modalities'}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {INPUT_MODALITIES.map((m) => {
                const active = draft.modalities.input.includes(m.value);
                return (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => toggleInputModality(m.value)}
                    className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isZh ? m.zh : m.en}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] text-[var(--text-muted)]">
              {isZh ? '输出模态（Output）' : 'Output modalities'}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {OUTPUT_MODALITIES.map((m) => {
                const active = draft.modalities.output.includes(m.value);
                return (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => toggleOutputModality(m.value)}
                    className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isZh ? m.zh : m.en}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 2. Functional Capabilities */}
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-[12px] font-medium text-[var(--text-primary)]">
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
                <span id={capabilityLabelId + '-' + key} className="text-[11.5px] text-[var(--text-secondary)]">{label}</span>
                <Switch aria-labelledby={capabilityLabelId + '-' + key}
                  checked={Boolean(draft.capabilities[key])}
                  onChange={(val) =>
                    setDraft({ ...draft, capabilities: { ...draft.capabilities, [key]: val } })
                  }
                />
              </div>
            ))}
          </div>
        </div>

        {/* 3. Configurable Reasoning Effort Levels & Budget */}
        {draft.capabilities.reasoning && (
          <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="text-[12px] font-medium text-[var(--text-primary)]">
              {isZh ? '思考强度档位配置（Reasoning Effort）' : 'Reasoning Effort Configuration'}
            </div>

            <div>
              <div className="mb-1.5 text-[11px] text-[var(--text-muted)]">
                {isZh
                  ? '勾选该模型支持的思考强度档位（可自定义新增）：'
                  : 'Select supported effort levels (or add custom values):'}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {allEffortChips.map((level) => {
                  const active = draft.reasoningConfig.supportedEfforts.includes(level);
                  return (
                    <button
                      key={level}
                      type="button"
                      onClick={() => toggleEffortOption(level)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span>{level}</span>
                      {active && !COMMON_EFFORT_LEVELS.includes(level) && (
                        <X className="h-2.5 w-2.5" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex gap-2">
              <Input
                mono
                value={customEffortInput}
                onChange={(e) => setCustomEffortInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCustomEffort();
                  }
                }}
                placeholder={isZh ? '自定义强度标识（如 ultra）' : 'Custom effort level (e.g. ultra)'}
              />
              <Button variant="secondary" size="sm" onClick={addCustomEffort}>
                <Plus className="h-3.5 w-3.5" />
                <span>{isZh ? '添加档位' : 'Add'}</span>
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {isZh ? '默认思考强度' : 'Default effort'}
                </label>
                <Select
                  value={draft.reasoningConfig.defaultEffort}
                  onChange={(val) =>
                    setDraft({
                      ...draft,
                      reasoningConfig: { ...draft.reasoningConfig, defaultEffort: val },
                    })
                  }
                  options={[
                    { value: '', label: isZh ? '不显式指定（交由模型默认）' : 'Model default' },
                    ...draft.reasoningConfig.supportedEfforts.map((v) => ({ value: v, label: v })),
                  ]}
                  className="w-full"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {isZh ? '思考 Token 预算（可选）' : 'Thinking budget tokens (optional)'}
                </label>
                <Input
                  mono
                  type="number"
                  value={draft.reasoningConfig.budgetTokens ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      reasoningConfig: {
                        ...draft.reasoningConfig,
                        budgetTokens: parseOptionalInt(e.target.value),
                      },
                    })
                  }
                  placeholder="16000"
                />
              </div>
            </div>
          </div>
        )}

        {/* 4. Context & Token Limits */}
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-[12px] font-medium text-[var(--text-primary)]">
            {isZh ? '上下文容量与 Token 上限' : 'Context & Token Limits'}
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                {isZh ? '总上下文窗口' : 'Context window'}
              </label>
              <Input
                mono
                type="number"
                value={draft.limit.context ?? ''}
                onChange={(e) =>
                  setDraft({ ...draft, limit: { ...draft.limit, context: parseOptionalInt(e.target.value) } })
                }
                placeholder="200000"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                {isZh ? '最大输入 Token' : 'Max input'}
              </label>
              <Input
                mono
                type="number"
                value={draft.limit.input ?? ''}
                onChange={(e) =>
                  setDraft({ ...draft, limit: { ...draft.limit, input: parseOptionalInt(e.target.value) } })
                }
                placeholder="180000"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                {isZh ? '最大输出 Token' : 'Max output'}
              </label>
              <Input
                mono
                type="number"
                value={draft.limit.output ?? ''}
                onChange={(e) =>
                  setDraft({ ...draft, limit: { ...draft.limit, output: parseOptionalInt(e.target.value) } })
                }
                placeholder="16384"
              />
            </div>
          </div>
        </div>

        {/* 5. Pricing Quick View (Links to Dedicated Pricing Page) */}
        <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="tabular-nums text-[12px] text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">
              {isZh ? '当前定价：' : 'Pricing: '}
            </span>
            {draft.pricing?.input !== undefined || draft.pricing?.output !== undefined ? (
              <span className="font-mono">
                {(() => {
                  const sym = draft.pricing?.currency === 'CNY' ? '¥' : '$';
                  return `In ${sym}${draft.pricing?.input ?? '—'} · Out ${sym}${draft.pricing?.output ?? '—'} / 1M`;
                })()}
              </span>
            ) : (
              <span className="text-[var(--text-muted)]">
                {isZh ? '未匹配到公开定价' : 'No catalog pricing'}
              </span>
            )}
          </div>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              onClose();
              setSettingsSection('pricing');
            }}
          >
            <DollarSign className="h-3 w-3" />
            <span>{isZh ? '前往模型定价管理' : 'Manage pricing'}</span>
          </Button>
        </div>

        {testResult && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${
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
            <span className="tabular-nums shrink-0 font-mono text-[10.5px]">
              {testResult.latencyMs}ms
            </span>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-5 py-3">
        <Button variant="secondary" size="sm" disabled={testing} onClick={() => void handleTest()}>
          <Play className="h-3 w-3" />
          <span>{testing ? (isZh ? '正在探测…' : 'Testing…') : isZh ? '测试此模型' : 'Test model'}</span>
        </Button>

        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {isZh ? '取消' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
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
    </Dialog>
  );
}
