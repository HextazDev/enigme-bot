import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { postAdminSeasonStart } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError, readJsonBody } from '@/lib/route-helpers';

export async function POST(request: NextRequest) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const session = await getServerSession();
  if (!session || session.role !== 'mj') {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès réservé au Maître du Jeu.' }, { status: 403 });
  }
  const parsed = await readJsonBody<Record<string, unknown>>(request);
  if (!parsed.ok) return parsed.response;
  const { modeId, variantId, mapId, presetId } = parsed.data ?? {};
  if (typeof modeId !== 'string' || typeof variantId !== 'string' || typeof mapId !== 'string' || typeof presetId !== 'string') {
    return NextResponse.json({ error: 'PARAMS', message: "Paramètres d'initialisation invalides !" }, { status: 400 });
  }
  try {
    const result = await postAdminSeasonStart(session.discordId, { modeId, variantId, mapId, presetId });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
