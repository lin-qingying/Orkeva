import { describe, expect, it, vi } from 'vitest';
import {
  allowRepeatedButtonClick, consumeOwnedEscape, consumeRepeatedNativeActivation, suppressRawRepeatedButtonClick,
  suppressRepeatedButtonClick, takeSuppressedButtonClick,
} from './native-activation';

describe('native popup activation', () => {
  it.each(['Enter', ' '])('blocks the next repeat of %j but leaves the first native press', key => {
    const event = { key, repeat: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(consumeRepeatedNativeActivation(event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
    expect(consumeRepeatedNativeActivation({ ...event, repeat: true })).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });

  it.each(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Tab', 'Escape'])('does not consume %s', key => {
    const event = { key, repeat: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(consumeRepeatedNativeActivation(event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });
});

function buttonKey(init: Partial<KeyboardEvent> = {}, type = 'keydown') {
  const nativeEvent = Object.assign(new Event(type, { cancelable: true }), {
    key: 'Enter', repeat: true, getModifierState: () => false, ...init,
  }) as KeyboardEvent;
  return { nativeEvent, defaultPrevented: false, preventDefault: () => nativeEvent.preventDefault() };
}

describe('ordinary native button activation', () => {
  it.each(['Enter', ' '])('vetoes only the repeated native click for %j, with one-event ownership', key => {
    const event = buttonKey({ key });
    expect(suppressRepeatedButtonClick(event)).toBe(true);
    expect(event.nativeEvent.defaultPrevented).toBe(true);
    expect(event.nativeEvent.cancelBubble).toBe(false);
    expect(takeSuppressedButtonClick(event.nativeEvent)).toBe(true);
    expect(takeSuppressedButtonClick(event.nativeEvent)).toBe(false);
  });

  it('does not claim first presses, Space release, arrow repeats, protected composition, or earlier decisions', () => {
    for (const event of [
      buttonKey({ repeat: false }), buttonKey({ key: ' ' }, 'keyup'), buttonKey({ key: 'ArrowDown' }),
      buttonKey({ isComposing: true }), buttonKey({ keyCode: 229 }), buttonKey({ getModifierState: key => key === 'AltGraph' }),
    ]) {
      expect(suppressRepeatedButtonClick(event)).toBe(false);
      expect(event.nativeEvent.defaultPrevented).toBe(false);
      expect(takeSuppressedButtonClick(event.nativeEvent)).toBe(false);
    }
    const prior = buttonKey();
    prior.nativeEvent.preventDefault();
    expect(suppressRepeatedButtonClick(prior)).toBe(false);
    expect(takeSuppressedButtonClick(prior.nativeEvent)).toBe(false);
  });
});

describe('unwrapped native button fallback', () => {
  const ownerDocument = { defaultView: null as object | null };
  class FixtureElement {
    ownerDocument = ownerDocument;
    isContentEditable = false;
    role = 'button';
    matches() { return false; }
  }
  class FixtureButton extends FixtureElement {}
  class FixtureInput extends FixtureElement { constructor(public type: string) { super(); } }
  ownerDocument.defaultView = { HTMLButtonElement: FixtureButton, HTMLInputElement: FixtureInput };
  const nativeTarget = (element: FixtureElement) => element as unknown as Element;

  it.each([new FixtureButton(), ...['button', 'submit', 'reset', 'image'].map(type => new FixtureInput(type))])(
    'vetoes only default repeated clicks on actual native button controls', target => {
      const repeated = buttonKey().nativeEvent;
      expect(suppressRawRepeatedButtonClick(repeated, nativeTarget(target))).toBe(true);
      expect(repeated.defaultPrevented).toBe(true);
      expect(repeated.cancelBubble).toBe(false);
      expect(takeSuppressedButtonClick(repeated)).toBe(false); // this fallback already ran after dispatch
      expect(suppressRawRepeatedButtonClick(buttonKey({ repeat: false }).nativeEvent, nativeTarget(target))).toBe(false);
      expect(suppressRawRepeatedButtonClick(buttonKey({ key: ' ' }, 'keyup').nativeEvent, nativeTarget(target))).toBe(false);
    },
  );

  it('leaves text, ranges, checkbox/radio, role-only descendants, disabled controls and opt-ins alone', () => {
    for (const target of [new FixtureElement(), ...['text', 'range', 'number', 'checkbox', 'radio', 'file'].map(type => new FixtureInput(type)),
      Object.assign(new FixtureButton(), { matches: () => true }), Object.assign(new FixtureButton(), { isContentEditable: true })]) {
      expect(suppressRawRepeatedButtonClick(buttonKey({ key: ' ' }).nativeEvent, nativeTarget(target))).toBe(false);
    }
    const target = nativeTarget(new FixtureButton());
    const optedIn = buttonKey().nativeEvent;
    allowRepeatedButtonClick(optedIn);
    expect(suppressRawRepeatedButtonClick(optedIn, target)).toBe(false);
    expect(optedIn.defaultPrevented).toBe(false);
    expect(suppressRawRepeatedButtonClick(buttonKey().nativeEvent, target)).toBe(true);
  });
});

describe('owned Escape dismissal', () => {
  it('prevents every owned Escape while advancing only the first press', () => {
    const event = { repeat: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() };
    expect(consumeOwnedEscape(event)).toBe(true);
    expect(consumeOwnedEscape({ ...event, repeat: true })).toBe(false);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(event.stopImmediatePropagation).toHaveBeenCalledTimes(2);
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });

  it('also contains Escape from a React-owned target', () => {
    const event = { repeat: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(consumeOwnedEscape(event)).toBe(false);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });
});
