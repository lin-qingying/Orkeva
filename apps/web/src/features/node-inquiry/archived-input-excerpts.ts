import type { Run } from '@orkeva/shared';

export const ARCHIVED_EXCERPT_LIMIT = 600;
const stableId = /^[A-Za-z0-9_-]{1,160}$/u;
const materialLink = /(?:https?|ftp|ssh|sftp|file|data|blob|mailto|s3|gs|wss?):|[a-z][a-z0-9+.-]{1,24}:[/][/]|www\.|(?:[a-z0-9][a-z0-9-]{0,62}\.)+(?:app|cn|com|dev|edu|gov|invalid|io|local|net|org)\b|!\[[^\]\n]*\]\(|\[[^\]\n]+\]\([^)]+\)/iu;
const materialPath = /(?:^|[\s("'\x60=])(?:(?:[a-z]:|[.~]|\.\.)?[\\/]|[^\s\x60"'\\/]+[\\/][^\s\x60"'\\/])/imu;
const materialFile = /(?:\.env(?:\.[\w-]+)?\b|\b[\w.-]+\.(?:json|ya?ml|toml|ini|pem|key|ts|tsx|jsx|py|rs|go|cs|java|md|txt|log|csv|sqlite|db|zip|exe|dll)\b)/iu;
const materialControl = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const unpairedSurrogate = /[\uD800-\uDFFF]/u;
const materialSecret = /(?:password|passwd|secret|credential|session[_ -]?id|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|private[_ -]?key|authorization|cookie|密码|令牌|密钥)\s*[:=：]|\b(?:Bearer|Basic)\s+\S|\b(?:gh[pousr]_|sk-)[\w-]{8,}|[A-Za-z0-9_-]{48,}/iu;

type ExcerptCandidate = Readonly<{ edgeId: string; sourceNodeId: string; label: string }>;
type PreparedExcerpt = Readonly<{
  runId: string; edgeId: string; sourceNodeId: string;
  text: string; characters: number; clipped: boolean; masked: boolean; normalized: boolean;
}>;

function indexUnique<T extends { edgeId: string }>(rows: readonly T[]) {
  const result = new Map<string, T | null>();
  for (const item of rows) result.set(item.edgeId, result.has(item.edgeId) ? null : item);
  return result;
}

/** Work only from this already loaded, explicitly chosen historical input packet. */
function eligibleSlices(run: Run) {
  const manifest = run.inputManifest;
  if (!stableId.test(run.id) || run.id.startsWith('run_preview_') || run.compiledContext.nodeId !== run.nodeId
    || manifest?.version !== 1 || (run.status !== 'completed' && run.status !== 'failed')
    || typeof run.endedAt !== 'number' || !Number.isFinite(run.endedAt) || !Number.isFinite(run.startedAt)
    || !Number.isFinite(run.compiledContext.compiledAt) || run.endedAt < run.startedAt
    || run.compiledContext.compiledAt < run.startedAt || run.compiledContext.compiledAt > run.endedAt) return [];
  const declared = indexUnique(manifest.declared.edges);
  const resolved = indexUnique(manifest.resolved);
  return [...indexUnique(run.compiledContext.slices).values()].flatMap((slice) => {
    if (!slice || !stableId.test(slice.edgeId) || !stableId.test(slice.sourceNodeId)
      || slice.mode !== 'summary' || slice.truncated || !slice.content.trim()) return [];
    const edge = declared.get(slice.edgeId);
    const source = resolved.get(slice.edgeId);
    if (!edge?.enabled || !edge.consideredByCompiler || edge.kind !== 'context'
      || edge.requestedMode !== 'summary' || edge.sourceNodeId !== slice.sourceNodeId
      || source?.projection !== 'summary' || source.compiler !== 'included'
      || source.entityRevisionId !== undefined || source.entityRevisionVersion !== undefined
      || source.entityUsesUnversionedValue || source.entityProjectionClipped || source.traceRunId !== undefined) return [];
    return [slice];
  });
}

function hasExcludedText(value: string) {
  return materialLink.test(value) || materialPath.test(value) || materialFile.test(value) || materialControl.test(value) || /-----BEGIN[ \t]/u.test(value);
}

export function archivedExcerptCandidates(run: Run): ExcerptCandidate[] {
  return eligibleSlices(run).map((slice) => {
    const title = slice.sourceTitle.trim();
    const label = !title || hasExcludedText(title) || materialSecret.test(title)
      ? slice.sourceNodeId : Array.from(title).slice(0, 90).join('');
    return { edgeId: slice.edgeId, sourceNodeId: slice.sourceNodeId, label };
  });
}

type StoredSlice = Run['compiledContext']['slices'][number];

/** Mask known credential-shaped lines before clipping. No claim of general redaction. */
function prepareCapturedSummary(run: Run, slice: StoredSlice): PreparedExcerpt | null {
  if (slice.content.length > 20_000) return null;
  const body = slice.content.replace(/\r\n/gu, '\n');
  if (hasExcludedText(body) || unpairedSurrogate.test(body)) return null;
  let masked = false;
  let offset = 0;
  const projected = body.split('\n').map((line) => {
    const points = Array.from(line);
    const inExcerpt = offset < ARCHIVED_EXCERPT_LIMIT;
    offset += points.length + 1; // Count the line ending preserved by join below.
    if (!materialSecret.test(line)) return line;
    if (inExcerpt) masked = true;
    return points.map(() => '█').join('');
  }).join('\n');
  const points = Array.from(projected);
  const text = points.slice(0, ARCHIVED_EXCERPT_LIMIT).join('');
  if (!text.replace(/█/gu, '').trim()) return null;
  return { runId: run.id, edgeId: slice.edgeId, sourceNodeId: slice.sourceNodeId, text,
    characters: Math.min(points.length, ARCHIVED_EXCERPT_LIMIT), clipped: points.length > ARCHIVED_EXCERPT_LIMIT, masked, normalized: body !== slice.content };
}

export function prepareArchivedExcerpt(run: Run, edgeId: string): PreparedExcerpt | null {
  const slice = eligibleSlices(run).find((item) => item.edgeId === edgeId);
  return slice ? prepareCapturedSummary(run, slice) : null;
}

/**
 * Keep the captured source comparison local and private to this review.
 * React consumers can test the pin without getting the old raw body back.
 */
export function captureArchivedExcerptReview(run: Run, edgeId: string) {
  const slice = eligibleSlices(run).find((item) => item.edgeId === edgeId);
  if (!slice) return null;
  const excerpt = prepareCapturedSummary(run, slice);
  if (!excerpt) return null;
  const { id, nodeId, startedAt, endedAt } = run;
  const { compiledAt } = run.compiledContext;
  const { sourceNodeId, sourceTitle, content } = slice;
  return {
    excerpt,
    matches(next: Run) {
      if (next.id !== id || next.nodeId !== nodeId || next.startedAt !== startedAt || next.endedAt !== endedAt
        || next.compiledContext.compiledAt !== compiledAt) return false;
      const candidate = eligibleSlices(next).find((item) => item.edgeId === edgeId);
      return candidate?.sourceNodeId === sourceNodeId && candidate.sourceTitle === sourceTitle
        && candidate.content === content;
    },
  };
}

export function formatArchivedExcerpt(excerpt: PreparedExcerpt, isZh: boolean): string {
  const { runId, edgeId, sourceNodeId, text, characters, clipped, masked, normalized } = excerpt;
  const heading = isZh ? '已保存的历史输入摘要摘录（不代表实际发送给模型的内容）'
    : 'Saved historical input summary excerpt (not a record of what the model received)';
  const reference = isZh ? `执行：${runId} · 入边：${edgeId} · 来源节点：${sourceNodeId}`
    : `Run: ${runId} · Incoming edge: ${edgeId} · Source node: ${sourceNodeId}`;
  const range = isZh ? `范围：前 ${characters} 个 Unicode 码点${clipped ? '（后续未引用）' : ''}${masked ? ' · 部分内容已掩码' : ''}${normalized ? ' · 换行已统一' : ''}`
    : `Range: first ${characters} Unicode code points${clipped ? ' (remainder not quoted)' : ''}${masked ? ' · Some content masked' : ''}${normalized ? ' · Line endings normalized' : ''}`;
  return [heading, reference, range, '', text].join('\n');
}
