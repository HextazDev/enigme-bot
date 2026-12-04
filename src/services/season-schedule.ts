import { Transaction } from 'sequelize';
import { SeasonSchedule, SeasonScheduleFailure, SeasonScheduleStatus, sequelize } from '../db/models';
import {
  BuiltinSeasonPresetId,
  SeasonConfig,
  SeasonConfigInput,
  resolvePresetOrConfig,
  resolveSeasonConfig,
  toPersistedSeasonConfig,
} from '../domain/season-config';
import { GameRuleError, Random } from '../domain/types';
import { withGameLock } from '../game/transaction';
import { gameNow } from '../utils/clock';
import { parisLocalToUtc } from '../utils/time';
import { PreparedSeason, hasActiveSeason, prepareSeason, resolveLaunchTarget, startSeasonInTransaction } from './admin';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A schedule must start at least this far ahead (#85). */
export const SCHEDULE_MIN_LEAD_MS = 5 * MINUTE_MS;
/** …and at most this far ahead. */
export const SCHEDULE_MAX_LEAD_MS = 90 * DAY_MS;
/** The public reminder is sent this long before the launch. */
export const SCHEDULE_REMINDER_LEAD_MS = DAY_MS;

function run<T>(action: (transaction: Transaction) => Promise<T>): Promise<T> {
  return withGameLock('mj', () => sequelize.transaction(action));
}

export interface SeasonScheduleInput {
  modeId: string;
  variantId: string;
  mapId: string;
  /** Builtin preset id or a full/partial SeasonConfigInput (validated like `PUT /config`). */
  seasonConfig?: SeasonConfigInput | BuiltinSeasonPresetId;
  startsAt: Date;
}

export interface ScheduledSeasonView {
  id: number;
  statut: SeasonScheduleStatus;
  startsAt: Date;
  modeId: string;
  variantId: string;
  mapId: string;
  /** `null` when the stored config is unreadable (CFG-01): the tick will fail it with `INVALID_CONFIG`. */
  seasonConfig: SeasonConfig | null;
  createdBy: string;
  updatedBy: string;
  announcedAt: Date | null;
  reminderSentAt: Date | null;
  launchedAt: Date | null;
  failureReason: SeasonScheduleFailure | null;
  acknowledgedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Public announcement to publish after commit; data captured from the registry only (no free text). */
export interface ScheduleNotice {
  kind: 'scheduled' | 'rescheduled' | 'cancelled';
  scheduleId: number;
  startsAt: Date;
  modeId: string;
  mapId: string;
  /** Instant written in `announced_at` as a claim, released if the announcement cannot be delivered. */
  claimedAt: Date | null;
}

export interface ScheduleMutation {
  schedule: ScheduledSeasonView;
  notice: ScheduleNotice | null;
}

const toDate = (value: Date | string | null | undefined): Date | null => (value === null || value === undefined ? null : new Date(value));

/** Optimistic-concurrency token of the next write: strictly greater than the stored one, even within the same instant. */
const nextUpdatedAt = (row: SeasonSchedule, now: Date): Date => new Date(Math.max(now.getTime(), new Date(row.updated_at).getTime() + 1));

const isAnnounced = (row: SeasonSchedule): boolean => row.announced_at !== null && row.announced_at !== undefined;

/** The version token is mandatory: a missing or unreadable one must never bypass the optimistic check (AUD-DATA-01). */
function parseVersionToken(expectedUpdatedAt: Date | string): Date {
  const token = expectedUpdatedAt instanceof Date || (typeof expectedUpdatedAt === 'string' && expectedUpdatedAt !== '')
    ? new Date(expectedUpdatedAt)
    : null;
  if (!token || Number.isNaN(token.getTime())) {
    throw new GameRuleError('PARAMS', 'Version de la programmation manquante : recharge la page.');
  }
  return token;
}

function readConfig(row: SeasonSchedule): SeasonConfig | null {
  try {
    return resolveSeasonConfig(row);
  } catch (error) {
    // Only an invalid stored config (CFG-01) is displayed as unreadable; anything else is a real bug.
    if (error instanceof GameRuleError) return null;
    throw error;
  }
}

function toView(row: SeasonSchedule): ScheduledSeasonView {
  return {
    id: row.id,
    statut: row.statut,
    startsAt: new Date(row.starts_at),
    modeId: row.game_mode,
    variantId: row.game_variant,
    mapId: row.game_map,
    seasonConfig: readConfig(row),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    announcedAt: toDate(row.announced_at),
    reminderSentAt: toDate(row.reminder_sent_at),
    launchedAt: toDate(row.launched_at),
    failureReason: row.failure_reason ?? null,
    acknowledgedAt: toDate(row.acknowledged_at),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

const PARIS_LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Parse a launch date sent by the back-office: Paris wall time `YYYY-MM-DDTHH:mm` (non-existent DST times refused,
 * ambiguous ones resolved to their first occurrence) or an ISO 8601 instant with zone. Minute precision only.
 */
export function parseScheduleStartsAt(raw: unknown): Date {
  if (typeof raw !== 'string') throw new GameRuleError('PARAMS', 'Date de lancement invalide.');
  const local = PARIS_LOCAL.exec(raw);
  if (local) {
    const [year, month, day, hour, minute] = local.slice(1).map(Number) as [number, number, number, number, number];
    const date = parisLocalToUtc(year, month, day, hour, minute);
    if (!date) throw new GameRuleError('PARAMS', "Cette date ou cette heure n'existe pas à Paris (changement d'heure ?).");
    return date;
  }
  if (!ISO_WITH_ZONE.test(raw)) throw new GameRuleError('PARAMS', 'Date de lancement invalide.');
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new GameRuleError('PARAMS', 'Date de lancement invalide.');
  if (date.getTime() % MINUTE_MS !== 0) throw new GameRuleError('PARAMS', 'La date de lancement se règle à la minute près.');
  return date;
}

function assertStartsAt(startsAt: Date, now: Date): void {
  if (!(startsAt instanceof Date) || Number.isNaN(startsAt.getTime())) throw new GameRuleError('PARAMS', 'Date de lancement invalide.');
  if (startsAt.getTime() % MINUTE_MS !== 0) throw new GameRuleError('PARAMS', 'La date de lancement se règle à la minute près.');
  if (startsAt.getTime() < now.getTime() + SCHEDULE_MIN_LEAD_MS) {
    throw new GameRuleError('SCHEDULE_PAST', 'La date de lancement doit être au moins 5 minutes dans le futur.');
  }
  if (startsAt.getTime() > now.getTime() + SCHEDULE_MAX_LEAD_MS) {
    throw new GameRuleError('SCHEDULE_TOO_FAR', 'La date de lancement ne peut pas dépasser 90 jours.');
  }
}

/** Validate the target and the config with the exact rules of a manual launch, before taking the lock. */
function validateInput(input: SeasonScheduleInput, now: Date): SeasonConfig {
  resolveLaunchTarget(input.modeId, input.variantId, input.mapId);
  const seasonConfig = resolvePresetOrConfig(input.seasonConfig);
  assertStartsAt(input.startsAt, now);
  return seasonConfig;
}

/** Inside 24h of the launch the J-1 reminder is not applicable: marked as done straight away. */
const reminderMarker = (startsAt: Date, now: Date): Date | null => (startsAt.getTime() - now.getTime() <= SCHEDULE_REMINDER_LEAD_MS ? now : null);

async function findPending(transaction: Transaction, id?: number): Promise<SeasonSchedule | null> {
  const where = id === undefined ? { statut: 'programmee' } : { id, statut: 'programmee' };
  return SeasonSchedule.findOne({ where, transaction });
}

async function requirePending(id: number, transaction: Transaction): Promise<SeasonSchedule> {
  const row = Number.isInteger(id) ? await findPending(transaction, id) : null;
  if (!row) throw new GameRuleError('SCHEDULE_STALE', "Cette programmation n'est plus modifiable (déjà lancée, annulée ou en échec).");
  return row;
}

/** Create the single pending schedule (#85). The public announcement is claimed here and published after commit. */
export async function scheduleSeason(input: SeasonScheduleInput, actorId: string, now: Date = gameNow()): Promise<ScheduleMutation> {
  const seasonConfig = validateInput(input, now);
  return run(async transaction => {
    if (await findPending(transaction)) {
      throw new GameRuleError('SCHEDULE_EXISTS', 'Une saison est déjà programmée : modifie-la ou annule-la.');
    }
    const row = await SeasonSchedule.create({
      statut: 'programmee',
      starts_at: input.startsAt,
      game_mode: input.modeId,
      game_variant: input.variantId,
      game_map: input.mapId,
      season_config: toPersistedSeasonConfig(seasonConfig),
      created_by: actorId,
      updated_by: actorId,
      announced_at: now,
      reminder_sent_at: reminderMarker(input.startsAt, now),
      created_at: now,
      updated_at: now,
    }, { transaction });
    const notice: ScheduleNotice = { kind: 'scheduled', scheduleId: row.id, startsAt: input.startsAt, modeId: input.modeId, mapId: input.mapId, claimedAt: now };
    return { schedule: toView(row), notice };
  });
}

/**
 * Replace a pending schedule. `expectedUpdatedAt` (optimistic concurrency) must match the stored `updated_at`, so two
 * MJ tabs never overwrite each other silently. Date or target changes are announced, rules-only changes stay silent.
 */
export async function updateScheduledSeason(
  id: number,
  input: SeasonScheduleInput,
  expectedUpdatedAt: Date | string,
  actorId: string,
  now: Date = gameNow(),
): Promise<ScheduleMutation> {
  const token = parseVersionToken(expectedUpdatedAt);
  const seasonConfig = validateInput(input, now);
  return run(async transaction => {
    const row = await requirePending(id, transaction);
    if (token.getTime() !== new Date(row.updated_at).getTime()) {
      throw new GameRuleError('SCHEDULE_STALE', 'La programmation a été modifiée entre-temps : recharge la page.');
    }
    const dateChanged = new Date(row.starts_at).getTime() !== input.startsAt.getTime();
    const targetChanged = row.game_mode !== input.modeId || row.game_variant !== input.variantId || row.game_map !== input.mapId;
    const wasAnnounced = isAnnounced(row);
    const announce = dateChanged || targetChanged || !wasAnnounced;
    Object.assign(row, {
      starts_at: input.startsAt,
      game_mode: input.modeId,
      game_variant: input.variantId,
      game_map: input.mapId,
      season_config: toPersistedSeasonConfig(seasonConfig),
      updated_by: actorId,
      updated_at: nextUpdatedAt(row, now),
    });
    if (dateChanged) row.reminder_sent_at = reminderMarker(input.startsAt, now);
    if (announce) row.announced_at = now;
    await row.save({ transaction });
    const notice: ScheduleNotice | null = announce
      ? { kind: wasAnnounced ? 'rescheduled' : 'scheduled', scheduleId: row.id, startsAt: input.startsAt, modeId: input.modeId, mapId: input.mapId, claimedAt: now }
      : null;
    return { schedule: toView(row), notice };
  });
}

/** Cancel a pending schedule. Publicly announced only if the schedule itself had been announced. */
export async function cancelScheduledSeason(id: number, actorId: string, now: Date = gameNow()): Promise<ScheduleMutation> {
  return run(async transaction => {
    const row = await requirePending(id, transaction);
    const wasAnnounced = isAnnounced(row);
    Object.assign(row, { statut: 'annulee', updated_by: actorId, updated_at: nextUpdatedAt(row, now) });
    await row.save({ transaction });
    const notice: ScheduleNotice | null = wasAnnounced
      ? { kind: 'cancelled', scheduleId: row.id, startsAt: new Date(row.starts_at), modeId: row.game_mode, mapId: row.game_map, claimedAt: null }
      : null;
    return { schedule: toView(row), notice };
  });
}

/** Hide a failed schedule from the back-office banner. */
export async function acknowledgeScheduleFailure(id: number, actorId: string, now: Date = gameNow()): Promise<ScheduledSeasonView> {
  return run(async transaction => {
    const row = Number.isInteger(id) ? await SeasonSchedule.findOne({ where: { id, statut: 'echouee', acknowledged_at: null }, transaction }) : null;
    if (!row) throw new GameRuleError('SCHEDULE_STALE', "Cet échec de programmation n'est plus à acquitter.");
    Object.assign(row, { acknowledged_at: now, updated_by: actorId, updated_at: nextUpdatedAt(row, now) });
    await row.save({ transaction });
    return toView(row);
  });
}

/**
 * Pending schedule, else the most recent schedule if it failed and is not acknowledged yet (a newer schedule, even
 * launched or cancelled, retires the banner), else `null`. Never throws on a corrupted config.
 */
export async function getScheduledSeason(): Promise<ScheduledSeasonView | null> {
  const pending = await SeasonSchedule.findOne({ where: { statut: 'programmee' } });
  if (pending) return toView(pending);
  const latest = await SeasonSchedule.findOne({ order: [['id', 'DESC']] });
  return latest && latest.statut === 'echouee' && !latest.acknowledged_at ? toView(latest) : null;
}

/** Release an announcement or reminder claim whose Discord delivery failed (only if still pending and unchanged). */
export async function releaseScheduleClaim(id: number, field: 'announced_at' | 'reminder_sent_at', claimedAt: Date): Promise<boolean> {
  // Called after commit from a Discord presentation (outside any lease): queue for the lock like a cron.
  return withGameLock('season-schedule-release', () => sequelize.transaction(async transaction => {
    const row = await findPending(transaction, id);
    const current = row ? toDate(row[field]) : null;
    if (!row || !current || current.getTime() !== claimedAt.getTime()) return false;
    row[field] = null;
    await row.save({ transaction });
    return true;
  }), true);
}

// ---------------------------------------------------------------------------
// Minute tick (#85): decided and committed under the caller's game lock.
// ---------------------------------------------------------------------------

export interface TickOptions {
  /** Restart rule: a launch later than this fails as `OVERDUE` instead of starting days late. */
  maxDelayMs?: number;
  /** Dev step `rappel_saison`: send the reminder now whatever the date. */
  forceReminder?: boolean;
  /** Dev step `lancement_saison`: launch now whatever the date. */
  forceLaunch?: boolean;
  random?: Random;
}

interface StepBase { scheduleId: number; startsAt: Date; modeId: string; variantId: string; mapId: string; wasAnnounced: boolean }
export type ScheduleStep =
  | { kind: 'idle' }
  | (StepBase & { kind: 'reminder'; claimedAt: Date })
  | (StepBase & { kind: 'launched'; star: number; seasonConfig: SeasonConfig })
  | (StepBase & { kind: 'failed'; reason: SeasonScheduleFailure; detail: string });

const SCALAR_ATTRIBUTES = ['id', 'statut', 'starts_at', 'game_mode', 'game_variant', 'game_map', 'announced_at', 'reminder_sent_at', 'updated_at'] as const;

function baseOf(row: SeasonSchedule): StepBase {
  return {
    scheduleId: row.id,
    startsAt: new Date(row.starts_at),
    modeId: row.game_mode,
    variantId: row.game_variant,
    mapId: row.game_map,
    wasAnnounced: isAnnounced(row),
  };
}

function isDue(row: SeasonSchedule, now: Date, options: TickOptions): 'launch' | 'reminder' | null {
  const startsAt = new Date(row.starts_at).getTime();
  if (options.forceLaunch || startsAt <= now.getTime()) return 'launch';
  const reminderPending = row.reminder_sent_at === null || row.reminder_sent_at === undefined;
  if (reminderPending && (options.forceReminder || startsAt - SCHEDULE_REMINDER_LEAD_MS <= now.getTime())) return 'reminder';
  return null;
}

async function markFailed(row: SeasonSchedule, reason: SeasonScheduleFailure, now: Date, transaction: Transaction): Promise<void> {
  Object.assign(row, { statut: 'echouee', failure_reason: reason, updated_at: nextUpdatedAt(row, now) });
  await row.save({ transaction });
}

/**
 * Decide and commit the next step of the pending schedule: J-1 reminder claim, launch (status transition + full reset
 * in ONE transaction) or failure. Idempotent: the status is reread under the lock, so overlapping ticks do nothing.
 * Cheap when idle: one indexed read, no transaction, no log.
 */
async function peekDue(now: Date, options: TickOptions): Promise<SeasonSchedule | null> {
  const peek = await SeasonSchedule.findOne({ where: { statut: 'programmee' }, attributes: [...SCALAR_ATTRIBUTES] });
  return peek && isDue(peek, now, options) ? peek : null;
}

/** Lock-free pre-check of the minute cron: the global lock is only taken when a step is actually due. */
export async function isSeasonScheduleStepDue(now: Date, options: TickOptions = {}): Promise<boolean> {
  return (await peekDue(now, options)) !== null;
}

export async function claimSeasonScheduleStep(now: Date, options: TickOptions = {}): Promise<ScheduleStep> {
  const peek = await peekDue(now, options);
  if (!peek) return { kind: 'idle' };
  let launching = false;
  return run(async (transaction): Promise<ScheduleStep> => {
    const row = await SeasonSchedule.findOne({ where: { id: peek.id, statut: 'programmee' }, attributes: [...SCALAR_ATTRIBUTES], transaction });
    const due = row ? isDue(row, now, options) : null;
    if (!row || !due) return { kind: 'idle' };
    if (due === 'reminder') {
      row.reminder_sent_at = now;
      await row.save({ transaction });
      return { ...baseOf(row), kind: 'reminder', claimedAt: now };
    }
    launching = true;
    const delay = now.getTime() - new Date(row.starts_at).getTime();
    if (!options.forceLaunch && options.maxDelayMs !== undefined && delay > options.maxDelayMs) {
      await markFailed(row, 'OVERDUE', now, transaction);
      return { ...baseOf(row), kind: 'failed', reason: 'OVERDUE', detail: `Le bot était hors ligne à l'heure prévue (retard de ${Math.round(delay / 60_000)} min, maximum ${Math.round(options.maxDelayMs / 60_000)} min).` };
    }
    if (await hasActiveSeason(transaction)) {
      await markFailed(row, 'SEASON_ACTIVE', now, transaction);
      return { ...baseOf(row), kind: 'failed', reason: 'SEASON_ACTIVE', detail: "Une saison était encore en cours à l'heure prévue : elle n'a pas été arrêtée." };
    }
    let prepared: PreparedSeason;
    try {
      const withConfig = await SeasonSchedule.findByPk(row.id, { attributes: ['id', 'season_config'], transaction });
      const seasonConfig = resolveSeasonConfig(withConfig);
      prepared = prepareSeason(row.game_mode, row.game_variant, row.game_map, seasonConfig, options.random);
    } catch (error) {
      if (!(error instanceof GameRuleError)) throw error;
      await markFailed(row, 'INVALID_CONFIG', now, transaction);
      return { ...baseOf(row), kind: 'failed', reason: 'INVALID_CONFIG', detail: `Paramètres ou règles de la saison invalides : ${error.message}` };
    }
    const { star, seasonConfig } = await startSeasonInTransaction(transaction, prepared, now);
    Object.assign(row, { statut: 'lancee', launched_at: now, updated_at: nextUpdatedAt(row, now) });
    await row.save({ transaction });
    return { ...baseOf(row), kind: 'launched', star, seasonConfig };
  }).catch(async (error: unknown): Promise<ScheduleStep> => {
    if (!launching) throw error;
    // The launch transaction rolled back entirely (reset included): record the failure in its own transaction.
    console.error(`[ERROR] Lancement programmé de la saison #${peek.id} :`, error);
    return run(async transaction => {
      const row = await SeasonSchedule.findOne({ where: { id: peek.id, statut: 'programmee' }, attributes: [...SCALAR_ATTRIBUTES], transaction });
      if (!row) return { kind: 'idle' };
      await markFailed(row, 'ERROR', now, transaction);
      return { ...baseOf(row), kind: 'failed', reason: 'ERROR', detail: 'Erreur inattendue pendant le lancement (voir les logs).' };
    });
  });
}
