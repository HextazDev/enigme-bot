import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { BotApiError, fetchAdminMediaRaw } from '@/lib/bot-api';

export const dynamic = 'force-dynamic';

const MEDIA_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Back-office preview of an enigma image or blind test clip (secret silhouette originals included): never cached. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession();
  if (!session || (session.role !== 'mj' && session.role !== 'concepteur')) {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès non autorisé.' }, { status: 403 });
  }
  const { id } = await params;
  if (!MEDIA_ID_RE.test(id)) {
    return NextResponse.json({ error: 'NOT_FOUND', message: 'Média introuvable.' }, { status: 404 });
  }
  try {
    const { contentType, buffer } = await fetchAdminMediaRaw(session.discordId, id);
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    const status = error instanceof BotApiError && (error.status === 404 || error.status === 403) ? error.status : 503;
    return NextResponse.json({ error: 'MEDIA_UNAVAILABLE', message: 'Aperçu indisponible.' }, { status });
  }
}
