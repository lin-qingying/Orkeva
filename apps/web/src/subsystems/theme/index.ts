import { useEffect, useLayoutEffect } from 'react';
import type { ThemePreference } from '@orkeva/shared';
import { useReducedMotion } from '../motion';
import { useSettingsStore } from '../../stores/settingsStore';

export function resolveTheme(pref: ThemePreference | undefined): 'dark' | 'light' {
  if (pref === 'light') return 'light';
  if (pref === 'dark') return 'dark';
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

const MONO_FALLBACK = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export function useThemeSynchronizer() {
  const appearance = useSettingsStore((s) => s.settings?.appearance);
  const reducedMotion = useReducedMotion();
  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-reduce-motion', String(reducedMotion));
  }, [reducedMotion]);

  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const resolved = resolveTheme(appearance?.theme);
      root.setAttribute('data-theme', resolved);
      root.classList.toggle('dark', resolved === 'dark');
      root.setAttribute('data-density', appearance?.density ?? 'comfortable');
      root.setAttribute('data-font-scale', appearance?.fontScale ?? 'md');

      const mono = appearance?.monoFont?.trim();
      root.style.setProperty(
        '--font-mono',
        mono && mono !== 'ui-monospace' ? `'${mono}', ${MONO_FALLBACK}` : MONO_FALLBACK,
      );
    };

    apply();

    if (appearance?.theme === 'system' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [appearance]);
}
