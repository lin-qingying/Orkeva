import { AutoFileReadOriginsSchema, DatabaseObservationSchema, isContextEdge, networkDiagnosticOrigin } from '@orkeva/shared';
import type {
  CompiledContext,
  ContextSlice,
  EdgePayloadMode,
  Graph,
  GraphNode,
  InputEdgeResolution,
  ReviewDocumentIssue, VerifySuccessReceipt,
  Run,
} from '@orkeva/shared';
import { resolveReviewDocumentInput, type PublishedVerification, type MaterialIdentifier } from './review-document-input.js';
import { isLiveToolNode, projectToolSnapshotForModel } from './network-tool-diagnostics.js';

const MODE_PRIORITY: Record<EdgePayloadMode, number> = {
  error: 5,
  diff: 4,
  summary: 3,
  files: 2,
  full: 1,
};

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjkCount++;
  }
  const otherCount = text.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount * 0.85 + otherCount / 3.6));
}

export interface ExtractedPayload {
  content: string;
  preview: string;
  tokens: number;
}

type Projection = Omit<InputEdgeResolution, 'edgeId' | 'compiler'>;

function savedAutoFileReads(node: GraphNode, run?: Run): InputEdgeResolution['autoFileReads'] {
  // Only attribute the actual node artifact selected by this projection, not
  // another run that happens to mention the same file. Keep legacy material unchanged.
  if (!run || typeof run.id !== 'string' || !run.id.trim() || node.latestRunId !== run.id || run.id.startsWith('run_preview_') ||
    run.nodeId !== node.id || run.compiledContext?.nodeId !== node.id ||
    node.status !== 'completed' || run.status !== 'completed' || typeof run.endedAt !== 'number' ||
    !Number.isFinite(run.endedAt) || !Number.isFinite(run.startedAt) || run.endedAt < run.startedAt ||
    run.inputManifest?.version !== 1 ||
    !Array.isArray(run.steps) || !Array.isArray(run.inputManifest.observations)) return;
  const origins = AutoFileReadOriginsSchema.safeParse(run.autoFileReadOrigins);
  const visible = node.artifact?.files;
  const archived = run.artifact?.files;
  if (!origins.success || !Array.isArray(visible) || !Array.isArray(archived) ||
    visible.length !== archived.length || visible.length > 12) return;
  if (visible.some((row, i) => {
    const saved = archived[i]!;
    // Both rows must be the same plain path/role projection from the runner.
    return row?.role !== 'read' || saved?.role !== 'read' || typeof row.path !== 'string' || !row.path || row.path !== saved.path ||
      row.snippet !== undefined || saved.snippet !== undefined ||
      row.lineRange !== undefined || saved.lineRange !== undefined;
  }) || new Set(visible.map((row) => row.path)).size !== visible.length) return;
  const observations = run.inputManifest.observations;
  if (!origins.data.every(({ file, stepIndex, item }) => {
    if (file > visible.length) return false;
    const seen = observations.filter((entry) => entry?.stepIndex === stepIndex);
    const step = run.steps[stepIndex];
    if (seen.length !== 1 || step?.kind !== 'tool' || step.tool !== 'read_file' || step.status !== 'ok' ||
      run.steps.filter((other) => other?.id === step.id).length !== 1) return false;
    const entry = seen[0]!;
    const receipt = entry.readFile;
    if (typeof step.id !== 'string' || !step.id || step.id !== entry.stepId || entry.result !== 'ok' ||
      receipt?.outcome !== 'returned-items' || receipt.resourceVersion !== 'not-recorded' ||
      !Array.isArray(receipt.items) || receipt.items.length > 12 ||
      !receipt.items.every((part, i) => part?.item === i + 1)) return false;
    return receipt.items[item - 1]?.outcome === 'text';
  })) return;
  return { producerRunId: run.id, entries: origins.data };
}

