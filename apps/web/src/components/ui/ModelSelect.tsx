import { useMemo } from 'react';
import { Cpu } from 'lucide-react';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { Select, type SelectOption } from './Select';

interface ModelSelectProps {
  value: string;
  onChange: (modelId: string) => void;
  allowUnset?: boolean;
  unsetLabel?: string;
  size?: 'xs' | 'sm';
  align?: 'left' | 'right';
  className?: string;
}

export function ModelSelect({
  value,
  onChange,
  allowUnset = false,
  unsetLabel,
  size = 'xs',
  align = 'right',
  className = '',
}: ModelSelectProps) {
  const { t } = useI18n();
  const { options } = useModelCatalog();
  const openSettings = useLayoutStore((s) => s.openSettings);

  const selectOptions = useMemo<SelectOption[]>(() => {
    const mapped: SelectOption[] = options.map((m) => ({
      value: m.value,
      label: m.label,
      hint: m.providerName,
    }));
    if (allowUnset && mapped.length > 0) {
      mapped.unshift({ value: '', label: unsetLabel ?? t('composer.noModelConfigured') });
    }
    return mapped;
  }, [allowUnset, options, t, unsetLabel]);

  return (
    <Select
      value={value}
      options={selectOptions}
      onChange={onChange}
      size={size}
      align={align}
      className={className}
      prefix={<Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />}
      placeholder={t('composer.noModelConfigured')}
      emptyAction={{
        label: t('composer.configureModel'),
        onClick: () => openSettings('providers'),
      }}
    />
  );
}
