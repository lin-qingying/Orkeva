import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Folder, FolderOpen, HardDrive, Info } from 'lucide-react';
import { WorkspacePathPicker } from '../../components/ui/WorkspacePathPicker';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { apiClient } from '../../services/api-client';
import { useI18n } from '../i18n';
import { suspendWorkbenchShortcutInput } from '../keybindings/recording';
import { createGrantedDirectorySource } from './browser-directory-source';
import {
  canGrantBrowserDirectory, cancelChoice, changeGrantedFolder, grantBrowserFolder, isActiveChooser,
  startOrkevaPicker, startSystemFiles, useChooserSession, validateChosenFiles, type ChooserSession,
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
  return <InteractiveSession key={session.id} session={session} />;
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
  useLayoutEffect(() => suspendWorkbenchShortcutInput(), []);

  const close = () => cancelChoice(session);

  if (phase === 'path-fallback') {
    const title = t(request.kind === 'directory' ? 'workspacePicker.selectFolder' : 'workspacePicker.selectFile');
    return <Dialog open onClose={close} title={title} ariaLabel={title} trapFocus nested={session.nested}
      returnFocus={session.anchor} closeLabel={t('common.close')} maxWidthClass="max-w-[440px]">
      <div className="flex gap-3 px-5 py-5 text-[13px] text-[var(--text-secondary)]">
        <Info size={17} aria-hidden className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
        <p>{t('fileChooser.pathUnavailable')}</p>
      </div>
      <footer className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
        <Button variant="ghost" data-dialog-initial-focus="" onClick={close}>{t('common.cancel')}</Button>
        <Button variant="primary" onClick={() => startOrkevaPicker(session)}>
          <FolderOpen size={14} aria-hidden />{t('fileChooser.useOrkeva')}
        </Button>
      </footer>
    </Dialog>;
  }

  if (request.kind === 'open-files' && (phase === 'grant' || !grantedSource)) {
    const supported = canGrantBrowserDirectory();
    const title = t('workspacePicker.selectFile');
    return <Dialog open onClose={close} title={title} ariaLabel={title} trapFocus nested={session.nested}
      returnFocus={session.anchor} closeLabel={t('common.close')} maxWidthClass="max-w-[460px]">
      <div className="space-y-3 px-5 py-4">
        <div className="flex items-center gap-3 text-[13px] text-[var(--text-secondary)]">
          <FolderOpen size={19} aria-hidden className="shrink-0 text-[var(--accent)]" />
          <p>{t(supported ? 'fileChooser.grantDesc' : 'fileChooser.grantUnsupported')}</p>
        </div>
        {session.grantFailed && <div role="alert" className="text-[12px] text-rose-600 dark:text-rose-300">{t('fileChooser.grantError')}</div>}
        {supported && <Button data-dialog-initial-focus="" variant="secondary" disabled={session.granting}
          onClick={() => grantBrowserFolder(session)}><Folder size={14} aria-hidden />{t('fileChooser.grantFolder')}</Button>}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
        <Button variant="ghost" onClick={close}>{t('common.cancel')}</Button>
        <Button {...(!supported ? { 'data-dialog-initial-focus': '' } : {})} variant={supported ? 'secondary' : 'primary'}
          disabled={session.granting} onClick={() => startSystemFiles(session)}>
          <HardDrive size={14} aria-hidden />{t('fileChooser.useSystem')}
        </Button>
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
      sourceNotice={<Button size="xs" variant="ghost" onClick={() => { setFileError(undefined); changeGrantedFolder(session); }}>
        <FolderOpen size={13} aria-hidden />{t('fileChooser.changeFolder')}
      </Button>} />;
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
