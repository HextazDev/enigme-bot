import { JsonObject } from '../../domain/types';
import {
  PlaySessionContext,
  PlaySessionHandler,
  ResolvedMagicLink,
  getPlaySessionHandler,
  registerPlaySessionHandler,
  resolveMagicLinkToken,
} from '../../services/magic-link';
import { getBlindTestPlayState, openBlindTestClip, submitBlindTestAction } from '../../services/blind-test';
import { HttpApiError } from '../http';
import { SlidingWindowRateLimiter } from '../rate-limit';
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

/**
 * Clip requests per magic link: a normal game needs a few (the player caches each clip), a script looping
 * on the URL is cut off (AUD-PERF-01). Keyed by token id, so only valid links take a slot.
 */
export const BLIND_TEST_AUDIO_RATE_LIMIT = Object.freeze({ limit: 30, windowMs: 60_000, maxKeys: 5000 });
const audioLimiter = new SlidingWindowRateLimiter(BLIND_TEST_AUDIO_RATE_LIMIT);

/** Tests only: forget every counter (token ids restart with a fresh database). */
export function resetBlindTestAudioRateLimit(): void {
  audioLimiter.clear();
}

/**
 * Stage clip behind a magic link, as a stream to pipe: the token is verified first, then the per-link
 * rate limit (429 RATE_LIMITED, locked stages included), then the stage gate (403 STAGE_LOCKED).
 */
export async function handleGetBlindTestAudio(rawToken: string, rawStage: string, now: Date) {
  if (!/^[1-9]$/.test(rawStage)) throw new HttpApiError(400, 'BLIND_STAGE', 'Palier de Blind Test invalide.');
  const session = await resolveMagicLinkToken(rawToken, now);
  if (!audioLimiter.hit(String(session.id), now.getTime())) {
    throw new HttpApiError(429, 'RATE_LIMITED', 'Trop d’écoutes en peu de temps : réessaie dans une minute.');
  }
  return openBlindTestClip(session, Number(rawStage));
}
