import type { EdgeKind, EdgePayloadMode, NodeStatus, NodeType } from '@orkeva/shared';

export type NodeFamily = 'engineering' | 'artifacts' | 'creative' | 'tools_collab';

export interface NodeTypeMeta {
  type: NodeType;
  family: NodeFamily;
  label: string;
  labelZh: string;
  labelEn: string;
  accentBar: string;
  accentHex: string;
  minimapColor: string;
  defaultWidth: number;
  baseHeight: number;
}

export const NODE_TYPE_META: Record<NodeType, NodeTypeMeta> = {
  // Coding-First Engineering Flagship
  goal: {
    type: 'goal',
    family: 'engineering',
    label: 'INTENT',
    labelZh: '任务意图',
    labelEn: 'Intent',
    accentBar: 'bg-indigo-500',
    accentHex: '#6e7ff3',
    minimapColor: '#6e7ff3',
    defaultWidth: 232,
    baseHeight: 96,
  },
  explore: {
    type: 'explore',
    family: 'engineering',
    label: 'EXPLORE',
    labelZh: '代码检索',
    labelEn: 'Explore',
    accentBar: 'bg-sky-500',
    accentHex: '#38bdf8',
    minimapColor: '#38bdf8',
    defaultWidth: 284,
    baseHeight: 158,
  },
  plan: {
    type: 'plan',
    family: 'engineering',
    label: 'PLAN',
    labelZh: '架构规划',
    labelEn: 'Plan',
    accentBar: 'bg-cyan-500',
    accentHex: '#06b6d4',
    minimapColor: '#06b6d4',
    defaultWidth: 288,
    baseHeight: 162,
  },
  code: {
    type: 'code',
    family: 'engineering',
    label: 'CODE',
    labelZh: '代码实现',
    labelEn: 'Code',
    accentBar: 'bg-violet-500',
    accentHex: '#8b5cf6',
    minimapColor: '#8b5cf6',
    defaultWidth: 316,
    baseHeight: 174,
  },
  test: {
    type: 'test',
    family: 'engineering',
    label: 'TEST',
    labelZh: '测试编写',
    labelEn: 'Test',
    accentBar: 'bg-teal-500',
    accentHex: '#14b8a6',
    minimapColor: '#14b8a6',
    defaultWidth: 304,
    baseHeight: 168,
  },
  verify: {
    type: 'verify',
    family: 'engineering',
    label: 'VERIFY',
    labelZh: '测试验证',
    labelEn: 'Verify',
    accentBar: 'bg-emerald-500',
    accentHex: '#10b981',
    minimapColor: '#10b981',
    defaultWidth: 296,
    baseHeight: 168,
  },
  shell: {
    type: 'shell',
    family: 'engineering',
    label: 'SHELL',
    labelZh: '命令执行',
    labelEn: 'Shell',
    accentBar: 'bg-slate-500',
    accentHex: '#64748b',
    minimapColor: '#64748b',
    defaultWidth: 292,
    baseHeight: 156,
  },
  review: {
    type: 'review',
    family: 'engineering',
    label: 'REVIEW',
    labelZh: '代码审查',
    labelEn: 'Review',
    accentBar: 'bg-fuchsia-500',
    accentHex: '#d946ef',
    minimapColor: '#d946ef',
    defaultWidth: 292,
    baseHeight: 162,
  },
  fix: {
    type: 'fix',
    family: 'engineering',
    label: 'FIX',
    labelZh: '问题修复',
    labelEn: 'Fix',
    accentBar: 'bg-orange-500',
    accentHex: '#f97316',
    minimapColor: '#f97316',
    defaultWidth: 296,
    baseHeight: 174,
  },
  docs: {
    type: 'docs',
    family: 'engineering',
    label: 'DOCS',
    labelZh: '文档更新',
    labelEn: 'Docs',
    accentBar: 'bg-blue-500',
    accentHex: '#3b82f6',
    minimapColor: '#3b82f6',
    defaultWidth: 280,
    baseHeight: 152,
  },

  // Universal Creative & Media Workshops
  write: {
    type: 'write',
    family: 'creative',
    label: 'WRITE',
    labelZh: '正文创作',
    labelEn: 'Write',
    accentBar: 'bg-indigo-500',
    accentHex: '#818cf8',
    minimapColor: '#818cf8',
    defaultWidth: 300,
    baseHeight: 180,
  },
  image_gen: {
    type: 'image_gen',
    family: 'creative',
    label: 'IMAGE',
    labelZh: '图像生成',
    labelEn: 'Image Gen',
    accentBar: 'bg-pink-500',
    accentHex: '#ec4899',
    minimapColor: '#ec4899',
    defaultWidth: 288,
    baseHeight: 220,
  },
  video_gen: {
    type: 'video_gen',
    family: 'creative',
    label: 'VIDEO',
    labelZh: '视频创作',
    labelEn: 'Video Gen',
    accentBar: 'bg-rose-500',
    accentHex: '#f43f5e',
    minimapColor: '#f43f5e',
    defaultWidth: 312,
    baseHeight: 204,
  },
  audio_gen: {
    type: 'audio_gen',
    family: 'creative',
    label: 'AUDIO',
    labelZh: '音频配音',
    labelEn: 'Audio Gen',
    accentBar: 'bg-amber-500',
    accentHex: '#f59e0b',
    minimapColor: '#f59e0b',
    defaultWidth: 288,
    baseHeight: 140,
  },

  // Native Entity Assets
  artifact: {
    type: 'artifact',
    family: 'artifacts',
    label: 'ASSET',
    labelZh: '内容实体卡',
    labelEn: 'Asset Card',
    accentBar: 'bg-sky-500',
    accentHex: '#38bdf8',
    minimapColor: '#38bdf8',
    defaultWidth: 304,
    baseHeight: 210,
  },

  // Live Software Tools & Collaboration
  tool: {
    type: 'tool',
    family: 'tools_collab',
    label: 'TOOL',
    labelZh: '活体软件工具',
    labelEn: 'Live Tool',
    accentBar: 'bg-emerald-500',
    accentHex: '#10b981',
    minimapColor: '#10b981',
    defaultWidth: 344,
    baseHeight: 220,
  },
  decision: {
    type: 'decision',
    family: 'tools_collab',
    label: 'DECISION',
    labelZh: '交互决策',
    labelEn: 'Decision',
    accentBar: 'bg-amber-500',
    accentHex: '#f59e0b',
    minimapColor: '#f59e0b',
    defaultWidth: 304,
    baseHeight: 196,
  },
  merge: {
    type: 'merge',
    family: 'tools_collab',
    label: 'MERGE',
    labelZh: '分支汇聚',
    labelEn: 'Merge',
    accentBar: 'bg-indigo-500',
    accentHex: '#6366f1',
    minimapColor: '#6366f1',
    defaultWidth: 284,
    baseHeight: 156,
  },
  external: {
    type: 'external',
    family: 'tools_collab',
    label: 'MCP',
    labelZh: '外部工具 / MCP',
    labelEn: 'External / MCP',
    accentBar: 'bg-rose-500',
    accentHex: '#f43f5e',
    minimapColor: '#f43f5e',
    defaultWidth: 280,
    baseHeight: 152,
  },
  group: {
    type: 'group',
    family: 'tools_collab',
    label: 'GROUP',
    labelZh: '空间分组',
    labelEn: 'Group',
    accentBar: 'bg-slate-400',
    accentHex: '#94a3b8',
    minimapColor: '#94a3b8',
    defaultWidth: 460,
    baseHeight: 320,
  },
};

