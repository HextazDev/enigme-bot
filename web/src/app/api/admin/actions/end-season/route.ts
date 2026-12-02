import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { postAdminEndSeason } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError } from '@/lib/route-helpers';

export async function POST(request: NextRequest) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const session = await getServerSession();
  if (!session || session.role !== 'mj') {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès réservé au Maître du Jeu.' }, { status: 403 });
  }
  try {
    const result = await postAdminEndSeason(session.discordId);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
