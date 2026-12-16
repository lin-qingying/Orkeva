import { execFile, spawn } from 'node:child_process';
import { STATUS_CODES } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ToolDefinition } from '@orkeva/core';
import { EdgeKindSchema, EdgePayloadModeSchema, NodeTypeSchema, PlacementHintSchema } from '@orkeva/shared';
import { z } from 'zod';
import { httpFailureDiagnostic, networkDiagnosticOrigin, networkErrorDiagnostic } from '../net/network-diagnostics.js';
import { outboundFetch } from '../net/outbound-fetch.js';
import { resolveWorkspacePath } from './path-guard.js';

export const projectInfoTool: ToolDefinition<Record<string, never>> = {
  name: 'project_info',
  category: 'runtime',
  permission: 'read',
  description: 'Inspect project package manager, scripts, dependencies, tech stack, and instruction docs without running shell commands.',
  descriptionZh: '零命令瞬时识别项目包管理器、构建/测试脚本、技术栈与仓库说明文档',
  inputSchema: z.object({}),
  summarizeArgs: () => 'inspect project metadata',
  execute: async (_, ctx) => {
    const root = ctx.repoPath;
    const exists = async (rel: string) => {
      try {
        await fs.access(path.join(root, rel));
        return true;
      } catch {
        return false;
      }
    };

    const [hasPnpm, hasYarn, hasBun, hasCargo, hasGoMod, hasPyproject, pkgRaw] = await Promise.all([
      exists('pnpm-lock.yaml'),
      exists('yarn.lock'),
      exists('bun.lockb'),
      exists('Cargo.toml'),
      exists('go.mod'),
      exists('pyproject.toml'),
      fs.readFile(path.join(root, 'package.json'), 'utf8').catch(() => null),
    ]);

    let packageJson: { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null = null;
    if (pkgRaw) {
      try {
        packageJson = JSON.parse(pkgRaw);
      } catch {
        // ignore invalid json
      }
    }

    const packageManager = hasPnpm
      ? 'pnpm'
      : hasYarn
        ? 'yarn'
        : hasBun
          ? 'bun'
          : packageJson
            ? 'npm'
            : hasCargo
              ? 'cargo'
              : hasGoMod
                ? 'go'
                : hasPyproject
                  ? 'python'
                  : 'unknown';

    return {
      data: {
        packageManager,
        name: packageJson?.name ?? path.basename(root),
        scripts: packageJson?.scripts ?? {},
        dependencies: Object.keys(packageJson?.dependencies ?? {}),
        devDependencies: Object.keys(packageJson?.devDependencies ?? {}),
        ecosystems: { node: Boolean(packageJson), rust: hasCargo, go: hasGoMod, python: hasPyproject },
      },
      preview: `${packageManager} · ${Object.keys(packageJson?.scripts ?? {}).length} scripts`,
    };
  },
};

export const runShellTool: ToolDefinition<{
  command: string;
  cwd: string;
  timeoutMs: number;
}> = {
  name: 'run_shell',
  category: 'runtime',
  permission: 'execute',
  description: 'Run a project build, test, lint, or custom command inside the workspace with guardrail protection.',
  descriptionZh: '在工作区目录内受控执行构建、测试、Lint 等命令（内置高危命令护栏与超时截断）',
  inputSchema: z.object({
    command: z.string().min(1),
    cwd: z.string().default('.'),
    timeoutMs: z.number().int().min(1000).max(180000).default(30000),
  }),
  summarizeArgs: (a) => a.command.slice(0, 64),
  execute: async (input, ctx) => {
    const patterns = ctx.guardrails?.blockedCommandPatterns ?? ['rm -rf /', 'git push --force', 'DROP TABLE'];
    if (ctx.guardrails?.confirmDestructiveShell !== false) {
      const hit = patterns.find((p) => p && input.command.toLowerCase().includes(p.toLowerCase()));
      if (hit) {
        return {
          ok: false,
          preview: `Blocked by guardrail (${hit})`,
          guardRequired: {
            kind: 'protected-command',
            action: `run_shell: ${input.command}`,
            reason: `Matched protected command pattern: "${hit}"`,
          },
        };
      }
    }

    const { absPath } = resolveWorkspacePath(
      ctx.repoPath,
      input.cwd,
      Boolean(ctx.allowOutsideWorkspace),
    );
    const isWin = process.platform === 'win32';
    const shellBin = isWin ? 'powershell.exe' : 'sh';
    const shellArgs = isWin ? ['-NoProfile', '-Command', input.command] : ['-lc', input.command];

    const killProcessTree = (pid: number | undefined) => {
      if (!pid) return;
      if (isWin) {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
      } else {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // already exited
          }
        }
      }
    };

    return new Promise((resolve) => {
      const child = spawn(shellBin, shellArgs, {
        cwd: absPath,
        windowsHide: true,
        detached: !isWin,
      });
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      let stdoutLen = 0;
      let stderrLen = 0;
      let timedOut = false;
      let aborted = false;

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child.pid);
      }, input.timeoutMs);

      const abortPoll = ctx.abortSignal
        ? setInterval(() => {
            if (ctx.abortSignal?.aborted) {
              aborted = true;
              killProcessTree(child.pid);
            }
          }, 150)
        : null;

      // Keep both head & tail so final test errors/summaries are never lost
      const capOutput = (full: string, maxChars: number) => {
        if (full.length <= maxChars) return { text: full, truncated: false };
        const head = full.slice(0, Math.floor(maxChars * 0.35));
        const tail = full.slice(-Math.floor(maxChars * 0.6));
        return {
          text: `${head}\n\n... [${full.length - maxChars} chars omitted] ...\n\n${tail}`,
          truncated: true,
        };
      };

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutLen < 256_000) {
          const s = chunk.toString('utf8');
          stdoutChunks.push(s);
          stdoutLen += s.length;
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrLen < 128_000) {
          const s = chunk.toString('utf8');
          stderrChunks.push(s);
          stderrLen += s.length;
        }
      });

      const cleanupTimers = () => {
        clearTimeout(timer);
        if (abortPoll) clearInterval(abortPoll);
      };

      child.on('close', (code) => {
        cleanupTimers();
        const exitCode = aborted ? 130 : timedOut ? 124 : (code ?? 1);
        const out = capOutput(stdoutChunks.join(''), 24_000);
        const err = capOutput(stderrChunks.join(''), 12_000);
        resolve({
          ok: exitCode === 0,
          data: {
            exitCode,
            timedOut,
            aborted,
            stdout: out.text,
            stderr: err.text,
            truncated: out.truncated || err.truncated,
          },
          preview: aborted
            ? 'Aborted by user'
            : timedOut
              ? `Timed out after ${input.timeoutMs}ms`
              : `exit ${exitCode}`,
        });
      });

      child.on('error', (err) => {
        cleanupTimers();
        resolve({ ok: false, error: err.message, preview: `Spawn failed: ${err.message}` });
      });
    });
  },
};

