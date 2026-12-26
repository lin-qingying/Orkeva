import { ActionButton } from '../../components/ui/ActionButton';
import { useProjectStore } from '../../stores/projectStore';
import { useI18n } from '../../subsystems/i18n';
import type { Ref } from 'react';

/** Shared receipt for project-list reads. Never represent a failed read as confirmed empty. */
export function ProjectListFeedback({ retryRef, focusAfterRetry }: {
  retryRef?: Ref<HTMLButtonElement>;
  focusAfterRetry(): void;
}) {
  const status = useProjectStore(s => s.loadStatus);
  const zh = useI18n().locale === 'zh-CN';
  if (status === 'idle' || status === 'loading') return <div role="status" className="px-2 text-xs">{zh ? '正在加载项目…' : 'Loading projects…'}</div>;
  if (status !== 'error') return null;
  const label = zh ? '重新加载项目' : 'Retry loading projects';
  return <div className="flex flex-wrap items-center gap-1 px-2 text-xs">
    <span role="alert">{zh ? '无法加载项目。' : 'Could not load projects.'}</span>
    <ActionButton ref={retryRef} label={label} tooltip={false} variant="ghost" size="sm"
      onClick={() => {
        const state = useProjectStore.getState();
        if (state.loadStatus !== 'error' || state.loading) return;
        focusAfterRetry();
        void state.loadProjects();
      }}>{label}</ActionButton>
  </div>;
}
