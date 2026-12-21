import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseSystemFiles } from './system-provider';
import type { OpenFilesChoiceRequest } from './types';

class FakeInput extends EventTarget {
  type = '';
  multiple = false;
  accept = '';
  hidden = false;
  tabIndex = 0;
  files: File[] | null = null;
  oncancel: (() => void) | null | undefined = null;
  click = vi.fn();
  remove = vi.fn();
  setAttribute = vi.fn();
}
function fixture({ nativeCancel = true } = {}) {
  const input = new FakeInput();
  if (!nativeCancel) Reflect.deleteProperty(input, 'oncancel');
  const win = Object.assign(new EventTarget(), {
    setTimeout: (fn: () => void, wait: number) => setTimeout(fn, wait),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  });
  const doc = Object.assign(new EventTarget(), {
    hidden: false, defaultView: win, body: { appendChild: vi.fn() }, createElement: vi.fn(() => input),
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', { userActivation: { isActive: true } });
  return { doc, input, win };
}
const request: OpenFilesChoiceRequest = { kind: 'open-files', accept: ['image/*', '.txt'], multiple: true };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('System browser file input', () => {
  it('opens immediately for user activation and returns the exact selected File objects once', async () => {
    const { doc, input } = fixture();
    const choice = chooseSystemFiles(request);
    expect(doc.body.appendChild).toHaveBeenCalledExactlyOnceWith(input);
    expect(input.click).toHaveBeenCalledOnce();
    expect(input.type).toBe('file');
    expect(input.multiple).toBe(true);
    expect(input.accept).toBe('image/*,.txt');
    const first = new File(['text'], '中文.txt', { type: 'text/plain' });
    const second = new File(['image'], 'diagram.png', { type: 'image/png' });
    input.files = [first, second];
    input.dispatchEvent(new Event('change'));
    input.dispatchEvent(new Event('change'));
    await expect(choice).resolves.toEqual({ status: 'selected', files: [first, second] });
    expect(input.remove).toHaveBeenCalledOnce();
    const result = await choice;
    if (result.status === 'selected') {
      expect(result.files[0]).toBe(first);
      expect(result).not.toHaveProperty('path');
    }
  });

  it('distinguishes native cancellation and discards events after abort', async () => {
    const { input } = fixture();
    const choice = chooseSystemFiles(request);
    input.dispatchEvent(new Event('cancel'));
    await expect(choice).resolves.toEqual({ status: 'cancelled' });
    expect(input.remove).toHaveBeenCalledOnce();

    const later = fixture();
    const controller = new AbortController();
    const pending = chooseSystemFiles(request, controller.signal);
    controller.abort();
    later.input.files = [new File(['stale'], 'stale.txt')];
    later.input.dispatchEvent(new Event('change'));
    await expect(pending).resolves.toEqual({ status: 'cancelled' });
    expect(later.input.remove).toHaveBeenCalledOnce();
  });

  it('does not click or leave a node when activation is missing, stale, or the input fails', async () => {
    const { input } = fixture();
    vi.stubGlobal('navigator', { userActivation: { isActive: false } });
    await expect(chooseSystemFiles(request)).resolves.toEqual({ status: 'error', reason: 'unavailable' });
    const next = fixture();
    await expect(chooseSystemFiles(request, AbortSignal.abort())).resolves.toEqual({ status: 'cancelled' });
    expect(input.click).not.toHaveBeenCalled();
    expect(next.input.click).not.toHaveBeenCalled();
    next.input.click.mockImplementation(() => { throw new DOMException('denied', 'NotAllowedError'); });
    await expect(chooseSystemFiles(request)).resolves.toEqual({ status: 'error', reason: 'unavailable' });
    expect(next.input.remove).toHaveBeenCalledOnce();
  });

  it('never silently truncates a browser selection that exceeds the permitted count', async () => {
    const { input } = fixture();
    const one = chooseSystemFiles({ ...request, multiple: false });
    input.files = [new File([], 'a'), new File([], 'b')];
    input.dispatchEvent(new Event('change'));
    await expect(one).resolves.toEqual({ status: 'error', reason: 'invalid-selection' });
    const many = fixture();
    const pending = chooseSystemFiles(request);
    many.input.files = Array.from({ length: 257 }, () => new File([], 'a'));
    many.input.dispatchEvent(new Event('change'));
    await expect(pending).resolves.toEqual({ status: 'error', reason: 'too-many' });
  });

  it('allows a delayed native change ahead of the older-browser focus fallback', async () => {
    vi.useFakeTimers();
    const { input, win } = fixture({ nativeCancel: false });
    const choice = chooseSystemFiles(request);
    win.dispatchEvent(new Event('blur'));
    win.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(300);
    const file = new File([], 'result.txt');
    input.files = [file];
    input.dispatchEvent(new Event('change'));
    vi.runAllTimers();
    await expect(choice).resolves.toEqual({ status: 'selected', files: [file] });
    expect(input.remove).toHaveBeenCalledOnce();
  });
});
