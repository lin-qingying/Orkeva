// URL is available in supported Node and browser runtimes. Declare only what is
// needed here; bringing all DOM globals into this shared source changes Node stream types.
const WhatwgURL = (globalThis as typeof globalThis & {
  URL: new (input: string) => { readonly host: string; readonly protocol: string };
}).URL;

/**
 * Display/reporting only. Never pass this value back to the request layer.
 * Credentials can be in userinfo, arbitrary query fields, fragments or paths.
 * Dropping every non-origin component avoids depending on a list of key names.
 */
export function networkDiagnosticOrigin(raw: string): string {
  if (typeof raw !== 'string') return '[invalid URL]';
  if (!raw.trim()) return '';
  try {
    const url = new WhatwgURL(raw);
    if (url.host && ['https:', 'http:', 'socks5:', 'socks5h:'].includes(url.protocol)) {
      return `${url.protocol}//${url.host}`;
    }
  } catch {
    // Invalid URL errors may contain the original (credential-bearing) input.
  }
  return '[invalid URL]';
}
