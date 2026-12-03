import { SeasonConfig, isHomestretchTurn } from '../../domain/season-config';
import { GameRuleError, Random, randomInt } from '../../domain/types';
export type { DuelOrigin } from '../../domain/types';
import { computeEffectiveTimeMs } from '../../saturday/events/quiz-duel-config';

/** Pure rules of the 1v1 board duels (#74): eligibility, stakes, verdicts and payouts. No I/O. */

export type DuelVerdict = 'challenger' | 'opponent' | 'tie';
export type DuelSettlementVerdict = DuelVerdict | 'refund';

export interface DuelPlayerView { discord_id: string; pieces: number; position: number; est_fantome: boolean }

/**
 * Opponents the challenger may pick: active (non-ghost), with at least one coin and not already in an open duel.
 * `position` restricts to one space (same-space duel); null = anywhere on the board (`Duel` space).
 * A challenger without coins, or already in an open duel, never duels.
 */
export function eligibleOpponents<T extends DuelPlayerView>(challenger: DuelPlayerView, players: readonly T[], busy: ReadonlySet<string>, position: number | null): T[] {
  if (challenger.pieces <= 0 || challenger.est_fantome || busy.has(challenger.discord_id)) return [];
  return players.filter(p => p.discord_id !== challenger.discord_id && !p.est_fantome && p.pieces > 0
    && !busy.has(p.discord_id) && (position === null || p.position === position));
}

export function stakeCap(challengerCoins: number, opponentCoins: number): number {
  return Math.max(0, Math.min(challengerCoins, opponentCoins));
}

/** Configured stake (boosted in the Dernière Ligne Droite), capped to what both players can pay. */
export function defaultStake(cfg: SeasonConfig, tour: number, cap: number): number {
  const configured = isHomestretchTurn(cfg, tour) ? cfg.duel.homestretchStake : cfg.duel.defaultStake;
  return Math.min(configured, cap);
}

export function validateStake(requested: number, cap: number): number {
  if (cap < 1) throw new GameRuleError('STAKE', "L'un des duellistes n'a plus de pièces : pas de duel possible.");
  if (!Number.isSafeInteger(requested) || requested < 1 || requested > cap) {
    throw new GameRuleError('STAKE', `La mise doit être un nombre entier entre 1 et ${cap} pièces.`);
  }
  return requested;
}

export function sameSpaceDuelActive(cfg: SeasonConfig, tour: number): boolean {
  return cfg.homestretch.sameSpaceDuel && isHomestretchTurn(cfg, tour);
}

export interface DuelRunView { score: number; totalTimeMs: number; answeredCount: number; completed: boolean }
export interface DuelQuizRules { questionCount: number; timePerQuestionSec: number }

/** Correct answers first, then the cumulated time (unanswered questions cost the full timer); perfect tie => tie. */
export function quizVerdict(challenger: DuelRunView, opponent: DuelRunView, quiz: DuelQuizRules): DuelVerdict {
  if (challenger.score !== opponent.score) return challenger.score > opponent.score ? 'challenger' : 'opponent';
  const time = (run: DuelRunView) => computeEffectiveTimeMs(run.totalTimeMs, run.answeredCount, quiz.questionCount, quiz.timePerQuestionSec);
  const a = time(challenger);
  const b = time(opponent);
  if (a === b) return 'tie';
  return a < b ? 'challenger' : 'opponent';
}

/** A player took part once at least one answer is recorded (an opened, unanswered run is not a participation). */
export function participated(run: DuelRunView | null): run is DuelRunView {
  return !!run && (run.completed || run.answeredCount > 0);
}

/** End of the turn: both took part => normal verdict; one => forfeit win; nobody => each stake back. */
export function deadlineVerdict(challenger: DuelRunView | null, opponent: DuelRunView | null, quiz: DuelQuizRules): DuelSettlementVerdict {
  const a = participated(challenger);
  const b = participated(opponent);
  if (a && b) return quizVerdict(challenger, opponent, quiz);
  if (a) return 'challenger';
  if (b) return 'opponent';
  return 'refund';
}

export interface DiceDuelRoll { challengerRoll: number; opponentRoll: number; verdict: DuelVerdict }

/** Fallback when the QCM bank is too small: 1d6 each, highest wins, tie refunds both stakes. */
export function rollDiceDuel(random: Random): DiceDuelRoll {
  const challengerRoll = randomInt(random, 1, 6);
  const opponentRoll = randomInt(random, 1, 6);
  const verdict: DuelVerdict = challengerRoll === opponentRoll ? 'tie' : challengerRoll > opponentRoll ? 'challenger' : 'opponent';
  return { challengerRoll, opponentRoll, verdict };
}

export interface DuelPayout { challenger: number; opponent: number; winner: 'challenger' | 'opponent' | null }

/** Coins paid back out of the escrowed pot (2 × stake): never more, never less. */
export function duelPayout(verdict: DuelSettlementVerdict, stake: number): DuelPayout {
  if (verdict === 'challenger') return { challenger: stake * 2, opponent: 0, winner: 'challenger' };
  if (verdict === 'opponent') return { challenger: 0, opponent: stake * 2, winner: 'opponent' };
  return { challenger: stake, opponent: stake, winner: null };
}

export interface DuelMinigameDefinition { id: string; name: string; emoji: string; description: string }

export const MAX_DUEL_MINIGAME_CHOICES = 3;

/** Mini-games offered on a `Duel` space. Registration order = display order; at most 3 are offered. */
export class DuelMinigameRegistry {
  private readonly games = new Map<string, DuelMinigameDefinition>();

  register(definition: DuelMinigameDefinition): void {
    if (this.games.has(definition.id)) throw new Error(`Mini-jeu de duel déjà enregistré : ${definition.id}`);
    this.games.set(definition.id, Object.freeze({ ...definition }));
  }

  get(id: string): DuelMinigameDefinition | undefined {
    return this.games.get(id);
  }

  choices(max = MAX_DUEL_MINIGAME_CHOICES): DuelMinigameDefinition[] {
    return [...this.games.values()].slice(0, max);
  }
}

export const QUIZ_1V1_ID = 'quiz_1v1';
export const DUEL_MINIGAMES = new DuelMinigameRegistry();
DUEL_MINIGAMES.register({
  id: QUIZ_1V1_ID,
  name: 'Quiz 1v1',
  emoji: '🧠',
  description: 'Mêmes questions chronométrées pour les deux duellistes sur la WebApp : bonnes réponses, puis temps cumulé.',
});
