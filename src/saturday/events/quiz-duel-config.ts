import { createHash } from 'node:crypto';
import { GameRuleError, JsonObject, Random, at } from '../../domain/types';
import { formatSaturdayReward, SaturdayReward, validateSaturdayReward } from '../event-interface';

export interface QuizDuelConfig extends JsonObject {
  questionCount: number;
  timePerQuestionSec: number;
  theme: string | null;
  rankingRewards: [SaturdayReward, SaturdayReward, SaturdayReward];
  piecesPerCorrectAnswer: number;
}

export interface QuizDuelState extends JsonObject {
  sessionId: number;
  questionCount: number;
  theme: string | null;
}

export interface QuizRankingParticipant {
  discordId: string;
  score: number;
  totalTimeMs: number;
  answeredCount: number;
  completed: boolean;
  isGhost: boolean;
}

export interface QuizArenaRankingEntry {
  discordId: string;
  rank: number;
  tied: boolean;
  score: number;
  totalQuestions: number;
  effectiveTimeMs: number;
  completed: boolean;
  pieces: number;
  etoiles: number;
}

export interface QuizSaturdayCloseSummary {
  sessionId: number | null;
  theme: string | null;
  questionCount: number;
  participantCount: number;
  ranking: Array<QuizArenaRankingEntry & { totalPieces: number; totalEtoiles: number }>;
  rewards: [SaturdayReward, SaturdayReward, SaturdayReward];
  piecesPerCorrectAnswer: number;
}

export interface QuizProvisionalStanding {
  rank: number;
  totalCompleted: number;
  tied: boolean;
}

/** Read-only defaults: callers always receive copies (`validateQuizDuelConfig` spreads, plugins use `structuredClone`). */
export const DEFAULT_QUIZ_DUEL_CONFIG: Readonly<QuizDuelConfig> = Object.freeze<QuizDuelConfig>({
  questionCount: 5,
  timePerQuestionSec: 15,
  theme: null,
  rankingRewards: [
    { pieces: 15, etoiles: 0 },
    { pieces: 8, etoiles: 0 },
    { pieces: 4, etoiles: 0 },
  ],
  piecesPerCorrectAnswer: 0,
});

/**
 * Display order of the 4 choices of question `questionIndex` for one run: `permutation[displayIndex] = originalIndex`.
 * Derived from the run's secret seed so that every player sees the same questions in the same order (FFA fairness)
 * but with differently shuffled choices: sharing "answer B" is useless to another player. Null seed = original order.
 */
export function quizChoicePermutation(seed: string | null, questionIndex: number): [number, number, number, number] {
  const order: [number, number, number, number] = [0, 1, 2, 3];
  if (!seed) return order;
  const digest = createHash('sha256').update(`${seed}:${questionIndex}`).digest();
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = digest[i]! % (i + 1);
    const tmp = order[i]!;
    order[i] = order[j]!;
    order[j] = tmp;
  }
  return order;
}

/** Uniform draw of `count` question ids (Fisher-Yates on a copy). */
export function pickQuestionIds(poolIds: readonly number[], count: number, random: Random): number[] {
  const copy = [...poolIds];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [at(copy, j), at(copy, i)];
  }
  return copy.slice(0, count);
}

const CONFIG_KEYS = new Set([
  'questionCount',
  'timePerQuestionSec',
  'theme',
  'rankingRewards',
  'piecesPerCorrectAnswer',
]);

function failConfig(message: string): never {
  throw new GameRuleError('CONFIG', `Configuration quiz_duel invalide : ${message}`);
}

export function validateQuizDuelConfig(raw: unknown): QuizDuelConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    failConfig('la configuration doit être un objet.');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!CONFIG_KEYS.has(key)) failConfig(`clé inconnue "${key}".`);
  }

  const questionCount = obj.questionCount === undefined
    ? DEFAULT_QUIZ_DUEL_CONFIG.questionCount
    : obj.questionCount;
  if (typeof questionCount !== 'number' || !Number.isSafeInteger(questionCount) || questionCount < 3 || questionCount > 15) {
    failConfig('questionCount doit être un entier entre 3 et 15.');
  }

  const timePerQuestionSec = obj.timePerQuestionSec === undefined
    ? DEFAULT_QUIZ_DUEL_CONFIG.timePerQuestionSec
    : obj.timePerQuestionSec;
  if (typeof timePerQuestionSec !== 'number' || !Number.isSafeInteger(timePerQuestionSec) || timePerQuestionSec < 5 || timePerQuestionSec > 60) {
    failConfig('timePerQuestionSec doit être un entier entre 5 et 60.');
  }

  let theme: string | null = DEFAULT_QUIZ_DUEL_CONFIG.theme;
  if (obj.theme !== undefined && obj.theme !== null) {
    if (typeof obj.theme !== 'string') {
      failConfig('theme doit être une chaîne ou null.');
    }
    const trimmed = obj.theme.trim();
    if (trimmed.length > 60) {
      failConfig('theme ne peut pas dépasser 60 caractères.');
    }
    theme = trimmed.length > 0 ? trimmed : null;
  }

  let rankingRewards: [SaturdayReward, SaturdayReward, SaturdayReward] = [
    { ...DEFAULT_QUIZ_DUEL_CONFIG.rankingRewards[0] },
    { ...DEFAULT_QUIZ_DUEL_CONFIG.rankingRewards[1] },
    { ...DEFAULT_QUIZ_DUEL_CONFIG.rankingRewards[2] },
  ];
  if (obj.rankingRewards !== undefined) {
    if (!Array.isArray(obj.rankingRewards) || obj.rankingRewards.length !== 3) {
      failConfig('rankingRewards doit contenir exactement 3 récompenses [1er, 2e, 3e].');
    }
    rankingRewards = [
      validateSaturdayReward(obj.rankingRewards[0], 'quiz_duel.rankingRewards[0]'),
      validateSaturdayReward(obj.rankingRewards[1], 'quiz_duel.rankingRewards[1]'),
      validateSaturdayReward(obj.rankingRewards[2], 'quiz_duel.rankingRewards[2]'),
    ];
  }

  const piecesPerCorrectAnswer = obj.piecesPerCorrectAnswer === undefined
    ? DEFAULT_QUIZ_DUEL_CONFIG.piecesPerCorrectAnswer
    : obj.piecesPerCorrectAnswer;
  if (
    typeof piecesPerCorrectAnswer !== 'number'
    || !Number.isSafeInteger(piecesPerCorrectAnswer)
    || piecesPerCorrectAnswer < 0
    || piecesPerCorrectAnswer > 50
  ) {
    failConfig('piecesPerCorrectAnswer doit être un entier entre 0 et 50.');
  }

  return {
    questionCount,
    timePerQuestionSec,
    theme,
    rankingRewards,
    piecesPerCorrectAnswer,
  };
}

