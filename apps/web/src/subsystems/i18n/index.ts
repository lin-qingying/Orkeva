import { useCallback, useMemo } from 'react';
import type { LocalePreference } from '@orkeva/shared';
import { useSettingsStore } from '../../stores/settingsStore';
import { enUS } from './dictionaries/en-US';
import { zhCN, type TranslationKey } from './dictionaries/zh-CN';

export type ResolvedLocale = 'zh-CN' | 'en-US';
export type { TranslationKey };

export function resolveLocale(pref: LocalePreference | undefined): ResolvedLocale {
  if (pref === 'zh-CN' || pref === 'en-US') return pref;
  const nav = typeof navigator !== 'undefined' ? navigator.language : 'zh-CN';
  return nav.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

export function translate(
  locale: ResolvedLocale,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dict = locale === 'en-US' ? enUS : zhCN;
  let text: string = dict[key] ?? zhCN[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), () => String(v));
    }
  }
  return text;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function useI18n() {
  const pref = useSettingsStore((s) => s.settings?.locale);
  const locale = useMemo(() => resolveLocale(pref), [pref]);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  );

  const formatDateTime = useCallback(
    (timestamp: number) =>
      new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(timestamp)),
    [locale],
  );

  return { locale, t, formatDateTime };
}
