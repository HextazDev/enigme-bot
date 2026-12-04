import { NextRequest, NextResponse } from 'next/server';
import { getPublicOrigin, getServerSession } from '@/lib/auth';
import type { AuthSessionUser } from '@/lib/types';
import { BotApiError, BotOfflineError } from '@/lib/bot-api';

function expectedOrigin(): string | null {
  try {
    return new URL(getPublicOrigin()).origin;
  } catch {
    return null;
  }
}

/** Reject cross-site state-changing requests (defense-in-depth alongside SameSite=Lax cookies). */
export function assertSameOrigin(request: NextRequest): NextResponse | null {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite === 'cross-site') {
    return NextResponse.json(
      { error: 'CSRF_FORBIDDEN', message: 'Requête cross-site refusée.' },
      { status: 403 },
    );
  }
  const expected = expectedOrigin();
  const originHeader = request.headers.get('origin');
  if (originHeader) {
    if (!expected || originHeader !== expected) {
      return NextResponse.json(
        { error: 'CSRF_FORBIDDEN', message: 'Origine de requête invalide.' },
        { status: 403 },
      );
    }
    return null;
  }
  const refererHeader = request.headers.get('referer');
  if (refererHeader) {
    try {
      if (!expected || new URL(refererHeader).origin !== expected) {
        return NextResponse.json(
          { error: 'CSRF_FORBIDDEN', message: 'Origine de requête invalide.' },
          { status: 403 },
        );
      }
      return null;
    } catch {
      return NextResponse.json(
        { error: 'CSRF_FORBIDDEN', message: 'Origine de requête invalide.' },
        { status: 403 },
      );
    }
  }
  return NextResponse.json(
    { error: 'CSRF_FORBIDDEN', message: 'En-tête Origin requis.' },
    { status: 403 },
  );
}

export async function readJsonBody<T = unknown>(
  request: NextRequest,
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  try {
    const data = (await request.json()) as T;
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'INVALID_JSON', message: 'Corps JSON invalide.' },
        { status: 400 },
      ),
    };
  }
}

export function handleBotApiError(
  error: unknown,
  options?: { noStore?: boolean },
): NextResponse {
  const headers = options?.noStore ? { 'Cache-Control': 'no-store' } : undefined;
  if (error instanceof BotApiError) {
    return NextResponse.json(
      {
        error: error.code,
        message: error.message,
        ...(error.scope ? { scope: error.scope } : {}),
      },
      { status: error.status, headers },
    );
  }
  if (error instanceof BotOfflineError) {
    return NextResponse.json(
      { error: 'BOT_OFFLINE', message: error.message },
      { status: 503, headers },
    );
  }
  return NextResponse.json(
    { error: 'INTERNAL_ERROR', message: 'Erreur interne.' },
    { status: 500, headers },
  );
}

/** MJ-only route guard (the bot re-checks the live role on every call). */
export async function requireMjSession(): Promise<{ ok: true; session: AuthSessionUser } | { ok: false; response: NextResponse }> {
  const session = await getServerSession();
  if (!session || session.role !== 'mj') {
    return { ok: false, response: NextResponse.json({ error: 'FORBIDDEN', message: 'Accès réservé au Maître du Jeu.' }, { status: 403 }) };
  }
  return { ok: true, session };
}

/** Positive integer path segment, or `null`. */
export function parsePositiveId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function invalidIdResponse(): NextResponse {
  return NextResponse.json({ error: 'INVALID_ID', message: 'Identifiant invalide.' }, { status: 400 });
}
