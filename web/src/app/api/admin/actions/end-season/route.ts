import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { BotApiError, BotOfflineError, postAdminEndSeason } from '@/lib/bot-api';

export async function POST() {
  const session = await getServerSession();
  if (!session || session.role !== 'mj') {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès réservé au Maître du Jeu.' }, { status: 403 });
  }
  try {
    const result = await postAdminEndSeason(session.discordId);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof BotApiError) {
      return NextResponse.json({ error: error.code, message: error.message }, { status: error.status });
    }
    if (error instanceof BotOfflineError) {
      return NextResponse.json({ error: 'BOT_OFFLINE', message: error.message }, { status: 503 });
    }
    return NextResponse.json({ error: 'INTERNAL_ERROR', message: 'Erreur interne.' }, { status: 500 });
  }
}
