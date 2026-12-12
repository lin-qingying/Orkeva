import type { EdgePayloadMode, NodeStatus, NodeType } from '@orkeva/shared';

export interface NodeTypeMeta {
  label: string;
  accentBar: string;
  iconBg: string;
  iconText: string;
  badgeClass: string;
  minimapColor: string;
}

export const NODE_TYPE_META: Record<NodeType, NodeTypeMeta> = {
  goal: {
    label: 'GOAL',
    accentBar: 'bg-indigo-400',
    iconBg: 'bg-indigo-500/15 border-indigo-400/25',
    iconText: 'text-indigo-300',
    badgeClass: 'bg-indigo-500/14 text-indigo-200 border-indigo-400/25',
    minimapColor: '#7c8cff',
  },
  explore: {
    label: 'EXPLORE',
    accentBar: 'bg-sky-400',
    iconBg: 'bg-sky-500/14 border-sky-400/25',
    iconText: 'text-sky-300',
    badgeClass: 'bg-sky-500/14 text-sky-200 border-sky-400/25',
    minimapColor: '#56b6f7',
  },
  plan: {
    label: 'PLAN',
    accentBar: 'bg-cyan-400',
    iconBg: 'bg-cyan-500/14 border-cyan-400/25',
    iconText: 'text-cyan-300',
    badgeClass: 'bg-cyan-500/14 text-cyan-200 border-cyan-400/25',
    minimapColor: '#22d3ee',
  },
  code: {
    label: 'CODE',
    accentBar: 'bg-violet-400',
    iconBg: 'bg-violet-500/14 border-violet-400/25',
    iconText: 'text-violet-300',
    badgeClass: 'bg-violet-500/14 text-violet-200 border-violet-400/25',
    minimapColor: '#a78bfa',
  },
  verify: {
    label: 'VERIFY',
    accentBar: 'bg-emerald-400',
    iconBg: 'bg-emerald-500/14 border-emerald-400/25',
    iconText: 'text-emerald-300',
    badgeClass: 'bg-emerald-500/14 text-emerald-200 border-emerald-400/25',
    minimapColor: '#34d399',
  },
  fix: {
    label: 'FIX',
    accentBar: 'bg-amber-400',
    iconBg: 'bg-amber-500/14 border-amber-400/25',
    iconText: 'text-amber-300',
    badgeClass: 'bg-amber-500/14 text-amber-200 border-amber-400/25',
    minimapColor: '#f5b942',
  },
  merge: {
    label: 'MERGE',
    accentBar: 'bg-teal-400',
    iconBg: 'bg-teal-500/14 border-teal-400/25',
    iconText: 'text-teal-300',
    badgeClass: 'bg-teal-500/14 text-teal-200 border-teal-400/25',
    minimapColor: '#2dd4bf',
  },
};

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
  failed: '验证失败',
  stale: '上下文已过时',
  waiting_guard: '等待确认',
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
