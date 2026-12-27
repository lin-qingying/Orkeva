import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react';
import { create } from 'zustand';
import type { McpServerConfig } from '@orkeva/shared';
import { LoaderCircle, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { disambiguateActionTargets } from '../../components/ui/action-target-names';
import { restoreVisibleFocus } from '../../components/ui/focus-visibility';
import { EditorForm } from '../../components/ui/EditorForm';
import { Input } from '../../components/ui/Input';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import type { McpCatalogSnapshot } from '../../services/mcp-tool-catalog';
import { createMcpCatalogResource } from './mcp-catalog-owner';
import { useMcpConfigStore } from '../../stores/mcp-config-store';
import type { McpServerIntent } from '../../stores/mcp-server-intents';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

type ToolItem = McpCatalogSnapshot['tools'][number];
type McpStatusItem = McpCatalogSnapshot['mcpServers'][number];
const emptyTools: ToolItem[] = [];
const emptyStatuses: McpStatusItem[] = [];
const catalogResource = createMcpCatalogResource({ read: apiClient.listBuiltinTools, reconnect: apiClient.reloadMcpServers });

const CATEGORY_LABELS: Record<ToolItem['category'], { zh: string; en: string }> = {
  filesystem: { zh: '文件系统与导航', en: 'Filesystem & Navigation' },
  search: { zh: '代码读取、搜索与符号', en: 'Read, Search & Symbols' },
  edit: { zh: '精确编辑与补丁', en: 'Precision Editing & Patching' },
  git: { zh: 'Git 版本控制与快照', en: 'Git & Checkpoints' },
  runtime: { zh: '运行、诊断与网络', en: 'Runtime, Project & HTTP' },
  graph: { zh: '画布拓扑操控', en: 'Graph Native' },
  mcp: { zh: '已挂载外部 MCP 工具', en: 'Connected MCP Tools' },
};

const emptyDraft = { name: '', command: '' };
// Draft and in-flight list intents have the same lifetime across settings tabs.
// Completion can clear only the exact submitted draft; remounts cannot erase
// a later edit (or make a duplicate add possible).
const useMcpAddDraft = create<{ draft: typeof emptyDraft; setDraft: (update: SetStateAction<typeof emptyDraft>) => void }>(set => ({
  draft: emptyDraft,
  setDraft: update => set(state=>({draft:typeof update === 'function' ? update(state.draft) : update})),
}));
async function submitMcpIntent(intent: McpServerIntent, refreshDelay: number): Promise<boolean> {
  const finish = catalogResource.beginConfiguration();
  if (!finish) return false;
  let accepted = false;
  try { return accepted = await useMcpConfigStore.getState().patchMcpServers(intent); }
  catch { return false; }
  finally { finish(accepted, refreshDelay); }
}

type Removal = { server: McpServerConfig; index: number };

function nearestNeighbors(servers: readonly McpServerConfig[], index: number): string[] {
  const ids: string[] = [];
  for (let offset = 1; offset < servers.length; offset++) {
    const after = servers[index + offset], before = servers[index - offset];
    if (after) ids.push(after.id);
    if (before) ids.push(before.id);
  }
  return ids;
}

const PERMISSION_CLASS: Record<ToolItem['permission'], string> = {
  read: 'bg-sky-500/12 text-sky-600 dark:text-sky-300',
  write: 'bg-amber-500/12 text-amber-600 dark:text-amber-300',
  execute: 'bg-rose-500/12 text-rose-600 dark:text-rose-300',
  network: 'bg-violet-500/12 text-violet-600 dark:text-violet-300',
  graph: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
};

export function McpSection() {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const settings = useSettingsStore((s) => s.settings);
  const pendingIntents = useMcpConfigStore(s=>s.mcpPending);
  const failures = useMcpConfigStore(s=>s.mcpErrors);
  const addFailed = useMcpConfigStore(s=>s.mcpAddFailed);
  const globalRemoval = pendingIntents.find((intent): intent is Extract<McpServerIntent,{kind:'remove'}> => intent.kind === 'remove');
  const adding = pendingIntents.some(intent => intent.kind === 'add');

  const catalog = useSyncExternalStore(catalogResource.subscribe, catalogResource.getSnapshot, catalogResource.getSnapshot);
  const tools = catalog.snapshot?.tools ?? emptyTools;
  const mcpStatuses = catalog.snapshot?.mcpServers ?? emptyStatuses;
  const reloading = catalog.reconnecting;
  const changingServers = catalog.configurationPending > 0;
  const catalogRegion = useRef<HTMLDivElement>(null);
  const draft = useMcpAddDraft(s=>s.draft);
  const setDraft = useMcpAddDraft(s=>s.setDraft);
  const [removing, setRemoving] = useState<Removal | null>(globalRemoval ?? null);
  const removalInFlight = useRef<Removal | null>(null);
  const serverRows = useRef(new Map<string, HTMLDivElement>());
  const serverList = useRef<HTMLDivElement>(null);
  const addForm = useRef<HTMLFormElement>(null);
  const mounted = useRef(false);
  const mountGeneration = useRef(0);

  useEffect(() => {
    const retire = catalogResource.mount();
    mounted.current = true;
    mountGeneration.current++;
    return () => {
      mounted.current = false;
      retire();
    };
  }, []);

  const handleReloadMcp = async () => {
    if (useMcpConfigStore.getState().mcpPending.length || removalInFlight.current) return;
    const generation = mountGeneration.current;
    const snapshot = await catalogResource.reconnect();
    if (!snapshot || !mounted.current || mountGeneration.current !== generation) return;
    const okCount = snapshot.mcpServers.filter((server) => server.status === 'connected').length;
    notify(isZh ? `MCP 服务已同步（${okCount} 个在线）` : `MCP synced (${okCount} connected)`, { kind: 'info' });
  };

  const groupedTools = useMemo(() => {
    const order: ToolItem['category'][] = [
      'filesystem',
      'search',
      'edit',
      'git',
      'runtime',
      'graph',
      'mcp',
    ];
    return order
      .map((cat) => ({
        category: cat,
        items: tools.filter((item) => item.category === cat),
      }))
      .filter((g) => g.items.length > 0);
  }, [tools]);

  const statusById = useMemo(() => {
    const map = new Map<string, McpStatusItem>();
    for (const s of mcpStatuses) map.set(s.id, s);
    return map;
  }, [mcpStatuses]);

  useLayoutEffect(() => {
    if (globalRemoval) {
      if (!removing || removing.server.id !== globalRemoval.server.id) setRemoving(globalRemoval);
      return;
    }
    if (!removing || removalInFlight.current) return;
    const rows = settings?.mcpServers ?? [];
    if (!rows.some(server => server.id === removing.server.id)) {
      const ghost = serverRows.current.get(removing.server.id);
      const doc = ghost?.ownerDocument;
      if (ghost && doc?.hasFocus() && ghost.contains(doc.activeElement)) {
        const withGhost = rows.slice();
        withGhost.splice(removing.index, 0, removing.server);
        restoreVisibleFocus(...nearestNeighbors(withGhost,removing.index).map(id=>serverRows.current.get(id)), serverList.current, addForm.current);
      }
    }
    setRemoving(null);
  }, [globalRemoval, removing, settings]);

  if (!settings) return null;

  const handleAdd = async () => {
    const current = useSettingsStore.getState();
    if (!current.settings || useMcpConfigStore.getState().mcpPending.some(item=>item.kind !== 'toggle') || removalInFlight.current) return;
    const submitted = useMcpAddDraft.getState().draft;
    const name = submitted.name.trim(), command = submitted.command.trim();
    if (!name || !command) return;
    const server: McpServerConfig = {
      id: 'mcp_' + crypto.randomUUID(), name, command, args: [], env: {}, enabled: true,
    };
    if (await submitMcpIntent({kind:'add', server},900)) {
      // Clear the submitted pair only, even across a view remount.
      setDraft(latest=>latest === submitted ? emptyDraft : latest);
    }
  };

  const changeServers = (server: McpServerConfig, enabled: boolean) => {
    if (useMcpConfigStore.getState().mcpPending.some(item=>item.kind !== 'toggle') || removalInFlight.current) return;
    void submitMcpIntent({kind:'toggle', server, enabled},900);
  };

  const removeServer = async (id: string, opener: HTMLButtonElement) => {
    const current = useSettingsStore.getState();
    if (useMcpConfigStore.getState().mcpPending.some(item=>item.kind !== 'toggle') || removalInFlight.current) return;
    const servers = current.settings?.mcpServers;
    const index = servers?.findIndex(server => server.id === id) ?? -1;
    const server = servers?.[index];
    if (!servers || !server) return;
    const removal = {server,index};
    const ownedFocus = opener.ownerDocument.activeElement === opener;
    removalInFlight.current = removal;
    setRemoving(removal);
    try {
      const accepted = await submitMcpIntent({kind:'remove', ...removal},600);
      if (!mounted.current) return;
      if (accepted) {
        const doc = opener.ownerDocument;
        if (ownedFocus && doc.hasFocus() && doc.activeElement === opener) {
          const neighbors = nearestNeighbors(servers, index);
          // Move before removing the still-focused button. A neutral named row
          // won't turn a held Enter into another removal.
          restoreVisibleFocus(...neighbors.map(id => serverRows.current.get(id)), serverList.current, addForm.current);
        }
      }
    } finally {
      removalInFlight.current = null;
      if (mounted.current) setRemoving(null);
    }
  };

  // The settings store removes optimistically. Keep the same actionable DOM
  // row until acknowledgement so rejection or a slower response cannot lose focus.
  const pending = removalInFlight.current ?? removing ?? globalRemoval;
  const servers = settings.mcpServers.slice();
  if (pending && !servers.some(server => server.id === pending.server.id)) {
    servers.splice(pending.index, 0, pending.server);
  }
  const serverNames = disambiguateActionTargets(servers.map(server => server.name), {
    unnamed: number => t('mcp.unnamedServer', { number }),
    duplicate: (name, number) => t('mcp.numberedServer', { name, number }),
  });
  const addTitle = isZh ? '添加外部 MCP 服务 (Stdio)' : 'Add External MCP Server (Stdio)';

  return (
    <div className="space-y-6">
      {/* Live Built-in + MCP Tools Catalog */}
      <SectionCard
        title={
          catalog.snapshot
            ? (isZh ? `可用工程工具集（${tools.length} 个已就绪）` : `Available Engineering Tools (${tools.length} ready)`)
            : (isZh ? '可用工程工具集' : 'Available Engineering Tools')
        }
      >
        <div ref={catalogRegion} role="region" aria-label={isZh ? '工程工具列表' : 'Engineering tool catalog'} tabIndex={-1}
          className="space-y-4 p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]">
          {(catalog.phase === 'idle' || catalog.phase === 'loading') && <p role="status" className="text-xs text-[var(--text-secondary)]">
            {catalog.snapshot ? (isZh ? '正在刷新工具列表…' : 'Refreshing tool catalog…') : (isZh ? '正在加载工具列表…' : 'Loading tool catalog…')}
          </p>}
          {catalog.phase === 'error' && <div className="flex flex-wrap items-center gap-2 text-xs">
            <span role="alert" className="text-rose-600 dark:text-rose-300">
              {catalog.failure === 'reconnect'
                ? (isZh ? '无法确认 MCP 重新连接结果。' : 'Could not confirm the MCP reconnect.')
                : (isZh ? '无法加载工具列表。' : 'Could not load the tool catalog.')}
              {catalog.snapshot && (isZh ? ' 已保留上次确认的工具和状态。' : ' Showing the last confirmed tools and status.')}
            </span>
            <ActionButton label={isZh ? '重试工具列表' : 'Retry tool catalog'} variant="ghost" size="xs" touchTarget="comfortable"
              disabled={reloading} onClick={event => {
                if (event.currentTarget.ownerDocument.activeElement === event.currentTarget) catalogRegion.current?.focus({ preventScroll: true });
                void catalogResource.read();
              }} />
          </div>}
          {groupedTools.map((group) => (
            <div key={group.category} className="space-y-1.5">
              <div className="text-ui-11px font-medium text-[var(--text-muted)]">
                {isZh ? CATEGORY_LABELS[group.category].zh : CATEGORY_LABELS[group.category].en}
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {group.items.map((tool) => (
                  <div
                    key={tool.name}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-ui-11-5px font-medium text-[var(--text-primary)]">
                        {tool.name}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.2 font-mono text-ui-9-5px ${
                          PERMISSION_CLASS[tool.permission]
                        }`}
                      >
                        {tool.source === 'mcp' ? `MCP` : tool.permission}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-ui-11px leading-relaxed text-[var(--text-muted)]">
                      {isZh ? tool.descriptionZh : tool.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </SectionCard>

      {/* External MCP Servers */}
      <SectionCard title={addTitle}>
        <EditorForm ref={addForm} tabIndex={-1} aria-label={addTitle} aria-busy={adding} className="space-y-2 p-4"
          onSubmit={event => {
            event.preventDefault();
            void handleAdd();
          }}>
          <div className="flex flex-wrap items-end gap-2">
            <FieldRow layout="stacked" label={isZh ? '服务名称' : 'Server name'} className="w-40 max-w-full" control={
              <Input
                value={draft.name}
                onChange={event => {
                  const name = event.target.value;
                  setDraft(current => current.name === name ? current : { ...current, name });
                }}
              />
            } />
            <FieldRow layout="stacked" label={isZh ? '启动命令' : 'Command'} className="flex-1 basis-60" control={
              <Input
                mono
                value={draft.command}
                onChange={event => {
                  const command = event.target.value;
                  setDraft(current => current.command === command ? current : { ...current, command });
                }}
                placeholder="npx -y @modelcontextprotocol/server-..."
              />
            } />
            <ActionButton label={t('common.add')} icon={<Plus aria-hidden="true" className="h-3.5 w-3.5" />}
              type="submit"
              variant="primary"
              size="sm"
              disabled={reloading || adding || Boolean(pending) || !draft.name.trim() || !draft.command.trim()} />
          </div>
          {addFailed && <p role="alert" className="text-ui-12px text-rose-600 dark:text-rose-300">
            {isZh ? '无法添加 MCP 服务，已保留填写内容。请重试。' : 'Could not add the MCP server. Your draft was kept. Try again.'}
          </p>}
        </EditorForm>
      </SectionCard>

      <SectionCard
        title={
          isZh
            ? `已挂载外部服务（${servers.length}）`
            : `Configured MCP Servers (${servers.length})`
        }
        action={
          servers.length > 0 ? (
            <ActionButton label={isZh ? '重新连接' : 'Reconnect'} icon={<RefreshCw className={`h-3 w-3 ${reloading ? 'animate-spin' : ''}`} />}
              variant="secondary"
              size="xs"
              disabled={reloading || changingServers || adding || Boolean(pending)}
              onClick={() => void handleReloadMcp()} />
          ) : undefined
        }
      >
        <div ref={serverList} tabIndex={-1} role="region" aria-label={t('mcp.configuredServers')}
          className="divide-y divide-[var(--border-subtle)] focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
          {servers.length === 0 ? (
            <div className="px-4 py-8 text-center text-ui-12px text-[var(--text-muted)]">
              {isZh
                ? '尚未挂载外部 MCP 服务。挂载后执行节点可直接调用其提供的工具。'
                : 'No external MCP servers configured yet.'}
            </div>
          ) : (
            servers.map((s, index) => {
              const name = serverNames[index]!;
              const pendingRow = pending?.server.id === s.id;
              const st = statusById.get(s.id);
              const badge = !s.enabled
                ? { label: isZh ? '已停用' : 'Disabled', cls: 'bg-[var(--bg-elevated)] text-[var(--text-muted)]' }
                : st?.status === 'connected'
                  ? {
                      label: isZh ? `已连接 · ${st.toolCount} 工具` : `Connected · ${st.toolCount} tools`,
                      cls: 'bg-emerald-500/12 text-emerald-500',
                    }
                  : st?.status === 'connecting'
                    ? { label: isZh ? '连接中…' : 'Connecting…', cls: 'bg-sky-500/12 text-sky-500' }
                    : st?.status === 'error'
                      ? { label: isZh ? '连接失败' : 'Error', cls: 'bg-rose-500/12 text-rose-500' }
                      : st?.status === 'disconnected'
                        ? { label: isZh ? '未连接' : 'Disconnected', cls: 'bg-[var(--bg-elevated)] text-[var(--text-muted)]' }
                        : { label: isZh ? '状态未确认' : 'Status unknown', cls: 'bg-[var(--bg-elevated)] text-[var(--text-muted)]' };

              return (
                <div key={s.id} role="group" aria-label={name} tabIndex={-1}
                  ref={row => {
                    if (row) serverRows.current.set(s.id, row);
                    else serverRows.current.delete(s.id);
                  }}
                  className="flex items-center justify-between gap-3 px-4 py-3 focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-ui-12-5px font-medium text-[var(--text-primary)]">{s.name}</span>
                      <span className={`rounded px-1.5 py-0.5 font-mono text-ui-10px ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-ui-11px text-[var(--text-muted)]">
                      {s.command}
                    </div>
                    {failures[s.id] === 'toggle' && (
                      <p role="alert" className="mt-1 text-ui-11px text-rose-600 dark:text-rose-300">
                        {isZh ? '无法更改 MCP 服务状态，请重试。' : 'Could not change the MCP server. Try again.'}
                      </p>
                    )}
                    {pendingIntents.some(item=>item.kind === 'toggle' && item.server.id === s.id) && (
                      <p role="status" className="text-ui-11px text-[var(--text-muted)]">
                        {isZh ? '正在保存状态…' : 'Saving server state…'}
                      </p>
                    )}
                    {st?.error && (
                      <div className="mt-1 truncate text-ui-11px text-rose-500">{st.error}</div>
                    )}
                    {failures[s.id] === 'remove' && (
                      <p role="alert" className="mt-1 text-ui-11px text-rose-600 dark:text-rose-300">{t('mcp.removeServerFailed')}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    <Switch
                      aria-label={t('mcp.enableServer', { name })}
                      checked={s.enabled}
                      disabled={reloading || adding || Boolean(pending)}
                      onChange={enabled => changeServers(s, enabled)}
                    />
                    <IconButton size="auto" tone="danger" label={t('mcp.removeServer')}
                      aria-label={t('mcp.removeServerTarget', { name })}
                      icon={pendingRow ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      aria-busy={pendingRow || undefined}
                      aria-disabled={pendingRow || undefined}
                      disabled={reloading || adding || (Boolean(pending) && !pendingRow)}
                      onClick={event => void removeServer(s.id, event.currentTarget)}
                      className="rounded p-1" />
                    {pendingRow && <span role="status" className="sr-only">{t('mcp.removingServer')}</span>}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </SectionCard>
    </div>
  );
}
