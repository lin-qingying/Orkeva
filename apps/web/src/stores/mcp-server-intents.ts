import { McpServerConfigSchema, type McpServerConfig } from '@orkeva/shared';

export type McpServerIntent =
  | { kind: 'add'; server: McpServerConfig }
  | { kind: 'toggle'; server: McpServerConfig; enabled: boolean }
  | { kind: 'remove'; server: McpServerConfig; index: number };

const sameValues = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);
const sameEnv = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key=>Object.hasOwn(b,key) && a[key] === b[key]);

/** ID plus the exact configuration of the target (its enabled leaf may have
 * changed in another accepted write). Never retarget a replaced/ambiguous ID. */
function sameTarget(a: McpServerConfig, b: McpServerConfig): boolean {
  return a.id === b.id && a.name === b.name && a.command === b.command &&
    sameValues(a.args,b.args) && sameEnv(a.env,b.env);
}

/** Never derive a queued mutation from an optimistic replacement array. */
export function applyMcpServerIntent(confirmed: readonly McpServerConfig[], intent: McpServerIntent): McpServerConfig[] | null {
  const matches = confirmed.filter(server => server.id === intent.server.id);
  if (intent.kind === 'add') return matches.length ? null : [...confirmed, intent.server];
  if (matches.length !== 1 || !sameTarget(matches[0]!, intent.server)) return null;
  if (intent.kind === 'remove') return confirmed.filter(server => server.id !== intent.server.id);
  return confirmed.map(server => server.id === intent.server.id ? { ...server, enabled: intent.enabled } : server);
}

export function projectMcpServerIntents(confirmed: readonly McpServerConfig[], pending: Iterable<McpServerIntent>): McpServerConfig[] {
  let projected = [...confirmed];
  for (const intent of pending) projected = applyMcpServerIntent(projected, intent) ?? projected;
  return projected;
}

export function sameMcpServers(a: readonly McpServerConfig[], b: readonly McpServerConfig[]): boolean {
  return a.length === b.length && a.every((server,index) => !!b[index] && sameTarget(server,b[index]!) && server.enabled === b[index]!.enabled);
}

/** A 200 with omitted/defaulted fields is not confirmation of a full-array
 * write, especially the enabled leaf. Accept an explicit authoritative list. */
export function readMcpServerReceipt(raw: unknown): McpServerConfig[] | undefined {
  if (!Array.isArray(raw)) return;
  const keys = Object.keys(McpServerConfigSchema.shape);
  if (raw.some(item => !item || typeof item !== 'object' || keys.some(key=>!Object.hasOwn(item,key)))) return;
  const parsed = McpServerConfigSchema.array().safeParse(raw);
  return parsed.success && new Set(parsed.data.map(server=>server.id)).size === parsed.data.length ? parsed.data : undefined;
}
