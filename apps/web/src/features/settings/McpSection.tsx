import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { McpServerConfig } from '@orkeva/shared';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { EditorForm } from '../../components/ui/EditorForm';
import { Input } from '../../components/ui/Input';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

interface ToolItem {
  name: string;
  category: 'filesystem' | 'search' | 'edit' | 'git' | 'runtime' | 'graph' | 'mcp';
  permission: 'read' | 'write' | 'execute' | 'network' | 'graph';
  description: string;
  descriptionZh: string;
  source?: 'builtin' | 'mcp';
  serverName?: string;
}

interface McpStatusItem {
  id: string;
  name: string;
  enabled: boolean;
  status: 'connected' | 'connecting' | 'disconnected' | 'error';
  toolCount: number;
  tools: string[];
  error?: string;
}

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
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [tools, setTools] = useState<ToolItem[]>([]);
  const [mcpStatuses, setMcpStatuses] = useState<McpStatusItem[]>([]);
  const [reloading, setReloading] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [adding, setAdding] = useState(false);
  const [addFailed, setAddFailed] = useState(false);
  const addInFlight = useRef(false);
  const mounted = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, []);

  const refreshTools = useCallback(() => {
    void apiClient
      .listBuiltinTools()
      .then((res) => {
        setTools(res.tools);
        if (res.mcpServers) setMcpStatuses(res.mcpServers);
      })
      .catch(() => {});
  }, []);

  const scheduleRefresh = useCallback(
    (ms: number) => {
      if (!mounted.current) return;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        refreshTools();
      }, ms);
    },
    [refreshTools],
  );

  useEffect(() => {
    refreshTools();
  }, [refreshTools]);

  const handleReloadMcp = async () => {
    if (addInFlight.current) return;
    setReloading(true);
    try {
      const res = await apiClient.reloadMcpServers();
      setTools(res.tools);
      setMcpStatuses(res.mcpServers);
      const okCount = res.mcpServers.filter((s) => s.status === 'connected').length;
      notify(
        isZh ? `MCP 服务已同步（${okCount} 个在线）` : `MCP synced (${okCount} connected)`,
        { kind: 'info' },
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to reload MCP', { kind: 'error' });
    } finally {
      setReloading(false);
    }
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

  if (!settings) return null;

  const handleAdd = async () => {
    if (addInFlight.current) return;
    const current = useSettingsStore.getState().settings;
    const submitted = draft;
    const name = submitted.name.trim();
    const command = submitted.command.trim();
    if (!current || !name || !command) return;
    addInFlight.current = true;
    setAdding(true);
    setAddFailed(false);
    const server: McpServerConfig = {
      id: `mcp_${Date.now().toString(36)}`,
      name,
      command,
      args: [],
      env: {},
      enabled: true,
    };
    try {
      if (!(await patchSettings({ mcpServers: [...current.mcpServers, server] }))) {
        setAddFailed(true);
        return;
      }
      // Clear the submitted pair only. Edits made during the request form a
      // new draft even if the user typed back to one of the original values.
      setDraft(latest => latest === submitted ? emptyDraft : latest);
      scheduleRefresh(900);
    } catch {
      setAddFailed(true);
    } finally {
      addInFlight.current = false;
      setAdding(false);
    }
  };

  const changeServers = (change: (servers: McpServerConfig[]) => McpServerConfig[], refreshDelay: number) => {
    if (addInFlight.current) return;
    const current = useSettingsStore.getState().settings;
    if (!current) return;
    void patchSettings({ mcpServers: change(current.mcpServers) }).then(accepted => {
      if (accepted) scheduleRefresh(refreshDelay);
    });
  };
  const addTitle = isZh ? '添加外部 MCP 服务 (Stdio)' : 'Add External MCP Server (Stdio)';

  return (
    <div className="space-y-6">
      {/* Live Built-in + MCP Tools Catalog */}
      <SectionCard
        title={
          isZh
            ? `可用工程工具集（${tools.length} 个已就绪）`
            : `Available Engineering Tools (${tools.length} ready)`
        }
      >
        <div className="space-y-4 p-4">
          {groupedTools.map((group) => (
            <div key={group.category} className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                {isZh ? CATEGORY_LABELS[group.category].zh : CATEGORY_LABELS[group.category].en}
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {group.items.map((tool) => (
                  <div
                    key={tool.name}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                        {tool.name}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.2 font-mono text-[9.5px] ${
                          PERMISSION_CLASS[tool.permission]
                        }`}
                      >
                        {tool.source === 'mcp' ? `MCP` : tool.permission}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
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
        <EditorForm aria-label={addTitle} aria-busy={adding} className="space-y-2 p-4"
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
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={adding || !draft.name.trim() || !draft.command.trim()}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{t('common.add')}</span>
            </Button>
          </div>
          {addFailed && <p role="alert" className="text-[12px] text-rose-600 dark:text-rose-300">
            {isZh ? '无法添加 MCP 服务，已保留填写内容。请重试。' : 'Could not add the MCP server. Your draft was kept. Try again.'}
          </p>}
        </EditorForm>
      </SectionCard>

      <SectionCard
        title={
          isZh
            ? `已挂载外部服务（${settings.mcpServers.length}）`
            : `Configured MCP Servers (${settings.mcpServers.length})`
        }
        action={
          settings.mcpServers.length > 0 ? (
            <Button
              variant="secondary"
              size="xs"
              disabled={reloading || adding}
              onClick={() => void handleReloadMcp()}
            >
              <RefreshCw className={`h-3 w-3 ${reloading ? 'animate-spin' : ''}`} />
              <span>{isZh ? '重新连接' : 'Reconnect'}</span>
            </Button>
          ) : undefined
        }
      >
        {settings.mcpServers.length === 0 ? (
          <div className="px-4 py-8 text-center text-[12px] text-[var(--text-muted)]">
            {isZh
              ? '尚未挂载外部 MCP 服务。挂载后执行节点可直接调用其提供的工具。'
              : 'No external MCP servers configured yet.'}
          </div>
        ) : (
          settings.mcpServers.map((s) => {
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
                    : { label: isZh ? '未连接' : 'Disconnected', cls: 'bg-[var(--bg-elevated)] text-[var(--text-muted)]' };

            return (
              <div key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] font-medium text-[var(--text-primary)]">{s.name}</span>
                    <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                    {s.command}
                  </div>
                  {st?.error && (
                    <div className="mt-1 truncate text-[11px] text-rose-500">{st.error}</div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <Switch
                    aria-label={isZh ? '启用 MCP 服务：' + s.name : 'Enable MCP server: ' + s.name}
                    checked={s.enabled}
                    disabled={adding}
                    onChange={enabled => changeServers(servers =>
                      servers.map(x => x.id === s.id ? { ...x, enabled } : x), 900)}
                  />
                  <IconButton size="auto" tone="danger" label={isZh ? '移除此 MCP 服务' : 'Remove this MCP server'}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    disabled={adding}
                    onClick={() => changeServers(servers => servers.filter(x => x.id !== s.id), 600)}
                    className="rounded p-1" />
                </div>
              </div>
            );
          })
        )}
      </SectionCard>
    </div>
  );
}
