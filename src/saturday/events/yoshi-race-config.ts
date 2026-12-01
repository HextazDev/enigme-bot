import { at, GameRuleError, JsonObject, Random } from '../../domain/types';
import { formatSaturdayReward, SaturdayReward, validateSaturdayReward } from '../event-interface';

export const YOSHI_RUNNERS: readonly string[] = Object.freeze([
  'Yoshi Vert',
  'Yoshi Rouge',
  'Yoshi Bleu',
  'Yoshi Jaune',
  'Yoshi Noir',
]);

export type YoshiRaceMode = 'bets' | 'event_ranking';

export interface YoshiRaceConfig extends JsonObject {
  mode: YoshiRaceMode;
  freeBet: number;
  maxBet: number;
  rankingRewards: [SaturdayReward, SaturdayReward, SaturdayReward];
}

export interface YoshiRaceState extends JsonObject {
  mode: YoshiRaceMode;
}

export interface BetPayout {
  discord_id: string;
  gain: number;
  stake: number;
  balance: number;
}

export interface YoshiBetsCloseSummary {
  mode: 'bets';
  winner: string;
  winnerIndex: number;
  pot: number;
  payouts: BetPayout[];
}

export interface YoshiRankingWinner {
  discord_id: string;
  rank: 1 | 2 | 3;
  runner: string;
  pieces: number;
  etoiles: number;
  totalPieces: number;
  totalEtoiles: number;
}

export interface YoshiRankingCloseSummary {
  mode: 'event_ranking';
  ranking: string[];
  rankingIndices: number[];
  rewards: [SaturdayReward, SaturdayReward, SaturdayReward];
  winners: YoshiRankingWinner[];
  participantCount: number;
}

export type YoshiRaceCloseSummary = YoshiBetsCloseSummary | YoshiRankingCloseSummary;

export const DEFAULT_YOSHI_RACE_CONFIG: YoshiRaceConfig = Object.freeze({
  mode: 'bets',
  freeBet: 3,
  maxBet: 30,
  rankingRewards: Object.freeze([
    Object.freeze({ pieces: 15, etoiles: 0 }),
    Object.freeze({ pieces: 8, etoiles: 0 }),
    Object.freeze({ pieces: 4, etoiles: 0 }),
  ]) as unknown as [SaturdayReward, SaturdayReward, SaturdayReward],
});

const CONFIG_KEYS = new Set(['mode', 'freeBet', 'maxBet', 'rankingRewards']);

function failConfig(message: string): never {
  throw new GameRuleError('CONFIG', `Configuration yoshi_race invalide : ${message}`);
}

export function validateYoshiRaceConfig(raw: unknown): YoshiRaceConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    failConfig('la configuration doit être un objet.');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!CONFIG_KEYS.has(key)) failConfig(`clé inconnue "${key}".`);
  }

  const modeRaw = obj.mode === undefined ? DEFAULT_YOSHI_RACE_CONFIG.mode : obj.mode;
  if (modeRaw !== 'bets' && modeRaw !== 'event_ranking') {
    failConfig(`mode inconnu "${String(modeRaw)}" (attendu 'bets' ou 'event_ranking').`);
  }

  const freeBet = obj.freeBet === undefined ? DEFAULT_YOSHI_RACE_CONFIG.freeBet : obj.freeBet;
  if (typeof freeBet !== 'number' || !Number.isSafeInteger(freeBet) || freeBet < 0 || freeBet > 100) {
    failConfig('freeBet doit être un entier entre 0 et 100.');
  }

  const maxBet = obj.maxBet === undefined ? DEFAULT_YOSHI_RACE_CONFIG.maxBet : obj.maxBet;
  if (typeof maxBet !== 'number' || !Number.isSafeInteger(maxBet) || maxBet < 1 || maxBet > 1000) {
    failConfig('maxBet doit être un entier entre 1 et 1000.');
  }
  if (maxBet < Math.max(1, freeBet)) {
    failConfig(`maxBet (${maxBet}) doit être supérieur ou égal à ${Math.max(1, freeBet)}.`);
  }

  let rankingRewards: [SaturdayReward, SaturdayReward, SaturdayReward] = [
    { ...DEFAULT_YOSHI_RACE_CONFIG.rankingRewards[0] },
    { ...DEFAULT_YOSHI_RACE_CONFIG.rankingRewards[1] },
    { ...DEFAULT_YOSHI_RACE_CONFIG.rankingRewards[2] },
  ];
  if (obj.rankingRewards !== undefined) {
    if (!Array.isArray(obj.rankingRewards) || obj.rankingRewards.length !== 3) {
      failConfig('rankingRewards doit contenir exactement 3 récompenses [1er, 2e, 3e].');
    }
    rankingRewards = [
      validateSaturdayReward(obj.rankingRewards[0], 'yoshi_race.rankingRewards[0]'),
      validateSaturdayReward(obj.rankingRewards[1], 'yoshi_race.rankingRewards[1]'),
      validateSaturdayReward(obj.rankingRewards[2], 'yoshi_race.rankingRewards[2]'),
    ];
  }

  return { mode: modeRaw, freeBet, maxBet, rankingRewards };
}

/** Fisher-Yates shuffle returning a complete unbiased ranking of the 5 Yoshi indices. */
export function drawYoshiRanking(random: Random = Math.random): number[] {
  const indices = YOSHI_RUNNERS.map((_, idx) => idx);
  for (let i = indices.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [indices[i], indices[j]] = [at(indices, j), at(indices, i)];
  }
  return indices;
}

export function minBetAmount(cfg: YoshiRaceConfig): number {
  return cfg.freeBet > 0 ? cfg.freeBet : 1;
}

export function isSuperSamediConfig(cfg: YoshiRaceConfig): boolean {
  return cfg.mode === 'event_ranking' && cfg.rankingRewards.some(r => r.etoiles > 0);
}

export function isYoshiBetsCloseSummary(value: unknown): value is YoshiBetsCloseSummary {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return candidate.mode === 'bets'
    && typeof candidate.winner === 'string'
    && typeof candidate.pot === 'number'
    && Array.isArray(candidate.payouts);
}

export function formatYoshiRaceConfig(cfg: YoshiRaceConfig): string {
  if (cfg.mode === 'event_ranking') {
    const podium = cfg.rankingRewards.map((r, i) => `${i + 1}e: ${formatSaturdayReward(r)}`).join(' · ');
    return `Classement gratuit (\`event_ranking\`) — ${podium}`;
  }
  return `Paris classiques (\`bets\`) — Ticket offert : **${cfg.freeBet}p**, Max : **${cfg.maxBet}p**`;
}
