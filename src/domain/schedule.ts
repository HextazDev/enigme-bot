import { DEFAULT_SEASON_CONFIG } from './season-config';
import { GameRuleError, JsonObject } from './types';
import {
  FRENCH_WEEKDAYS,
  PublicationSchedule,
  buildCronExpression,
  formatEnigmaPublication,
  nextScheduledOccurrence,
  parisClock,
  parisDateKey,
} from '../utils/paris';
import { gameNow } from '../utils/clock';

export type BonusDieTier = 'gold' | 'silver' | 'bronze' | 'chocolat';
export const BONUS_DIE_TIERS: readonly [BonusDieTier, BonusDieTier, BonusDieTier, BonusDieTier] = Object.freeze([
  'gold',
  'silver',
  'bronze',
  'chocolat',
]);

export interface EnigmaPlanning {
  readonly days: readonly number[];
  readonly reminderHour: number;
  readonly publishHour: number;
  readonly hintOffsets: readonly [number, number, number];
  readonly closeHour: number;
}

export interface BetsPlanning {
  readonly day: number;
  readonly reminderHour: number;
  readonly openHour: number;
  readonly closeHour: number;
}

export interface BlackMarketPlanning {
  readonly day: number;
  readonly openHour: number;
}

export interface GamePlanning {
  readonly enigma: EnigmaPlanning;
  readonly bets: BetsPlanning;
  readonly blackMarket: BlackMarketPlanning;
}

export interface GamePlanningInput {
  enigma?: {
    days?: readonly number[];
    reminderHour?: number;
    publishHour?: number;
    hintOffsets?: readonly [number, number, number];
    closeHour?: number;
  };
  bets?: {
    day?: number;
    reminderHour?: number;
    openHour?: number;
    closeHour?: number;
  };
  blackMarket?: {
    day?: number;
    openHour?: number;
  };
}

/** Single source of truth for the default game schedule (Paris time). */
export const DEFAULT_PLANNING: GamePlanning = Object.freeze({
  enigma: Object.freeze({
    days: Object.freeze([1, 2, 3, 4, 5]),
    reminderHour: 15,
    publishHour: 17,
    hintOffsets: Object.freeze([1, 2, 3] as const),
    closeHour: 21,
  }),
  bets: Object.freeze({
    day: 6,
    reminderHour: 8,
    openHour: 10,
    closeHour: 21,
  }),
  blackMarket: Object.freeze({
    day: 0,
    openHour: 11,
  }),
});

/** Default enigma publication schedule derived from DEFAULT_PLANNING. */
export const DEFAULT_ENIGMA_SCHEDULE: PublicationSchedule = Object.freeze({
  days: DEFAULT_PLANNING.enigma.days,
  hour: DEFAULT_PLANNING.enigma.publishHour,
  minute: 0,
});

const ROOT_KEYS = new Set(['enigma', 'bets', 'blackMarket']);
const ENIGMA_KEYS = new Set(['days', 'reminderHour', 'publishHour', 'hintOffsets', 'closeHour']);
const BETS_KEYS = new Set(['day', 'reminderHour', 'openHour', 'closeHour']);
const BLACK_MARKET_KEYS = new Set(['day', 'openHour']);

const SHORT_WEEKDAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'] as const;
const WEEKDAY_ALIASES: Record<string, number> = {
  '0': 0, dim: 0, dimanche: 0, sun: 0, sunday: 0,
  '1': 1, lun: 1, lundi: 1, mon: 1, monday: 1,
  '2': 2, mar: 2, mardi: 2, tue: 2, tuesday: 2,
  '3': 3, mer: 3, mercredi: 3, wed: 3, wednesday: 3,
  '4': 4, jeu: 4, jeudi: 4, thu: 4, thursday: 4,
  '5': 5, ven: 5, vendredi: 5, fri: 5, friday: 5,
  '6': 6, sam: 6, samedi: 6, sat: 6, saturday: 6,
};

