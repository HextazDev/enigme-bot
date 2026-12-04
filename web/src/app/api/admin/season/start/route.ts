import { NextRequest, NextResponse } from 'next/server';
import { AdminSeasonRules, AdminSeasonStartInput, postAdminSeasonStart } from '@/lib/bot-api';
import { assertSameOrigin, handleBotApiError, readJsonBody, requireMjSession } from '@/lib/route-helpers';

/** Immediate launch: `presetId` (builtin) or `seasonConfig` (preset id or customised rules, #85), exactly one. */
export async function POST(request: NextRequest) {
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;
  const auth = await requireMjSession();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonBody<Record<string, unknown>>(request);
  if (!parsed.ok) return parsed.response;
  const { modeId, variantId, mapId, presetId, seasonConfig } = parsed.data ?? {};
  const target = typeof modeId === 'string' && typeof variantId === 'string' && typeof mapId === 'string' ? { modeId, variantId, mapId } : null;
  let input: AdminSeasonStartInput | null = null;
  if (target && typeof presetId === 'string' && seasonConfig === undefined) input = { ...target, presetId };
  // The bot validates the rules strictly (builtin preset id or SeasonConfigInput).
  else if (target && presetId === undefined && (typeof seasonConfig === 'string' || (typeof seasonConfig === 'object' && seasonConfig !== null))) {
    input = { ...target, seasonConfig: seasonConfig as AdminSeasonRules };
  }
  if (!input) {
    return NextResponse.json({ error: 'PARAMS', message: "Paramètres d'initialisation invalides !" }, { status: 400 });
  }
  try {
    return NextResponse.json(await postAdminSeasonStart(auth.session.discordId, input), { status: 200 });
  } catch (error) {
    return handleBotApiError(error);
  }
}
