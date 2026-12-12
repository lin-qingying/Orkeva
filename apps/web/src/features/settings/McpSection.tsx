import { useState } from 'react';
import type { McpServerConfig } from '@orkeva/shared';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { SectionCard } from '../../components/ui/SectionCard';
import { Switch } from '../../components/ui/Switch';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';

export function McpSection() {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [name, setName] = useState('');
  const [command, setCommand] = useState('');

  if (!settings) return null;

  const handleAdd = () => {
    if (!name.trim() || !command.trim()) return;
    const server: McpServerConfig = {
      id: `mcp_${Date.now().toString(36)}`,
      name: name.trim(),
      command: command.trim(),
      args: [],
      env: {},
      enabled: true,
    };
    void patchSettings({ mcpServers: [...settings.mcpServers, server] });
    setName('');
    setCommand('');
  };

  return (
    <div className="space-y-5">
      <SectionCard title={isZh ? '添加外部 MCP 服务' : 'Add MCP Server'}>
        <div className="flex flex-wrap gap-2 p-4">
          <div className="w-40">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isZh ? '服务名称' : 'Server name'}
            />
          </div>
          <div className="min-w-[240px] flex-1">
            <Input
              mono
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAdd();
                }
              }}
              placeholder="npx -y @modelcontextprotocol/server-..."
            />
          </div>
          <Button variant="primary" size="sm" disabled={!name.trim() || !command.trim()} onClick={handleAdd}>
            <Plus className="h-3.5 w-3.5" />
            <span>{t('common.add')}</span>
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        title={
          isZh
            ? `已挂载服务（${settings.mcpServers.length}）`
            : `Configured Servers (${settings.mcpServers.length})`
        }
      >
        {settings.mcpServers.length === 0 ? (
          <div className="px-4 py-8 text-center text-[12px] text-[var(--text-muted)]">
            {isZh
              ? '尚未挂载外部 MCP 服务。挂载后执行节点可直接调用其提供的工具。'
              : 'No external MCP servers configured yet.'}
          </div>
        ) : (
          settings.mcpServers.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="text-[12.5px] font-medium text-[var(--text-primary)]">{s.name}</div>
                <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                  {s.command}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                <Switch
                  checked={s.enabled}
                  onChange={(enabled) =>
                    void patchSettings({
                      mcpServers: settings.mcpServers.map((x) =>
                        x.id === s.id ? { ...x, enabled } : x,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  onClick={() =>
                    void patchSettings({
                      mcpServers: settings.mcpServers.filter((x) => x.id !== s.id),
                    })
                  }
                  className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </SectionCard>
    </div>
  );
}
