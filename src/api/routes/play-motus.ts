import { JsonObject } from '../../domain/types';
import {
  PlaySessionContext,
  PlaySessionHandler,
  PlaySessionPayload,
  ResolvedMagicLink,
  getPlaySessionHandler,
  registerPlaySessionHandler,
  resolveMagicLinkToken,
} from '../../services/magic-link';
import {
  MotusPlayerMeta,
  getMotusPlayState,
  submitMotusGuess,
} from '../../services/motus';
import { HttpApiError } from '../http';

const PLAYER_META_TIMEOUT_MS = 1000;

export async function resolvePlayerMeta(
  context: PlaySessionContext | undefined,
  discordId: string,
): Promise<MotusPlayerMeta> {
  const users = context?.client?.users;
  const cached = users?.cache?.get(discordId);
  if (cached) {
    return {
      username: cached.username,
      avatarUrl: typeof cached.displayAvatarURL === 'function'
        ? cached.displayAvatarURL({ extension: 'png', size: 128 })
        : null,
    };
  }
  if (users?.fetch) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const fetched = await Promise.race([
        users.fetch(discordId).catch(() => null),
        new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), PLAYER_META_TIMEOUT_MS);
          timer.unref();
        }),
      ]);
      if (fetched) {
        return {
          username: fetched.username,
          avatarUrl: typeof fetched.displayAvatarURL === 'function'
            ? fetched.displayAvatarURL({ extension: 'png', size: 128 })
            : null,
        };
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { username: `Joueur ${discordId.slice(-4)}`, avatarUrl: null };
}

export const motusPlaySessionHandler: PlaySessionHandler = {
  scope: 'motus',
  async getState(session: ResolvedMagicLink, now: Date, context?: PlaySessionContext): Promise<JsonObject> {
    const playerMeta = await resolvePlayerMeta(context, session.discordId);
    return getMotusPlayState(session, now, playerMeta);
  },
  async handleAction(
    session: ResolvedMagicLink,
    payload: JsonObject,
    now: Date,
    context?: PlaySessionContext,
  ): Promise<JsonObject> {
    const rawWord = typeof payload.word === 'string'
      ? payload.word
      : typeof payload.guess === 'string'
        ? payload.guess
        : '';
    if (!rawWord.trim()) {
      throw new HttpApiError(400, 'MOTUS_WORD', 'Le champ "word" est obligatoire.');
    }
    const playerMeta = await resolvePlayerMeta(context, session.discordId);
    return submitMotusGuess(session, rawWord, now, playerMeta);
  },
};

export function ensureMotusPlayHandlerRegistered(): void {
  if (!getPlaySessionHandler('motus')) {
    registerPlaySessionHandler(motusPlaySessionHandler);
  }
}

ensureMotusPlayHandlerRegistered();

export async function handleGetMotusSession(
  rawToken: string,
  now: Date,
  context?: PlaySessionContext,
): Promise<PlaySessionPayload> {
  const session = await resolveMagicLinkToken(rawToken, now);
  return motusPlaySessionHandler.getState(session, now, context);
}

export async function handlePostMotusGuess(
  rawToken: string,
  body: Record<string, unknown>,
  now: Date,
  context?: PlaySessionContext,
): Promise<PlaySessionPayload> {
  const session = await resolveMagicLinkToken(rawToken, now);
  return motusPlaySessionHandler.handleAction(session, body as JsonObject, now, context);
}