export const NODE_FAMILIES: Array<{
  id: NodeFamily;
  labelZh: string;
  labelEn: string;
  types: NodeType[];
}> = [
  {
    id: 'engineering',
    labelZh: '工程与代码（主打）',
    labelEn: 'Engineering & Code',
    types: ['explore', 'plan', 'code', 'test', 'verify', 'shell', 'review', 'fix', 'docs'],
  },
  {
    id: 'creative',
    labelZh: '创作与多模态',
    labelEn: 'Creative & Media',
    types: ['write', 'image_gen', 'video_gen', 'audio_gen'],
  },
  {
    id: 'artifacts',
    labelZh: '内容实体卡',
    labelEn: 'Artifact Entities',
    types: ['artifact'],
  },
  {
    id: 'tools_collab',
    labelZh: '活体工具与协作',
    labelEn: 'Live Tools & Collab',
    types: ['tool', 'decision', 'merge', 'external', 'group'],
  },
];

export interface EdgeKindMeta {
  kind: EdgeKind;
  labelZh: string;
  labelEn: string;
  defaultStroke: string;
}

export const EDGE_KIND_META: Record<EdgeKind, EdgeKindMeta> = {
  context: {
    kind: 'context',
    labelZh: '上下文输入',
    labelEn: 'Context',
    defaultStroke: '#7c8cff',
  },
  produces: {
    kind: 'produces',
    labelZh: '产出物化',
    labelEn: 'Produces',
    defaultStroke: '#38bdf8',
  },
  derives: {
    kind: 'derives',
    labelZh: '衍生 / 变体',
    labelEn: 'Derives',
    defaultStroke: '#a78bfa',
  },
  feedback: {
    kind: 'feedback',
    labelZh: '审校 / 报错',
    labelEn: 'Feedback',
    defaultStroke: '#f26d7d',
  },
};