export const httpFetchTool: ToolDefinition<{
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  maxChars: number;
}> = {
  name: 'http_fetch',
  category: 'runtime',
  permission: 'network',
  description: 'Fetch an HTTP/HTTPS URL or test a local API endpoint through Orkeva outbound proxy settings.',
  descriptionZh: '经由全局出站代理发起 HTTP/HTTPS 请求（替代 curl 调试接口或拉取文档）',
  inputSchema: z.object({
    url: z.string().url(),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).default('GET'),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
    maxChars: z.number().int().min(200).max(60000).default(16000),
  }),
  summarizeArgs: (a) => `${a.method} ${networkDiagnosticOrigin(a.url)}`,
  execute: async (input, ctx) => {
    const globalNetwork = ctx.network ?? {
      proxyMode: 'system',
      proxyUrl: '',
      noProxy: 'localhost,127.0.0.1,::1',
      defaultTimeoutMs: 30000,
      maxRetries: 1,
      tlsSkipVerify: false,
    };

    try {
      const { response, effectiveProxy } = await outboundFetch(
        input.url,
        { method: input.method, headers: input.headers, body: input.body },
        { globalNetwork, timeoutMs: 15000 },
      );

      if (!response.ok) {
        const error = httpFailureDiagnostic(response);
        return { ok: false, error, preview: error, data: { status: response.status, effectiveProxy } };
      }
      const text = input.method === 'HEAD' ? '' : await response.text();
      const truncated = text.length > input.maxChars;
      return {
        ok: true,
        data: {
          status: response.status,
          statusText: STATUS_CODES[response.status] ?? '',
          effectiveProxy,
          body: truncated ? text.slice(0, input.maxChars) : text,
          truncated,
        },
        preview: `HTTP ${response.status} (${text.length} chars)`,
      };
    } catch (err) {
      const error = networkErrorDiagnostic(err);
      return { ok: false, error, preview: error };
    }
  },
};

