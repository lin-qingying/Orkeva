import { ActionButton } from '../../components/ui/ActionButton';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Folder, FolderOpen, HardDrive, LoaderCircle } from 'lucide-react';
import { WorkspacePathPicker } from '../../components/ui/WorkspacePathPicker';
import { Button } from '../../components/ui/Button';
import { Dialog, hasOpenDialogs, hasOpenPopovers } from '../../components/ui/Dialog';
import { consumeOwnedEscape } from '../../components/ui/native-activation';
import { isProtectedEditorKey } from '../../components/ui/editor-composition';
import { apiClient } from '../../services/api-client';
import { useI18n } from '../i18n';
import { suspendWorkbenchShortcutInput } from '../keybindings/recording';
import { createGrantedDirectorySource } from './browser-directory-source';
import {
  canGrantBrowserDirectory, cancelChoice, changeGrantedFolder, grantBrowserFolder, isActiveChooser,
  retryProviderSettings, startSystemFiles, useChooserSession, validateChosenFiles, type ChooserSession,
} from './choose-file';
import type { FileChoiceError } from './types';

export function FileChooserHost() {
  const session = useChooserSession(state => state.active);
  const mountVersion = useRef(0);
  useEffect(() => {
    const version = ++mountVersion.current;
    return () => queueMicrotask(() => {
      // A real unmount settles the caller. Strict Mode's immediate effect replay
      // installs a newer version and must not cancel a live picker.
      if (mountVersion.current === version) useChooserSession.getState().active?.settle({ status: 'cancelled' });
    });
  }, []);
  if (!session || session.phase === 'browser-owned' || session.phase === 'validating') return null;
  if (session.phase === 'settings-loading' || session.phase === 'settings-error' || session.phase === 'system-activation') {
    return <ProviderPending key={session.id} session={session} />;
  }
  if (session.phase === 'native-path') return <NativePathPending key={session.id} session={session} />;
  return <InteractiveSession key={session.id} session={session} />;
}

function ProviderPending({ session }: { session: ChooserSession }) {
  const { t } = useI18n();
  const title = t('settings.filePickerProvider');
  const failed = session.phase === 'settings-error';
  const activation = session.phase === 'system-activation';
  useLayoutEffect(() => suspendWorkbenchShortcutInput(), []);
  return <Dialog open onClose={() => cancelChoice(session)} title={title} ariaLabel={title}
    nested={session.nested} returnFocus={session.anchor} returnFocusAfterCommit
    closeLabel={t('common.close')} maxWidthClass="max-w-[460px]">
    <div className="flex items-center gap-3 px-5 py-4 text-ui-13px text-[var(--text-secondary)]">
      {!failed && !activation && <LoaderCircle aria-hidden size={14} className="shrink-0 animate-spin text-[var(--accent)]" />}
      <p role={failed ? 'alert' : 'status'}>{t(failed ? 'fileChooser.settingsFailed'
        : activation ? 'fileChooser.systemReady' : 'fileChooser.waitingSettings')}</p>
    </div>
    <footer className="flex flex-wrap justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
      <Button variant="ghost" data-dialog-initial-focus="" onClick={() => cancelChoice(session)}>{t('common.cancel')}</Button>
      {failed && <Button onClick={() => retryProviderSettings(session)}>{t('workspacePicker.tryAgain')}</Button>}
      {activation && <Button onClick={() => startSystemFiles(session)}>{t('fileChooser.useSystem')}</Button>}
    </footer>
  </Dialog>;
}

function NativePathPending({ session }: { session: ChooserSession }) {
  const { t } = useI18n();
  const message = t(session.request.kind === 'directory' ? 'fileChooser.waitingNativeFolder' : 'fileChooser.waitingNativeFile');
  const cancel = () => cancelChoice(session);
  useLayoutEffect(() => {
    const resume = suspendWorkbenchShortcutInput();
    // The actual native window can own OS focus. On the ordinary workbench
    // preserve the opener, but allow deliberate Escape when the browser is
    // foreground. A nested wait instead uses the shared modal Escape owner.
    if (session.nested) return resume;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isProtectedEditorKey(event) ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          !isActiveChooser(session) || hasOpenDialogs() || hasOpenPopovers()) return;
      if (consumeOwnedEscape(event)) cancelChoice(session);
    };
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      resume();
    };
  }, [session]);
  return session.nested
    ? <Dialog open hideHeader ariaLabel={message} nested onClose={cancel} returnFocus={session.anchor}
        returnFocusAfterCommit maxWidthClass="max-w-[420px]">
        <div data-workspace-native-picker-pending="" className="flex flex-col gap-3 px-5 py-4">
          <div className="flex items-center gap-3 text-ui-13px text-[var(--text-secondary)]">
            <LoaderCircle aria-hidden size={14} className="shrink-0 animate-spin text-[var(--accent)]" />
            <span role="status">{message}</span>
          </div>
          <footer className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
            <ActionButton label={t('common.cancel')} variant="secondary" data-dialog-initial-focus="" onClick={cancel} />
          </footer>
        </div>
      </Dialog>
    : <div data-workspace-native-picker-pending="" className="fixed right-4 bottom-4 z-[75] flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-ui-12px text-[var(--text-secondary)] shadow-lg">
        <LoaderCircle aria-hidden size={14} className="shrink-0 animate-spin text-[var(--accent)]" />
        <span role="status">{message}</span>
        <ActionButton label={t('common.cancel')} size="xs" variant="ghost" onClick={cancel} />
      </div>;
}

