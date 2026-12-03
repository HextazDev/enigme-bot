import { JsonObject } from '../../domain/types';
import {
  getPlaySessionHandler,
  MagicLinkError,
  registerPlaySessionHandler,
  resolveMagicLinkToken,
} from '../../services/magic-link';
import {
  asJsonObject,
  getQuizPlayState,
  startQuizRun,
  submitQuizAnswer,
} from '../../services/quiz';
import { HttpApiError } from '../http';

function ensureQuizScope(scope: string): void {
  if (scope !== 'quiz_duel') {
    throw new MagicLinkError('SCOPE', 403, 'Ce lien magique ne correspond pas à une manche de quiz.');
  }
}

export async function handleGetPlayQuiz(rawToken: string, now: Date) {
  const session = await resolveMagicLinkToken(rawToken, now);
  ensureQuizScope(session.scope);
  return getQuizPlayState(session, now);
}

export async function handlePostPlayQuizAnswer(
  rawToken: string,
  body: Record<string, unknown>,
  now: Date,
) {
  const session = await resolveMagicLinkToken(rawToken, now);
  ensureQuizScope(session.scope);
  if (body.action === 'start') {
    return { state: await startQuizRun(session, now) };
  }
  return submitQuizAnswer(session, {
    questionIndex: body.questionIndex,
    choiceIndex: body.choiceIndex,
  }, now);
}

if (!getPlaySessionHandler('quiz_duel')) {
  registerPlaySessionHandler({
    scope: 'quiz_duel',
    async getState(session, now) {
      return asJsonObject(await getQuizPlayState(session, now));
    },
    async handleAction(session, payload: JsonObject, now) {
      const action = payload.action;
      if (action === 'start') {
        return asJsonObject(await startQuizRun(session, now));
      }
      if (action === 'answer') {
        return asJsonObject(await submitQuizAnswer(session, {
          questionIndex: payload.questionIndex,
          choiceIndex: payload.choiceIndex,
        }, now));
      }
      throw new HttpApiError(400, 'INVALID_ACTION', 'Action quiz inconnue (attendu "start" ou "answer").');
    },
  });
}
