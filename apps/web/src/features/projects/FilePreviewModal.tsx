import { useEffect, useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';

export function FilePreviewModal() {
  const filePreview = useLayoutStore((s) => s.filePreview);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!filePreview) return;
    let cancelled = false;
    setLoading(true);
    void apiClient
      .getProjectFileContent(filePreview.projectId, filePreview.path)
      .then((res) => {
        if (!cancelled) {
          setContent(res.content);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setContent('');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [filePreview]);

  return (
    <Dialog
      open={Boolean(filePreview)}
      onClose={() => setFilePreview(null)}
      title={filePreview?.path ?? ''}
      maxWidthClass="max-w-[740px]"
    >
      <div className="max-h-[70vh] overflow-auto bg-[var(--bg-input)] p-4">
        {loading ? (
          <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">Loading…</div>
        ) : (
          <pre className="font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]">
            {content || '(empty file)'}
          </pre>
        )}
      </div>
    </Dialog>
  );
}
