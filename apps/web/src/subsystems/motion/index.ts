import { useSyncExternalStore } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';

const QUERY = '(prefers-reduced-motion: reduce)';
export const effectiveReducedMotion = (app: boolean | undefined, system: boolean) => Boolean(app || system);
const systemMotion = () => typeof window === 'undefined' || !window.matchMedia ? undefined : window.matchMedia(QUERY);
const readSystem = () => systemMotion()?.matches ?? false;
const subscribeSystem = (listener: () => void) => {
  const query = systemMotion();
  query?.addEventListener('change', listener);
  return () => query?.removeEventListener('change', listener);
};
const noSystem = () => false;

/** Either an explicit app request or the OS preference suppresses optional
 * motion. An unchecked app switch never overrides the user's system setting. */
export function useReducedMotion(): boolean {
  const app = useSettingsStore(s => s.settings?.appearance.reduceMotion);
  const system = useSyncExternalStore(subscribeSystem, readSystem, noSystem);
  return effectiveReducedMotion(app, system);
}

/** Event handlers and delayed callbacks must use the current policy, not a
 * render-time snapshot captured before a settings/media change. */
export function readReducedMotion(): boolean {
  return effectiveReducedMotion(useSettingsStore.getState().settings?.appearance.reduceMotion, readSystem());
}
export function motionDuration(duration: number): number {
  return readReducedMotion() ? 0 : duration;
}
export function motionScrollBehavior(): ScrollBehavior {
  return readReducedMotion() ? 'instant' : 'smooth';
}
