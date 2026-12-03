import { Transaction } from 'sequelize';
import { Joueur, Plateau, sequelize } from '../db/models';
import {
  DEFAULT_PLANNING,
  GamePlanning,
  formatWeekday,
  isBetBoardClosedAt,
  resolvePlanning,
} from '../domain/schedule';
import {
  SaturdaySeasonConfig,
  resolveSeasonConfig,
  toPersistedSeasonConfig,
  validateSeasonConfig,
} from '../domain/season-config';
import { at, GameRuleError, JsonObject, Random } from '../domain/types';
import { applyGhostRules } from '../game/ghosts';
import { withGameLock } from '../game/transaction';
import { getActiveMode } from '../gamemodes/registry';
import {
  ActiveSaturdayEventState,
  PersistedSaturdayState,
  SaturdayEventDefinition,
  resolveSaturdayState,
} from '../saturday/event-interface';
import {
  DEFAULT_YOSHI_RACE_CONFIG,
  YOSHI_RUNNERS,
  YoshiRaceConfig,
  minBetAmount,
  validateYoshiRaceConfig,
} from '../saturday/events/yoshi-race';
import { getSaturdayEvent, listSaturdayEvents, requireSaturdayEvent } from '../saturday/registry';
import { revokeMagicLinksInTransaction } from './magic-link';
import { DuelResolution, settleOpenDuelsInTransaction } from './board-duel';
import { gameNow } from '../utils/clock';
import { parisClock, parisDateKey } from '../utils/time';

function run<T>(action: (transaction: Transaction) => Promise<T>): Promise<T> {
  return withGameLock('season', () => sequelize.transaction(action), true);
}

function runMj<T>(action: (transaction: Transaction) => Promise<T>): Promise<T> {
  return withGameLock('mj', () => sequelize.transaction(action));
}

export function modeSupportsSaturdayEvents(plateau: Plateau): boolean {
  return getActiveMode(plateau).hasShop && plateau.game_mode !== 'ile_defis';
}

/** True when a Saturday event is currently open (via saturday_state.active or legacy mode_data.paris_ouverts) on a non-ended season. */
export function isSaturdayEventOpen(
  plateau: (Pick<Plateau, 'mode_data'> & { saturday_state?: unknown; enigme_status?: string }) | null | undefined,
): boolean {
  if (!plateau || plateau.enigme_status === 'season_ended') return false;
  const state = resolveSaturdayState(plateau);
  if (state.active?.status === 'open') return true;
  return plateau.mode_data?.paris_ouverts === true;
}

/** True when a Saturday event (tracked or legacy paris_ouverts) has passed its closing hour (or day) without being closed yet. */
export function isSaturdayEventOverdue(
  plateau: (Pick<Plateau, 'mode_data'> & { saturday_state?: unknown; planning?: unknown; enigme_status?: string }) | null | undefined,
  now: Date = gameNow(),
  planning?: GamePlanning,
): boolean {
  if (!plateau || plateau.enigme_status === 'season_ended') return false;
  const effectivePlanning = planning ?? resolvePlanning(plateau);
  const state = resolveSaturdayState(plateau);
  if (state.active?.status === 'open') {
    const todayKey = parisDateKey(now);
    if (todayKey > state.active.saturdayKey) return true;
    if (todayKey < state.active.saturdayKey) return false;
    return parisClock(now).hour >= effectivePlanning.bets.closeHour;
  }
  if (plateau.mode_data?.paris_ouverts === true) {
    const clock = parisClock(now);
    return clock.weekday !== effectivePlanning.bets.day || clock.hour >= effectivePlanning.bets.closeHour;
  }
  return false;
}

/** Saturday events can open once a season has started (including tour 0), unless an enigma is active or the season ended. */
export function canOpenSaturdayEvent(plateau: Plateau | null | undefined): plateau is Plateau {
  if (!plateau || plateau.enigme_status === 'season_ended' || plateau.enigme_status === 'active') return false;
  const cfg = resolveSeasonConfig(plateau);
  if (!cfg.events.saturdayBets || plateau.tour >= cfg.season.maxTours) return false;
  return modeSupportsSaturdayEvents(plateau);
}

