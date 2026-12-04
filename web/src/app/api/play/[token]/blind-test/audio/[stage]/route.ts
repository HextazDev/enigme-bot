import { NextResponse } from 'next/server';
import { fetchBlindTestAudioStream } from '@/lib/bot-api';
import { handleBotApiError } from '@/lib/route-helpers';

export const dynamic = 'force-dynamic';

const AUDIO_TYPES = new Set(['audio/mpeg', 'audio/wav']);

/**
 * Blind test clip of one stage (1-3), streamed from the bot (never buffered by the WebApp). The magic link
 * is the only credential; no file name, no cache and no referrer: nothing in the response hints at the track.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string; stage: string }> }) {
  const { token, stage } = await params;
  if (!/^[1-3]$/.test(stage)) {
    return NextResponse.json({ error: 'BLIND_STAGE', message: 'Palier de Blind Test invalide.' }, { status: 400 });
  }
  try {
    const { contentType, contentLength, body } = await fetchBlindTestAudioStream(token, Number(stage));
    if (!AUDIO_TYPES.has(contentType)) {
      await body.cancel();
      return NextResponse.json({ error: 'MEDIA_UNAVAILABLE', message: 'Extrait indisponible.' }, { status: 502 });
    }
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        ...(contentLength && /^\d+$/.test(contentLength) ? { 'Content-Length': contentLength } : {}),
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return handleBotApiError(error, { noStore: true });
  }
}
