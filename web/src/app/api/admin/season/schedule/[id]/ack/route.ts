import { NextRequest, NextResponse } from 'next/server';
import { postAdminSeasonScheduleAck } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError, invalidIdResponse, parsePositiveId, requireMjSession } from '@/lib/route-helpers';

/** Acknowledge a failed schedule: hides the back-office alert banner. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const auth = await requireMjSession();
  if (!auth.ok) return auth.response;
  const id = parsePositiveId((await context.params).id);
  if (!id) return invalidIdResponse();
  try {
    return NextResponse.json(await postAdminSeasonScheduleAck(auth.session.discordId, id), { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
