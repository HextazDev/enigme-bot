import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { putAdminSaturday } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError, readJsonBody } from '@/lib/route-helpers';

export async function PUT(request: NextRequest) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const session = await getServerSession();
  if (!session || session.role !== 'mj') {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès réservé au Maître du Jeu.' }, { status: 403 });
  }
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  try {
    const updated = await putAdminSaturday(session.discordId, parsed.data);
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
