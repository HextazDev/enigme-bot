import { NextRequest, NextResponse } from 'next/server';
import { BotApiError, BotOfflineError } from '@/lib/bot-api';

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
