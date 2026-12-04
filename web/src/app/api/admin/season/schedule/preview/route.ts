import { NextRequest, NextResponse } from 'next/server';
import { fetchAdminSeasonSchedulePreview } from '@/lib/bot-api';
import { handleBotApiError, requireMjSession } from '@/lib/route-helpers';

export const dynamic = 'force-dynamic';

/** Read-only recap of a launch date (first enigma, overlap, stock): no state change, so no CSRF guard needed. */
export async function GET(request: NextRequest) {
  const auth = await requireMjSession();
  if (!auth.ok) return auth.response;
  const startsAt = request.nextUrl.searchParams.get('startsAt');
  const rawMaxTours = request.nextUrl.searchParams.get('maxTours');
  if (!startsAt || (rawMaxTours !== null && !/^\d{1,4}$/.test(rawMaxTours))) {
    return NextResponse.json({ error: 'PARAMS', message: 'Date de lancement invalide.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const preview = await fetchAdminSeasonSchedulePreview(auth.session.discordId, startsAt, rawMaxTours === null ? undefined : Number(rawMaxTours));
    return NextResponse.json(preview, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return handleBotApiError(error, { noStore: true });
  }
}