export function extractEdgePayload(
  sourceNode: GraphNode,
  mode: EdgePayloadMode,
  sourceRun?: Run,
  recordProjection?: (projection: Projection) => void,
): ExtractedPayload {
  // 1. Only an explicit full edge can carry tool inputs and output text.
  if (isLiveToolNode(sourceNode)) {
    recordProjection?.({ projection: 'tool-snapshot' });
    const cfg = sourceNode.toolConfig;
    const snap = projectToolSnapshotForModel(cfg, sourceNode.toolSnapshot, mode);
    const lines: string[] = [`[Tool:${cfg?.toolKind ?? 'tool'}] ${sourceNode.title}`];
    const details = mode === 'full';
    const diagnostics = mode === 'summary' || mode === 'error' || details;
    // Database/HTTP inputs are editable independently of their last result.
    // Keep the projected status inside the recorded snapshot section, never
    // as an apparent outcome of the current (possibly newer) configuration.
    if (diagnostics && snap && cfg?.toolKind !== 'database' && cfg?.toolKind !== 'http_client') {
      lines.push(`Status: ${snap.status}`);
    }
    if (cfg?.toolKind === 'terminal') {
      if (details && cfg.command) lines.push(`Command: ${cfg.command}`);
      if (snap?.ports?.length) lines.push(`Detected ports: ${snap.ports.map((p) => `:${p}`).join(', ')}`);
      if (snap?.exitCode != null) lines.push(`Exit code: ${snap.exitCode}`);
      if (snap?.logTail?.length) lines.push('', 'Recent output:', snap.logTail.join('\n'));
    } else if (cfg?.toolKind === 'browser' || cfg?.toolKind === 'http_client') {
      if (diagnostics) {
        const target = cfg.toolKind === 'browser'
          ? sourceNode.toolSnapshot?.browserObservation?.documentOrigin ?? sourceNode.toolSnapshot?.browserObservation?.requestedOrigin
          : cfg.url;
        if (target) {
          const origin = networkDiagnosticOrigin(target);
          if (cfg.toolKind === 'browser') {
            lines.push(`URL: ${origin}`);
          } else {
            const method = cfg.method ?? 'GET';
            const knownMethod = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method);
            lines.push(`Current configured request: ${knownMethod ? method : 'HTTP'} ${origin}`);
          }
        }
        if (cfg.toolKind === 'http_client' && snap) {
          lines.push('', 'Recorded HTTP snapshot (request source not verified against current configuration):',
            `Status: ${snap.status}`);
        }
        if (snap?.httpStatus != null) lines.push(`HTTP ${snap.httpStatus} (${snap.latencyMs ?? 0}ms)`);
        if (snap?.consoleErrors?.length) lines.push('', ...snap.consoleErrors);
        if (snap?.networkErrors?.length) lines.push('', ...snap.networkErrors);
      }
      if (snap?.screenshotUrl) lines.push(`Screenshot asset: ${snap.screenshotUrl}`);
      if (snap?.responsePreview) lines.push('', snap.responsePreview);
    } else if (cfg?.toolKind === 'database') {
      if (details && cfg.dbPath) lines.push(`Current configured database: ${cfg.dbPath}`);
      if (details && cfg.sql) lines.push(`Current configured SQL: ${cfg.sql}`);
      if (diagnostics && snap) {
        // This synchronous projection lacks the full graph/target verification;
        // an observation's presence alone cannot attest equality with the
        // current database path or SQL. Never forward its raw identifiers.
        const capture = DatabaseObservationSchema.safeParse(sourceNode.toolSnapshot?.databaseObservation);
        const hasCapture = capture.success && capture.data.nodeId === sourceNode.id;
        lines.push('', hasCapture
          ? 'Recorded database snapshot (source not verified against current configuration):'
          : 'Recorded database snapshot (source unknown; current configuration is not provenance):',
          `Status: ${snap.status}`);
      }
      if (snap?.tables?.length) {
        lines.push('Tables:', ...snap.tables.map((t) => `- ${t.name}(${t.columns.join(', ')})`));
      }
      if (snap?.rowsTruncated) lines.push('Query result limited to a preview; total row count was not calculated.');
      else if (!details && snap?.rowCount != null) lines.push(`Rows: ${snap.rowCount}`);
      if (snap?.columns?.length && snap.rows) {
        const shown = snap.rows.length;
        const total = snap.rowCount ?? shown;
        if (snap.rowsTruncated) lines.push(`Preview rows (${shown}):`);
        else if (shown < total) lines.push(`Preview rows (${shown} of ${total}):`);
        else lines.push(`Rows (${total}):`);
        lines.push(snap.columns.join(' | '));
        for (const row of snap.rows) {
          lines.push(row.map((v) => String(v ?? '')).join(' | '));
        }
      }
    } else if (cfg?.toolKind === 'live_preview' && diagnostics) {
      const format = cfg.previewFormat === 'svg' || cfg.previewFormat === 'mermaid' ? cfg.previewFormat : 'html';
      lines.push(`Format: ${format}`);
      if (details && cfg.previewCode) lines.push('', cfg.previewCode.slice(0, 6000));
    }
    if (snap?.error) lines.push('', `Error: ${snap.error}`);
    const content = lines.join('\n');
    const single = content.replace(/\s+/g, ' ').trim();
    return {
      content,
      preview: single.length > 140 ? `${single.slice(0, 140)}…` : single,
      tokens: estimateTokens(content),
    };
  }

  // 2. Interactive Decision Nodes: feed the user's selected choice cleanly downstream!
  if (sourceNode.decisionState) {
    recordProjection?.({ projection: 'decision' });
    const ds = sourceNode.decisionState;
    const picked = ds.options.find((o) => o.id === ds.selectedOptionId);
    const lines = [`[Decision] ${ds.question}`];
    if (picked) lines.push(`Selected: ${picked.label}${picked.description ? ` — ${picked.description}` : ''}`);
    if (ds.customAnswer) lines.push(`User note: ${ds.customAnswer}`);
    if (!picked && !ds.customAnswer) lines.push('(Waiting for user decision)');
    const content = lines.join('\n');
    const single = content.replace(/\s+/g, ' ').trim();
    return {
      content,
      preview: single.length > 140 ? `${single.slice(0, 140)}…` : single,
      tokens: estimateTokens(content),
    };
  }

  // 3. First-Class Artifact Entity Nodes (Document / Image / Video / Audio / Structured / File)
  if (sourceNode.artifactEntity) {
    const ent = sourceNode.artifactEntity;
    const activeRev =
      ent.revisions.find((r) => r.version === ent.activeVersion) ??
      ent.revisions[ent.revisions.length - 1];
    const bodyText = activeRev?.content ?? ent.content ?? sourceNode.artifact?.summary ?? '';
    const assetUrl = activeRev?.assetUrl ?? ent.assetUrl;
    const clipBody = mode === 'summary' && bodyText.length > 1200;
    recordProjection?.({
      projection: mode === 'summary' ? 'entity-summary' : 'entity-detail',
      ...(clipBody && { entityProjectionClipped: true }),
      ...(activeRev && { entityRevisionId: activeRev.id, entityRevisionVersion: activeRev.version }),
      entityUsesUnversionedValue: (activeRev?.content == null && !!bodyText)
        || (activeRev?.assetUrl == null && !!assetUrl) || (!!assetUrl && !!ent.mimeType),
    });
    const lines: string[] = [`[Artifact:${ent.kind} v${ent.activeVersion}] ${sourceNode.title}`];
    if (assetUrl) lines.push(`Asset URL: ${assetUrl}${ent.mimeType ? ` (${ent.mimeType})` : ''}`);
    if (bodyText) {
      lines.push('', clipBody ? `${bodyText.slice(0, 1200)}…` : bodyText);
    }
    const content = lines.join('\n');
    const single = content.replace(/\s+/g, ' ').trim();
    return {
      content,
      preview: single.length > 140 ? `${single.slice(0, 140)}…` : single,
      tokens: estimateTokens(content),
    };
  }

  const artifact = sourceNode.artifact;

  if (!artifact) {
    recordProjection?.({ projection: sourceNode.type === 'goal' ? 'goal' : 'awaiting-artifact' });
    const fallback =
      sourceNode.type === 'goal'
        ? `目标需求：${sourceNode.prompt}`
        : `[等待上游产出] ${sourceNode.title}: ${sourceNode.prompt}`;
    return {
      content: fallback,
      preview: fallback.slice(0, 140),
      tokens: estimateTokens(fallback),
    };
  }

  let projection: Projection = { projection: mode };
  let content = '';
  switch (mode) {
    case 'summary': {
      const lines: string[] = [artifact.summary];
      if (artifact.decisions.length > 0) {
        lines.push('', '关键决策：');
        for (const d of artifact.decisions) lines.push(`- ${d}`);
      }
      if (artifact.openQuestions.length > 0) {
        lines.push('', '待确认项：');
        for (const q of artifact.openQuestions) lines.push(`- ${q}`);
      }
      content = lines.join('\n');
      break;
    }
    case 'diff': {
      if (artifact.diff && artifact.diff.trim().length > 0) {
        content = `变更统计：+${artifact.insertions} -${artifact.deletions} · ${artifact.filesChanged} files\n\n${artifact.diff}`;
      } else {
        projection = { projection: 'summary-fallback' };
        content = `（该节点未产生代码 Diff）\n摘要：${artifact.summary}`;
      }
      break;
    }
    case 'files': {
      if (artifact.files.length > 0) {
        const autoFileReads = recordProjection ? savedAutoFileReads(sourceNode, sourceRun) : undefined;
        if (autoFileReads) projection = { projection: 'files', autoFileReads };
        content = artifact.files
          .map((f) => {
            const loc = f.lineRange ? `:${f.lineRange}` : '';
            const role = f.role ? ` [${f.role}]` : '';
            const snippet = f.snippet ? `\n${f.snippet}` : '';
            return `// ${f.path}${loc}${role}${snippet}`;
          })
          .join('\n\n');
      } else {
        projection = { projection: 'summary-fallback' };
        content = `关联文件列表为空。\n摘要：${artifact.summary}`;
      }
      break;
    }
    case 'error': {
      if (artifact.testResult) {
        const tr = artifact.testResult;
        content = [
          `命令：${tr.command}`,
          `退出码：${tr.exitCode} (通过 ${tr.passed} / 失败 ${tr.failed})`,
          tr.errorSummary ? `核心诊断：${tr.errorSummary}` : '',
          '',
          tr.output,
        ]
          .filter(Boolean)
          .join('\n');
      } else {
        projection = { projection: 'summary-fallback' };
        content = `无错误输出。\n摘要：${artifact.summary}`;
      }
      break;
    }
    case 'full': {
      const parts: string[] = [`[摘要]\n${artifact.summary}`];
      if (artifact.files.length > 0) {
        parts.push(
          `[关键文件]\n${artifact.files
            .map((f) => `- ${f.path}${f.lineRange ? `:${f.lineRange}` : ''}${f.snippet ? `\n${f.snippet}` : ''}`)
            .join('\n')}`,
        );
      }
      if (artifact.diff) parts.push(`[Git Diff]\n${artifact.diff}`);
      if (artifact.testResult) parts.push(`[验证输出]\n${artifact.testResult.output}`);
      if (sourceRun && sourceRun.steps.length > 0) {
        projection = { projection: 'full', traceRunId: sourceRun.id };
        parts.push(
          `[完整执行轨迹]\n${sourceRun.steps
            .map(formatRunStepForModel)
            .join('\n')}`,
        );
      }
      content = parts.join('\n\n');
      break;
    }
  }

  recordProjection?.(projection);
  const singleLine = content.replace(/\s+/g, ' ').trim();
  const preview = singleLine.length > 140 ? `${singleLine.slice(0, 140)}…` : singleLine;
  return {
    content,
    preview,
    tokens: estimateTokens(content),
  };
}

