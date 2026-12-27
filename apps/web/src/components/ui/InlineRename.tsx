import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { IconButton } from './ActionButton';
import type { AcknowledgedFieldDraft } from './acknowledged-field-draft';
import { createInlineRenameDraft } from './inline-rename-draft';
import { useEditorComposition } from './editor-composition';
import { consumeOwnedEscape } from './native-activation';
import { restoreVisibleFocus } from './focus-visibility';
import { useI18n } from '../../subsystems/i18n';

interface RenameSession {
  draft: AcknowledgedFieldDraft;
  control: ReturnType<typeof createInlineRenameDraft>;
  opener: HTMLElement | null;
  element: HTMLElement | null;
  focusOnMount: boolean;
  edited: boolean;
}

/** A rename is owned by an exact record, not a displayed title or row index. */
export function useInlineRename(fallback: () => HTMLElement | null) {
  const sessions = useRef(new Map<string, RenameSession>());
  // Writes from the same record are ordered even if the user cancels and opens
  // another editor while a previous acknowledged transaction is still pending.
  const tails = useRef(new Map<string, Promise<boolean>>());
  const [revision, update] = useState(0);
  const focus = useRef<{ doc: Document; opener: HTMLElement | null } | null>(null);
  const discard = (key: string, session: RenameSession) => {
    if (sessions.current.get(key) !== session) return;
    const doc = session.element?.ownerDocument;
    if (doc && session.element?.contains(doc.activeElement)) focus.current = { doc, opener: session.opener };
    sessions.current.delete(key);
    update(v => v + 1);
  };
  useLayoutEffect(() => {
    const request = focus.current;
    focus.current = null;
    if (request && request.doc.activeElement === request.doc.body && request.doc.hasFocus()) {
      restoreVisibleFocus(request.opener, fallback());
    }
  }, [revision, fallback]);

  const begin = (key: string, opener: HTMLElement | null, read: () => string | undefined, save: (value: string) => Promise<boolean>) => {
    const value = read();
    if (value === undefined) return;
    if (sessions.current.has(key)) return;
    const session: RenameSession = { draft: { phase: 'editing', text: value }, opener, element: null, focusOnMount: true, edited: false,
      control: createInlineRenameDraft(read, text => {
          const prior = tails.current.get(key);
          const work = async () => {
            // A queued, subsequently cancelled or superseded draft is no
            // longer authorized to initiate the write.
            if (sessions.current.get(key) !== session ||
                session.draft.phase !== 'saving' || session.draft.text !== text || read() === undefined) return false;
            return !text.trim() || text.trim() === read() ? true : save(text.trim());
          };
          const next = (prior ? prior.catch(() => false).then(work) : Promise.resolve().then(work));
          tails.current.set(key, next);
          return next.finally(() => { if (tails.current.get(key) === next) tails.current.delete(key); });
        },
        draft => {
          if (sessions.current.get(key) !== session) return;
          if (!draft) discard(key, session);
          else { session.draft = draft; update(v => v + 1); }
        }),
    };
    sessions.current.set(key, session);
    session.control.change(value);
  };

  return {
    begin,
    get: (key: string) => sessions.current.get(key),
    retain: (keys: ReadonlySet<string>) => {
      for (const [key, session] of sessions.current) if (!keys.has(key)) discard(key, session);
    },
  };
}

/** Layout-only actions may move focus without implicitly submitting a rename.
 * Prevent the pointer's early native focus change; the actual action can then
 * explicitly focus its own button before changing visibility. */
export function keepInlineRenameFocusOnLayoutAction(event: MouseEvent<HTMLElement>): void {
  if (event.button === 0 && event.currentTarget.ownerDocument.activeElement?.closest('[data-inline-rename]')) {
    event.preventDefault();
  }
}

export function InlineRename({ session, label, canCommitBlur }: {
  session: RenameSession;
  label: string;
  /** Read the owning surface's current visibility, including a shortcut-driven hide. */
  canCommitBlur?: () => boolean;
}): ReactNode {
  const composition = useEditorComposition();
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const errorId = useId();
  useLayoutEffect(() => {
    if (session.focusOnMount && field.current) {
      session.focusOnMount = false;
      field.current.focus({ preventScroll: true });
      field.current.select();
    }
  }, [session]);
  const failed = session.draft.phase === 'failed';
  const saving = session.draft.phase === 'saving';
  const commit = (trigger: 'blur' | 'explicit') => {
    if (!session.edited) session.control.cancel();
    else void session.control.commit(trigger);
  };
  return <div ref={element => { session.element = element; }} data-inline-rename className="flex min-w-0 flex-1 items-center gap-1"
    onClick={event => event.stopPropagation()}>
    <input ref={field} type="text" aria-label={label} value={session.draft.text}
      aria-invalid={failed || undefined} aria-describedby={failed ? errorId : undefined} aria-busy={saving || undefined}
      onChange={event => { session.edited = true; session.control.change(event.target.value); }}
      {...composition.bindings}
      onBlur={event => {
        const provisional = composition.isActive(event.currentTarget);
        composition.bindings.onBlur(event);
        const layoutOnly = event.relatedTarget instanceof Element &&
          Boolean(event.relatedTarget.closest('[data-inline-rename-layout-action]'));
        if (!provisional && !layoutOnly && (canCommitBlur?.() ?? true) &&
            !session.element?.contains(event.relatedTarget)) commit('blur');
      }}
      onKeyDown={event => {
        if (event.defaultPrevented || composition.isProtected(event)) return;
        const decision = composition.plainEnterDecision(event);
        if (decision !== 'pass') {
          event.preventDefault(); event.stopPropagation();
          if (decision === 'activate') commit('explicit');
        } else if (event.key === 'Escape' && consumeOwnedEscape(event)) session.control.cancel();
      }}
      className="min-w-0 flex-1 rounded bg-[var(--bg-input)] px-1.5 py-0.5 text-ui-12px text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-strong)] aria-invalid:ring-red-500"
    />
    {saving && <span role="status" className="inline-flex shrink-0 items-center">
      <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
      <span className="sr-only">{t('common.saving')}</span>
    </span>}
    {failed && <>
      <span id={errorId} role="alert" className="sr-only">{t('common.renameFailed')}</span>
      <IconButton size="xs" label={t('common.retryRename')} icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => { field.current?.focus({ preventScroll: true }); commit('explicit'); }} />
      <IconButton size="xs" label={t('common.cancel')} icon={<X className="h-3.5 w-3.5" />} onClick={() => session.control.cancel()} />
    </>}
  </div>;
}
