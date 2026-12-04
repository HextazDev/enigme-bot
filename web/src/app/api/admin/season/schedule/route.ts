import { NextRequest, NextResponse } from 'next/server';
import { AdminSeasonScheduleInput, postAdminSeasonSchedule } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError, readJsonBody, requireMjSession } from '@/lib/route-helpers';

/** Schedule the next season (#85). The bot validates the body strictly (whitelist, dates, target, rules). */
export async function POST(request: NextRequest) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const auth = await requireMjSession();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonBody<AdminSeasonScheduleInput>(request);
  if (!parsed.ok) return parsed.response;
  try {
    return NextResponse.json(await postAdminSeasonSchedule(auth.session.discordId, parsed.data), { status: 201 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
