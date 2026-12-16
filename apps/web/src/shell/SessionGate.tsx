import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import {
  hasLocalSession,
  onSessionExpired,
  pairLocally,
  restartForPairing,
  sessionFetch,
} from '../services/local-session';
import { useLayoutStore } from '../stores/layoutStore';
import { useI18n } from '../subsystems/i18n';

export function SessionGate({ children }: { children: ReactNode }) {
  const zh = useI18n().locale === 'zh-CN';
  const [state, setState] = useState<'checking' | 'pair' | 'ready' | 'offline'>(
    hasLocalSession() ? 'checking' : 'pair',
  );
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => onSessionExpired(() => {
    if (state === 'ready') {
      const route = useLayoutStore.getState().route;
      restartForPairing(route.kind === 'task' ? route.taskId : null);
    }
    setState('pair');
  }), [state]);
  useEffect(() => {
    if (state !== 'checking') return;
    const controller = new AbortController();
    void sessionFetch('/api/session', { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) setState(res.ok ? 'ready' : res.status === 401 ? 'pair' : 'offline');
      })
      .catch(() => {
        if (!controller.signal.aborted) setState('offline');
      });
    return () => controller.abort();
  }, [state]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    event.currentTarget.reset();
    setBusy(true);
    setInvalid(false);
    try {
      if (/^[\w-]{32}$/.test(code) && await pairLocally(code)) setState('ready');
      else setInvalid(true);
    } catch {
      setState('offline');
    } finally {
      setBusy(false);
    }
  };

  if (state === 'ready') return children;
  return (
    <main className="grid h-dvh place-items-center overflow-auto bg-[var(--bg-app)] p-5 text-[var(--text-primary)]">
      <section className="w-full max-w-md rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-6 shadow-lg">
        <h1 className="mb-3 text-lg font-semibold">{zh ? '连接本机 Orkeva' : 'Connect to local Orkeva'}</h1>
        {state === 'checking' && <p role="status">{zh ? '正在连接…' : 'Connecting…'}</p>}
        {state === 'offline' && (
          <div role="alert" className="space-y-4 text-sm">
            <p>{zh ? '连接失败。确认服务正在运行，并使用启动终端显示的地址。'
              : 'Check that the server is running and that you opened the address printed at startup.'}</p>
            <Button variant="primary" onClick={() => setState(hasLocalSession() ? 'checking' : 'pair')}>
              {zh ? '重试' : 'Retry'}
            </Button>
          </div>
        )}
        {state === 'pair' && (
          <form onSubmit={submit} autoComplete="off" className="space-y-4 text-sm">
            <p className="leading-relaxed text-[var(--text-secondary)]">
              {zh ? '在服务启动终端找到 pairing code file，打开该文件并复制配对码。每次使用或 10 分钟后会自动更新。'
                : 'Open the pairing code file shown in the server terminal. Copy the current code. It changes after each use or 10 minutes.'}
            </p>
            <div className="space-y-2">
              <label htmlFor="local-code">{zh ? '本机配对码' : 'Local pairing code'}</label>
              <Input id="local-code" name="code" type="password" autoComplete="off" required mono disabled={busy} />
            </div>
            {invalid && (
              <p role="alert" className="text-rose-400">
                {zh ? '配对码无效或已过期。请重新打开当前服务的配对文件。'
                  : 'Invalid or expired code. Reopen the file for the current server.'}
              </p>
            )}
            <Button type="submit" size="md" variant="primary" disabled={busy}>
              {zh ? '连接工作台' : 'Connect'}
            </Button>
          </form>
        )}
      </section>
    </main>
  );
}