export function isQuizSuperSamediConfig(cfg: QuizDuelConfig): boolean {
  return cfg.rankingRewards.some(r => r.etoiles > 0);
}

export function formatQuizDuelConfig(cfg: QuizDuelConfig): string {
  const themeLabel = cfg.theme ? `Thème **${cfg.theme}**` : 'Tous thèmes (aléatoire)';
  const podium = cfg.rankingRewards.map((r, i) => `${i + 1}e: ${formatSaturdayReward(r)}`).join(' · ');
  const bonus = cfg.piecesPerCorrectAnswer > 0 ? ` · +${cfg.piecesPerCorrectAnswer}p/bonne réponse` : '';
  return `Grand Quiz FFA — **${cfg.questionCount}** questions (**${cfg.timePerQuestionSec}s**/q) · ${themeLabel} · ${podium}${bonus}`;
}

export function computeEffectiveTimeMs(
  totalTimeMs: number,
  answeredCount: number,
  questionCount: number,
  timePerQuestionSec: number,
): number {
  const clampedAnswered = Math.max(0, Math.min(questionCount, answeredCount));
  const unanswered = Math.max(0, questionCount - clampedAnswered);
  return Math.max(0, Math.round(totalTimeMs)) + unanswered * timePerQuestionSec * 1000;
}

/**
 * Pure FFA ranking for Grand Quiz:
 * - Excludes ghosts and players who never answered any question.
 * - Sorts by score DESC, then effectiveTimeMs ASC (unanswered questions penalized at full timer), then discordId ASC.
 * - Perfect ties (same score + same effectiveTimeMs) share the same rank & podium reward.
 */
export function resolveQuizArenaRanking(
  participants: readonly QuizRankingParticipant[],
  config: QuizDuelConfig,
): QuizArenaRankingEntry[] {
  const eligible = participants
    .filter(p => !p.isGhost && (p.completed || p.answeredCount > 0))
    .map(p => ({
      discordId: p.discordId,
      score: Math.max(0, p.score),
      effectiveTimeMs: computeEffectiveTimeMs(
        p.totalTimeMs,
        p.answeredCount,
        config.questionCount,
        config.timePerQuestionSec,
      ),
      completed: p.completed,
    }));

  eligible.sort((a, b) => (
    b.score - a.score
    || a.effectiveTimeMs - b.effectiveTimeMs
    || a.discordId.localeCompare(b.discordId)
  ));

  const ranked: QuizArenaRankingEntry[] = [];
  for (let i = 0; i < eligible.length; i += 1) {
    const entry = eligible[i]!;
    const prev = i > 0 ? ranked[i - 1]! : null;
    const isSameAsPrev = prev !== null && prev.score === entry.score && prev.effectiveTimeMs === entry.effectiveTimeMs;
    const rank = isSameAsPrev ? prev.rank : i + 1;
    const podiumReward = rank >= 1 && rank <= 3 ? config.rankingRewards[rank - 1]! : { pieces: 0, etoiles: 0 };
    const bonusPieces = entry.score * config.piecesPerCorrectAnswer;
    ranked.push({
      discordId: entry.discordId,
      rank,
      tied: false,
      score: entry.score,
      totalQuestions: config.questionCount,
      effectiveTimeMs: entry.effectiveTimeMs,
      completed: entry.completed,
      pieces: podiumReward.pieces + bonusPieces,
      etoiles: podiumReward.etoiles,
    });
  }

  for (let i = 0; i < ranked.length; i += 1) {
    const curr = ranked[i]!;
    const hasTie = (i > 0 && ranked[i - 1]!.rank === curr.rank)
      || (i + 1 < ranked.length && ranked[i + 1]!.rank === curr.rank);
    curr.tied = hasTie;
  }

  return ranked;
}

/** Provisional standing among completed runs only (never shown before the player finishes). */
export function computeProvisionalStanding(
  participants: readonly QuizRankingParticipant[],
  discordId: string,
  config: QuizDuelConfig,
): QuizProvisionalStanding | null {
  const completedOnly = participants.filter(p => p.completed && !p.isGhost);
  const ranked = resolveQuizArenaRanking(completedOnly, config);
  const entry = ranked.find(r => r.discordId === discordId);
  if (!entry) return null;
  return {
    rank: entry.rank,
    totalCompleted: ranked.length,
    tied: entry.tied,
  };
}
