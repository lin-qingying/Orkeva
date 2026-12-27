import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { motionScrollBehavior, useReducedMotion } from './index';

type ScrollOwner = { owner: unknown; container: HTMLElement; destination: HTMLElement };

/** Own only a deliberate smooth scroll. If the OS/app preference changes
 * while it is moving, complete that still-current destination immediately.
 * A new document or actual user scrolling retires the old destination. */
export function useMotionAwareScrollToEnd(
  owner: unknown,
  containerRef: RefObject<HTMLElement | null>,
  destinationRef: RefObject<HTMLElement | null>,
) {
  const reduced = useReducedMotion();
  const pending = useRef<ScrollOwner | null>(null);
  const retire = useCallback(() => { pending.current = null; }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const reachedEnd = () => {
      if (container.scrollHeight - container.clientHeight - container.scrollTop <= 2) retire();
    };
    const userKey = (event: KeyboardEvent) => {
      if (/^(?:ArrowUp|ArrowDown|PageUp|PageDown|Home|End| |Space)$/.test(event.key)) retire();
    };
    container.addEventListener('scroll', reachedEnd, { passive: true });
    container.addEventListener('scrollend', retire, { passive: true });
    container.addEventListener('wheel', retire, { capture: true, passive: true });
    container.addEventListener('touchstart', retire, { capture: true, passive: true });
    container.addEventListener('pointerdown', retire, { capture: true, passive: true });
    container.addEventListener('keydown', userKey, true);
    return () => {
      retire();
      container.removeEventListener('scroll', reachedEnd);
      container.removeEventListener('scrollend', retire);
      container.removeEventListener('wheel', retire, true);
      container.removeEventListener('touchstart', retire, true);
      container.removeEventListener('pointerdown', retire, true);
      container.removeEventListener('keydown', userKey, true);
    };
  }, [containerRef, owner, retire]);

  useLayoutEffect(() => {
    if (!reduced || !pending.current) return;
    const plan = pending.current;
    retire();
    if (plan.owner === owner && plan.container === containerRef.current && plan.destination === destinationRef.current &&
        plan.destination.isConnected) plan.destination.scrollIntoView({ behavior: 'instant' });
  }, [reduced, owner, containerRef, destinationRef, retire]);

  return useCallback((allowAnimation = true) => {
    const destination = destinationRef.current, container = containerRef.current;
    if (!destination || !container) return;
    const behavior = allowAnimation ? motionScrollBehavior() : 'instant';
    pending.current = behavior === 'smooth' && container.scrollHeight - container.clientHeight - container.scrollTop > 2
      ? { owner, container, destination } : null;
    destination.scrollIntoView({ behavior });
  }, [owner, containerRef, destinationRef]);
}