/** Board closes on Saturday event day at openHour Paris or whenever a Saturday event is actively open. */
export function isSaturdayClosed(
  plateau: Pick<Plateau, 'mode_data'> & { season_config?: unknown; planning?: unknown; saturday_state?: unknown; enigme_status?: string },
  now: Date = gameNow(),
): boolean {
  if (plateau.enigme_status === 'season_ended') return false;
  if (isSaturdayEventOpen(plateau)) return true;
  if (!resolveSeasonConfig(plateau).events.saturdayBets) return false;
  return isBetBoardClosedAt(now, resolvePlanning(plateau));
}

/** Resolve the effective validated config for a registered Saturday event (defaultConfig merged with season_config.saturday.eventConfigs). */
export function resolveEffectiveEventConfig(
  plateau: { season_config?: unknown } | null | undefined,
  eventId: string,
): JsonObject {
  const event = requireSaturdayEvent(eventId);
  const cfg = resolveSeasonConfig(plateau);
  return event.validateConfig({
    ...event.defaultConfig,
    ...(cfg.saturday.eventConfigs[event.id] ?? {}),
  });
}

export interface NextSaturdayPlan {
  source: 'override' | 'rotation';
  event: SaturdayEventDefinition<JsonObject, JsonObject, unknown>;
  config: JsonObject;
  rotation: string[];
  rotationIndex: number;
  active: ActiveSaturdayEventState | null;
  lastCompletedDate: string | null;
}

/** Pure preview of the next scheduled Saturday event (override > rotation) without mutating DB. */
export function getNextSaturdayPlan(
  plateau?: { season_config?: unknown; saturday_state?: unknown } | null,
): NextSaturdayPlan {
  const cfg = resolveSeasonConfig(plateau);
  const state = resolveSaturdayState(plateau);
  const rotation = cfg.saturday.rotation;

  if (state.nextOverride) {
    const event = requireSaturdayEvent(state.nextOverride.eventId);
    const merged = {
      ...event.defaultConfig,
      ...(cfg.saturday.eventConfigs[event.id] ?? {}),
      ...(state.nextOverride.config ?? {}),
    };
    const config = event.validateConfig(merged);
    return {
      source: 'override',
      event,
      config,
      rotation,
      rotationIndex: state.rotationIndex,
      active: state.active,
      lastCompletedDate: state.lastCompletedDate,
    };
  }

  const eventId = at(rotation, state.rotationIndex % rotation.length);
  const event = requireSaturdayEvent(eventId);
  const config = resolveEffectiveEventConfig(plateau, eventId);
  return {
    source: 'rotation',
    event,
    config,
    rotation,
    rotationIndex: state.rotationIndex,
    active: state.active,
    lastCompletedDate: state.lastCompletedDate,
  };
}

/** Resolve active yoshi_race config (from frozen configSnapshot, or legacy defaultConfig if only paris_ouverts=true). */
export function getActiveYoshiConfig(
  plateau: (Pick<Plateau, 'mode_data'> & { saturday_state?: unknown; enigme_status?: string }) | null | undefined,
): YoshiRaceConfig | null {
  if (!plateau || plateau.enigme_status === 'season_ended') return null;
  const state = resolveSaturdayState(plateau);
  if (state.active?.status === 'open') {
    if (state.active.eventId !== 'yoshi_race') return null;
    return validateYoshiRaceConfig(state.active.configSnapshot);
  }
  if (plateau.mode_data?.paris_ouverts === true) {
    return structuredClone(DEFAULT_YOSHI_RACE_CONFIG);
  }
  return null;
}

/** Notice displayed in `/jouer` when the board is closed for the Saturday event. */
export function getSaturdayJouerNotice(
  plateau: Pick<Plateau, 'mode_data'> & { season_config?: unknown; saturday_state?: unknown; enigme_status?: string },
  planning: GamePlanning = DEFAULT_PLANNING,
): string {
  const state = resolveSaturdayState(plateau);
  if (state.active?.status === 'open') {
    const event = getSaturdayEvent(state.active.eventId);
    if (event) {
      if (event.jouerNotice) {
        try {
          const validated = event.validateConfig(state.active.configSnapshot);
          return event.jouerNotice(validated, planning);
        } catch (error) {
          console.warn('[WARN] Notice événement samedi actif indisponible :', error);
        }
      }
      return `${event.emoji} *C'est ${formatWeekday(planning.bets.day)} ! Événement en cours : **${event.name}**.*`;
    }
  }
  try {
    const next = getNextSaturdayPlan(plateau);
    if (next.event.jouerNotice) return next.event.jouerNotice(next.config, planning);
    return `${next.event.emoji} *C'est ${formatWeekday(planning.bets.day)} ! Place à l'événement **${next.event.name}**.*`;
  } catch (error) {
    console.warn('[WARN] Notice prochain événement du samedi indisponible, repli par défaut :', error);
    return `🎰 *C'est ${formatWeekday(planning.bets.day)} ! Il n'y a pas de lancer de dé aujourd'hui. Place aux paris sur la course de Yoshis !*`;
  }
}