function fail(message: string): never {
  throw new GameRuleError('PLANNING', `Planning invalide : ${message}`);
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} doit être un objet.`);
  return value as Record<string, unknown>;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail(`clé inconnue "${key}" dans ${label}.`);
  }
}

function boundedInt(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(`${label} doit être un entier entre ${min} et ${max}.`);
  }
  return value;
}

/** Validate and normalize a full or partial planning against strict schedule invariants. */
export function validatePlanning(raw: unknown, base: GamePlanning = DEFAULT_PLANNING): GamePlanning {
  const input = asObject(raw, 'planning');
  assertAllowedKeys(input, ROOT_KEYS, 'planning');

  const enigmaRaw = input.enigma === undefined ? {} : asObject(input.enigma, 'enigma');
  assertAllowedKeys(enigmaRaw, ENIGMA_KEYS, 'enigma');

  let days: number[];
  if (enigmaRaw.days === undefined) {
    days = [...base.enigma.days];
  } else {
    if (!Array.isArray(enigmaRaw.days) || !enigmaRaw.days.length) {
      fail("enigma.days doit contenir au moins un jour d'énigme.");
    }
    const seen = new Set<number>();
    days = [];
    for (const entry of enigmaRaw.days) {
      const day = boundedInt(entry, 'enigma.days', 0, 6);
      if (seen.has(day)) fail(`jour d'énigme dupliqué (${formatWeekday(day)}).`);
      seen.add(day);
      days.push(day);
    }
    days.sort((a, b) => a - b);
  }

  const reminderHour = enigmaRaw.reminderHour === undefined
    ? base.enigma.reminderHour
    : boundedInt(enigmaRaw.reminderHour, 'enigma.reminderHour', 0, 23);
  const publishHour = enigmaRaw.publishHour === undefined
    ? base.enigma.publishHour
    : boundedInt(enigmaRaw.publishHour, 'enigma.publishHour', 0, 23);

  let hintOffsets: [number, number, number];
  if (enigmaRaw.hintOffsets === undefined) {
    hintOffsets = [...base.enigma.hintOffsets];
  } else {
    if (!Array.isArray(enigmaRaw.hintOffsets) || enigmaRaw.hintOffsets.length !== 3) {
      fail('enigma.hintOffsets doit contenir exactement 3 décalages en heures.');
    }
    hintOffsets = [
      boundedInt(enigmaRaw.hintOffsets[0], 'enigma.hintOffsets[0]', 1, 22),
      boundedInt(enigmaRaw.hintOffsets[1], 'enigma.hintOffsets[1]', 1, 22),
      boundedInt(enigmaRaw.hintOffsets[2], 'enigma.hintOffsets[2]', 1, 22),
    ];
  }
  const closeHour = enigmaRaw.closeHour === undefined
    ? base.enigma.closeHour
    : boundedInt(enigmaRaw.closeHour, 'enigma.closeHour', 0, 23);

  if (reminderHour >= publishHour) {
    fail(`l'heure du rappel énigme (${reminderHour}h) doit être strictement antérieure à la publication (${publishHour}h).`);
  }
  if (!(hintOffsets[0] < hintOffsets[1] && hintOffsets[1] < hintOffsets[2])) {
    fail('les décalages des 3 indices doivent être strictement croissants.');
  }
  const lastHintHour = publishHour + hintOffsets[2];
  if (lastHintHour >= closeHour) {
    fail(`le dernier indice (${lastHintHour}h) doit être strictement antérieur à la clôture (${closeHour}h).`);
  }

  const betsRaw = input.bets === undefined ? {} : asObject(input.bets, 'bets');
  assertAllowedKeys(betsRaw, BETS_KEYS, 'bets');
  const betsDay = betsRaw.day === undefined ? base.bets.day : boundedInt(betsRaw.day, 'bets.day', 0, 6);
  const betsReminderHour = betsRaw.reminderHour === undefined
    ? base.bets.reminderHour
    : boundedInt(betsRaw.reminderHour, 'bets.reminderHour', 0, 23);
  const betsOpenHour = betsRaw.openHour === undefined
    ? base.bets.openHour
    : boundedInt(betsRaw.openHour, 'bets.openHour', 0, 23);
  const betsCloseHour = betsRaw.closeHour === undefined
    ? base.bets.closeHour
    : boundedInt(betsRaw.closeHour, 'bets.closeHour', 0, 23);

  if (betsReminderHour >= betsOpenHour) {
    fail(`le rappel des paris (${betsReminderHour}h) doit être strictement antérieur à leur ouverture (${betsOpenHour}h).`);
  }
  if (betsOpenHour >= betsCloseHour) {
    fail(`l'ouverture des paris (${betsOpenHour}h) doit être strictement antérieure à leur clôture (${betsCloseHour}h).`);
  }

  const bmRaw = input.blackMarket === undefined ? {} : asObject(input.blackMarket, 'blackMarket');
  assertAllowedKeys(bmRaw, BLACK_MARKET_KEYS, 'blackMarket');
  const bmDay = bmRaw.day === undefined ? base.blackMarket.day : boundedInt(bmRaw.day, 'blackMarket.day', 0, 6);
  const bmOpenHour = bmRaw.openHour === undefined
    ? base.blackMarket.openHour
    : boundedInt(bmRaw.openHour, 'blackMarket.openHour', 0, 23);

  if (days.includes(betsDay)) {
    fail(`le jour des paris (${formatWeekday(betsDay)}) ne peut pas être aussi un jour d'énigme.`);
  }
  if (days.includes(bmDay)) {
    fail(`le jour du Marché Noir (${formatWeekday(bmDay)}) ne peut pas être aussi un jour d'énigme.`);
  }
  if (betsDay === bmDay) {
    fail(`le jour des paris et celui du Marché Noir doivent être distincts (${formatWeekday(betsDay)}).`);
  }

  return {
    enigma: { days, reminderHour, publishHour, hintOffsets, closeHour },
    bets: { day: betsDay, reminderHour: betsReminderHour, openHour: betsOpenHour, closeHour: betsCloseHour },
    blackMarket: { day: bmDay, openHour: bmOpenHour },
  };
}

