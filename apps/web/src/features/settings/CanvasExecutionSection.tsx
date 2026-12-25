import { useEffect, useState } from 'react';
import type { EdgePayloadMode } from '@orkeva/shared';
import { Plus, X } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
import { ExecutionModeFeedback } from '../../components/ui/ExecutionModeFeedback';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Select } from '../../components/ui/Select';
import { Switch } from '../../components/ui/Switch';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';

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
  const [newPattern, setNewPattern] = useState('');
  const [maxFixDraft, setMaxFixDraft] = useState(String(settings?.guardrails.maxAutoFixRounds ?? 3));

  useEffect(() => {
    if (settings) setMaxFixDraft(String(settings.guardrails.maxAutoFixRounds));
  }, [settings?.guardrails.maxAutoFixRounds]);

  if (!settings) return null;
  const c = settings.canvas;
  const g = settings.guardrails;

  const patchCanvas = (next: Partial<typeof c>) =>
    void patchSettings({ canvas: next });
  const patchGuardrails = (next: Partial<typeof g>) =>
    void patchSettings({ guardrails: next });

  const handleAddPattern = () => {
    const trimmed = newPattern.trim();
    if (!trimmed || g.blockedCommandPatterns.includes(trimmed)) return;
    patchGuardrails({ blockedCommandPatterns: [...g.blockedCommandPatterns, trimmed] });
    setNewPattern('');
  };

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
          control={
            <div className="w-20">
              <Input
                mono
                type="number"
                min={1}
                max={6}
                value={maxFixDraft}
                onChange={(e) => setMaxFixDraft(e.target.value)}
                onBlur={() => {
                  const parsed = Number(maxFixDraft);
                  const next = Number.isFinite(parsed)
                    ? Math.max(1, Math.min(6, Math.round(parsed)))
                    : g.maxAutoFixRounds;
                  setMaxFixDraft(String(next));
                  if (next !== g.maxAutoFixRounds) patchGuardrails({ maxAutoFixRounds: next });
                }}
                onCommit={event => event.currentTarget.blur()}
              />
            </div>
          }
        />

        <div className="space-y-2.5 px-4 py-3">
          <div>
            <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
              {isZh ? '高危命令拦截模式' : 'Protected command patterns'}
            </div>
            <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
              {isZh ? '命中下列关键字的 Shell 命令将触发原地轻确认' : 'Matching shell commands require inline confirmation'}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {g.blockedCommandPatterns.map((pat) => (
              <span
                key={pat}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
              >
                <span>{pat}</span>
                <IconButton size="auto" tone="danger" label={isZh ? '移除规则 ' + pat : 'Remove pattern ' + pat}
                  icon={<X className="h-2.5 w-2.5" />}
                  onClick={() =>
                    patchGuardrails({
                      blockedCommandPatterns: g.blockedCommandPatterns.filter((x) => x !== pat),
                    })
                  }
                />
              </span>
            ))}
          </div>

          <div className="flex gap-2">
            <Input
              mono
              value={newPattern}
              onChange={(e) => setNewPattern(e.target.value)}
              onCommit={handleAddPattern}
              placeholder={isZh ? '新增拦截命令片段（如 git reset --hard）' : 'Add pattern (e.g. git reset --hard)'}
            />
            <Button variant="secondary" size="sm" onClick={handleAddPattern}>
              <Plus className="h-3.5 w-3.5" />
              <span>{isZh ? '添加' : 'Add'}</span>
            </Button>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
