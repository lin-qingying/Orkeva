import { useId, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { useI18n } from '../../subsystems/i18n';
import { setShortcutDiagnosticsEnabled, useShortcutDiagnostics } from '../../subsystems/keybindings/diagnostics';

export function ShortcutDiagnostics({ embedded = false }: { embedded?: boolean } = {}) {
  const { t, locale } = useI18n();
  const [currentOnly, setCurrentOnly] = useState(false);
  const trace = useShortcutDiagnostics();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  return <section className={embedded ? "space-y-2 text-xs" : "space-y-2 rounded-lg border border-[var(--border-subtle)] p-3 text-xs"}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {!embedded && <h4 className="font-medium">{t('kb.trace')}</h4>}
      <Button size="xs" aria-pressed={trace.enabled} onClick={() => setShortcutDiagnosticsEnabled(!trace.enabled)}>
        {t(trace.enabled ? 'kb.traceOff' : 'kb.traceOn')}</Button>
    </div>
    {!embedded && <p className="text-[var(--text-muted)]">{t('kb.traceHelp')}</p>}
    {trace.enabled && <>
      <p>{t('kb.selected')}: <code>{trace.selectedId ?? '—'}</code></p>
      {trace.durationMs !== undefined && <p>{locale === 'zh-CN' ? '解析耗时' : 'Resolution time'}: {trace.durationMs.toFixed(2)} ms</p>}
      {trace.pending.length > 0 && <p>{t('kb.pending')}: <code>{trace.pending.join(' · ')}</code></p>}
      <Button variant="plain" className="text-[var(--accent)] underline" aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined} onClick={() => setExpanded(!expanded)}>{t('kb.expand')}</Button>
      {expanded && <div id={detailsId} className="max-h-48 space-y-1 overflow-auto rounded-md bg-[var(--bg-input)] p-2">
        <pre className="whitespace-pre-wrap">{JSON.stringify(trace.context, null, 2)}</pre>
        <label className="inline-flex items-center gap-1"><input type="checkbox" checked={currentOnly} onChange={e => setCurrentOnly(e.target.checked)} />{t('kb.filtered')}</label>
        {trace.bindings.length === 0 && <p>{t('kb.traceEmpty')}</p>}
        {trace.bindings.filter(b => !currentOnly || b.reason === 'selected' || b.reason.startsWith('eligible') || b.reason === 'lower precedence').map((b, i) => <p key={b.id + ':' + i}><code>{b.commandId}</code> · {b.combo} · {b.scope} · {b.source} · {b.reason}</p>)}
      </div>}
    </>}
  </section>;
}