function formatRunStepForModel(step: Run['steps'][number]): string {
  if (step.kind !== 'tool') return `[${step.kind}] ${step.content}`;
  if (step.tool === 'http_fetch') {
    // Old runs can have the original credential-bearing URL in argsSummary or preview.
    const state = ['running', 'ok', 'error'].includes(step.status) ? step.status : 'unknown';
    return `[tool:http_fetch] => ${state}`;
  }
  return `[tool:${step.tool}] ${step.argsSummary} => ${step.preview ?? step.status}`;
}

export function compileNodeContext(
  graph: Graph,
  nodeId: string,
  runsById: Record<string, Run> = {},
  recordResolution?: (resolution: InputEdgeResolution) => void,
  identifyRequiredDocument?: MaterialIdentifier,
  publishedProof?: PublishedVerification,
  released?: VerifySuccessReceipt,
): CompiledContext {
  const nodeMap = new Map<string, GraphNode>(graph.nodes.map((n) => [n.id, n]));
  const targetNode = nodeMap.get(nodeId);
  const budgetTokens = targetNode?.config.budgetTokens ?? 16000;
  const blocked = (reviewDocumentIssue: ReviewDocumentIssue): CompiledContext => ({
    nodeId, rootGoal: '', slices: [], totalTokens: 0, budgetTokens, compiledAt: Date.now(), reviewDocumentIssue,
  });
  const binding = targetNode?.reviewDocumentInput;
  const required = targetNode && binding
    ? resolveReviewDocumentInput(graph, targetNode, binding, identifyRequiredDocument) : undefined;
  if (required && 'issue' in required) return blocked(required.issue);
  const requiredTokens = required ? estimateTokens(required.body) : 0;
  if (requiredTokens > budgetTokens) return blocked('budget-insufficient');


  const gate = binding?.waitFor;
  if (gate && (released?.condition !== 'success' || released.sourceNodeId !== gate.sourceNodeId)) return blocked('wait-not-released');
  const proof = binding?.proof;
  let proofTokens = 0;
  if (proof) {
    if (!publishedProof || publishedProof.sourceNodeId !== proof.sourceNodeId) return blocked('proof-not-produced');
    proofTokens = estimateTokens(publishedProof.content);
    if (requiredTokens + proofTokens > budgetTokens) return blocked('proof-budget-insufficient');
  }

  const incomingEdges = graph.edges.filter((e) => e.target === nodeId && isContextEdge(e));
  const rawSlices: ContextSlice[] = [];
  const projections: Projection[] = [];

  for (const edge of incomingEdges) {
    if (gate && edge.id === gate.edgeId) continue; // No output, trace, placeholder or budget for an order-only link.
    if (proof && publishedProof && edge.id === proof.edgeId) {
      rawSlices.push({ edgeId: edge.id, sourceNodeId: edge.source, sourceTitle: nodeMap.get(edge.source)!.title,
        mode: edge.payloadMode, content: publishedProof.content, tokens: proofTokens, truncated: false });
      if (recordResolution) projections.push({ projection: 'verification-result-v1', proof: {
        batchId: publishedProof.batchId, approvedRevision: publishedProof.approvedRevision, sourceRunId: publishedProof.sourceRunId, port: proof.port, output: proof.output,
      } });
      continue;
    }
    if (required && binding && edge.id === required.edge.id) {
      // Entire saved document text only: no active revision metadata, unversioned
      // content or asset fallback, and no legacy truncated text projection.
      rawSlices.push({ edgeId: edge.id, sourceNodeId: required.source.id, sourceTitle: required.source.title,
        mode: 'full', content: required.body, tokens: requiredTokens, truncated: false });
      if (recordResolution) projections.push({ projection: 'entity-detail', entityRevisionId: binding.revisionId,
        entityRevisionVersion: binding.revisionVersion, fixedDocumentPort: binding.port, entityUsesUnversionedValue: false });
      continue;
    }
    const sourceNode = nodeMap.get(edge.source);
    if (!sourceNode) continue;
    const sourceRun = sourceNode.latestRunId ? runsById[sourceNode.latestRunId] : undefined;
    const extracted = extractEdgePayload(sourceNode, edge.payloadMode, sourceRun,
      recordResolution ? (p) => { projections.push(p); } : undefined);
    rawSlices.push({
      edgeId: edge.id,
      sourceNodeId: sourceNode.id,
      sourceTitle: sourceNode.title,
      mode: edge.payloadMode,
      content: extracted.content,
      tokens: extracted.tokens,
      truncated: false,
    });
  }

  // The existing budget covers transmitted slice contents (including markers),
  // not the separately rendered XML tags, root goal or other prompt text.
  let totalTokens = rawSlices.reduce((acc, s) => acc + s.tokens, 0);
  const slices: Array<ContextSlice | undefined> = [...rawSlices];
  if (totalTokens > budgetTokens) {
    const sortedIndices = rawSlices
      .map((_, idx) => idx)
      .filter((idx) => rawSlices[idx]!.edgeId !== required?.edge.id)
      .sort((a, b) => MODE_PRIORITY[rawSlices[a]!.mode] - MODE_PRIORITY[rawSlices[b]!.mode]);

    // Preserve the existing 80-token cushion when possible, never as a hard minimum.
    for (const minimum of [80, 0]) {
      for (const idx of sortedIndices) {
        if (totalTokens <= budgetTokens) break;
        const current = slices[idx];
        if (!current) continue;
        const targetTokens = Math.max(minimum, current.tokens - (totalTokens - budgetTokens));
        if (targetTokens >= current.tokens) continue;
        // Always cut the original, so a second pass cannot copy a prior cutoff marker.
        const clipped = clipSliceToBudget(rawSlices[idx]!, targetTokens);
        totalTokens += (clipped?.tokens ?? 0) - current.tokens;
        slices[idx] = clipped;
      }
    }
  }

  if (recordResolution) {
    rawSlices.forEach((slice, index) => {
      const { autoFileReads, ...projection } = projections[index]!;
      const compiler = !slices[index] ? 'budget-omitted' : slices[index]!.truncated ? 'budget-truncated' : 'included';
      recordResolution({
        ...projection, edgeId: slice.edgeId, compiler,
        ...(compiler === 'included' && autoFileReads && { autoFileReads }),
      });
    });
  }

  return {
    nodeId,
    rootGoal: targetNode?.config.inheritGoal === false ? '' : graph.rootGoal,
    slices: slices.filter((slice): slice is ContextSlice => slice !== undefined),
    totalTokens,
    budgetTokens,
    compiledAt: Date.now(),
  };
}

