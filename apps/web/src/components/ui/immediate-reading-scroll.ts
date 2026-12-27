import { nativeReadingScrollKey, type ReadingScrollAxes } from '../../subsystems/keybindings/native-reading-scroll';
import { isProtectedEditorKey } from './editor-composition';

type Intent = Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'getModifierState' | 'defaultPrevented' |
  'cancelable' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'repeat'>;
type ScrollGeometry = Pick<HTMLElement, 'clientWidth' | 'clientHeight' | 'scrollWidth' | 'scrollHeight' | 'scrollLeft' | 'scrollTop'>;

/** One synchronous intent for a viewport which offers explicit pan controls.
 * Normal readers leave native animation alone. A pan viewport owns only the
 * same unmodified native reading keys, while it itself has focus, on axes
 * with real overflow; it never schedules scroll corrections after the key. */
export function immediateReadingScrollDestination(
  event: Intent, ownsFocus: boolean, axes: ReadingScrollAxes | undefined,
  viewport: ScrollGeometry, direction: 'ltr' | 'rtl' = 'ltr',
): { left: number; top: number } | undefined {
  if (!ownsFocus || !event.cancelable || event.defaultPrevented || isProtectedEditorKey(event) ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !nativeReadingScrollKey(event, axes)) return;

  // CSS-pixel line step, independent of display DPI. Paging retains an
  // overlap with the preceding viewport for continuous keyboard reading.
  const line = 40;
  const page = Math.max(1, Math.floor(viewport.clientHeight * 0.875));
  const maxX = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
  const maxY = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  let left = viewport.scrollLeft, top = viewport.scrollTop;
  switch (event.key) {
    case 'ArrowLeft': left -= line; break;
    case 'ArrowRight': left += line; break;
    case 'ArrowUp': top -= line; break;
    case 'ArrowDown': top += line; break;
    case 'PageUp': top -= page; break;
    case 'PageDown':
    case 'Space':
    case ' ': top += page; break;
    case 'Home': top = 0; break;
    case 'End': top = maxY; break;
    default: return;
  }

  // Modern RTL scrollLeft runs from -maxX to zero; the direction keys remain
  // physical pans. For ordinary LTR surfaces the range is zero to maxX.
  const minX = direction === 'rtl' ? -maxX : 0;
  const endX = direction === 'rtl' ? 0 : maxX;
  return {
    left: Math.max(minX, Math.min(endX, left)),
    top: Math.max(0, Math.min(maxY, top)),
  };
}
