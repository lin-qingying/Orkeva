import {
  AlertCircle,
  Check,
  Cpu,
  DollarSign,
  Globe,
  HardDrive,
  Keyboard,
  Loader2,
  SlidersHorizontal,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Dialog } from '../../components/ui/Dialog';
import { useLayoutStore, type SettingsSectionId } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { CanvasExecutionSection } from './CanvasExecutionSection';
import { GeneralSection } from './GeneralSection';
import { KeybindingsSection } from './KeybindingsSection';
import { McpSection } from './McpSection';
import { NetworkSection } from './NetworkSection';
import { PricingSection } from './PricingSection';
import { ProvidersSection } from './ProvidersSection';
import { StorageSection } from './StorageSection';

export function SettingsView() {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const open = useLayoutStore((s) => s.settingsOpen);
  const section = useLayoutStore((s) => s.settingsSection);
  const setSettingsSection = useLayoutStore((s) => s.setSettingsSection);
  const closeSettings = useLayoutStore((s) => s.closeSettings);
  const pendingSettingsNav = useLayoutStore((s) => s.pendingSettingsNav);
  const confirmDiscardSettingsDraft = useLayoutStore((s) => s.confirmDiscardSettingsDraft);
  const cancelDiscardSettingsDraft = useLayoutStore((s) => s.cancelDiscardSettingsDraft);
  const syncStatus = useSettingsStore((s) => s.syncStatus);

  const navItems: Array<{ id: SettingsSectionId; label: string; icon: typeof Cpu }> = [
    { id: 'general', label: t('settings.general'), icon: SlidersHorizontal },
    { id: 'providers', label: t('settings.providers'), icon: Cpu },
    { id: 'pricing', label: isZh ? '模型定价' : 'Model Pricing', icon: DollarSign },
    { id: 'network', label: t('settings.network'), icon: Globe },
    { id: 'canvas', label: t('settings.canvas'), icon: Workflow },
    { id: 'keybindings', label: t('settings.keybindings'), icon: Keyboard },
    { id: 'mcp', label: t('settings.mcp'), icon: Wrench },
    { id: 'storage', label: t('settings.storage'), icon: HardDrive },
  ];

  const activeNav = navItems.find((n) => n.id === section) ?? navItems[0]!;

  return (
    <Dialog open={open} onClose={closeSettings} hideHeader maxWidthClass="max-w-[980px]">
      <div className="flex h-[680px] max-h-[86vh] overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
        <aside className="flex w-[50px] shrink-0 sm:w-[216px] flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
          <div className="flex h-[48px] items-center px-4">
            <span className="sr-only text-[13.5px] font-semibold text-[var(--text-primary)] sm:not-sr-only">
              {t('settings.title')}
            </span>
          </div>

          <nav className="flex-1 space-y-0.5 px-2.5 pb-3">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSettingsSection(item.id)}
                  aria-label={item.label}
                  title={item.label}
                  className={`flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-lg py-2 text-left text-[12.5px] transition sm:justify-start sm:px-2.5 ${
                    active
                      ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="hidden sm:inline">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="flex h-[48px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3 sm:px-6">
            <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
              {activeNav.label}
            </h2>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                {syncStatus === 'saving' && (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>{t('common.saving')}</span>
                  </>
                )}
                {syncStatus === 'saved' && (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                    <span>{t('settings.autoSaved')}</span>
                  </>
                )}
                {syncStatus === 'error' && (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                    <span className="text-rose-500">{isZh ? '保存失败' : 'Save failed'}</span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={closeSettings}
                aria-label={t('common.close')}
                className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </header>

          <div className={section === 'keybindings' ? 'min-h-0 flex-1 px-3 py-2.5 sm:px-6 sm:py-3' : 'flex-1 overflow-y-auto px-3 py-5 sm:px-6'}>
            {section === 'general' && <GeneralSection />}
            {section === 'providers' && <ProvidersSection />}
            {section === 'pricing' && <PricingSection />}
            {section === 'network' && <NetworkSection />}
            {section === 'canvas' && <CanvasExecutionSection />}
            {section === 'keybindings' && <KeybindingsSection />}
            {section === 'mcp' && <McpSection />}
            {section === 'storage' && <StorageSection />}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={Boolean(pendingSettingsNav)}
        title={isZh ? '放弃未保存的供应商修改？' : 'Discard unsaved provider changes?'}
        description={
          isZh
            ? '当前供应商配置中有尚未保存的端点、密钥或模型改动，离开后将会丢失。'
            : 'You have unsaved endpoint, API key, or model edits in this provider. Leaving will discard them.'
        }
        confirmLabel={isZh ? '放弃修改' : 'Discard'}
        cancelLabel={t('common.cancel')}
        danger
        onClose={cancelDiscardSettingsDraft}
        onConfirm={confirmDiscardSettingsDraft}
      />
    </Dialog>
  );
}
