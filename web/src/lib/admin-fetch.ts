// Browser-side call to a back-office Next.js route (same origin: the CSRF guard accepts it).

export interface AdminCallFailure {
  status: number;
  /** Bot error code (`SCHEDULE_STALE`, `SEASON_ACTIVE`…) when the body carried one. */
  code: string | null;
  message: string;
}

export type AdminCallResult<T> = { ok: true; data: T } | { ok: false; failure: AdminCallFailure };

export async function callAdminRoute<T>(
  url: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
  signal?: AbortSignal,
): Promise<AdminCallResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal,
    });
  } catch {
    return { ok: false, failure: { status: 0, code: null, message: 'Réseau indisponible : réessaie dans un instant.' } };
  }
  // A proxy error page (502/504) is not JSON: keep a readable message instead of a SyntaxError.
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown; message?: unknown }) | null;
  if (res.ok && data !== null) return { ok: true, data };
  return {
    ok: false,
    failure: {
      status: res.status,
      code: typeof data?.error === 'string' ? data.error : null,
      message: typeof data?.message === 'string' && data.message ? data.message : `Requête refusée (HTTP ${res.status}).`,
    },
  };
}