export interface SaturdayFallbackAlert {
  fromEventId: string;
  toEventId: string;
  reason: string;
}

export interface OpenSaturdayResult {
  opened: boolean;
  eventId: string | null;
  config: JsonObject | null;
  state: JsonObject | null;
  ghosts: string[];
  ghostAfterDays: number;
  planning: GamePlanning;
  saturdayKey: string;
  fallbackAlert?: SaturdayFallbackAlert | null;
  /** Board duels settled at the end of the previous turn (#74), announced after commit. */
  duels: DuelResolution[];
}

/**
 * Open the scheduled Saturday event (override > rotation) atomically and idempotently.
 * - Freezes configSnapshot at open time so subsequent MJ edits only apply to the next Saturday.
 * - Rejects duplicate opens while already open or already completed on the same Paris calendar day.
 * - If the scheduled event returns a fallback outcome (e.g. insufficient QCM bank), atomically falls back to the target event.
 */
export async function openSaturdayEvent(
  options: { now?: Date; random?: Random } = {},
): Promise<OpenSaturdayResult> {
  const now = options.now ?? gameNow();
  const random = options.random ?? Math.random;
  const saturdayKey = parisDateKey(now);

  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    const planning = resolvePlanning(plateau);
    if (!canOpenSaturdayEvent(plateau)) {
      return { opened: false, eventId: null, config: null, state: null, ghosts: [], ghostAfterDays: 3, planning, saturdayKey, fallbackAlert: null, duels: [] };
    }
    const satState = resolveSaturdayState(plateau);
    if (isSaturdayEventOpen(plateau) || satState.lastCompletedDate === saturdayKey) {
      return { opened: false, eventId: null, config: null, state: null, ghosts: [], ghostAfterDays: 3, planning, saturdayKey, fallbackAlert: null, duels: [] };
    }

    const cfg = resolveSeasonConfig(plateau);
    // The Saturday opening ends the previous turn: open board duels are settled first (#74).
    const duels = await settleOpenDuelsInTransaction(transaction, now);
    const plan = getNextSaturdayPlan(plateau);
    let effectiveEvent = plan.event;
    let configSnapshot = structuredClone(plan.config);

    const players = await Joueur.findAll({ transaction });
    const ghosts = applyGhostRules(players, cfg.season.ghostAfterDays);
    for (const j of players) {
      j.a_le_droit_de_jouer = false;
      j.de_bonus_enigme = null;
      await j.save({ transaction });
    }

    let openOutcome = await effectiveEvent.open({
      plateau,
      players,
      config: structuredClone(configSnapshot),
      transaction,
      random,
      now,
      planning,
      saturdayKey,
    });

    let fallbackAlert: SaturdayFallbackAlert | null = null;
    if (openOutcome.status === 'fallback') {
      const fallbackEvent = requireSaturdayEvent(openOutcome.fallbackEventId);
      const fallbackConfig = resolveEffectiveEventConfig(plateau, fallbackEvent.id);
      fallbackAlert = {
        fromEventId: effectiveEvent.id,
        toEventId: fallbackEvent.id,
        reason: openOutcome.reason,
      };
      effectiveEvent = fallbackEvent;
      configSnapshot = structuredClone(fallbackConfig);
      openOutcome = await fallbackEvent.open({
        plateau,
        players,
        config: structuredClone(configSnapshot),
        transaction,
        random,
        now,
        planning,
        saturdayKey,
      });
      if (openOutcome.status === 'fallback') {
        throw new Error(`L'événement de repli "${fallbackEvent.id}" ne peut pas lui-même demander un repli.`);
      }
    }

    const nextSatState: PersistedSaturdayState = {
      rotationIndex: plan.source === 'override' ? satState.rotationIndex : satState.rotationIndex + 1,
      nextOverride: plan.source === 'override' ? null : satState.nextOverride,
      active: {
        eventId: effectiveEvent.id,
        status: 'open',
        saturdayKey,
        openedAt: now.toISOString(),
        fromOverride: plan.source === 'override',
        configSnapshot,
        state: openOutcome.state,
      },
      lastCompletedDate: satState.lastCompletedDate,
    };

    plateau.saturday_state = nextSatState;
    plateau.mode_data = { ...plateau.mode_data, paris_ouverts: true };
    await plateau.save({ transaction });

    return {
      opened: true,
      eventId: effectiveEvent.id,
      config: configSnapshot,
      state: openOutcome.state,
      ghosts,
      ghostAfterDays: cfg.season.ghostAfterDays,
      planning,
      saturdayKey,
      fallbackAlert,
      duels,
    };
  });
}

