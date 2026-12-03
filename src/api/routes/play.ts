import { JsonObject } from '../../domain/types';
import {
  PlaySessionContext,
  createMagicLinkToken,
  getPlaySessionHandler,
  isMagicLinkScope,
  resolveMagicLinkToken,
} from '../../services/magic-link';
import { HttpApiError } from '../http';

export async function handleCreateMagicToken(body: Record<string, unknown>, now: Date) {
  const discordId = typeof body.discordId === 'string' ? body.discordId : '';
  const targetId = typeof body.targetId === 'string' ? body.targetId : '';
  const scope = body.scope;
  const rawExpires = body.expiresAt;
  if (!isMagicLinkScope(scope)) {
    throw new HttpApiError(400, 'INVALID_SCOPE', 'Scope de lien magique invalide (motus | quiz_duel | blind_test).');
  }
  const expiresAt = typeof rawExpires === 'string' || typeof rawExpires === 'number'
    ? new Date(rawExpires)
    : new Date(NaN);
  const created = await createMagicLinkToken({
    discordId,
    scope,
    targetId,
    expiresAt,
    now,
    publicBaseUrl: typeof body.publicBaseUrl === 'string' ? body.publicBaseUrl : undefined,
  });
  return created;
}

export async function handleGetPlaySession(rawToken: string, now: Date, context?: PlaySessionContext) {
  const session = await resolveMagicLinkToken(rawToken, now);
  const handler = getPlaySessionHandler(session.scope);
  const state = handler ? await handler.getState(session, now, context) : null;
  return {
    session,
    handlerReady: Boolean(handler),
    state,
  };
}

export async function handlePostPlayAction(
  rawToken: string,
  body: Record<string, unknown>,
  now: Date,
  context?: PlaySessionContext,
) {
  const session = await resolveMagicLinkToken(rawToken, now);
  const handler = getPlaySessionHandler(session.scope);
  if (!handler) {
    throw new HttpApiError(501, 'GAME_NOT_INSTALLED', `Le module de jeu "${session.scope}" n'est pas encore activé sur cette instance.`);
  }
  const result = await handler.handleAction(session, body as JsonObject, now, context);
  return { session, result };
}
