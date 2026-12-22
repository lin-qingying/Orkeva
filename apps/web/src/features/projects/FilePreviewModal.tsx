import { useEffect, useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';

export function FilePreviewModal() {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const filePreview = useLayoutStore((s) => s.filePreview);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);
  const [content, setContent] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!filePreview) return;
    if (filePreview.content !== undefined) {
      setContent(filePreview.content);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void apiClient
      .getProjectFileContent(filePreview.projectId, filePreview.path)
      .then((res) => {
        if (!cancelled) {
          setContent(res.content);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setContent('');
          setError(
            err instanceof Error
              ? err.message
              : isZh
                ? '无法读取文件内容'
                : 'Failed to load file content',
          );
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [filePreview, isZh]);

  if (!filePreview) return null;
  return (
    <Dialog
      open
      onClose={() => setFilePreview(null)}
      title={filePreview.path || (isZh ? '文件预览' : 'File preview')}
      maxWidthClass="max-w-[740px]"
    >
      <div className="max-h-[70vh] overflow-auto bg-[var(--bg-input)] p-4">
        {loading ? (
          <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">
            {isZh ? '加载中…' : 'Loading…'}
          </div>
        ) : error ? (
          <div className="py-10 text-center text-[12.5px] text-rose-500">{error}</div>
        ) : (
          <pre className="font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]">
            {content || (isZh ? '(空文件)' : '(empty file)')}
          </pre>
        )}
      </div>
    </Dialog>
  );
}
