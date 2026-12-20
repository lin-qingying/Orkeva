import { isBareTapKeyEvent, tapComboForCount, tapKeyToken } from './registry';

/**
 * Recognizes N-tap gestures on any bare key: double-tap, triple-tap, quadruple-tap…
 * (IDEA-style double Shift generalized to any count and any key).
 *
 * A gesture only fires once the burst is complete. When `shouldWaitForMore` says
 * no higher tap count is bound on that key, the gesture fires immediately on the
 * triggering keydown (zero latency); otherwise it waits until the interval after
 * the last tap and then emits the highest count the user tapped.
 */
export const TAP_INTERVAL_MS = 400;

export interface TapKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
}

export interface MultiTapOptions {
  intervalMs?: number;
  /** Also emit a single bare key tap (for recording single-key shortcuts). */
  emitSingleTap?: boolean;
  /** Return true to hold count N and wait for N+1 taps before firing. */
  shouldWaitForMore?: (keyToken: string, count: number) => boolean;
  /** Called for gestures that fire after the burst interval (never during handleKeyDown). */
  onGesture: (combo: string, count: number, keyToken: string) => void;
}

export class MultiTapDetector {
  private readonly intervalMs: number;
  private readonly emitSingleTap: boolean;
  private keyToken: string | null = null;
  private count = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: MultiTapOptions) {
    this.intervalMs = options.intervalMs ?? TAP_INTERVAL_MS;
    this.emitSingleTap = options.emitSingleTap ?? false;
  }

  reset(): void {
    this.clearTimer();
    this.keyToken = null;
    this.count = 0;
  }

  /**
   * Feeds one keydown. Returns the gesture combo when it fires immediately on
   * this press; returns null when waiting or when the key is not a bare tap.
   */
  handleKeyDown(e: TapKeyEvent, _now?: number): string | null {
    if (e.repeat) return null;
    if (!isBareTapKeyEvent(e)) {
      this.reset();
      return null;
    }
    const token = tapKeyToken(e.key);
    if (!token) {
      this.reset();
      return null;
    }
    if (token === this.keyToken) {
      this.count += 1;
    } else {
      // Switching keys ends the previous burst (it may have been waiting for more taps).
      this.finishBurst();
      this.keyToken = token;
      this.count = 1;
    }

    if (this.count >= 2 && !this.options.shouldWaitForMore?.(token, this.count)) {
      const combo = tapComboForCount(this.count, token);
      this.clearState();
      return combo;
    }

    this.scheduleFlush();
    return null;
  }

  /** Ends the current burst now, firing its gesture if it qualifies. */
  flush(): void {
    this.finishBurst();
  }

  private finishBurst(): void {
    const token = this.keyToken;
    const count = this.count;
    this.clearState();
    if (!token || count === 0) return;
    if (count === 1) {
      // Bare modifier taps alone are not a shortcut; only emit single taps for real keys.
      if (this.emitSingleTap && token !== 'Shift') this.options.onGesture(token, 1, token);
      return;
    }
    this.options.onGesture(tapComboForCount(count, token), count, token);
  }

  private scheduleFlush(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.finishBurst();
    }, this.intervalMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private clearState(): void {
    this.clearTimer();
    this.keyToken = null;
    this.count = 0;
  }
}
