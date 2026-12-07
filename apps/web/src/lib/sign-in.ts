import { ApiError, request, type Settings } from './api';

/**
 * Signs this browser in with a one-time code from a sign-in link. A saved sign-in that still works is kept and the
 * code is left unused, so opening the link on every start does not add a token each time.
 */
export async function signInWithCode(code: string, current: Settings | null, controlPlaneUrl: string): Promise<Settings> {
  if (current) {
    try {
      await request('GET', '/templates', undefined, current);
      return current;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
    }
  }
  const url = controlPlaneUrl.replace(/\/$/, '');
  const res = await fetch(`${url}/auth/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  const data = await res.json().catch(() => null) as { token?: string; code?: string; message?: string } | null;
  if (!res.ok || !data?.token) throw new ApiError(res.status, data?.code ?? 'http_error', data?.message ?? res.statusText);
  return { url, token: data.token };
}
