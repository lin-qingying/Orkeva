import type { EdgePayloadMode } from '@orkeva/shared';
import { ExecutionModeFeedback } from '../../components/ui/ExecutionModeFeedback';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Select } from '../../components/ui/Select';
import { Switch } from '../../components/ui/Switch';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { GuardrailRoundsField, ProtectedCommandPatterns } from './CanvasGuardrailFields';

const BUDGET_PRESETS = [
  { value: '8000', label: '8,000 tokens' },
  { value: '16000', label: '16,000 tokens' },
  { value: '32000', label: '32,000 tokens' },
  { value: '64000', label: '64,000 tokens' },
  { value: '128000', label: '128,000 tokens' },
];

export function CanvasExecutionSection() {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const settings = useSettingsStore((s) => s.settings);
  const modeState = useSettingsStore(s => s.executionMode);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  if (!settings) return null;
  const c = settings.canvas;
  const g = settings.guardrails;

  const patchCanvas = (next: Partial<typeof c>) =>
    void patchSettings({ canvas: next });
  const patchGuardrails = (next: Partial<typeof g>) =>
    void patchSettings({ guardrails: next });

  return (
    <div className="space-y-5">
      <SectionCard title={isZh ? '画布与图上下文默认值' : 'Canvas & Context Defaults'}>
        <FieldRow
          label={isZh ? '新建连线默认载荷模式' : 'Default edge payload mode'}
          description={isZh ? '拖拽拉出新上下文连线时默认选用的模式' : 'Default payload mode when connecting two nodes'}
          control={
            <SegmentedControl<EdgePayloadMode>
              value={c.defaultEdgePayloadMode}
              onChange={(defaultEdgePayloadMode) => patchCanvas({ defaultEdgePayloadMode })}
              options={[
                { value: 'summary', label: 'summary' },
                { value: 'diff', label: 'diff' },
                { value: 'files', label: 'files' },
              ]}
            />
          }
        />

        <FieldRow
          label={isZh ? '单节点默认上下文预算' : 'Default node token budget'}
          description={isZh ? '超出预算时按 error > diff > summary > files 优先级裁剪' : 'Context compiler trims slices by priority above this limit'}
          control={
            <Select
              size="sm"
              align="right"
              value={String(c.defaultNodeBudgetTokens)}
              options={BUDGET_PRESETS}
              onChange={(val) => patchCanvas({ defaultNodeBudgetTokens: Number(val) || 16000 })}
              className="w-[164px]"
            />
          }
        />

        <FieldRow
          label={isZh ? '自动布局间距' : 'Auto-layout spacing'}
          description={isZh ? '分层 DAG 排版时的节点与层级留白密度' : 'Node & layer spacing used by automatic DAG layout'}
          control={
            <SegmentedControl<'compact' | 'normal' | 'spacious'>
              value={c.layoutSpacing}
              onChange={(layoutSpacing) => patchCanvas({ layoutSpacing })}
              options={[
                { value: 'compact', label: isZh ? '紧凑' : 'Compact' },
                { value: 'normal', label: isZh ? '适中' : 'Normal' },
                { value: 'spacious', label: isZh ? '宽松' : 'Spacious' },
              ]}
            />
          }
        />

        <FieldRow
          label={isZh ? '执行时自动跟随活跃节点' : 'Auto-follow active node'}
          description={isZh ? '新节点生长或进入运行态时平滑移动画布视口' : 'Smoothly pan viewport to newly active nodes'}
          control={
            <Switch
              checked={c.autoFollowActive}
              onChange={(autoFollowActive) => patchCanvas({ autoFollowActive })}
            />
          }
        />

        <FieldRow
          label={isZh ? '显示画布缩略图' : 'Show canvas MiniMap'}
          description={isZh ? '在画布左下角显示全局拓扑导航小地图' : 'Display topology overview map in the bottom-left corner'}
          control={
            <Switch
              checked={c.showMiniMap}
              onChange={(showMiniMap) => patchCanvas({ showMiniMap })}
            />
          }
        />
      </SectionCard>

      <SectionCard title={isZh ? '执行策略与安全护栏' : 'Execution & Safety Guardrails'}>
        <FieldRow
          label={isZh ? '活图编排执行模式' : 'Graph orchestration mode'}
          description={
            isZh
              ? '自动推进会在建图后连续执行波次；先审图模式会在每次规划节点后停在画布等你确认'
              : 'Autopilot executes waves continuously; Plan-First pauses for your review before running'
          }
          control={
            <div className="flex min-w-0 flex-col items-end gap-1"><SegmentedControl<'autopilot' | 'plan_first' | ''>
              value={'value' in modeState ? modeState.value ?? '' : ''}
              onChange={(executionMode) => { if (executionMode) patchCanvas({ executionMode }); }}
              options={[
                { value: 'autopilot', label: isZh ? '自动推进' : 'Autopilot' },
                { value: 'plan_first', label: isZh ? '先审图再执行' : 'Plan-First' },
              ]}
            /><ExecutionModeFeedback /></div>
          }
        />

        <FieldRow
          label={isZh ? '默认自动执行' : 'Autopilot by default'}
          description={isZh ? '常规仓库内文件读写与单测自动流转，不弹窗打断心流' : 'Run routine file edits and tests without blocking dialogs'}
          control={
            <Switch
              checked={g.autopilotDefault}
              onChange={(autopilotDefault) => patchGuardrails({ autopilotDefault })}
            />
          }
        />

        <FieldRow
          label={isZh ? '写代码节点前自动记录 Git 快照' : 'Auto Git checkpoint before edits'}
          description={isZh ? '在修改文件前记录基线快照，便于随时按节点一键回滚' : 'Capture workspace baseline before code-writing nodes'}
          control={
            <Switch
              checked={g.autoGitCheckpoint}
              onChange={(autoGitCheckpoint) => patchGuardrails({ autoGitCheckpoint })}
            />
          }
        />

        <FieldRow
          label={isZh ? '高危命令原地确认' : 'Confirm destructive shell commands'}
          description={isZh ? '匹配高危命令规则时仅暂停当前节点并在卡片原地提示确认' : 'Pause only the matching node for inline approval'}
          control={
            <Switch
              checked={g.confirmDestructiveShell}
              onChange={(confirmDestructiveShell) => patchGuardrails({ confirmDestructiveShell })}
            />
          }
        />

        <FieldRow
          label={isZh ? '工作区外路径访问保护' : 'Block outside-workspace writes'}
          description={isZh ? '尝试读写绑定项目根目录以外的文件时要求确认' : 'Require confirmation for paths outside the bound repository'}
          control={
            <Switch
              checked={g.confirmOutsideWorkspace}
              onChange={(confirmOutsideWorkspace) => patchGuardrails({ confirmOutsideWorkspace })}
            />
          }
        />

        <FieldRow
          label={isZh ? '测试失败自动修复最大轮次' : 'Max auto-fix rounds'}
          description={isZh ? 'Verify 失败后自动生长 Fix 节点的上限' : 'Upper bound for automatic Verify → Fix self-healing loops'}
          control={id => <GuardrailRoundsField id={id} label={isZh ? '测试失败自动修复最大轮次' : 'Max auto-fix rounds'} />}
        />

        <ProtectedCommandPatterns />
      </SectionCard>
    </div>
  );
}
