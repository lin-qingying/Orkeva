import { useRef } from 'react';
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
import { IconButton } from '../../components/ui/ActionButton';
import { Dialog } from '../../components/ui/Dialog';
import { AdaptiveNavigationLayout } from '../../components/ui/NavigationAction';
import { useLayoutStore, type SettingsSectionId } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { CanvasExecutionSection } from './CanvasExecutionSection';
import { SettingsReadBoundary } from './SettingsReadBoundary';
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

  const heading = useRef<HTMLHeadingElement>(null);
  const activeNav = navItems.find((n) => n.id === section) ?? navItems[0]!;

  return (
    <Dialog open={open} onClose={closeSettings} hideHeader ariaLabel={t('settings.title')}
      focusScopeName="settings" maxWidthClass="max-w-[980px]">
      <AdaptiveNavigationLayout label={t('settings.title')} current={section} onNavigate={setSettingsSection}
        items={navItems.map(({ icon: Icon, ...item }) => ({ ...item, icon: <Icon className="h-3.5 w-3.5" /> }))}
        tabIndex={-1} data-dialog-initial-focus=""
        className="h-[680px] max-h-[86vh] overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)] outline-none">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="flex h-[48px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3 sm:px-6">
            <h2 ref={heading} tabIndex={-1} className="text-ui-14-5px font-semibold text-[var(--text-primary)]">
              {activeNav.label}
            </h2>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5 text-ui-11-5px text-[var(--text-muted)]">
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

              <IconButton commandId="openSettings" scope="settings" hintPlacement="before"
                size="auto" label={t('common.close')} icon={<X className="h-4 w-4" />} onClick={closeSettings}
                className="rounded-lg p-1" />
            </div>
          </header>

          <SettingsReadBoundary key={section} heading={heading}
            required={section !== 'providers' && section !== 'pricing' && section !== 'storage'}>
            {section === 'providers' ? <ProvidersSection /> : (
              <div className={section === 'keybindings' ? 'min-h-0 flex-1 px-3 py-2.5 sm:px-6 sm:py-3' : 'flex-1 overflow-y-auto px-3 py-5 sm:px-6'}>
                {section === 'general' && <GeneralSection />}
                {section === 'pricing' && <PricingSection />}
                {section === 'network' && <NetworkSection />}
                {section === 'canvas' && <CanvasExecutionSection />}
                {section === 'keybindings' && <KeybindingsSection />}
                {section === 'mcp' && <McpSection />}
                {section === 'storage' && <StorageSection />}
              </div>
            )}
          </SettingsReadBoundary>
        </div>
      </AdaptiveNavigationLayout>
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