export interface CloseSaturdayResult {
  eventId: string;
  config: JsonObject;
  summary: unknown;
  planning: GamePlanning;
  saturdayKey: string;
}

/** Close the currently open Saturday event, commit rewards atomically, and return structured summary for announcement. */
export async function closeSaturdayEvent(
  options: { now?: Date; random?: Random } = {},
): Promise<CloseSaturdayResult | null> {
  const now = options.now ?? gameNow();
  const random = options.random ?? Math.random;

  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || !isSaturdayEventOpen(plateau)) return null;

    const planning = resolvePlanning(plateau);
    const satState = resolveSaturdayState(plateau);

    let event: SaturdayEventDefinition<JsonObject, JsonObject, unknown>;
    let config: JsonObject;
    let state: JsonObject;
    let saturdayKey: string;

    if (satState.active?.status === 'open') {
      event = requireSaturdayEvent(satState.active.eventId);
      config = event.validateConfig(satState.active.configSnapshot);
      state = satState.active.state;
      saturdayKey = satState.active.saturdayKey;
    } else {
      // Legacy board state (`mode_data.paris_ouverts === true` without `saturday_state.active`).
      event = requireSaturdayEvent('yoshi_race');
      config = structuredClone(DEFAULT_YOSHI_RACE_CONFIG);
      state = { mode: 'bets' };
      saturdayKey = parisDateKey(now);
    }

    const players = await Joueur.findAll({ transaction });
    const { summary } = await event.close({
      plateau,
      players,
      config,
      state,
      transaction,
      random,
      now,
      planning,
      saturdayKey,
    });

    plateau.saturday_state = {
      rotationIndex: satState.rotationIndex,
      nextOverride: satState.nextOverride,
      active: null,
      lastCompletedDate: saturdayKey,
    };
    plateau.mode_data = { ...plateau.mode_data, paris_ouverts: false };
    await plateau.save({ transaction });
    await revokeMagicLinksInTransaction(transaction, { scope: 'quiz_duel' }, now);

    return { eventId: event.id, config, summary, planning, saturdayKey };
  });
}

/** MJ / Dashboard read-only overview of active & upcoming Saturday event configuration. */
export async function getSaturdayOverview() {
  const plateau = await Plateau.findByPk(1);
  const planning = resolvePlanning(plateau);
  const seasonConfig = resolveSeasonConfig(plateau);
  const satState = resolveSaturdayState(plateau);
  const nextPlan = getNextSaturdayPlan(plateau);
  return {
    enabled: seasonConfig.events.saturdayBets,
    modeSupportsSaturday: plateau ? modeSupportsSaturdayEvents(plateau) : true,
    canOpen: canOpenSaturdayEvent(plateau),
    isOpen: isSaturdayEventOpen(plateau),
    active: satState.active,
    nextPlan,
    planning,
    registeredEvents: listSaturdayEvents().map(e => ({
      id: e.id,
      name: e.name,
      emoji: e.emoji,
      uiMode: e.uiMode,
      description: e.description,
    })),
  };
}

