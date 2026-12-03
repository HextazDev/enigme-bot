import { getPlaySessionHandler, registerPlaySessionHandler } from '../../services/magic-link';
import { getQuizPlayState, startQuizRun, submitQuizAnswer } from '../../services/quiz';
import { runBackgroundEffect } from '../../game/transaction';
import { announceDuelResolutions } from '../../gamemodes/mario_party/duel-discord';
import { HttpApiError } from '../http';

// Single entry point for the Grand Quiz: GET /internal/play/:token and POST /internal/play/:token/action
// (`{ action: 'start' }` or `{ action: 'answer', questionIndex, choiceIndex }`), dispatched by scope.
if (!getPlaySessionHandler('quiz_duel')) {
  registerPlaySessionHandler({
    scope: 'quiz_duel',
    getState(session, now) {
      return getQuizPlayState(session, now);
    },
    async handleAction(session, payload, now, context) {
      if (payload.action === 'start') return startQuizRun(session, now);
      if (payload.action === 'answer') {
        const { duelResolution, ...result } = await submitQuizAnswer(session, {
          questionIndex: payload.questionIndex,
          choiceIndex: payload.choiceIndex,
        }, now);
        // Committed: the duel verdict is announced in the background, never in the HTTP response.
        if (duelResolution) {
          const client = context?.client ?? null;
          runBackgroundEffect(() => announceDuelResolutions(client, [duelResolution]));
        }
        return result;
      }
      throw new HttpApiError(400, 'INVALID_ACTION', 'Action quiz inconnue (attendu "start" ou "answer").');
    },
  });
}
