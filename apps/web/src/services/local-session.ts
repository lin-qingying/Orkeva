const storageKey = 'orkeva.local-session.v1';
const expired = new Set<() => void>();
const resumeKey = 'orkeva.resume-after-pairing';

// A new server on the same port might be using a different data directory.
// Drop all in-memory stores and pending work, keeping only a navigation hint.
export function restartForPairing(taskId: string | null) {
  try {
    if (taskId) sessionStorage.setItem(resumeKey, taskId);
    else sessionStorage.removeItem(resumeKey);
  } catch {
    // Without tab storage, use normal startup after pairing.
  }
  window.location.reload();
}

export function takeResumeTask() {
  try {
    const id = sessionStorage.getItem(resumeKey);
    sessionStorage.removeItem(resumeKey);
    return id;
  } catch {
    return null;
  }
}

function readSession() {
  try {
    return sessionStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

// Tab-scoped storage is origin/port-specific, unlike a localhost cookie. When
// storage is disabled, keep working in memory until this page is refreshed.
let token = readSession();
function setSession(next: string | null) {
  token = next;
  try {
    if (next) sessionStorage.setItem(storageKey, next);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Storage is optional.
  }
}

export function onSessionExpired(listener: () => void) {
  expired.add(listener);
  return () => { expired.delete(listener); };
}

export function hasLocalSession() {
  return token !== null;
}

const localOnly: RequestInit = {
  mode: 'same-origin',
  credentials: 'omit',
  redirect: 'error',
  cache: 'no-store',
};

export async function pairLocally(code: string): Promise<boolean> {
  const res = await fetch('/api/session', {
    ...localOnly,
    method: 'POST',
    headers: { 'X-Orkeva-Pair': code },
  });
  if (res.status === 401) return false;
  if (!res.ok) throw new Error('Pairing unavailable');
  const body: { token: string } = await res.json();
  if (!body.token) throw new Error('Pairing unavailable');
  setSession(body.token);
  return true;
}

export async function sessionFetch(path: string, init?: RequestInit) {
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
    throw new Error('Expected a local Orkeva API URL');
  }
  const sent = token;
  if (!sent) throw new Error('Local pairing required');
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${sent}`);
  const res = await fetch(url, { ...init, ...localOnly, headers });
  // Ignore a late response belonging to an older session.
  if (res.status === 401 && token === sent) {
    setSession(null);
    for (const listener of expired) listener();
  }
  return res;
}