/** Update Saturday rotation (and optionally per-event default configs) in SeasonConfig. Applies to next Saturday. */
export async function setSaturdayRotation(
  rotation: string[],
  eventConfigs?: Record<string, JsonObject>,
): Promise<SaturdaySeasonConfig> {
  return runMj(async transaction => {
    const plateau = await Plateau.findByPk(1, { attributes: ['id', 'enigme_status', 'season_config'], transaction });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
    if (plateau.enigme_status === 'season_ended') {
      throw new GameRuleError('CLOSED', 'Impossible de modifier la rotation : la saison est terminée.');
    }
    const current = resolveSeasonConfig(plateau);
    const updated = validateSeasonConfig({
      ...current,
      saturday: {
        rotation,
        eventConfigs: eventConfigs ?? current.saturday.eventConfigs,
      },
    });
    await Plateau.update({ season_config: toPersistedSeasonConfig(updated) }, { where: { id: 1 }, transaction });
    return updated.saturday;
  });
}

/** Set a one-off override for the next Saturday event. Does not affect an already open Saturday event. */
export async function setSaturdayOverride(
  eventId: string,
  rawConfig?: JsonObject,
): Promise<{ eventId: string; config: JsonObject }> {
  const event = requireSaturdayEvent(eventId);
  return runMj(async transaction => {
    const plateau = await Plateau.findByPk(1, { attributes: ['id', 'enigme_status', 'season_config', 'saturday_state'], transaction });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
    if (plateau.enigme_status === 'season_ended') {
      throw new GameRuleError('CLOSED', "Impossible de programmer un override : la saison est terminée.");
    }
    const cfg = resolveSeasonConfig(plateau);
    const satState = resolveSaturdayState(plateau);
    const merged = {
      ...event.defaultConfig,
      ...(cfg.saturday.eventConfigs[event.id] ?? {}),
      ...(rawConfig ?? {}),
    };
    const validatedConfig = event.validateConfig(merged);
    const nextState: PersistedSaturdayState = {
      ...satState,
      nextOverride: { eventId: event.id, config: validatedConfig },
    };
    await Plateau.update({ saturday_state: nextState }, { where: { id: 1 }, transaction });
    return { eventId: event.id, config: validatedConfig };
  });
}

/** Clear any pending one-off Saturday override so the automatic rotation resumes. */
export async function clearSaturdayOverride(): Promise<void> {
  return runMj(async transaction => {
    const plateau = await Plateau.findByPk(1, { attributes: ['id', 'saturday_state'], transaction });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
    const satState = resolveSaturdayState(plateau);
    await Plateau.update(
      { saturday_state: { ...satState, nextOverride: null } },
      { where: { id: 1 }, transaction },
    );
  });
}

export interface UpdateSaturdaySettingsInput {
  rotation?: string[];
  eventConfigs?: Record<string, JsonObject>;
  clearOverride?: boolean;
  override?: { eventId: string; config?: JsonObject } | null;
}

/** Atomically update Saturday rotation, per-event configs and/or next-Saturday override under one lock & SQL transaction. */
export async function updateSaturdaySettings(input: UpdateSaturdaySettingsInput): Promise<void> {
  const overrideEvent = input.override ? requireSaturdayEvent(input.override.eventId) : null;
  await runMj(async transaction => {
    const plateau = await Plateau.findByPk(1, {
      attributes: ['id', 'enigme_status', 'season_config', 'saturday_state'],
      transaction,
    });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');

    const wantsRotation = input.rotation !== undefined || input.eventConfigs !== undefined;
    const wantsSetOverride = Boolean(overrideEvent);
    const wantsClearOverride = input.clearOverride === true || input.override === null;

    if ((wantsRotation || wantsSetOverride) && plateau.enigme_status === 'season_ended') {
      throw new GameRuleError('CLOSED', 'Impossible de modifier les paramètres du samedi : la saison est terminée.');
    }

    const currentCfg = resolveSeasonConfig(plateau);
    let effectiveCfg = currentCfg;
    const updates: Record<string, unknown> = {};

    if (wantsRotation) {
      effectiveCfg = validateSeasonConfig({
        ...currentCfg,
        saturday: {
          rotation: input.rotation ?? currentCfg.saturday.rotation,
          eventConfigs: input.eventConfigs ?? currentCfg.saturday.eventConfigs,
        },
      });
      updates.season_config = toPersistedSeasonConfig(effectiveCfg);
    }

    if (wantsClearOverride) {
      const satState = resolveSaturdayState(plateau);
      updates.saturday_state = { ...satState, nextOverride: null };
    } else if (overrideEvent) {
      const satState = resolveSaturdayState(plateau);
      const merged = {
        ...overrideEvent.defaultConfig,
        ...(effectiveCfg.saturday.eventConfigs[overrideEvent.id] ?? {}),
        ...(input.override?.config ?? {}),
      };
      const validatedConfig = overrideEvent.validateConfig(merged);
      updates.saturday_state = {
        ...satState,
        nextOverride: { eventId: overrideEvent.id, config: validatedConfig },
      } satisfies PersistedSaturdayState;
    }

    if (Object.keys(updates).length > 0) {
      await Plateau.update(updates, { where: { id: 1 }, transaction });
    }
  });
}

