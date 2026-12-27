import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Run } from '@orkeva/shared';
import { ActionButton } from '../../components/ui/ActionButton';
import { ARCHIVED_EXCERPT_LIMIT, archivedExcerptCandidates, captureArchivedExcerptReview, formatArchivedExcerpt } from './archived-input-excerpts';

export function ArchivedInputExcerpts({ run, isZh }: { run: Run; isZh: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [reviewed, setReviewed] = useState<{ text: string; isZh: boolean; matches: (run: Run) => boolean } | null>(null);
  const [showReview, setShowReview] = useState(false);
  const [problem, setProblem] = useState<'denied' | 'retired' | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'select' | 'manual'>('idle');
  const quoted = useRef<HTMLTextAreaElement>(null);
  const latestCopy = useRef(0);
  const options = useMemo(() => open ? archivedExcerptCandidates(run) : [], [open, run]);
  const selectedAvailable = options.some((candidate) => candidate.edgeId === selected);
  const local = (zh: string, en: string) => isZh ? zh : en;
  const retired = Boolean(reviewed && (reviewed.isZh !== isZh || !reviewed.matches(run)));
  const visible = open && reviewed && !retired ? reviewed.text : '';

  useLayoutEffect(() => {
    if (!retired) return;
    // This snapshot was observed to change. Returning to identical text
    // later is not an explicit new review of it.
    latestCopy.current++;
    setReviewed(null);
    setProblem('retired');
    setCopyState('idle');
  }, [retired]);

  function resetReview() {
    latestCopy.current++;
    setReviewed(null);
    setShowReview(false);
    setProblem(null);
    setCopyState('idle');
  }

  function review() {
    if (!selectedAvailable) return;
    resetReview();
    const pin = captureArchivedExcerptReview(run, selected);
    if (!pin) setProblem('denied');
    else {
      setReviewed({ text: formatArchivedExcerpt(pin.excerpt, isZh), matches: pin.matches, isZh });
      setShowReview(true);
    }
  }

  async function copy() {
    const field = quoted.current;
    if (!visible || !field || field.value !== visible) return;
    const attempt = ++latestCopy.current;
    const focusBeforeCopy = document.activeElement;
    const stillShowingThisQuote = () => latestCopy.current === attempt && quoted.current === field && field.value === visible;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('copy-unavailable');
      await navigator.clipboard.writeText(visible);
      if (stillShowingThisQuote()) setCopyState('copied');
    } catch {
      if (!stillShowingThisQuote()) return;
      if (document.activeElement !== focusBeforeCopy && document.activeElement !== field) {
        setCopyState('manual');
        return;
      }
      try {
        field.focus();
        field.select();
        setCopyState('select');
      } catch {
        setCopyState('manual');
      }
    }
  }

  return (
    <details data-canvas-read-only-preview className="nokey mt-2 rounded border border-[var(--border-subtle)] p-2"
      onToggle={(event) => {
        const expanded = event.currentTarget.open;
        setOpen(expanded);
        if (!expanded) {
          setSelected('');
          resetReview();
        }
      }}>
      <summary className="cursor-pointer font-medium">
        {local('整理这次执行的历史摘录', 'Prepare excerpts from this run')}
      </summary>
      {open && <div className="mt-2 space-y-2">
        <p>{local(
          `只从这次执行保存的普通输入摘要中选一条，最多引用前 ${ARCHIVED_EXCERPT_LIMIT} 个 Unicode 码点。不会打开链接或文件、查阅工具结果或当前画布，Orkeva 不会发送引文。`,
          `Choose one saved input summary from this run and quote up to its first ${ARCHIVED_EXCERPT_LIMIT} Unicode code points. This does not open links or files, read tool results or current canvas data, or send the quotation from Orkeva.`,
        )}</p>
        {options.length === 0 && <p>{local('这次执行没有可供整理的摘要。', 'This run has no eligible summary to quote.')}</p>}
        <label htmlFor={id + '-source'} className="block">{local('选择历史摘要来源', 'Choose an archived summary source')}</label>
        <select id={id + '-source'} value={selectedAvailable ? selected : ''} aria-disabled={options.length === 0}
          className="w-full rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 aria-disabled:opacity-50"
          onChange={(event) => { setSelected(event.target.value); resetReview(); }}>
          <option value="">{local('尚未选择', 'None selected')}</option>
          {options.map((option) => (
            <option value={option.edgeId} key={option.edgeId}>{option.label} · {option.edgeId}</option>
          ))}
        </select>
        <ActionButton label={local('审阅摘录', 'Review excerpt')} variant="plain" size="auto" tooltip={false}
          aria-disabled={!selectedAvailable} onClick={review}
          className="rounded border border-[var(--border-default)] p-1 aria-disabled:opacity-50" />
        {(retired || problem === 'retired') && <p role="status">{local(
          '当前摘录已不可用；先前复制不受影响。请重新审阅后再复制。',
          'This quotation is no longer available. Earlier copies are unchanged. Review the quotation again before copying.',
        )}</p>}
        {problem === 'denied' && <p role="status">{local(
          '无法整理这条摘要：原记录可能已变化，或材料含链接、路径或无法确认的内容。',
          'This summary could not be quoted. The archive may have changed, or the material may contain an excluded link, path or uncertain content.',
        )}</p>}
        {showReview && <div className="space-y-1">
          <p>{local(
            '引文是非结构化摘要。有限掩码不能识别所有敏感信息，复制前请检查下方确切文本。',
            'This quote is an unstructured summary. Limited masking cannot catch all sensitive material. Review the exact text below before copying.',
          )}</p>
          <label htmlFor={id + '-quote'} className="block">{local('确切引文', 'Exact quotation')}</label>
          <textarea ref={quoted} id={id + '-quote'} readOnly spellCheck={false} aria-disabled={!visible} rows={6} value={visible}
            className="w-full resize-y rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 font-mono aria-disabled:opacity-50" />
          {/* Keep focus on a stable, inert control if this review is retired. */}
          <ActionButton label={local('复制这段引文', 'Copy this quotation')} variant="plain" size="auto" tooltip={false}
            aria-disabled={!visible} onClick={() => void copy()}
            className="rounded border border-[var(--border-default)] p-1 aria-disabled:opacity-50" />
          {copyState !== 'idle' && <p role="status">{copyState === 'copied'
            ? local('已复制当前引文。', 'The displayed quotation was copied.')
            : copyState === 'select'
              ? local('未获剪贴板权限，已选中引文，请手动复制。', 'Clipboard access was unavailable. The quotation is selected for manual copying.')
              : local('未能复制，请选中引文并手动复制。', 'Could not copy. Select the quotation and copy it manually.')}</p>}
        </div>}
      </div>}
    </details>
  );
}
