import type { Transaction } from 'sequelize';
import type { Joueur, Plateau } from '../db/models';
import type { ChannelHost } from '../discord/channels';
import type { GamePlanning } from '../domain/schedule';
import { GameRuleError, JsonObject, Random } from '../domain/types';

export type SaturdayUiMode = 'discord' | 'web';
export const SATURDAY_UI_MODES: readonly SaturdayUiMode[] = Object.freeze(['discord', 'web']);

export interface SaturdayReward extends JsonObject {
  pieces: number;
  etoiles: number;
}

export interface SaturdayEventOverride {
  eventId: string;
  config?: JsonObject;
}

export interface ActiveSaturdayEventState {
  eventId: string;
  status: 'open';
  saturdayKey: string;
  openedAt: string;
  fromOverride: boolean;
  configSnapshot: JsonObject;
  state: JsonObject;
}

export interface PersistedSaturdayState {
  rotationIndex: number;
  nextOverride: SaturdayEventOverride | null;
  active: ActiveSaturdayEventState | null;
  lastCompletedDate: string | null;
}

export interface SaturdayOpenContext<TConfig extends JsonObject = JsonObject> {
  plateau: Plateau;
  players: Joueur[];
  config: TConfig;
  transaction: Transaction;
  random: Random;
  now: Date;
  planning: GamePlanning;
  saturdayKey: string;
}

export interface SaturdayCloseContext<
  TConfig extends JsonObject = JsonObject,
  TState extends JsonObject = JsonObject,
> {
  plateau: Plateau;
  players: Joueur[];
  config: TConfig;
  state: TState;
  transaction: Transaction;
  random: Random;
  now: Date;
  planning: GamePlanning;
  saturdayKey: string;
}

export interface SaturdayAnnounceOpenContext<
  TConfig extends JsonObject = JsonObject,
  TState extends JsonObject = JsonObject,
> {
  config: TConfig;
  state: TState;
  planning: GamePlanning;
  manual: boolean;
  rolePing: string;
  saturdayKey: string;
}

export interface SaturdayAnnounceCloseContext<
  TConfig extends JsonObject = JsonObject,
  TCloseSummary = unknown,
> {
  config: TConfig;
  summary: TCloseSummary;
  planning: GamePlanning;
  rolePing: string;
  pauseMs?: number;
}

export type SaturdayOpenOutcome<TState extends JsonObject = JsonObject> =
  | { status?: 'opened'; state: TState }
  | { status: 'fallback'; fallbackEventId: string; reason: string };

export interface SaturdayEventDefinition<
  TConfig extends JsonObject = JsonObject,
  TState extends JsonObject = JsonObject,
  TCloseSummary = unknown,
> {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly uiMode: SaturdayUiMode;
  readonly description: string;
  readonly defaultConfig: TConfig;
  validateConfig(raw: unknown): TConfig;
  /**
   * Initialize event state inside the opening transaction (ghost & turn-lock updates are already saved).
   * Any player mutations performed by the plugin must be persisted using `{ transaction }`.
   */
  open(ctx: SaturdayOpenContext<TConfig>): Promise<SaturdayOpenOutcome<TState>>;
  /**
   * Settle event state and awards inside the closing transaction.
   * Any player mutations performed by the plugin must be persisted using `{ transaction }`.
   */
  close(ctx: SaturdayCloseContext<TConfig, TState>): Promise<{ summary: TCloseSummary }>;
  /** Post-commit Discord announcement (invoked outside the global game lock via afterGameAction). */
  announceOpen(client: ChannelHost, ctx: SaturdayAnnounceOpenContext<TConfig, TState>): Promise<void>;
  /** Post-commit Discord closing announcement (invoked outside the global game lock via afterGameAction). */
  announceClose(client: ChannelHost, ctx: SaturdayAnnounceCloseContext<TConfig, TCloseSummary>): Promise<void>;
  jouerNotice?(config: TConfig, planning: GamePlanning): string;
  formatConfigSummary?(config: TConfig): string;
}

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STATE_KEYS = new Set(['rotationIndex', 'nextOverride', 'active', 'lastCompletedDate']);
const OVERRIDE_KEYS = new Set(['eventId', 'config']);
const ACTIVE_KEYS = new Set(['eventId', 'status', 'saturdayKey', 'openedAt', 'fromOverride', 'configSnapshot', 'state']);
const REWARD_KEYS = new Set(['pieces', 'etoiles']);

export function isSaturdayUiMode(value: unknown): value is SaturdayUiMode {
  return value === 'discord' || value === 'web';
}

export function defaultSaturdayState(): PersistedSaturdayState {
  return {
    rotationIndex: 0,
    nextOverride: null,
    active: null,
    lastCompletedDate: null,
  };
}

function makeError(message: string, strict: boolean): Error {
  return strict ? new TypeError(message) : new GameRuleError('CONFIG', message);
}

function asPlainObject(value: unknown, label: string, strict: boolean): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw makeError(`${label} doit être un objet JSON.`, strict);
  }
  return value as Record<string, unknown>;
}

function assertKeys(obj: Record<string, unknown>, allowed: Set<string>, label: string, strict: boolean): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw makeError(`Clé inconnue "${key}" dans ${label}.`, strict);
  }
}

function validateDateKey(value: unknown, label: string, strict: boolean): string {
  if (typeof value !== 'string' || !DATE_KEY_RE.test(value)) {
    throw makeError(`${label} doit être une date YYYY-MM-DD.`, strict);
  }
  const [, y, m, d] = DATE_KEY_RE.exec(value)!;
  const check = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (check.getUTCFullYear() !== Number(y) || check.getUTCMonth() + 1 !== Number(m) || check.getUTCDate() !== Number(d)) {
    throw makeError(`${label} est une date calendaire invalide : ${value}.`, strict);
  }
  return value;
}

