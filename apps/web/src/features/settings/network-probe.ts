import { networkDiagnosticOrigin, type NetworkProbeResult, type NetworkSettings } from '@orkeva/shared';

export const defaultNetworkProbeTarget = 'https://api.openai.com';

type ProbeInput = Readonly<{ targetUrl: string; network: Readonly<NetworkSettings> }>;
type ProbeSummary = {
  ok: boolean;
  origin?: string | undefined;
  httpStatus?: number | undefined;
  latencyMs?: number | undefined;
  proxyOrigin?: string | null | undefined;
};
export type NetworkProbeView =
  | { phase: 'idle' }
  | { phase: 'pending' }
  | { phase: 'result'; summary: ProbeSummary };

export const idleNetworkProbe: NetworkProbeView = { phase: 'idle' };

export function networkProbeInput(target: string, network: NetworkSettings): ProbeInput {
  // Keep the existing request semantics: a blank target uses the default,
  // and the full supplied path/query still reaches the actual probe.
  return { targetUrl: target.trim() || defaultNetworkProbeTarget, network: { ...network } };
}

function sameInput(a: ProbeInput | null, b: ProbeInput | null): boolean {
  return a === b || (!!a && !!b && a.targetUrl === b.targetUrl &&
    a.network.proxyMode === b.network.proxyMode && a.network.proxyUrl === b.network.proxyUrl &&
    a.network.noProxy === b.network.noProxy && a.network.defaultTimeoutMs === b.network.defaultTimeoutMs &&
    a.network.maxRetries === b.network.maxRetries && a.network.tlsSkipVerify === b.network.tlsSkipVerify);
}

function reportableOrigin(raw: string) {
  const origin = networkDiagnosticOrigin(raw);
  return origin && origin !== '[invalid URL]' ? origin : undefined;
}

/** Never render a backend message or echoed target. Only fixed text and sanitized fields leave this boundary. */
export function summarizeNetworkProbe(input: ProbeInput, result?: NetworkProbeResult): ProbeSummary {
  const status = result?.statusCode;
  const latency = result?.latencyMs;
  return {
    ok: result?.ok === true,
    origin: reportableOrigin(input.targetUrl),
    httpStatus: result?.ok === true && typeof status === 'number' && Number.isInteger(status) &&
      status >= 100 && status <= 599 ? status : undefined,
    latencyMs: typeof latency === 'number' && Number.isSafeInteger(latency) && latency >= 0 ? latency : undefined,
    proxyOrigin: result?.effectiveProxy === null ? null
      : typeof result?.effectiveProxy === 'string' ? reportableOrigin(result.effectiveProxy) : undefined,
  };
}

export function createNetworkProbe({
  read, execute, onView,
}: {
  read: () => ProbeInput | null;
  execute: (input: ProbeInput) => Promise<NetworkProbeResult>;
  onView: (view: NetworkProbeView) => void;
}) {
  let active = false;
  let input: ProbeInput | null = null;
  let view = idleNetworkProbe;
  let generation = 0;

  function set(next: NetworkProbeView) {
    if (view === next) return;
    view = next;
    onView(next);
  }

  function sync() {
    if (!active) return;
    const next = read();
    if (sameInput(input, next)) return;
    input = next;
    generation++;
    set(idleNetworkProbe);
  }

  function mount() {
    active = true;
    sync();
    return () => {
      active = false;
      input = null;
      generation++;
      view = idleNetworkProbe;
    };
  }

  async function run() {
    if (!active) return;
    sync();
    if (!input || view.phase === 'pending') return;
    const request = input;
    const opening = ++generation;
    set({ phase: 'pending' });
    let result: NetworkProbeResult | undefined;
    try {
      result = await execute(request);
    } catch {
      // Raw errors may contain sensitive endpoints or credentials.
    }
    sync();
    if (!active || generation !== opening) return;
    set({ phase: 'result', summary: summarizeNetworkProbe(request, result) });
  }

  return { mount, sync, run };
}
