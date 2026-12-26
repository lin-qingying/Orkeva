import { useId } from 'react';
import type { ProviderConfig } from '@orkeva/shared';
import { Switch } from '../../components/ui/Switch';
import type { TranslationKey } from '../../subsystems/i18n';

interface ProviderChatStreamingSettingProps {
  draft: Pick<ProviderConfig, 'endpoints' | 'streamEnabled'>;
  t: (key: TranslationKey) => string;
  onChange: (streamEnabled: boolean) => void;
}

export function ProviderChatStreamingSetting({ draft, t, onChange }: ProviderChatStreamingSettingProps) {
  const id = useId();
  const { chat, responses, anthropic, gemini } = draft.endpoints;
  // Keep mixed or unfinished configurations editable: a model override or
  // endpoint fallback can select Chat even when it is not the primary protocol.
  const unavailable = !chat.trim() && [responses, anthropic, gemini].some((url) => url.trim().length > 0);

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
      <div className="min-w-0">
        <span id={`${id}-label`} className="text-ui-12px text-[var(--text-secondary)]">
          {t('provider.editor.stream')}
        </span>
        <p id={`${id}-hint`} className="mt-0.5 text-ui-11px text-[var(--text-muted)]">
          {t(unavailable ? 'provider.editor.streamUnavailable' : 'provider.editor.streamHint')}
        </p>
      </div>
      <Switch
        checked={draft.streamEnabled}
        disabled={unavailable}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        onChange={onChange}
      />
    </div>
  );
}
