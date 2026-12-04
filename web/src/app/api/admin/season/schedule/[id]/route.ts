import { NextRequest, NextResponse } from 'next/server';
import { AdminSeasonScheduleInput, deleteAdminSeasonSchedule, putAdminSeasonSchedule } from '@/lib/bot-api';
import {
  assertSameOrigin,
  handleBotApiError,
  invalidIdResponse,
  parsePositiveId,
  readJsonBody,
  requireMjSession,
} from '@/lib/route-helpers';

type Context = { params: Promise<{ id: string }> };

/** Update the pending schedule; `updatedAt` must be the token read with it (`409 SCHEDULE_STALE` otherwise). */
export async function PUT(request: NextRequest, context: Context) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const auth = await requireMjSession();
  if (!auth.ok) return auth.response;
  const id = parsePositiveId((await context.params).id);
  if (!id) return invalidIdResponse();
  const parsed = await readJsonBody<AdminSeasonScheduleInput & { updatedAt: string }>(request);
  if (!parsed.ok) return parsed.response;
  try {
    return NextResponse.json(await putAdminSeasonSchedule(auth.session.discordId, id, parsed.data), { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}

/** Cancel the pending schedule (announced publicly only if it had been announced). */
export async function DELETE(request: NextRequest, context: Context) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const auth = await requireMjSession();
  if (!auth.ok) return auth.response;
  const id = parsePositiveId((await context.params).id);
  if (!id) return invalidIdResponse();
  try {
    return NextResponse.json(await deleteAdminSeasonSchedule(auth.session.discordId, id), { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
