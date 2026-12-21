import type { FileChoiceResult, OpenFilesChoiceRequest } from './types';

type OpenResult = FileChoiceResult<OpenFilesChoiceRequest>;
const FILE_COUNT_LIMIT = 256;

/** Opens the browser's native file input from the caller's synchronous user gesture. */
export function chooseSystemFiles(request: OpenFilesChoiceRequest, signal?: AbortSignal): Promise<OpenResult> {
  if (signal?.aborted) return Promise.resolve({ status: 'cancelled' });
  if (typeof document === 'undefined' || !document.body ||
    (typeof navigator !== 'undefined' && navigator.userActivation?.isActive === false)) {
    return Promise.resolve({ status: 'error', reason: 'unavailable' });
  }

  return new Promise((resolve) => {
    const doc = document;
    const win = doc.defaultView;
    const input = doc.createElement('input');
    input.type = 'file';
    input.multiple = Boolean(request.multiple);
    input.accept = (request.accept ?? []).join(',');
    input.hidden = true;
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    let done = false;
    let lostFocus = false;
    let focusTimer: number | undefined;
    // Modern inputs provide native cancellation. Only older ones need a fallback.
    const needsFocusFallback = !('oncancel' in input);

    function finish(result: OpenResult) {
      if (done) return;
      done = true;
      if (focusTimer !== undefined) win?.clearTimeout(focusTimer);
      input.removeEventListener('change', change);
      input.removeEventListener('cancel', cancel);
      signal?.removeEventListener('abort', cancel);
      win?.removeEventListener('blur', markBlur);
      win?.removeEventListener('focus', returnFocus);
      doc.removeEventListener('visibilitychange', visibilityChanged);
      input.remove();
      resolve(result);
    }
    function cancel() { finish({ status: 'cancelled' }); }
    function change() {
      if (signal?.aborted) { cancel(); return; }
      const files = input.files;
      if (!files?.length) { cancel(); return; }
      if (files.length > FILE_COUNT_LIMIT) { finish({ status: 'error', reason: 'too-many' }); return; }
      if (!request.multiple && files.length > 1) {
        finish({ status: 'error', reason: 'invalid-selection' });
        return;
      }
      // The File objects are browser capabilities: name is never an operating-system path.
      finish({ status: 'selected', files: Array.from(files) });
    }
    function markBlur() {
      lostFocus = true;
      if (focusTimer !== undefined) win?.clearTimeout(focusTimer);
    }
    function returnFocus() {
      if (!lostFocus || !win || doc.hidden || done) return;
      if (focusTimer !== undefined) win.clearTimeout(focusTimer);
      // Some old engines focus the document before delivering its change event.
      focusTimer = win.setTimeout(() => input.files?.length ? change() : cancel(), 750);
    }
    function visibilityChanged() { if (doc.hidden) markBlur(); else returnFocus(); }

    input.addEventListener('change', change);
    input.addEventListener('cancel', cancel);
    signal?.addEventListener('abort', cancel, { once: true });
    if (needsFocusFallback) {
      win?.addEventListener('blur', markBlur);
      win?.addEventListener('focus', returnFocus);
      doc.addEventListener('visibilitychange', visibilityChanged);
    }
    try {
      doc.body.appendChild(input);
      if (signal?.aborted) cancel();
      else input.click(); // Do not defer this to a timer or effect: browsers require user activation.
    } catch {
      finish({ status: 'error', reason: 'unavailable' });
    }
  });
}
