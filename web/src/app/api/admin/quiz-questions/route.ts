import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { createAdminQuizQuestion } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError, readJsonBody } from '@/lib/route-helpers';

export async function POST(request: NextRequest) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const session = await getServerSession();
  if (!session || (session.role !== 'mj' && session.role !== 'concepteur')) {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès non autorisé.' }, { status: 403 });
  }
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  try {
    const created = await createAdminQuizQuestion(session.discordId, parsed.data);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
