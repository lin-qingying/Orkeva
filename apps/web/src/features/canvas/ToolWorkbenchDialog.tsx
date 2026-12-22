import { localToolExample } from '../../services/tool-example';
import { useEffect, useId, useRef, useState } from 'react';
import type { ToolNodeConfig } from '@orkeva/shared';
import {
  AlertCircle,
  Database,
  Eye,
  Globe,
  Monitor,
  Play,
  RefreshCw,
  Send,
  Smartphone,
  Square,
  Tablet,
  Terminal,
  Wrench,
} from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { AssetImage } from '../../components/ui/AssetImage';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useEditorComposition } from '../../components/ui/editor-composition';
import { Input, Textarea } from '../../components/ui/Input';
import { FieldRow } from '../../components/ui/SectionCard';
import { Select } from '../../components/ui/Select';
import { fixedEditorConfirmation, fixedEditorConfirmationDecision } from '../../components/ui/fixed-editor-shortcut';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

/**
 * Full Interactive Software Tool Workbench Modal:
 * Opens on double-clicking any live Tool node (`terminal` | `browser` | `http_client` | `database` | `live_preview`)
 * so humans and AI share the exact same live tool instance without cluttering or freezing the zoomed canvas.
 */
export function ToolWorkbenchDialog() {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const runSqlLabel = isZh ? '执行 SQL' : 'Run SQL';
  const notify = useNotificationStore((s) => s.notify);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const graph = useGraphStore((s) => s.graph);
  const nodeId = useGraphStore((s) => s.activeToolWorkbenchNodeId);
  const close = useGraphStore((s) => s.closeToolWorkbench);

  const node = graph?.nodes.find((n) => n.id === nodeId);
  const cfg = node?.toolConfig;
  const snap = node?.toolSnapshot;

  const [command, setCommand] = useState('');
  const [stdinLine, setStdinLine] = useState('');
  const [url, setUrl] = useState('');
  const [committedUrl, setCommittedUrl] = useState('');
  const [browserMode, setBrowserMode] = useState<'iframe' | 'snapshot'>('iframe');
  const [viewport, setViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [iframeKey, setIframeKey] = useState(1);
  const [method, setMethod] = useState<NonNullable<ToolNodeConfig['method']>>('GET');
  const [headersJson, setHeadersJson] = useState('{}');
  const [reqBody, setReqBody] = useState('');
  const [dbPath, setDbPath] = useState('');
  const [sql, setSql] = useState('');
  const [previewFormat, setPreviewFormat] = useState<'html' | 'svg' | 'mermaid'>('html');
  const [previewCode, setPreviewCode] = useState('');
  const [running, setRunning] = useState(false);
  const runInFlight = useRef(false);
  const composition = useEditorComposition();
  const stdinId = useId();
  const previewCodeId = useId();
  const termPreRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!node || !cfg) return;
    const initUrl = cfg.url ?? localToolExample();
    setCommand(cfg.command ?? '');
    setUrl(initUrl);
    setCommittedUrl(initUrl);
    setViewport(cfg.viewport ?? 'desktop');
    setMethod(cfg.method ?? 'GET');
    setHeadersJson(cfg.headers ? JSON.stringify(cfg.headers, null, 2) : '{}');
    setReqBody(cfg.body ?? '');
    setDbPath(cfg.dbPath ?? '');
    setSql(cfg.sql ?? "SELECT name FROM sqlite_master WHERE type='table';");
    setPreviewFormat(cfg.previewFormat ?? 'html');
    setPreviewCode(
      cfg.previewCode ??
        '<!doctype html><html><body style="font-family:sans-serif;padding:24px;"><h2>Live Preview</h2></body></html>',
    );
  }, [node?.id]);

  // Auto-scroll live terminal output to bottom when new lines stream in
  useEffect(() => {
    const el = termPreRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [snap?.logTail?.length]);

  if (!activeTaskId || !node || !cfg) return null;

  const persistAndRun = async (patch: Partial<ToolNodeConfig>) => {
    if (runInFlight.current) return;
    runInFlight.current = true;
    setRunning(true);
    try {
      await apiClient.updateNode(activeTaskId, node.id, {
        toolConfig: { ...cfg, ...patch, toolKind: cfg.toolKind },
      });
      await apiClient.runToolNode(activeTaskId, node.id, patch);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Execution failed', { kind: 'error' });
    } finally {
      runInFlight.current = false;
      setRunning(false);
    }
  };

  const handleSendFixNode = async (errorContext: string) => {
    await apiClient.appendNode(activeTaskId, node.id, {
      title: isZh ? `修复 · ${node.title}` : `Fix · ${node.title}`,
      prompt: errorContext,
      type: 'fix',
      edgeKind: 'feedback',
      payloadMode: 'error',
      placementHint: 'flow',
      autoRun: true,
    });
    notify(isZh ? '已生成修复节点并开始排查' : 'Spawned fix node', { kind: 'success' });
    close();
  };

  const renderTerminal = () => (
    <div className="flex h-[560px] max-h-[78vh] flex-col">
      <div className="flex flex-wrap items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? '终端命令' : 'Terminal command'} className="flex-1 basis-[220px]" control={
          <Input
            mono
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onCommit={(event) => void persistAndRun({ command: event.currentTarget.value })}
            placeholder={isZh ? '输入命令（例如 pnpm dev 或 pnpm test）' : 'Command (e.g. pnpm dev)'}
          />
        } />
        <Button variant="primary" size="sm" disabled={running} onClick={() => void persistAndRun({ command })}>
          <Play className="h-3.5 w-3.5" />
          <span>{snap?.status === 'running' ? (isZh ? '重启' : 'Restart') : isZh ? '运行' : 'Run'}</span>
        </Button>
        {snap?.status === 'running' && (
          <Button
            variant="danger"
            size="sm"
            onClick={() => void apiClient.stopToolNode(activeTaskId, node.id)}
          >
            <Square className="h-3 w-3 fill-current" />
            <span>{isZh ? '停止' : 'Stop'}</span>
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            void handleSendFixNode(
              `根据终端「${node.title}」的最新日志定位报错并修复。`,
            )
          }
        >
          <Wrench className="h-3.5 w-3.5" />
          <span>{isZh ? '发给修复节点' : 'Send to Fix'}</span>
        </Button>
      </div>

      {snap?.ports && snap.ports.length > 0 && (
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-input)] px-4 py-1.5 text-[11px] text-[var(--text-muted)]">
          <span>{isZh ? '检测到监听端口：' : 'Detected ports:'}</span>
          {snap.ports.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                void apiClient
                  .appendNode(activeTaskId, node.id, {
                    title: `Browser :${p}`,
                    prompt: `http://localhost:${p}`,
                    type: 'tool',
                    nodeKind: 'tool',
                    edgeKind: 'produces',
                    payloadMode: 'summary',
                    toolConfig: { toolKind: 'browser', url: `http://localhost:${p}`, viewport: 'desktop' },
                    autoRun: false,
                  })
                  .then(() => {
                    notify(
                      isZh
                        ? `已创建 localhost:${p} 浏览器节点`
                        : `Created browser node for localhost:${p}`,
                      { kind: 'success' },
                    );
                  })
                  .catch((err) =>
                    notify(err instanceof Error ? err.message : 'Failed to create browser node', {
                      kind: 'error',
                    }),
                  );
              }}
              className="cursor-pointer rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 font-mono text-[10.5px] text-sky-500 hover:bg-sky-500/20"
            >
              http://localhost:{p}
            </button>
          ))}
        </div>
      )}

      <pre
        ref={termPreRef}
        className="flex-1 overflow-auto bg-[#0c0e12] p-4 font-mono text-[11.5px] leading-[1.6] text-slate-200"
      >
        {snap?.logTail?.join('\n') || (isZh ? '点击上方「运行」启动实时终端…' : 'Click Run to start live terminal…')}
      </pre>

      <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2.5">
        <label htmlFor={stdinId} className="shrink-0 text-[11px] text-[var(--text-secondary)]">
          {isZh ? '终端输入' : 'Terminal input'}
        </label>
        <input
          id={stdinId}
          type="text"
          {...composition.bindings}
          value={stdinLine}
          onChange={(e) => setStdinLine(e.target.value)}
          onKeyDown={(event) => {
            const decision = composition.plainEnterDecision(event);
            if (decision === 'pass') return;
            event.preventDefault();
            const text = event.currentTarget.value;
            if (decision !== 'activate' || snap?.status !== 'running' || !text.trim()) return;
            void apiClient.sendToolInput(activeTaskId, node.id, text);
            setStdinLine('');
          }}
          placeholder={
            snap?.status === 'running'
              ? isZh
                ? '向运行中的终端发送输入…'
                : 'Send stdin to running process…'
              : isZh
                ? '进程未运行，请先点击上方运行'
                : 'Start process first to send input'
          }
          disabled={snap?.status !== 'running'}
          className="flex-1 bg-transparent font-mono text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none disabled:opacity-45"
        />
      </div>
    </div>
  );

  const renderBrowser = () => {
    const frameW = viewport === 'mobile' ? 390 : viewport === 'tablet' ? 768 : '100%';
    const commitBrowserUrl = (draft = url) => {
      if (runInFlight.current) return;
      const trimmed = draft.trim();
      if (!/^https?:\/\//i.test(trimmed)) {
        notify(
          isZh ? '请输入以 http:// 或 https:// 开头的完整地址' : 'URL must start with http:// or https://',
          { kind: 'error' },
        );
        return;
      }
      setCommittedUrl(trimmed);
      setIframeKey((k) => k + 1);
      void persistAndRun({ url: trimmed, viewport });
    };
    const safeIframeSrc = /^https?:\/\//i.test(committedUrl.trim()) ? committedUrl.trim() : 'about:blank';
    return (
      <div className="flex h-[620px] max-h-[80vh] flex-col">
        <div className="flex flex-wrap items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
          <FieldRow layout="stacked" label={isZh ? '浏览器地址' : 'Browser address'} className="flex-1 basis-[240px]" control={
            <Input
              mono
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onCommit={(event) => commitBrowserUrl(event.currentTarget.value)}
              placeholder={localToolExample()}
            />
          } />

          <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-0.5">
            {(
              [
                ['desktop', Monitor, isZh ? '桌面视口' : 'Desktop viewport'],
                ['tablet', Tablet, isZh ? '平板视口' : 'Tablet viewport'],
                ['mobile', Smartphone, isZh ? '手机视口' : 'Mobile viewport'],
              ] as const
            ).map(([vp, Icon, label]) => (
              <IconButton
                key={vp}
                size="sm"
                label={label}
                icon={<Icon className="h-3.5 w-3.5" />}
                aria-pressed={viewport === vp}
                onClick={() => setViewport(vp)}
              />
            ))}
          </div>

          <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setBrowserMode('iframe')}
              className={`cursor-pointer rounded-md px-2 py-1 transition ${
                browserMode === 'iframe'
                  ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isZh ? '实时交互' : 'Live'}
            </button>
            <button
              type="button"
              onClick={() => setBrowserMode('snapshot')}
              className={`cursor-pointer rounded-md px-2 py-1 transition ${
                browserMode === 'snapshot'
                  ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isZh ? '真实截图' : 'Snapshot'}
            </button>
          </div>

          <Button
            variant="secondary"
            size="sm"
            disabled={running}
            onClick={() => commitBrowserUrl()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
            <span>{isZh ? '刷新探测' : 'Reload'}</span>
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex flex-1 items-start justify-center overflow-auto bg-[var(--bg-canvas)] p-3">
            {browserMode === 'snapshot' ? (
              snap?.screenshotUrl ? (
                <AssetImage
                  src={snap.screenshotUrl}
                  alt={snap.pageTitle || node.title}
                  style={{ maxWidth: frameW }}
                  className="rounded-xl border border-[var(--border-default)] bg-white shadow-sm"
                />
              ) : (
                <div className="flex h-full min-h-[360px] w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] p-6 text-center text-[12px] text-[var(--text-muted)]">
                  <span>
                    {isZh
                      ? '点击上方「刷新探测」由无头浏览器捕获真实页面截图与控制台诊断'
                      : 'Click Reload to capture a real headless browser screenshot & diagnostics'}
                  </span>
                </div>
              )
            ) : (
              <iframe
                key={iframeKey}
                src={safeIframeSrc}
                title={node.title}
                style={{ width: frameW }}
                className="h-full min-h-[460px] rounded-xl border border-[var(--border-default)] bg-white shadow-sm"
              />
            )}
          </div>

          <div className="flex w-[250px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 text-[11.5px]">
            <div className="mb-2 font-semibold text-[var(--text-primary)]">
              {isZh ? '页面状态与诊断' : 'Page Diagnostics'}
            </div>
            <div className="space-y-1.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
              <div>Title: {snap?.pageTitle || '—'}</div>
              <div>HTTP: {snap?.httpStatus ?? '—'} {snap?.latencyMs != null ? `(${snap.latencyMs}ms)` : ''}</div>
            </div>
            {(snap?.consoleErrors?.length || snap?.networkErrors?.length) ? (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center gap-1 text-[11px] font-medium text-rose-500">
                  <AlertCircle className="h-3.5 w-3.5" />
                  <span>{isZh ? '异常记录' : 'Errors'}</span>
                </div>
                <div className="max-h-48 space-y-1 overflow-y-auto font-mono text-[10px] text-rose-500">
                  {[...(snap?.consoleErrors ?? []), ...(snap?.networkErrors ?? [])].map((e, i) => (
                    <div key={i} className="rounded bg-rose-500/10 p-1.5">{e}</div>
                  ))}
                </div>
                <Button
                  variant="secondary"
                  size="xs"
                  className="mt-2 w-full"
                  onClick={() =>
                    void handleSendFixNode(`排查并修复内置浏览器访问 ${url} 时的页面与接口报错。`)
                  }
                >
                  <Wrench className="h-3 w-3" />
                  <span>{isZh ? '发给修复节点' : 'Send to Fix'}</span>
                </Button>
              </div>
            ) : (
              <p className="mt-3 text-[11px] text-[var(--text-muted)]">
                {isZh
                  ? '提示：外部站点若禁止 iframe 嵌入，可优先用于本地开发服务（localhost）实时交互预览。'
                  : 'Note: best suited for local dev servers (localhost) and embeddable web pages.'}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderHttpClient = () => (
    <div className="flex h-[560px] max-h-[78vh] flex-col">
      <div className="flex items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? 'HTTP 方法' : 'HTTP method'} control={
          <Select
            size="sm"
            value={method}
            onChange={(v) => setMethod(v as NonNullable<ToolNodeConfig['method']>)}
            options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((m) => ({ value: m, label: m }))}
            className="w-28"
          />
        } />
        <FieldRow layout="stacked" label={isZh ? '请求地址' : 'Request URL'} className="flex-1" control={
          <Input mono value={url} onChange={(e) => setUrl(e.target.value)} placeholder={localToolExample()} />
        } />
        <Button
          variant="primary"
          size="sm"
          disabled={running}
          onClick={() => {
            let parsedHeaders: Record<string, string> | undefined;
            try {
              const raw = JSON.parse(headersJson) as unknown;
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                throw new Error('Must be JSON object');
              }
              parsedHeaders = Object.fromEntries(
                Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
              );
            } catch {
              notify(
                isZh ? 'Headers 必须是合法 JSON 对象' : 'Headers must be a valid JSON object',
                { kind: 'error' },
              );
              return;
            }
            void persistAndRun({ method, url, headers: parsedHeaders, body: reqBody });
          }}
        >
          <Send className="h-3.5 w-3.5" />
          <span>{running ? (isZh ? '请求中…' : 'Sending…') : isZh ? '发送请求' : 'Send'}</span>
        </Button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-subtle)] md:grid-cols-2 md:divide-x md:divide-y-0">
        <div className="space-y-3 overflow-y-auto p-4">
          <FieldRow layout="stacked" label={isZh ? '请求头（JSON）' : 'Headers (JSON)'} control={
            <Textarea mono rows={4} value={headersJson} onChange={(e) => setHeadersJson(e.target.value)} />
          } />
          {method !== 'GET' && method !== 'HEAD' && (
            <FieldRow layout="stacked" label={isZh ? '请求正文' : 'Request body'} control={
              <Textarea mono rows={8} value={reqBody} onChange={(e) => setReqBody(e.target.value)} />
            } />
          )}
        </div>

        <div className="flex min-h-0 flex-col overflow-hidden p-4">
          <div className="mb-2 flex items-center justify-between font-mono text-[11px]">
            <span className="font-medium text-[var(--text-primary)]">Response</span>
            {snap?.httpStatus != null && (
              <span className={snap.httpStatus < 400 ? 'text-emerald-500' : 'text-rose-500'}>
                HTTP {snap.httpStatus} · {snap.latencyMs}ms
              </span>
            )}
          </div>
          <pre className="flex-1 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {snap?.responsePreview || snap?.error || (isZh ? '点击「发送请求」查看响应…' : 'Click Send to inspect response…')}
          </pre>
        </div>
      </div>
    </div>
  );

  const renderDatabase = () => (
    <div className="flex h-[580px] max-h-[80vh] flex-col">
      <div className="flex items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? 'SQLite 文件' : 'SQLite file'} className="flex-1" control={
          <Input
            mono
            value={dbPath}
            onChange={(e) => setDbPath(e.target.value)}
            placeholder={isZh ? 'SQLite 文件路径（留空默认打开当前工作台库）' : 'SQLite path (empty = workspace db)'}
          />
        } />
        <ActionButton
          variant="primary"
          size="sm"
          label={runSqlLabel}
          fixedShortcut={fixedEditorConfirmation}
          disabled={running}
          onClick={() => void persistAndRun({ dbPath, sql })}
        >
          <Play aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{runSqlLabel}</span>
        </ActionButton>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="w-[210px] shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3">
          <div className="mb-2 text-[11px] font-semibold text-[var(--text-muted)]">
            {isZh ? `数据表 (${snap?.tables?.length ?? 0})` : `Tables (${snap?.tables?.length ?? 0})`}
          </div>
          <div className="space-y-1">
            {(snap?.tables ?? []).map((tb) => (
              <button
                key={tb.name}
                type="button"
                onClick={() => {
                  const nextSql = `SELECT * FROM "${tb.name}" LIMIT 50;`;
                  setSql(nextSql);
                  void persistAndRun({ dbPath, sql: nextSql });
                }}
                className="flex w-full cursor-pointer flex-col rounded-lg px-2 py-1.5 text-left transition hover:bg-[var(--bg-hover)]"
              >
                <span className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                  {tb.name}
                </span>
                <span className="truncate font-mono text-[9.5px] text-[var(--text-muted)]">
                  {tb.columns.slice(0, 4).join(', ')}
                </span>
              </button>
            ))}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-4">
          <FieldRow layout="stacked" label={isZh ? 'SQL 查询' : 'SQL query'} control={
            <Textarea
              mono
              rows={4}
              {...composition.bindings}
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(event) => {
                if (event.defaultPrevented || composition.isProtected(event)) return;
                const decision = fixedEditorConfirmationDecision(event.nativeEvent);
                if (decision === 'pass') return;
                event.preventDefault();
                if (decision === 'activate') void persistAndRun({ dbPath, sql });
              }}
            />
          } />

          <div className="mt-3 min-h-0 flex-1 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]">
            {snap?.error ? (
              <div className="p-4 font-mono text-[11.5px] text-rose-500">{snap.error}</div>
            ) : snap?.columns && snap.rows ? (
              <table className="w-full text-left font-mono text-[11px]">
                {snap.rowsTruncated && (
                  <caption className="px-3 py-2 text-left text-[var(--text-muted)]">
                    {snap.rows.length === 0
                      ? (isZh ? '单行超出预览上限，未计算总行数' : 'Row exceeds preview limit; total not counted')
                      : (isZh ? `仅预览前 ${snap.rows.length} 行，未计算总行数` : `Showing the first ${snap.rows.length} rows; total not counted`)}
                  </caption>
                )}
                <thead className="sticky top-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]">
                  <tr>
                    {snap.columns.map((c) => (
                      <th key={c} className="px-3 py-1.5 font-medium">{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
                  {snap.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[var(--bg-hover)]">
                      {row.map((val, cIdx) => (
                        <td key={cIdx} className="max-w-[260px] truncate px-3 py-1.5">
                          {val === null || val === undefined ? 'NULL' : String(val)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">
                {isZh ? '点击「执行 SQL」或左侧表名查看结果' : 'Run SQL or click a table on the left'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  const renderLivePreview = () => (
    <div className="flex h-[580px] max-h-[80vh] flex-col">
      <div className="flex items-end justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? '预览格式' : 'Preview format'} control={
          <Select
            size="sm"
            value={previewFormat}
            onChange={(v) => setPreviewFormat(v as 'html' | 'svg' | 'mermaid')}
            options={[
              { value: 'html', label: 'HTML / CSS / JS' },
              { value: 'svg', label: 'SVG Vector' },
            ]}
            className="w-44"
          />
        } />
        <Button variant="primary" size="sm" onClick={() => void persistAndRun({ previewFormat, previewCode })}>
          <span>{isZh ? '保存并同步到画布' : 'Save to node'}</span>
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-subtle)] md:grid-cols-2 md:divide-x md:divide-y-0">
        <div className="flex min-h-0 flex-col bg-[var(--bg-input)]">
          <label htmlFor={previewCodeId} className="px-4 pt-2.5 text-[11px] font-medium text-[var(--text-secondary)]">
            {isZh ? '预览代码' : 'Preview code'}
          </label>
          <textarea
            id={previewCodeId}
            value={previewCode}
            onChange={(e) => setPreviewCode(e.target.value)}
            className="min-h-0 w-full flex-1 resize-none bg-[var(--bg-input)] p-4 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] outline-none"
          />
        </div>
        <iframe
          sandbox="allow-scripts"
          srcDoc={previewFormat === 'svg' ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;">${previewCode}</body></html>` : previewCode}
          title={node.title}
          className="h-full w-full bg-white"
        />
      </div>
    </div>
  );

  const headerIcon =
    cfg.toolKind === 'terminal' ? (
      <Terminal className="h-4 w-4 text-emerald-500" />
    ) : cfg.toolKind === 'browser' ? (
      <Globe className="h-4 w-4 text-sky-500" />
    ) : cfg.toolKind === 'http_client' ? (
      <Send className="h-4 w-4 text-violet-500" />
    ) : cfg.toolKind === 'database' ? (
      <Database className="h-4 w-4 text-amber-500" />
    ) : (
      <Eye className="h-4 w-4 text-pink-500" />
    );

  return (
    <Dialog
      open={Boolean(node)}
      onClose={close}
      title={node.title}
      description={
        cfg.toolKind === 'terminal'
          ? cfg.command || (isZh ? '交互式终端工作台' : 'Interactive terminal workbench')
          : cfg.toolKind === 'browser'
            ? cfg.url || 'Browser workbench'
            : cfg.toolKind === 'http_client'
              ? `${cfg.method ?? 'GET'} ${cfg.url ?? ''}`
              : cfg.toolKind === 'database'
                ? cfg.dbPath || 'SQLite Workbench'
                : 'Live Preview Sandbox'
      }
      maxWidthClass="max-w-[960px]"
    >
      <div className="relative">
        <span className="sr-only">{headerIcon}</span>
        {cfg.toolKind === 'terminal' && renderTerminal()}
        {cfg.toolKind === 'browser' && renderBrowser()}
        {cfg.toolKind === 'http_client' && renderHttpClient()}
        {cfg.toolKind === 'database' && renderDatabase()}
        {cfg.toolKind === 'live_preview' && renderLivePreview()}
      </div>
    </Dialog>
  );
}
