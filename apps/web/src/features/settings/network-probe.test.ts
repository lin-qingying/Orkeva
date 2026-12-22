import { NetworkSettingsSchema, type NetworkProbeResult } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createNetworkProbe, defaultNetworkProbeTarget, idleNetworkProbe, networkProbeInput, summarizeNetworkProbe,
} from './network-probe';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { resolve, reject, promise };
}
const network = NetworkSettingsSchema.parse({ proxyMode: 'manual', proxyUrl: 'http://127.0.0.1:7900' });
const reply: NetworkProbeResult = {
  ok: true, targetUrl: 'http://secret-echo.test/not-reportable', effectiveProxy: null, latencyMs: 4,
  statusCode: 204, message: 'HTTP 204 and not for display',
};
function fixture() {
  let input: ReturnType<typeof networkProbeInput> | null = networkProbeInput('', network);
  const execute = vi.fn<(_: NonNullable<typeof input>) => Promise<NetworkProbeResult>>();
  const onView = vi.fn();
  const probe = createNetworkProbe({ read: () => input, execute, onView });
  return { ...probe, execute, onView, setInputs: (next: typeof input) => { input = next; probe.sync(); } };
}

describe('visit-scoped Network connectivity probe', () => {
  it('does not send requests on mount, edit or passive synchronization; explicit run snapshots full existing payload once', async () => {
    const f = fixture();
    const unmount = f.mount();
    expect(f.execute).not.toHaveBeenCalled();
    const request = deferred<NetworkProbeResult>();
    f.execute.mockReturnValueOnce(request.promise);
    const first = f.run();
    await f.run();
    expect(f.execute).toHaveBeenCalledExactlyOnceWith({ targetUrl: defaultNetworkProbeTarget, network });
    request.resolve(reply);
    await first;
    expect(f.onView).toHaveBeenLastCalledWith({ phase: 'result',
      summary: { ok: true, origin: 'https://api.openai.com', httpStatus: 204, latencyMs: 4, proxyOrigin: null } });
    f.setInputs(networkProbeInput('https://next.test/path?q=private', network));
    expect(f.onView).toHaveBeenLastCalledWith(idleNetworkProbe);
    expect(f.execute).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('cannot revive an A→B→A pending result and does not clobber a newer explicit run', async () => {
    const f = fixture();
    f.mount();
    const old = deferred<NetworkProbeResult>(), current = deferred<NetworkProbeResult>();
    f.execute.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const a = f.run();
    f.setInputs(networkProbeInput('https://next.test/path?q=private', network));
    f.setInputs(networkProbeInput('', network));
    const b = f.run();
    current.resolve({ ...reply, statusCode: 206 });
    await b;
    old.resolve(reply);
    await a;
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.onView.mock.calls.filter(([view]) => view.phase === 'result')).toHaveLength(1);
    expect(f.onView).toHaveBeenLastCalledWith(expect.objectContaining({ summary: expect.objectContaining({ httpStatus: 206 }) }));
  });

  it.each(['proxyMode', 'proxyUrl', 'noProxy', 'defaultTimeoutMs', 'maxRetries', 'tlsSkipVerify'] as const)(
    'silences stale failure even if sent setting %s returns to its old value', async key => {
      const f = fixture();
      f.mount();
      const old = deferred<NetworkProbeResult>();
      f.execute.mockReturnValueOnce(old.promise);
      const pending = f.run();
      const alternate = { proxyMode: 'direct', proxyUrl: 'http://127.0.0.1:9999', noProxy: 'next.test',
        defaultTimeoutMs: 70000, maxRetries: 5, tlsSkipVerify: true } as const;
      f.setInputs(networkProbeInput('', { ...network, [key]: alternate[key] }));
      f.setInputs(networkProbeInput('', network));
      old.reject(new Error('private transport detail'));
      await pending;
      expect(f.onView.mock.calls.map(([view]) => view.phase)).toEqual(['pending', 'idle']);
      expect(f.execute).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a later request after leave/reopen, and gives current error via the safe projection', async () => {
    const f = fixture();
    const unmount = f.mount();
    const old = deferred<NetworkProbeResult>(), next = deferred<NetworkProbeResult>();
    f.execute.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const previous = f.run();
    unmount();
    f.mount();
    const current = f.run();
    old.resolve(reply);
    await previous;
    expect(f.onView).toHaveBeenLastCalledWith({ phase: 'pending' });
    next.reject(new Error('secret URL'));
    await current;
    expect(f.onView).toHaveBeenLastCalledWith({ phase: 'result',
      summary: { ok: false, origin: 'https://api.openai.com', httpStatus: undefined, latencyMs: undefined, proxyOrigin: undefined } });
  });

  it('keeps the exact sent path/query but never renders URL userinfo, path, query, fragment, or response strings', () => {
    const supplied = 'HTTPS://original:original-pass@Target.TEST:443/secret-path?token=hidden#fragment';
    const input = networkProbeInput('  ' + supplied + '  ', network);
    expect(input.targetUrl).toBe(supplied);
    expect(summarizeNetworkProbe(input, { ...reply, effectiveProxy: 'http://alice:private@proxy.test/credentials?key=123' })).toEqual({
      ok: true, origin: 'https://target.test', proxyOrigin: 'http://proxy.test', httpStatus: 204, latencyMs: 4,
    });
    expect(summarizeNetworkProbe(input, { ...reply, effectiveProxy: 'not a real URL Secret', statusCode: 900, latencyMs: -1 })).toEqual({
      ok: true, origin: 'https://target.test', proxyOrigin: undefined, httpStatus: undefined, latencyMs: undefined,
    });
  });
});