function InteractiveSession({ session }: { session: ChooserSession }) {
  const { t } = useI18n();
  const { request, phase, grant } = session;
  const [fileError, setFileError] = useState<FileChoiceError>();
  const grantedSource = useMemo(() => {
    if (!grant || request.kind !== 'open-files') return undefined;
    // An extension-only accept list can be filtered from names without eagerly
    // opening each browser File. MIME is always finally validated before delivery.
    const extensions = request.accept?.every(value => value.startsWith('.')) ? request.accept : undefined;
    return createGrantedDirectorySource(grant, { extensions });
  }, [grant, request]);
  // Authorization has no chooser shortcuts. The built-in browser scopes its own commands.
  useLayoutEffect(() => phase === 'grant' ? suspendWorkbenchShortcutInput() : undefined, [phase]);

  const close = () => cancelChoice(session);

  if (request.kind === 'open-files' && (phase === 'grant' || !grantedSource)) {
    const supported = canGrantBrowserDirectory();
    const title = t('workspacePicker.selectFile');
    return <Dialog open onClose={close} title={title} ariaLabel={title} nested={session.nested}
      returnFocus={session.anchor} returnFocusAfterCommit closeLabel={t('common.close')} maxWidthClass="max-w-[460px]">
      <div className="space-y-3 px-5 py-4">
        <div className="flex items-center gap-3 text-ui-13px text-[var(--text-secondary)]">
          <FolderOpen size={19} aria-hidden className="shrink-0 text-[var(--accent)]" />
          <p>{t(supported ? 'fileChooser.grantDesc' : 'fileChooser.grantUnsupported')}</p>
        </div>
        {session.grantFailed && <div role="alert" className="text-ui-12px text-rose-600 dark:text-rose-300">{t('fileChooser.grantError')}</div>}
        {supported && <ActionButton label={t('fileChooser.grantFolder')} icon={<Folder size={14} aria-hidden />} data-dialog-initial-focus="" variant="secondary" disabled={session.granting}
          onClick={() => grantBrowserFolder(session)} />}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
        <Button variant="ghost" onClick={close}>{t('common.cancel')}</Button>
        <ActionButton label={t('fileChooser.useSystem')} icon={<HardDrive size={14} aria-hidden />} {...(!supported ? { 'data-dialog-initial-focus': '' } : {})} variant={supported ? 'secondary' : 'primary'}
          disabled={session.granting} onClick={() => startSystemFiles(session)} />
      </footer>
    </Dialog>;
  }

  if (request.kind === 'open-files' && grantedSource) {
    const acceptPaths = async (paths: string[]) => {
      setFileError(undefined);
      try {
        const files = await Promise.all(paths.map(path => grantedSource.getSelectedFile(path, session.controller.signal)));
        if (!isActiveChooser(session) || useChooserSession.getState().active?.grant !== grant ||
            useChooserSession.getState().active?.phase !== 'browsing') return;
        if (files.some(file => !file)) { setFileError('invalid-selection'); return; }
        const result = validateChosenFiles(request, files as File[]);
        if (result.status === 'error') setFileError(result.reason);
        else session.settle(result);
      } catch {
        if (isActiveChooser(session)) setFileError('invalid-selection');
      }
    };
    return <WorkspacePathPicker key={grant?.name} open mode="file" multiple={request.multiple} maxSelections={request.maxFiles}
      onClose={close} onSelect={path => acceptPaths([path])}
      onSelectMany={entries => acceptPaths(entries.map(entry => entry.path))}
      returnFocus={session.anchor} nested={session.nested} requestPicker={grantedSource.request}
      selectionError={fileError ? t(fileError === 'too-large' ? 'fileChooser.tooLarge'
        : fileError === 'too-many' ? 'fileChooser.tooMany' : 'fileChooser.invalidSelection') : undefined}
      sourceNotice={<ActionButton label={t('fileChooser.changeFolder')} icon={<FolderOpen size={13} aria-hidden />} size="xs" variant="ghost" onClick={() => { setFileError(undefined); changeGrantedFolder(session); }} />} />;
  }

  if (request.kind === 'open-files') return null;
  return <WorkspacePathPicker open mode={request.kind === 'directory' ? 'directory' : 'file'}
    projectId={request.kind === 'project-file' ? request.projectId : undefined}
    extensions={request.kind === 'project-file' ? request.extensions : undefined} initialPath={request.initialPath}
    requestPicker={apiClient.workspacePicker} returnFocus={session.anchor} nested={session.nested} onClose={close}
    onSelect={(path, result) => {
      if (request.kind === 'directory') session.settle({ status: 'selected', path });
      else if (result.kind === 'file' && result.relativePath) session.settle({ status: 'selected', relativePath: result.relativePath });
      else session.settle({ status: 'error', reason: 'invalid-selection' });
    }} />;
}
