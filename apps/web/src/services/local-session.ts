const localOnly: RequestInit = {
  mode: 'same-origin',
  credentials: 'omit',
  redirect: 'error',
  cache: 'no-store',
};

export async function sessionFetch(path: string, init?: RequestInit) {
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
    throw new Error('Expected a local Orkeva API URL');
  }
  const headers = new Headers(init?.headers);
  return fetch(url, { ...init, ...localOnly, headers });
}