const CONTEXT_CUTOFF_MARKER = '... [已按上下文预算裁剪]';

function clipSliceToBudget(slice: ContextSlice, budget: number): ContextSlice | undefined {
  let content = CONTEXT_CUTOFF_MARKER;
  let tokens = estimateTokens(content);
  if (tokens > budget) return;

  // Binary-search actual estimates of the retained prefix plus the cutoff marker.
  const text = slice.content;
  const graphemes = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)
    : undefined;
  let low = 1;
  let high = text.length - 1;
  while (low <= high) {
    const at = Math.floor((low + high) / 2);
    const before = text.charCodeAt(at - 1);
    const after = text.charCodeAt(at);
    // At least preserve surrogate pairs if the runtime does not offer Intl.Segmenter.
    const splitsPair = before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
    const end = graphemes?.containing(at)?.index ?? (splitsPair ? at - 1 : at);
    const candidate = end === 0 ? CONTEXT_CUTOFF_MARKER : text.slice(0, end) + '\n' + CONTEXT_CUTOFF_MARKER;
    const candidateTokens = estimateTokens(candidate);
    if (candidateTokens <= budget) {
      content = candidate;
      tokens = candidateTokens;
      low = at + 1;
    } else {
      high = at - 1;
    }
  }
  return { ...slice, content, tokens, truncated: true };
}

export function formatCompiledContextXml(ctx: CompiledContext): string {
  const goalAttr = ctx.rootGoal ? ` root_goal="${escapeXmlAttr(ctx.rootGoal)}"` : '';
  if (ctx.slices.length === 0) {
    return `<upstream_context${goalAttr} />\n`;
  }
  const inner = ctx.slices
    .map(
      (s) =>
        `  <from node="${escapeXmlAttr(s.sourceNodeId)}" title="${escapeXmlAttr(s.sourceTitle)}" mode="${s.mode}" tokens="${s.tokens}"${s.truncated ? ' truncated="true"' : ''}>\n${indent(s.content, 4)}\n  </from>`,
    )
    .join('\n');
  return `<upstream_context${goalAttr}>\n${inner}\n</upstream_context>`;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => `${pad}${line}`)
    .join('\n');
}