export const EDGE_KINDS: EdgeKind[] = ['context', 'produces', 'derives', 'feedback'];

export interface EdgeModeMeta {
  label: string;
  desc: string;
  stroke: string;
  pillClass: string;
  dotColor: string;
}

export const EDGE_MODE_META: Record<EdgePayloadMode, EdgeModeMeta> = {
  summary: {
    label: 'summary',
    desc: '精炼结论摘要',
    stroke: '#7c8cff',
    pillClass: 'bg-indigo-500/15 text-indigo-200 border-indigo-400/35',
    dotColor: '#a5b4fc',
  },
  diff: {
    label: 'diff',
    desc: 'Git Unified Diff',
    stroke: '#a78bfa',
    pillClass: 'bg-violet-500/15 text-violet-200 border-violet-400/35',
    dotColor: '#c4b5fd',
  },
  files: {
    label: 'files',
    desc: '关键文件切片',
    stroke: '#56b6f7',
    pillClass: 'bg-sky-500/15 text-sky-200 border-sky-400/35',
    dotColor: '#7dd3fc',
  },
  error: {
    label: 'error',
    desc: '报错诊断堆栈',
    stroke: '#f26d7d',
    pillClass: 'bg-rose-500/18 text-rose-200 border-rose-400/45',
    dotColor: '#fda4af',
  },
  full: {
    label: 'full',
    desc: '完整输出轨迹',
    stroke: '#f5b942',
    pillClass: 'bg-amber-500/16 text-amber-200 border-amber-400/40',
    dotColor: '#fde68a',
  },
};

export const EDGE_MODES: EdgePayloadMode[] = ['summary', 'diff', 'files', 'error', 'full'];

export const NODE_STATUS_LABEL: Record<NodeStatus, string> = {
  pending: '等待中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  stale: '已过时',
  waiting_guard: '待确认',
};

export function formatTokens(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k tok`;
  return `${tokens} tok`;
}

export function formatDuration(ms?: number): string {
  if (ms == null) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatCostUsd(costUsd?: number): string {
  if (costUsd == null || !Number.isFinite(costUsd) || costUsd <= 0) return '';
  if (costUsd < 0.0001) return '<$0.0001';
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(3)}`;
}
