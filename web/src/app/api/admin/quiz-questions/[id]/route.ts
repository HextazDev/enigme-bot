import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth';
import { deleteAdminQuizQuestion, updateAdminQuizQuestion } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError, readJsonBody } from '@/lib/route-helpers';

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const session = await getServerSession();
  if (!session || (session.role !== 'mj' && session.role !== 'concepteur')) {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès non autorisé.' }, { status: 403 });
  }
  const { id: rawId } = await context.params;
  const id = parseId(rawId);
  if (!id) return NextResponse.json({ error: 'INVALID_ID', message: 'Identifiant invalide.' }, { status: 400 });
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  try {
    const updated = await updateAdminQuizQuestion(session.discordId, id, parsed.data);
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const session = await getServerSession();
  if (!session || (session.role !== 'mj' && session.role !== 'concepteur')) {
    return NextResponse.json({ error: 'FORBIDDEN', message: 'Accès non autorisé.' }, { status: 403 });
  }
  const { id: rawId } = await context.params;
  const id = parseId(rawId);
  if (!id) return NextResponse.json({ error: 'INVALID_ID', message: 'Identifiant invalide.' }, { status: 400 });
  try {
    const deleted = await deleteAdminQuizQuestion(session.discordId, id);
    return NextResponse.json(deleted, { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
