// Read the same settings in the Node entry point and the Vite proxy. The browser
// itself always uses relative URLs, never a baked-in backend address.
export function localPorts(env: Record<string, string | undefined>, dev: boolean) {
  function port(key: string, fallback: number): number {
    const raw = env[key] ?? String(fallback);
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
      throw new Error(`${key} must be an integer between 1 and 65535`);
    }
    return Number(raw);
  }

  const api = port('PORT', 3210);
  const web = dev ? port('ORKEVA_WEB_PORT', 5173) : api;
  if (dev && api === web) throw new Error('PORT and ORKEVA_WEB_PORT must differ in development');
  return { api, web };
}