/** Validate stored SQLite JSON in model hooks: throws TypeError so DB corruption is logged as [ERROR]. */
export function assertPersistedPlanning(raw: unknown): void {
  try {
    validatePlanning(raw);
  } catch (error) {
    if (error instanceof GameRuleError) throw new TypeError(error.message);
    throw error;
  }
}

/** Resolve the effective GamePlanning for a board (`null`/absent falls back to `DEFAULT_PLANNING`). */
export function resolvePlanning(plateau?: { planning?: unknown } | null): GamePlanning {
  if (!plateau || plateau.planning === null || plateau.planning === undefined) {
    return structuredClone(DEFAULT_PLANNING) as GamePlanning;
  }
  return validatePlanning(plateau.planning);
}

/** Convert a validated GamePlanning to a plain JSON-compatible object for Sequelize storage. */
export function toPersistedPlanning(planning: GamePlanning): JsonObject {
  return structuredClone(planning) as unknown as JsonObject;
}

/** Hint publication hours in Paris time: `[h1, h2, h3]`. */
export function hintHours(planning: GamePlanning = DEFAULT_PLANNING): [number, number, number] {
  const { publishHour, hintOffsets } = planning.enigma;
  return [publishHour + hintOffsets[0], publishHour + hintOffsets[1], publishHour + hintOffsets[2]];
}

export interface CronExpressions {
  enigmaReminder: string;
  enigmaPublish: string;
  hint1: string;
  hint2: string;
  hint3: string;
  enigmaClose: string;
  betsReminder: string;
  betsOpen: string;
  betsClose: string;
  blackMarketOpen: string;
  snapshotPurge: string;
}

/** All 5-field Europe/Paris cron expressions derived from a validated planning. */
export function cronExpressions(planning: GamePlanning = DEFAULT_PLANNING): CronExpressions {
  const { days, reminderHour, publishHour, closeHour } = planning.enigma;
  const [h1, h2, h3] = hintHours(planning);
  const { day: betDay, reminderHour: betRem, openHour: betOpen, closeHour: betClose } = planning.bets;
  const { day: bmDay, openHour: bmOpen } = planning.blackMarket;
  return {
    enigmaReminder: buildCronExpression({ days, hour: reminderHour, minute: 0 }),
    enigmaPublish: buildCronExpression({ days, hour: publishHour, minute: 0 }),
    hint1: buildCronExpression({ days, hour: h1, minute: 0 }),
    hint2: buildCronExpression({ days, hour: h2, minute: 0 }),
    hint3: buildCronExpression({ days, hour: h3, minute: 0 }),
    enigmaClose: buildCronExpression({ days, hour: closeHour, minute: 0 }),
    betsReminder: buildCronExpression({ days: [betDay], hour: betRem, minute: 0 }),
    betsOpen: buildCronExpression({ days: [betDay], hour: betOpen, minute: 0 }),
    betsClose: buildCronExpression({ days: [betDay], hour: betClose, minute: 0 }),
    blackMarketOpen: buildCronExpression({ days: [bmDay], hour: bmOpen, minute: 0 }),
    snapshotPurge: '0 0 * * *',
  };
}

export interface RewardBracketDef {
  index: 0 | 1 | 2 | 3;
  startHour: number;
  endHour: number;
  tranche: string;
  bonusDie: BonusDieTier;
}