export const reportArtifactTool: ToolDefinition<{
  summary: string;
  decisions: string[];
  openQuestions: string[];
  keyFiles: Array<{ path: string; lineRange?: string; snippet?: string }>;
  documentContent?: string;
}> = {
  name: 'report_artifact',
  category: 'graph',
  permission: 'graph',
  description:
    'Submit a high-fidelity structured completion artifact (summary, key decisions, open questions for user/orchestrator, line-ranged key file snippets, or full document content) so downstream nodes and the Graph Manager receive exact context.',
  descriptionZh: '提交结构化结项产物（结论摘要、关键决策、待确认问题、带行号的关键代码切片或文档正文）',
  inputSchema: z.object({
    summary: z.string().min(1),
    decisions: z.array(z.string()).max(12).default([]),
    openQuestions: z.array(z.string()).max(8).default([]),
    keyFiles: z
      .array(
        z.object({
          path: z.string().min(1),
          lineRange: z.string().optional(),
          snippet: z.string().optional(),
        }),
      )
      .max(12)
      .default([]),
    documentContent: z.string().optional(),
  }),
  summarizeArgs: (a) => `report artifact (${a.keyFiles.length} files, ${a.decisions.length} decisions)`,
  execute: async (input) => {
    return {
      data: input,
      preview: `Reported artifact (${input.decisions.length} decisions, ${input.keyFiles.length} key files)`,
    };
  },
};

export const proposeSubnodesTool: ToolDefinition<{
  nodes: Array<{
    title: string;
    type: z.infer<typeof NodeTypeSchema>;
    prompt: string;
    payloadMode: z.infer<typeof EdgePayloadModeSchema>;
    edgeKind: z.infer<typeof EdgeKindSchema>;
    placementHint: z.infer<typeof PlacementHintSchema>;
  }>;
  reason?: string;
}> = {
  name: 'propose_subnodes',
  category: 'graph',
  permission: 'graph',
  description:
    'Propose 1 to 3 concrete direct downstream nodes when this node has a high-confidence conclusion (subject to engine depth & fan-out guardrails).',
  descriptionZh: '在节点得出明确结论时，受控提议 1~3 个直接下游节点与语义连线（受深度与扇出护栏约束）',
  inputSchema: z.object({
    nodes: z
      .array(
        z.object({
          title: z.string().min(1),
          type: NodeTypeSchema,
          prompt: z.string().min(1),
          payloadMode: EdgePayloadModeSchema.default('summary'),
          edgeKind: EdgeKindSchema.default('context'),
          placementHint: PlacementHintSchema.default('flow'),
        }),
      )
      .min(1)
      .max(3),
    reason: z.string().optional(),
  }),
  summarizeArgs: (a) => `spawn ${a.nodes.length} next node(s)`,
  execute: async (input) => {
    return {
      data: { proposed: input.nodes, reason: input.reason },
      preview: `Proposed ${input.nodes.length} downstream node(s)`,
    };
  },
};

export const RUNTIME_AND_GRAPH_TOOLS = [
  projectInfoTool,
  runShellTool,
  httpFetchTool,
  reportArtifactTool,
  proposeSubnodesTool,
];
