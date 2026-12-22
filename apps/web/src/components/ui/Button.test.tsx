import { renderToStaticMarkup } from 'react-dom/server';
import type { KeyboardEvent as ReactKeyEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';
import { suppressRawRepeatedButtonClick } from './native-activation';

function repeatKey(key: string, options: Partial<KeyboardEvent> = {}) {
  const nativeEvent = Object.assign(new Event('keydown', { cancelable: true }), {
    key, repeat: true, getModifierState: () => false, ...options,
  }) as KeyboardEvent;
  return {
    nativeEvent, key, repeat: nativeEvent.repeat,
    get defaultPrevented() { return nativeEvent.defaultPrevented; },
    preventDefault: vi.fn(() => nativeEvent.preventDefault()),
    stopPropagation: vi.fn(() => nativeEvent.stopPropagation()),
  } as unknown as ReactKeyEvent<HTMLButtonElement>;
}

describe('Button native activation wiring', () => {
  it('keeps consumer keydown handling and vetoes only repeated native activation by default', () => {
    const consumer = vi.fn();
    const button = Button({ children: 'Save', onKeyDown: consumer });
    for (const event of [repeatKey('Enter', { repeat: false }), repeatKey('ArrowDown'), repeatKey('Enter', { isComposing: true })]) {
      button.props.onKeyDown(event);
      expect(event.defaultPrevented).toBe(false);
    }
    const repeat = repeatKey('Enter');
    button.props.onKeyDown(repeat);
    expect(consumer).toHaveBeenCalledTimes(4);
    expect(repeat.preventDefault).toHaveBeenCalledOnce();
    expect(repeat.stopPropagation).not.toHaveBeenCalled();
  });

  it('retains stricter popup ownership and offers explicit native repeat opt-in without a DOM attribute', () => {
    const consumer = vi.fn();
    const popup = Button({ children: 'Open', 'aria-haspopup': 'dialog', onKeyDown: consumer });
    const repeat = repeatKey(' ');
    popup.props.onKeyDown(repeat);
    expect(repeat.preventDefault).toHaveBeenCalledOnce();
    expect(repeat.stopPropagation).toHaveBeenCalledOnce();
    expect(consumer).not.toHaveBeenCalled();

    const optIn = Button({ children: 'Scrub', type: 'button', allowRepeatedActivation: true, onKeyDown: consumer });
    const allowed = repeatKey('Enter');
    optIn.props.onKeyDown(allowed);
    expect(allowed.defaultPrevented).toBe(false);
    class FixtureNativeButton {
      ownerDocument = { defaultView: { HTMLButtonElement: FixtureNativeButton } };
      matches() { return false; }
    }
    const target = new FixtureNativeButton() as unknown as Element;
    expect(suppressRawRepeatedButtonClick(allowed.nativeEvent, target)).toBe(false);
    expect(suppressRawRepeatedButtonClick(repeatKey('Enter').nativeEvent, target)).toBe(true);
    expect(consumer).toHaveBeenCalledExactlyOnceWith(allowed);
    expect(renderToStaticMarkup(optIn)).not.toMatch(/allowRepeatedActivation/i);
  });
});