/** The 4 degressive enigma reward brackets derived from the planning. */
export function rewardBrackets(planning: GamePlanning = DEFAULT_PLANNING): [RewardBracketDef, RewardBracketDef, RewardBracketDef, RewardBracketDef] {
  const { publishHour, closeHour } = planning.enigma;
  const [h1, h2, h3] = hintHours(planning);
  return [
    { index: 0, startHour: publishHour, endHour: h1, tranche: `${publishHour}h-${h1}h`, bonusDie: BONUS_DIE_TIERS[0] },
    { index: 1, startHour: h1, endHour: h2, tranche: `${h1}h-${h2}h`, bonusDie: BONUS_DIE_TIERS[1] },
    { index: 2, startHour: h2, endHour: h3, tranche: `${h2}h-${h3}h`, bonusDie: BONUS_DIE_TIERS[2] },
    { index: 3, startHour: h3, endHour: closeHour, tranche: `${h3}h-${closeHour}h`, bonusDie: BONUS_DIE_TIERS[3] },
  ];
}

/** Reward bracket of an answer, from the Paris hour at which it was submitted and the active planning. */
export function rewardBracket(
  submittedAt: Date,
  planning: GamePlanning = DEFAULT_PLANNING,
  rewards: readonly [number, number, number, number] = DEFAULT_SEASON_CONFIG.economy.enigmaRewards,
): { tranche: string; pieces: number; bonusDie: BonusDieTier; index: 0 | 1 | 2 | 3 } {
  const { hour } = parisClock(submittedAt);
  const brackets = rewardBrackets(planning);
  for (const b of brackets) {
    if (hour < b.endHour) return { tranche: b.tranche, pieces: rewards[b.index], bonusDie: b.bonusDie, index: b.index };
  }
  const last = brackets[3];
  return { tranche: last.tranche, pieces: rewards[3], bonusDie: last.bonusDie, index: 3 };
}

/** Map a stored tranche label (e.g. "17h-18h" or "18h-19h") to its bonus die tier using the active planning. */
export function bonusDieForTranche(tranche: string, planning: GamePlanning = DEFAULT_PLANNING): BonusDieTier {
  const active = rewardBrackets(planning).find(b => b.tranche === tranche);
  if (active) return active.bonusDie;
  const fallback = rewardBrackets(DEFAULT_PLANNING).find(b => b.tranche === tranche);
  if (fallback) return fallback.bonusDie;
  throw new Error('Tranche de récompense invalide');
}

export function isBetDay(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  return parisClock(now).weekday === planning.bets.day;
}

export function isBlackMarketDay(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  return parisClock(now).weekday === planning.blackMarket.day;
}

/** Bet day window `[openHour, closeHour)` Paris during which missed bets should be opened automatically. */
export function isBetsWindow(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  const { weekday, hour } = parisClock(now);
  return weekday === planning.bets.day && hour >= planning.bets.openHour && hour < planning.bets.closeHour;
}

/** Bet day window `[0, closeHour)` Paris during which the MJ may manually open bets. */
export function isBeforeBetsEnd(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  const { weekday, hour } = parisClock(now);
  return weekday === planning.bets.day && hour < planning.bets.closeHour;
}

/** On bet day, board closes once bets open (`hour >= openHour`). */
export function isBetBoardClosedAt(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  const { weekday, hour } = parisClock(now);
  return weekday === planning.bets.day && hour >= planning.bets.openHour;
}

export function enigmaPublicationSchedule(planning: GamePlanning = DEFAULT_PLANNING): PublicationSchedule {
  return { days: planning.enigma.days, hour: planning.enigma.publishHour, minute: 0 };
}

/** Next scheduled enigma publication strictly after `now` in Paris time, with its French label. */
export function nextPublication(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): { nextPublication: Date; nextPublicationLabel: string } {
  const target = nextScheduledOccurrence(now, enigmaPublicationSchedule(planning));
  return { nextPublication: target, nextPublicationLabel: formatEnigmaPublication(target, now) };
}

export interface SeasonLaunchPreview {
  /** First enigma publication strictly after the launch. */
  readonly firstEnigmaAt: Date;
  /** `false` when the launch falls after the day's publication or on a day without enigma (season waits at turn 0). */
  readonly firstEnigmaSameDay: boolean;
}

/** Pure preview of a scheduled launch against the current planning (#85). */
export function seasonLaunchPreview(startsAt: Date, planning: GamePlanning = DEFAULT_PLANNING): SeasonLaunchPreview {
  const firstEnigmaAt = nextScheduledOccurrence(startsAt, enigmaPublicationSchedule(planning));
  return { firstEnigmaAt, firstEnigmaSameDay: parisDateKey(firstEnigmaAt) === parisDateKey(startsAt) };
}

/**
 * Theoretical end of the running season: the transition after its last turn. Each enigma publication day advances one
 * turn, and so does the black market day when it is enabled. Approximation used for warnings only (#85).
 */