export function validateSaturdayReward(raw: unknown, label: string, strict = false): SaturdayReward {
  const obj = asPlainObject(raw, label, strict);
  assertKeys(obj, REWARD_KEYS, label, strict);
  const pieces = obj.pieces === undefined ? 0 : obj.pieces;
  const etoiles = obj.etoiles === undefined ? 0 : obj.etoiles;
  if (typeof pieces !== 'number' || !Number.isSafeInteger(pieces) || pieces < 0 || pieces > 1000) {
    throw makeError(`${label}.pieces doit être un entier entre 0 et 1000.`, strict);
  }
  if (typeof etoiles !== 'number' || !Number.isSafeInteger(etoiles) || etoiles < 0 || etoiles > 5) {
    throw makeError(`${label}.etoiles doit être un entier entre 0 et 5.`, strict);
  }
  return { pieces, etoiles };
}

export function validatePersistedSaturdayState(raw: unknown, strict = false): PersistedSaturdayState {
  const obj = asPlainObject(raw, 'saturday_state', strict);
  assertKeys(obj, STATE_KEYS, 'saturday_state', strict);

  const rotationIndex = obj.rotationIndex === undefined ? 0 : obj.rotationIndex;
  if (typeof rotationIndex !== 'number' || !Number.isSafeInteger(rotationIndex) || rotationIndex < 0) {
    throw makeError('saturday_state.rotationIndex doit être un entier positif ou nul.', strict);
  }

  let nextOverride: SaturdayEventOverride | null = null;
  if (obj.nextOverride !== null && obj.nextOverride !== undefined) {
    const ov = asPlainObject(obj.nextOverride, 'saturday_state.nextOverride', strict);
    assertKeys(ov, OVERRIDE_KEYS, 'saturday_state.nextOverride', strict);
    if (typeof ov.eventId !== 'string' || !ov.eventId.trim()) {
      throw makeError('saturday_state.nextOverride.eventId doit être une chaîne non vide.', strict);
    }
    const entry: SaturdayEventOverride = { eventId: ov.eventId.trim() };
    if (ov.config !== undefined) {
      entry.config = asPlainObject(ov.config, 'saturday_state.nextOverride.config', strict) as JsonObject;
    }
    nextOverride = entry;
  }

  let active: ActiveSaturdayEventState | null = null;
  if (obj.active !== null && obj.active !== undefined) {
    const act = asPlainObject(obj.active, 'saturday_state.active', strict);
    assertKeys(act, ACTIVE_KEYS, 'saturday_state.active', strict);
    if (typeof act.eventId !== 'string' || !act.eventId.trim()) {
      throw makeError('saturday_state.active.eventId doit être une chaîne non vide.', strict);
    }
    if (act.status !== 'open') {
      throw makeError('saturday_state.active.status doit valoir "open".', strict);
    }
    const saturdayKey = validateDateKey(act.saturdayKey, 'saturday_state.active.saturdayKey', strict);
    if (typeof act.openedAt !== 'string' || !act.openedAt.trim() || !Number.isFinite(Date.parse(act.openedAt))) {
      throw makeError('saturday_state.active.openedAt doit être une date ISO.', strict);
    }
    if (typeof act.fromOverride !== 'boolean') {
      throw makeError('saturday_state.active.fromOverride doit être un booléen.', strict);
    }
    const configSnapshot = asPlainObject(act.configSnapshot, 'saturday_state.active.configSnapshot', strict) as JsonObject;
    const state = asPlainObject(act.state, 'saturday_state.active.state', strict) as JsonObject;
    active = {
      eventId: act.eventId.trim(),
      status: 'open',
      saturdayKey,
      openedAt: act.openedAt,
      fromOverride: act.fromOverride,
      configSnapshot,
      state,
    };
  }

  let lastCompletedDate: string | null = null;
  if (obj.lastCompletedDate !== null && obj.lastCompletedDate !== undefined) {
    lastCompletedDate = validateDateKey(obj.lastCompletedDate, 'saturday_state.lastCompletedDate', strict);
  }

  return { rotationIndex, nextOverride, active, lastCompletedDate };
}

/** Validate stored SQLite JSON in model hooks: throws TypeError so DB corruption is logged as [ERROR]. */
export function assertPersistedSaturdayState(raw: unknown): void {
  validatePersistedSaturdayState(raw, true);
}

/** Resolve persisted saturday_state from a board (`null`/absent falls back to default state). */
export function resolveSaturdayState(plateau?: { saturday_state?: unknown } | null): PersistedSaturdayState {
  if (!plateau || plateau.saturday_state === null || plateau.saturday_state === undefined) {
    return defaultSaturdayState();
  }
  return validatePersistedSaturdayState(plateau.saturday_state, false);
}

/** Format a reward into a readable French badge (e.g. "15 pièces + 1 ⭐"). */
export function formatSaturdayReward(reward: SaturdayReward): string {
  const parts: string[] = [];
  if (reward.pieces > 0) parts.push(`**${reward.pieces} pièce${reward.pieces > 1 ? 's' : ''}**`);
  if (reward.etoiles > 0) parts.push(`**${reward.etoiles} Étoile${reward.etoiles > 1 ? 's' : ''} ⭐**`);
  return parts.length ? parts.join(' + ') : '0 pièce';
}
