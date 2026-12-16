import { useEffect, useState, type ImgHTMLAttributes } from 'react';
import { sessionFetch } from '../../services/local-session';

// The media elements cannot set Authorization. Fetch only our own asset routes
// with the session, and release the temporary URL on revision change/unmount.
export function useAssetSource(source: string | undefined) {
  const [loaded, setLoaded] = useState<{ source: string; url: string }>();
  const local = source?.startsWith('/api/assets/');
  useEffect(() => {
    if (!source || !local || !/^\/api\/assets\/[^/?#]+\/[^/?#]+$/.test(source)) return;
    if (new URL(source, window.location.origin).pathname !== source) return;
    const controller = new AbortController();
    let url: string | undefined;
    void sessionFetch(source, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const blob = await res.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setLoaded({ source, url });
      })
      .catch(() => { /* Keep the alt text if the file is unavailable. */ });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [local, source]);
  return local ? (loaded?.source === source ? loaded?.url : undefined) : source;
}

export function AssetImage({ src, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  return <img {...props} src={useAssetSource(src)} />;
}