export function theoreticalSeasonEnd(now: Date, tour: number, maxTours: number, planning: GamePlanning = DEFAULT_PLANNING, blackMarket = false): Date {
  if (!Number.isFinite(tour) || !Number.isFinite(maxTours)) {
    throw new TypeError(`Tours invalides pour la fin théorique de saison : ${String(tour)}/${String(maxTours)}`);
  }
  const enigma = enigmaPublicationSchedule(planning);
  const market: PublicationSchedule = { days: [planning.blackMarket.day], hour: planning.blackMarket.openHour, minute: 0 };
  let remaining = Math.max(0, maxTours - tour) + 1;
  let cursor = now;
  for (;;) {
    const nextEnigma = nextScheduledOccurrence(cursor, enigma);
    const nextMarket = blackMarket ? nextScheduledOccurrence(cursor, market) : null;
    cursor = nextMarket && nextMarket < nextEnigma ? nextMarket : nextEnigma;
    remaining -= 1;
    if (remaining <= 0) return cursor;
  }
}

export function formatWeekday(day: number): string {
  return FRENCH_WEEKDAYS[day] ?? String(day);
}

export function formatWeekdayCapitalized(day: number): string {
  const name = formatWeekday(day);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function formatWeekdays(days: readonly number[]): string {
  // Display Mon..Fri as "Lun-Ven" when contiguous and length >= 3
  const monFirst = days.map(d => (d === 0 ? 7 : d)).sort((a, b) => a - b);
  const contiguous = monFirst.length >= 3 && monFirst.every((d, i) => i === 0 || d === (monFirst[i - 1] ?? 0) + 1);
  if (contiguous) {
    const first = monFirst[0]! % 7;
    const last = monFirst[monFirst.length - 1]! % 7;
    return `${SHORT_WEEKDAYS[first]}-${SHORT_WEEKDAYS[last]}`;
  }
  return monFirst.map(d => SHORT_WEEKDAYS[d % 7]).join(', ');
}

export function formatHour(hour: number, padMinutes = false): string {
  return padMinutes ? `${hour}h00` : `${hour}h`;
}

/** Format "X heure(s)" for reminder messages. */
export function formatHoursDelta(hours: number): string {
  return hours > 1 ? `${hours} heures` : `${hours} heure`;
}

/** Format the closing minute before `publishHour` (e.g. 17 -> "16h59", 0 -> "23h59"). */
export function formatMinuteBefore(hour: number): string {
  const prev = (hour + 23) % 24;
  return `${prev}h59`;
}

function parseSingleDay(raw: string): number {
  const key = raw.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!Object.hasOwn(WEEKDAY_ALIASES, key)) fail(`jour inconnu "${raw.trim()}". Utilise ex: lun-ven ou 1,2,3,4,5.`);
  return WEEKDAY_ALIASES[key]!;
}

/** Parse a French or numeric weekday list/range (e.g. "lun-ven", "1,3,5", "mar, jeu"). */
export function parseWeekdaysInput(input: string): number[] {
  const trimmed = input.trim();
  if (!trimmed) fail("la liste des jours d'énigme ne peut pas être vide.");
  const seen = new Set<number>();
  const result: number[] = [];
  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (!token) fail(`format de jours invalide "${input}".`);
    if (token.includes('-')) {
      const bounds = token.split('-');
      if (bounds.length !== 2) fail(`plage de jours invalide "${token}".`);
      const start = parseSingleDay(bounds[0]!);
      const end = parseSingleDay(bounds[1]!);
      let cursor = start;
      for (let guard = 0; guard < 7; guard += 1) {
        if (seen.has(cursor)) fail(`jour dupliqué dans "${input}".`);
        seen.add(cursor);
        result.push(cursor);
        if (cursor === end) break;
        cursor = (cursor + 1) % 7;
      }
    } else {
      const day = parseSingleDay(token);
      if (seen.has(day)) fail(`jour dupliqué dans "${input}".`);
      seen.add(day);
      result.push(day);
    }
  }
  return result.sort((a, b) => a - b);
}

/** Parse three comma-separated positive integer hint offsets in hours (e.g. "1,2,3"). */
export function parseHintOffsetsInput(input: string): [number, number, number] {
  const parts = input.split(',').map(p => p.trim());
  if (parts.length !== 3 || parts.some(p => !/^\d+$/.test(p))) {
    fail('les décalages des indices doivent être 3 entiers séparés par des virgules (ex: 1,2,3).');
  }
  const nums = parts.map(Number) as [number, number, number];
  if (nums.some(n => n < 1 || n > 22) || !(nums[0] < nums[1] && nums[1] < nums[2])) {
    fail('les 3 décalages des indices doivent être strictement croissants (ex: 1,2,3).');
  }
  return nums;
}
