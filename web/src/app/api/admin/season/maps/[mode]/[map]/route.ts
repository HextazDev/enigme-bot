import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { BotApiError, fetchAdminSeasonMapImage } from '@/lib/bot-api';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ mode: string; map: string }> }) {
  const session = await getServerSession();
  if (!session || session.role !== 'mj') {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès réservé au Maître du Jeu.' }, { status: 403 });
  }
  const { mode, map } = await params;
  try {
    const { contentType, buffer } = await fetchAdminSeasonMapImage(session.discordId, mode, map);
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    const status = error instanceof BotApiError && error.status === 404 ? 404 : 503;
    return NextResponse.json({ error: 'MAP_IMAGE_UNAVAILABLE' }, { status });
  }
}
