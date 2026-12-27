import type { ProviderModelEntry } from '@orkeva/shared';
import { Brain, Eye, FileText, Image, Volume2, Wrench } from 'lucide-react';
import { Tooltip } from '../../components/ui/Tooltip';

type Model = Pick<ProviderModelEntry, 'modalities' | 'capabilities' | 'reasoningConfig'>;

function modelBadges(model: Model, chinese: boolean) {
  const { modalities, capabilities, reasoningConfig } = model;
  const effort = reasoningConfig.supportedEfforts.join(' / ');
  return [
    { id: 'vision', active: modalities.input.includes('image'), icon: Eye,
      label: chinese ? '图像输入（视觉）' : 'Image input (vision)', color: 'text-sky-500 dark:text-sky-400' },
    { id: 'audio', active: modalities.input.includes('audio'), icon: Volume2,
      label: chinese ? '音频输入' : 'Audio input', color: 'text-emerald-500 dark:text-emerald-400' },
    { id: 'documents', active: modalities.input.includes('pdf'), icon: FileText,
      label: chinese ? 'PDF / 文档输入' : 'PDF / document input', color: 'text-cyan-500 dark:text-cyan-400' },
    { id: 'image', active: modalities.output.includes('image'), icon: Image,
      label: chinese ? '图像生成' : 'Image generation', color: 'text-violet-500 dark:text-violet-400' },
    { id: 'reasoning', active: capabilities.reasoning, icon: Brain,
      label: chinese ? '深度思考 / 推理' + (effort ? ' · 强度档位：' + effort : '')
        : 'Reasoning' + (effort ? ' · Efforts: ' + effort : ''), color: 'text-amber-500 dark:text-amber-400' },
    { id: 'tools', active: capabilities.toolCall, icon: Wrench,
      label: chinese ? '工具调用' : 'Tool calling', color: 'text-[var(--text-secondary)]' },
  ].filter(badge => badge.active);
}

/** Passive metadata, never a button or an extra tab stop in a model row. */
export function ModelCapabilityBadges({ model, chinese, decorative = false }: {
  model: Model; chinese: boolean; decorative?: boolean;
}) {
  return <>{modelBadges(model, chinese).map(({ id, icon: Icon, label, color }) =>
    <Tooltip key={id} content={label} decorative>
      <span role={decorative ? undefined : 'img'} aria-label={decorative ? undefined : label}
        aria-hidden={decorative || undefined} className={color}>
        <Icon size={id === 'tools' ? 10 : 12} aria-hidden />
      </span>
    </Tooltip>)}</>;
}

export function describeModelCapabilities(model: Model, chinese: boolean): string | undefined {
  return modelBadges(model, chinese).map(badge => badge.label).join(chinese ? '；' : '; ') || undefined;
}
