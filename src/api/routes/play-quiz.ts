import { getPlaySessionHandler, registerPlaySessionHandler } from '../../services/magic-link';
import { getQuizPlayState, startQuizRun, submitQuizAnswer } from '../../services/quiz';
import { HttpApiError } from '../http';

// Single entry point for the Grand Quiz: GET /internal/play/:token and POST /internal/play/:token/action
// (`{ action: 'start' }` or `{ action: 'answer', questionIndex, choiceIndex }`), dispatched by scope.
if (!getPlaySessionHandler('quiz_duel')) {
  registerPlaySessionHandler({
    scope: 'quiz_duel',
    getState(session, now) {
      return getQuizPlayState(session, now);
    },
    handleAction(session, payload, now) {
      if (payload.action === 'start') return startQuizRun(session, now);
      if (payload.action === 'answer') {
        return submitQuizAnswer(session, {
          questionIndex: payload.questionIndex,
          choiceIndex: payload.choiceIndex,
        }, now);
      }
      throw new HttpApiError(400, 'INVALID_ACTION', 'Action quiz inconnue (attendu "start" ou "answer").');
    },
  });
}
