import { JsonObject } from '../../domain/types';
import {
  PlaySessionContext,
  PlaySessionHandler,
  ResolvedMagicLink,
  getPlaySessionHandler,
  registerPlaySessionHandler,
  resolveMagicLinkToken,
} from '../../services/magic-link';
import { getBlindTestPlayState, readBlindTestClip, submitBlindTestAction } from '../../services/blind-test';
import { HttpApiError } from '../http';
import { resolvePlayerMeta } from './play-motus';

export const blindTestPlaySessionHandler: PlaySessionHandler = {
  scope: 'blind_test',
  async getState(session: ResolvedMagicLink, now: Date, context?: PlaySessionContext): Promise<JsonObject> {
    return getBlindTestPlayState(session, now, await resolvePlayerMeta(context, session.discordId));
  },
  async handleAction(session: ResolvedMagicLink, payload: JsonObject, now: Date, context?: PlaySessionContext): Promise<JsonObject> {
    return submitBlindTestAction(session, payload, now, await resolvePlayerMeta(context, session.discordId));
  },
};

export function ensureBlindTestPlayHandlerRegistered(): void {
  if (!getPlaySessionHandler('blind_test')) registerPlaySessionHandler(blindTestPlaySessionHandler);
}

ensureBlindTestPlayHandlerRegistered();

/** Stage clip behind a magic link: the token is verified first, then the stage gate (403 STAGE_LOCKED). */
export async function handleGetBlindTestAudio(rawToken: string, rawStage: string, now: Date) {
  if (!/^[1-9]$/.test(rawStage)) throw new HttpApiError(400, 'BLIND_STAGE', 'Palier de Blind Test invalide.');
  const session = await resolveMagicLinkToken(rawToken, now);
  return readBlindTestClip(session, Number(rawStage));
}