/** Player action: place a bet in yoshi_race ('bets' mode), respecting the frozen configSnapshot bounds. */
export async function placeYoshiBet(
  userId: string,
  runner: number,
  amount: number,
): Promise<{ cost: number; balance: number }> {
  if (!YOSHI_RUNNERS[runner]) throw new GameRuleError('RUNNER', 'Coureur inconnu.');
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    const yoshiCfg = getActiveYoshiConfig(plateau);
    if (!yoshiCfg || yoshiCfg.mode !== 'bets') {
      throw new GameRuleError('CLOSED', 'Les paris sont fermés !');
    }
    const minAmount = minBetAmount(yoshiCfg);
    if (!Number.isInteger(amount) || amount < minAmount || amount > yoshiCfg.maxBet) {
      const freeInfo = yoshiCfg.freeBet > 0 ? ` (${yoshiCfg.freeBet} pièces sont offertes)` : '';
      throw new GameRuleError('AMOUNT', `Montant invalide. Doit être entre ${minAmount} et ${yoshiCfg.maxBet}${freeInfo}.`);
    }
    const joueur = await Joueur.findByPk(userId, { transaction });
    if (!joueur) throw new GameRuleError('PLAYER_MISSING', "Tu n'es pas inscrit au jeu.");
    if (joueur.est_fantome) throw new GameRuleError('GHOST', 'Tu es en mode fantôme, tu ne peux pas parier.');
    if (joueur.pari_coureurId !== null) throw new GameRuleError('ALREADY', 'Tu as déjà parié !');
    const cost = Math.max(0, amount - yoshiCfg.freeBet);
    if (joueur.pieces < cost) {
      const freeInfo = yoshiCfg.freeBet > 0 ? ` (${yoshiCfg.freeBet} sont offertes)` : '';
      throw new GameRuleError('FUNDS', `Tu n'as pas assez de pièces. Il te faut ${cost} pièces${freeInfo}.`);
    }
    joueur.pieces -= cost;
    joueur.pari_coureurId = runner;
    joueur.pari_montant = amount;
    await joueur.save({ transaction });
    return { cost, balance: joueur.pieces };
  }));
}

/** Player action: pick a Yoshi for free in yoshi_race ('event_ranking' mode). */
export async function pickYoshiRunner(
  userId: string,
  runner: number,
): Promise<{ runner: number; runnerName: string }> {
  if (!YOSHI_RUNNERS[runner]) throw new GameRuleError('RUNNER', 'Coureur inconnu.');
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    const yoshiCfg = getActiveYoshiConfig(plateau);
    if (!yoshiCfg || yoshiCfg.mode !== 'event_ranking') {
      throw new GameRuleError('CLOSED', "La Course de Yoshis (classement) n'est pas ouverte !");
    }
    const joueur = await Joueur.findByPk(userId, { transaction });
    if (!joueur) throw new GameRuleError('PLAYER_MISSING', "Tu n'es pas inscrit au jeu.");
    if (joueur.est_fantome) throw new GameRuleError('GHOST', 'Tu es en mode fantôme, tu ne peux pas participer.');
    if (joueur.pari_coureurId !== null) throw new GameRuleError('ALREADY', 'Tu as déjà choisi ton Yoshi !');
    joueur.pari_coureurId = runner;
    joueur.pari_montant = 0;
    await joueur.save({ transaction });
    return { runner, runnerName: at(YOSHI_RUNNERS, runner) };
  }));
}
