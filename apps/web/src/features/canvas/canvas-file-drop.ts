import { validateChosenFiles } from '../../subsystems/file-chooser/choose-file';
import { followInspectorFileDrop, type InspectorPlacement } from './canvas-inspector-placement';

export const CANVAS_DROP_MAX_FILES = 4;
export const CANVAS_DROP_MAX_FILE_BYTES = 25 * 1024 * 1024; // Same cap as the task asset endpoint.
export const CANVAS_DROP_MAX_TEXT_LENGTH = 40_000;

type DropSurface = 'canvas' | InspectorPlacement;
type PreparedFile = { file: File; mime: string; text?: string };
type DropError = 'too-many' | 'too-large' | 'text-too-long' | 'invalid-selection' | 'read-failed';

const editor = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"]';

export function carriesCanvasFiles(transfer: Pick<DataTransfer, 'types' | 'files'>): boolean {
  return transfer.types.includes('Files') || transfer.files.length > 0;
}

/** A React portal bubbles events through its logical owner even though its
 * foreground DOM is elsewhere. Accept only the actual canvas-owned surface,
 * never a foreground dialog/portal or an editor's native transfer. */
export function canvasFileDropPolicy(surface: HTMLElement, target: EventTarget | null, carriesFiles: boolean,
  placement: DropSurface, foregroundModal: boolean): 'canvas' | 'block-file' | 'native' {
  if (!carriesFiles || !(target instanceof Element) || !surface.contains(target)) return 'native';
  if (target.closest(editor + ',[role="dialog"],[role="menu"]')) return 'native';
  if (foregroundModal || surface.closest('[inert]')) return 'block-file';
  return placement === 'canvas' ? 'canvas' : followInspectorFileDrop(placement, true);
}

export function containsDroppedDirectory(transfer: DataTransfer): boolean {
  return Array.from(transfer.items).some(item => item.kind === 'file' && item.webkitGetAsEntry?.()?.isDirectory);
}

/** Validate the whole batch before issuing any upload or node mutation.
 * Read and validate every inline text file before accepting even the first
 * file. The existing inline-document budget stays explicit, never truncates. */
export async function prepareCanvasDrop(files: File[]): Promise<{ files: PreparedFile[] } | { reason: DropError }> {
  const checked = validateChosenFiles({ kind: 'open-files', multiple: true,
    maxFiles: CANVAS_DROP_MAX_FILES, maxFileBytes: CANVAS_DROP_MAX_FILE_BYTES }, files);
  if (checked.status !== 'selected') return { reason: checked.status === 'error' &&
      (checked.reason === 'too-many' || checked.reason === 'too-large') ? checked.reason : 'invalid-selection' };
  const prepared: PreparedFile[] = [];
  try {
    for (const file of checked.files) {
      const mime = file.type || 'application/octet-stream';
      const isText = mime.startsWith('text/') || /\.(md|txt|json|ts|tsx|js|py)$/i.test(file.name);
      if (isText) {
        const text = await file.text();
        if (text.length > CANVAS_DROP_MAX_TEXT_LENGTH) return { reason: 'text-too-long' };
        prepared.push({ file, mime, text });
      } else prepared.push({ file, mime });
    }
  } catch { return { reason: 'read-failed' }; }
  return { files: prepared };
}

export function canvasDropErrorMessage(reason: DropError, isZh: boolean): string {
  if (reason === 'too-many') return isZh
    ? `一次最多拖入 ${CANVAS_DROP_MAX_FILES} 个文件，未导入任何文件。`
    : `At most ${CANVAS_DROP_MAX_FILES} files can be dropped at once. Nothing was imported.`;
  if (reason === 'too-large') return isZh
    ? '文件超过 25 MiB 限制，未导入任何文件。' : 'A file exceeds 25 MiB. Nothing was imported.';
  if (reason === 'text-too-long') return isZh
    ? `文本文件超过 ${CANVAS_DROP_MAX_TEXT_LENGTH} 字符限制，未导入任何文件。`
    : `A text file exceeds ${CANVAS_DROP_MAX_TEXT_LENGTH} characters. Nothing was imported.`;
  if (reason === 'read-failed') return isZh
    ? '无法读取所拖入的文件，未导入任何文件。' : 'A dropped file could not be read. Nothing was imported.';
  return isZh ? '请选择可导入的单独文件，未导入任何文件。' : 'Drop individual files rather than folders. Nothing was imported.';
}
