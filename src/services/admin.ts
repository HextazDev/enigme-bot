import { parsePlayerSnapshots, strings, validateMarioBonusDie, validatePlayerModeData, record } from '../domain/persisted';
import {
  BuiltinSeasonPresetId,
  EventRules,
  SeasonConfig,
  SeasonConfigInput,
  resolvePresetOrConfig,
  resolveSeasonConfig,
  toPersistedSeasonConfig,
  validateSeasonConfig,
} from '../domain/season-config';
import {
  DEFAULT_PLANNING,
  GamePlanning,
  GamePlanningInput,
  formatHour,
  resolvePlanning,
  toPersistedPlanning,
  validatePlanning,
} from '../domain/schedule';
import { at, JsonObject } from '../domain/types';
import { Transaction } from 'sequelize';
import { Enigme, Joueur, Plateau, SeasonSchedule, TourSnapshot, sequelize } from '../db/models';
import { GameRuleError, Random, isTrap } from '../domain/types';
import { withGameLock } from '../game/transaction';
import { getActiveBoardCases, getActiveMode, getMode } from '../gamemodes/registry';
import { HomestretchEntry, enterHomestretchIfDue } from '../gamemodes/mario_party/homestretch';
import { isSaturdayEventOpen } from './saturday';
import { revokeMagicLinksInTransaction } from './magic-link';
import { cancelOpenQuizSessionsInTransaction } from './quiz';
import { DuelResolution, cancelDuelsOfPlayerInTransaction, cancelOpenDuelsInTransaction, settleOpenDuelsInTransaction, undoDuelsInTransaction } from './board-duel';
import { gameNow } from '../utils/clock';
import { formatParisDateTime } from '../utils/time';
import config = require('../config');

function run<T>(action: (transaction: Transaction) => Promise<T>): Promise<T> {
  return withGameLock('mj', () => sequelize.transaction(action));
}
async function requirePlayer(userId: string, transaction: Transaction): Promise<Joueur> {
  const joueur = await Joueur.findByPk(userId, { transaction });
  if (!joueur) throw new GameRuleError('PLAYER_MISSING', "Ce joueur n'existe pas dans la base de données.");
  return joueur;
}
async function requireBoard(transaction: Transaction): Promise<Plateau> {
  const plateau = await Plateau.findByPk(1, { transaction });
  if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
  return plateau;
}

/** Board of the running season, if any. Scalar fields only so season_ended boards with corrupted JSON still self-heal. */
async function findActiveSeasonBoard(transaction?: Transaction): Promise<Plateau | null> {
  const plateau = await Plateau.findByPk(1, { attributes: ['id', 'tour', 'enigme_status'], transaction });
  return plateau && plateau.enigme_status !== 'season_ended' ? plateau : null;
}

/** Single definition of "a season is running", shared by the manual guard and the scheduled launch (#85). */
export async function hasActiveSeason(transaction?: Transaction): Promise<boolean> {
  return (await findActiveSeasonBoard(transaction)) !== null;
}

async function checkNoActiveSeason(transaction?: Transaction): Promise<void> {
  const plateau = await findActiveSeasonBoard(transaction);
  if (!plateau) return;
  const withConfig = await Plateau.findByPk(1, { attributes: ['id', 'season_config'], transaction });
  const maxTours = resolveSeasonConfig(withConfig).season.maxTours;
  throw new GameRuleError(
    'SEASON_ACTIVE',
    `Une saison est en cours (tour ${plateau.tour}/${maxTours}). Termine-la avec \`/admin stop\` avant d'en lancer une nouvelle.`,
  );
}

export interface StartSeasonOptions {
  /** Dev-only bypass allowing a reset while a season is active (requires DEV_MODE=1). */
  force?: boolean;
}

/** Validate the dev-only `force` flag against `config.devMode` (single source of truth for `DEV_ONLY`). */
export function assertStartForceAllowed(force: boolean): boolean {
  if (force && !config.devMode) {
    throw new GameRuleError('DEV_ONLY', "Le forçage de `/admin start` n'est disponible qu'en mode développement (`DEV_MODE=1`).");
  }
  return config.devMode && force;
}

/**
 * A pending scheduled launch (#85) forbids any manual start: the scheduled one would otherwise fail on a collision.
 * Read inside the caller's lock + transaction.
 */
async function checkNoPendingSchedule(transaction?: Transaction): Promise<void> {
  const pending = await SeasonSchedule.findOne({ where: { statut: 'programmee' }, attributes: ['id', 'statut', 'starts_at'], transaction });
  if (!pending) return;
  throw new GameRuleError(
    'SCHEDULE_PENDING',
    `Une saison est programmée le ${formatParisDateTime(new Date(pending.starts_at))} : annule-la ou modifie-la depuis le back-office.`,
  );
}

/** Read-only guard used before opening or advancing the /admin start Discord wizard. */
export async function assertCanStartSeason(options: StartSeasonOptions = {}): Promise<boolean> {
  const force = assertStartForceAllowed(options.force === true);
  await run(async transaction => {
    await checkNoPendingSchedule(transaction);
    if (!force) await checkNoActiveSeason(transaction);
  });
  return force;
}

export interface LaunchTarget {
  mode: NonNullable<ReturnType<typeof getMode>>;
  variantId: string;
  mapId: string;
}

/** Single validation of a launch target against the mode registry, shared by manual and scheduled launches. */
export function resolveLaunchTarget(modeId: string, variantId: string, mapId: string): LaunchTarget {
  const mode = getMode(modeId);
  if (!mode || !Object.hasOwn(mode.variants, variantId) || !Object.hasOwn(mode.maps, mapId)) {
    throw new GameRuleError('PARAMS', "Paramètres d'initialisation invalides !");
  }
  return { mode, variantId, mapId };
}

export interface PreparedSeason {
  modeId: string;
  variantId: string;
  mapId: string;
  seasonConfig: SeasonConfig;
  star: number;
  hiddenBlocks: JsonObject;
}

/** Pure preparation of a season reset: validated target and config, star and hidden blocks drawn (no I/O). */
export function prepareSeason(
  modeId: string,
  variantId: string,
  mapId: string,
  seasonConfigInput?: SeasonConfigInput | BuiltinSeasonPresetId,
  random: Random = Math.random,
): PreparedSeason {
  const { mode } = resolveLaunchTarget(modeId, variantId, mapId);
  const seasonConfig = resolvePresetOrConfig(seasonConfigInput);
  const cases = mode.getBoardCases(mapId);
  const hasStarFlags = cases.some(c => c.starEligible !== undefined);
  const candidates = cases.filter(c => (hasStarFlags ? c.starEligible === true : c.type !== 'Boutique' && c.type !== 'Boo' && c.id !== 1)).map(c => c.id);
  if (candidates.length < 5) throw new GameRuleError('BOARD', 'Plateau trop petit pour placer l’étoile et les blocs cachés.');
  const pool = [...candidates];
  // Fisher-Yates: the star and the four hidden blocks never share a case.
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [at(pool, j), at(pool, i)];
  }
  const star = at(pool, 0), etoile = at(pool, 1), pieces_20 = at(pool, 2), pieces_10 = at(pool, 3), pieces_5 = at(pool, 4);
  const hiddenBlocks: JsonObject = seasonConfig.events.hiddenBlocks ? { etoile, pieces_20, pieces_10, pieces_5 } : {};
  return { modeId, variantId, mapId, seasonConfig, star, hiddenBlocks };
}

/**
 * Core of every season reset, inside the caller's lock + transaction so that a scheduled launch commits its status
 * transition together with the reset (#85). Refuses an active season unless `force` (dev only, already validated).
 */
export async function startSeasonInTransaction(
  transaction: Transaction,
  prepared: PreparedSeason,
  now: Date,
  options: { force?: boolean } = {},
): Promise<{ star: number; seasonConfig: SeasonConfig }> {
  const { modeId, variantId, mapId, seasonConfig, star, hiddenBlocks } = prepared;
  if (options.force !== true) await checkNoActiveSeason(transaction);
  await Joueur.destroy({ where: {}, transaction });
  await TourSnapshot.destroy({ where: {}, transaction });
  await cancelOpenDuelsInTransaction(transaction, now, false);
  await Enigme.update({ statut: 'terminee' }, { where: { statut: 'active' }, transaction });
  await cancelOpenQuizSessionsInTransaction(transaction);
  await revokeMagicLinksInTransaction(transaction, {}, now);
  const values = {
    position_etoile: star, pieges_actifs: [], tour: 0, enigme_resolue: true, enigme_status: 'finished',
    active_enigme_id: null,
    enigme_reponse: null, enigme_text: null, enigme_indice1: null, enigme_indice2: null, enigme_indice3: null,
    enigme_publiee: false, indice1_publie: false, indice2_publie: false, indice3_publie: false,
    enigme_gagnants: [], fin_enigme_timestamp: null, blocs_caches: hiddenBlocks,
    game_mode: modeId, game_variant: variantId, game_map: mapId, mode_data: {},
    season_config: toPersistedSeasonConfig(seasonConfig),
    season_started_at: now,
    saturday_state: null,
  };
  const plateau = await Plateau.findByPk(1, { attributes: ['id'], transaction });
  if (plateau) await plateau.update(values, { transaction });
  else await Plateau.create({ id: 1, ...values }, { transaction });
  return { star, seasonConfig };
}

/** Full manual reset: players, snapshots and every per-season board field, in one transaction. Preserves SeasonArchive. */
export async function startSeason(
  modeId: string,
  variantId: string,
  mapId: string,
  random: Random = Math.random,
  seasonConfigInput?: SeasonConfigInput | BuiltinSeasonPresetId,
  now: Date = gameNow(),
  options: StartSeasonOptions = {},
): Promise<{ star: number; seasonConfig: SeasonConfig }> {
  const force = assertStartForceAllowed(options.force === true);
  const prepared = prepareSeason(modeId, variantId, mapId, seasonConfigInput, random);
  return run(async transaction => {
    await checkNoPendingSchedule(transaction);
    return startSeasonInTransaction(transaction, prepared, now, { force });
  });
}

/** Validate and persist an updated SeasonConfig on the active board atomically under the global MJ lock. */
export async function updateSeasonConfig(input: SeasonConfigInput | BuiltinSeasonPresetId): Promise<SeasonConfig> {
  const next = resolvePresetOrConfig(input);
  return run(async transaction => {
    // Load only scalar columns so the MJ can repair a board even if stored season_config is corrupted.
    const plateau = await Plateau.findByPk(1, { attributes: ['id', 'tour', 'enigme_status'], transaction });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
    if (plateau.enigme_status === 'season_ended') {
      throw new GameRuleError('CLOSED', 'Impossible de modifier la configuration : la saison est terminée.');
    }
    if (next.season.maxTours < plateau.tour) {
      throw new GameRuleError(
        'CONFIG',
        `Impossible d'appliquer une durée de ${next.season.maxTours} tours : la saison est déjà au tour ${plateau.tour}.`,
      );
    }
    await Plateau.update({ season_config: toPersistedSeasonConfig(next) }, { where: { id: 1 }, transaction });
    return next;
  });
}

export interface UpdatedSeasonEvents {
  config: SeasonConfig;
  hasStars: boolean;
  planning: GamePlanning;
}

/** Toggle one or more SeasonConfig event flags on the active board atomically under the MJ lock, returning display context. */
export async function updateSeasonEventsWithContext(patch: Partial<EventRules>): Promise<UpdatedSeasonEvents> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, {
      attributes: ['id', 'tour', 'enigme_status', 'game_mode', 'season_config', 'planning', 'mode_data', 'saturday_state'],
      transaction,
    });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
    if (plateau.enigme_status === 'season_ended') {
      throw new GameRuleError('CLOSED', 'Impossible de modifier la configuration : la saison est terminée.');
    }
    const hasStars = getActiveMode(plateau).hasStars;
    if (!hasStars) {
      throw new GameRuleError('MODE', "Les options d'événements Mario Party ne s'appliquent pas à ce mode de jeu.");
    }
    if (patch.enigmaBonusDice !== undefined && plateau.enigme_status === 'active') {
      throw new GameRuleError(
        'ACTIVE',
        "Impossible de modifier le dé bonus d'énigme pendant qu'une énigme est en cours. Attends sa clôture.",
      );
    }
    if (patch.saturdayBets !== undefined && isSaturdayEventOpen(plateau)) {
      throw new GameRuleError(
        'BETS_OPEN',
        "Impossible de modifier les événements du samedi pendant qu'un événement est en cours. Attends sa clôture.",
      );
    }
    const current = resolveSeasonConfig(plateau);
    const next = validateSeasonConfig({
      ...current,
      events: { ...current.events, ...patch },
    });
    await Plateau.update({ season_config: toPersistedSeasonConfig(next) }, { where: { id: 1 }, transaction });
    return { config: next, hasStars, planning: resolvePlanning(plateau) };
  });
}

/** Toggle one or more SeasonConfig event flags on the active board atomically under the MJ lock. */
export async function updateSeasonEvents(patch: Partial<EventRules>): Promise<SeasonConfig> {
  return (await updateSeasonEventsWithContext(patch)).config;
}

/** Validate and persist a new (full or partial) game planning atomically. Refused while an enigma or bets are open. */
export async function updatePlanning(input: GamePlanningInput): Promise<GamePlanning> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { attributes: ['id', 'enigme_status', 'game_mode', 'mode_data', 'planning', 'saturday_state'], transaction });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
    if (plateau.enigme_status === 'active') {
      throw new GameRuleError('ACTIVE', "Impossible de modifier le planning pendant qu'une énigme est en cours. Attends sa clôture.");
    }
    if (isSaturdayEventOpen(plateau)) {
      throw new GameRuleError('BETS_OPEN', "Impossible de modifier le planning pendant qu'un événement du samedi est ouvert. Attends sa clôture.");
    }
    const current = resolvePlanning(plateau);
    const next = validatePlanning(input, current);
    await Plateau.update({ planning: toPersistedPlanning(next) }, { where: { id: 1 }, transaction });
    return next;
  });
}

/** Reset the persisted planning back to DEFAULT_PLANNING. Avoids loading `planning` so corrupted JSON can be repaired. */
export async function resetPlanning(): Promise<GamePlanning> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { attributes: ['id', 'enigme_status', 'game_mode', 'mode_data', 'saturday_state'], transaction });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
    if (plateau.enigme_status === 'active') {
      throw new GameRuleError('ACTIVE', "Impossible de réinitialiser le planning pendant qu'une énigme est en cours. Attends sa clôture.");
    }
    if (isSaturdayEventOpen(plateau)) {
      throw new GameRuleError('BETS_OPEN', "Impossible de réinitialiser le planning pendant qu'un événement du samedi est ouvert. Attends sa clôture.");
    }
    const next = structuredClone(DEFAULT_PLANNING) as GamePlanning;
    await Plateau.update({ planning: toPersistedPlanning(next) }, { where: { id: 1 }, transaction });
    return next;
  });
}

export interface CombinedConfigUpdateInput {
  seasonConfig?: SeasonConfigInput | BuiltinSeasonPresetId;
  planning?: GamePlanningInput;
  resetPlanning?: boolean;
}

/** Atomically validate and persist SeasonConfig and/or GamePlanning in a single lock and SQL transaction. */
export async function updateConfigAndPlanning(
  input: CombinedConfigUpdateInput,
): Promise<{ seasonConfig: SeasonConfig; planning: GamePlanning; planningChanged: boolean }> {
  const nextSeasonCfg = input.seasonConfig !== undefined ? resolvePresetOrConfig(input.seasonConfig) : null;
  const wantsPlanning = input.resetPlanning === true || input.planning !== undefined;

  return run(async transaction => {
    const attributes = input.resetPlanning === true
      ? ['id', 'tour', 'enigme_status', 'game_mode', 'mode_data', 'season_config', 'saturday_state']
      : ['id', 'tour', 'enigme_status', 'game_mode', 'mode_data', 'season_config', 'planning', 'saturday_state'];
    const plateau = await Plateau.findByPk(1, { attributes, transaction });
    if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');

    const updates: Record<string, unknown> = {};

    if (nextSeasonCfg) {
      if (plateau.enigme_status === 'season_ended') {
        throw new GameRuleError('CLOSED', 'Impossible de modifier la configuration : la saison est terminée.');
      }
      if (nextSeasonCfg.season.maxTours < plateau.tour) {
        throw new GameRuleError(
          'CONFIG',
          `Impossible d'appliquer une durée de ${nextSeasonCfg.season.maxTours} tours : la saison est déjà au tour ${plateau.tour}.`,
        );
      }
      updates.season_config = toPersistedSeasonConfig(nextSeasonCfg);
    }

    let nextPlanning: GamePlanning | null = null;
    if (wantsPlanning) {
      if (plateau.enigme_status === 'active') {
        throw new GameRuleError('ACTIVE', "Impossible de modifier le planning pendant qu'une énigme est en cours. Attends sa clôture.");
      }
      if (isSaturdayEventOpen(plateau)) {
        throw new GameRuleError('BETS_OPEN', "Impossible de modifier le planning pendant qu'un événement du samedi est ouvert. Attends sa clôture.");
      }
      nextPlanning = input.resetPlanning === true
        ? (structuredClone(DEFAULT_PLANNING) as GamePlanning)
        : validatePlanning(input.planning!, resolvePlanning(plateau));
      updates.planning = toPersistedPlanning(nextPlanning);
    }

    if (Object.keys(updates).length > 0) {
      await Plateau.update(updates, { where: { id: 1 }, transaction });
    }

    return {
      seasonConfig: nextSeasonCfg ?? resolveSeasonConfig(plateau),
      planning: nextPlanning ?? resolvePlanning(plateau),
      planningChanged: wantsPlanning,
    };
  });
}

/** Restore the player (and the board/other players it affected) to the snapshot taken before this turn's roll. */
export async function undoTurn(userId: string): Promise<{ tour: number }> {
  return run(async transaction => {
    const joueur = await requirePlayer(userId, transaction);
    const plateau = await requireBoard(transaction);
    const snapshot = await TourSnapshot.findOne({ where: { discord_id: userId, tour: plateau.tour }, order: [['timestamp', 'DESC'], ['id', 'DESC']], transaction });
    if (!snapshot) throw new GameRuleError('NO_SNAPSHOT', `Aucun snapshot trouvé pour <@${userId}> au tour ${plateau.tour}.`);
    const otherSnapshots = parsePlayerSnapshots(snapshot.autres_joueurs_snapshot);
    if (snapshot.inventaire !== null) strings(snapshot.inventaire, 'inventaire snapshot');
    if (snapshot.boutique_du_jour !== null && snapshot.boutique_du_jour !== undefined) strings(snapshot.boutique_du_jour, 'boutique snapshot');
    if (snapshot.mode_data !== null && snapshot.mode_data !== undefined) validatePlayerModeData(snapshot.mode_data);
    if (snapshot.plateau_mode_data !== null && snapshot.plateau_mode_data !== undefined) record(snapshot.plateau_mode_data, 'plateau mode_data snapshot');
    const restoredBonusDie = validateMarioBonusDie(snapshot.de_bonus_enigme);
    // Board duels started or settled after this snapshot (#74), whoever duels: the whole board is restored below.
    const restoredIds = new Set([userId, ...otherSnapshots.map(o => o.discord_id)]);
    await undoDuelsInTransaction(plateau.tour, new Date(snapshot.timestamp), restoredIds, transaction, gameNow());
    Object.assign(joueur, {
      position: snapshot.position ?? joueur.position, temp_choix_direction: snapshot.temp_choix_direction ?? null,
      pieces: snapshot.pieces ?? joueur.pieces, etoiles: snapshot.etoiles ?? joueur.etoiles, inventaire: snapshot.inventaire ?? [],
      a_le_droit_de_jouer: true, a_joue_ce_tour: false, cases_restantes: 0, action_en_attente: null,
      jours_inactifs: snapshot.jours_inactifs ?? 0, est_fantome: snapshot.est_fantome ?? false,
      fantome_unblock_used: snapshot.fantome_unblock_used ?? false, bonus_prochain_lancer: snapshot.bonus_prochain_lancer ?? 0,
      de_limite: snapshot.de_limite ?? false, type_de: snapshot.type_de ?? 'normal', de_pipe_valeur: snapshot.de_pipe_valeur ?? 0,
      de_bonus_enigme: restoredBonusDie,
      mode_data: snapshot.mode_data !== null && snapshot.mode_data !== undefined ? structuredClone(snapshot.mode_data) : joueur.mode_data,
      boutique_du_jour: snapshot.boutique_du_jour !== null && snapshot.boutique_du_jour !== undefined ? [...snapshot.boutique_du_jour] : joueur.boutique_du_jour,
      stat_cases_chance: snapshot.stat_cases_chance ?? joueur.stat_cases_chance,
      stat_cases_malchance: snapshot.stat_cases_malchance ?? joueur.stat_cases_malchance,
      stat_cases_avancees: snapshot.stat_cases_avancees ?? joueur.stat_cases_avancees,
      stat_objets_utilises: snapshot.stat_objets_utilises ?? joueur.stat_objets_utilises,
    });
    await joueur.save({ transaction });
    if (snapshot.plateau_position_etoile !== null) plateau.position_etoile = snapshot.plateau_position_etoile;
    plateau.pieges_actifs = (snapshot.plateau_pieges_actifs ?? []).filter(isTrap);
    plateau.blocs_caches = snapshot.plateau_blocs_caches ?? {};
    if (snapshot.plateau_mode_data !== null && snapshot.plateau_mode_data !== undefined) {
      const restored = structuredClone(snapshot.plateau_mode_data) as JsonObject;
      if (isSaturdayEventOpen(plateau)) restored.paris_ouverts = true;
      plateau.mode_data = restored;
    }
    await plateau.save({ transaction });
    for (const other of otherSnapshots) {
      const player = await Joueur.findByPk(other.discord_id, { transaction });
      if (!player) continue;
      Object.assign(player, {
        pieces: typeof other.pieces === 'number' ? other.pieces : player.pieces,
        etoiles: typeof other.etoiles === 'number' ? other.etoiles : player.etoiles,
        inventaire: other.inventaire ?? player.inventaire,
        position: typeof other.position === 'number' ? other.position : player.position,
        mode_data: other.mode_data !== undefined ? structuredClone(other.mode_data) : player.mode_data,
      });
      await player.save({ transaction });
    }
    await snapshot.destroy({ transaction });
    return { tour: plateau.tour };
  });
}

export type Resource = 'pieces' | 'etoiles';
export async function adjustResource(userId: string, resource: Resource, delta: number): Promise<number> {
  if (!Number.isInteger(delta) || delta === 0) throw new GameRuleError('QUANTITY', 'Veuillez entrer une quantité valide et positive.');
  return run(async transaction => {
    const joueur = delta > 0
      ? (await Joueur.findOrCreate({ where: { discord_id: userId }, transaction }))[0]
      : await requirePlayer(userId, transaction);
    joueur[resource] = Math.max(0, joueur[resource] + delta);
    await joueur.save({ transaction });
    return joueur[resource];
  });
}

export async function giveItem(userId: string, itemName: string): Promise<void> {
  return run(async transaction => {
    const plateau = await requireBoard(transaction);
    const catalog = Object.values(getActiveMode(plateau).getItems(plateau.game_variant));
    if (!catalog.some(item => item.name === itemName)) throw new GameRuleError('ITEM', `Objet inconnu : ${itemName}`);
    const [joueur] = await Joueur.findOrCreate({ where: { discord_id: userId }, transaction });
    const limit = resolveSeasonConfig(plateau).economy.inventoryLimit;
    if (joueur.inventaire.length >= limit) throw new GameRuleError('FULL', `L'inventaire de <@${userId}> est plein (max ${limit}).`);
    joueur.inventaire = [...joueur.inventaire, itemName];
    await joueur.save({ transaction });
  });
}

export async function removeItem(userId: string, itemName: string): Promise<void> {
  return run(async transaction => {
    const joueur = await requirePlayer(userId, transaction);
    const index = joueur.inventaire.indexOf(itemName);
    if (index === -1) throw new GameRuleError('ITEM', `L'objet "${itemName}" n'est pas dans l'inventaire.`);
    joueur.inventaire = joueur.inventaire.filter((_, i) => i !== index);
    await joueur.save({ transaction });
  });
}

/** Teleport: the target case must exist on the active map; any choice in progress is cancelled. */
export async function setPosition(userId: string, caseId: number): Promise<void> {
  return run(async transaction => {
    const plateau = await requireBoard(transaction);
    if (!getActiveBoardCases(plateau).some(c => c.id === caseId)) throw new GameRuleError('CASE', `La case ${caseId} n'existe pas sur la map ${plateau.game_map}.`);
    const joueur = await requirePlayer(userId, transaction);
    Object.assign(joueur, { position: caseId, cases_restantes: 0, action_en_attente: null, temp_choix_direction: null });
    await joueur.save({ transaction });
  });
}

export async function resetCooldown(userId: string): Promise<void> {
  return run(async transaction => {
    const joueur = await requirePlayer(userId, transaction);
    Object.assign(joueur, { a_le_droit_de_jouer: true, last_deviner_time: null, est_fantome: false, jours_inactifs: 0 });
    await joueur.save({ transaction });
  });
}

export async function setTour(tour: number): Promise<void> {
  if (!Number.isInteger(tour) || tour < 0) throw new GameRuleError('TOUR', 'Le tour doit être un entier positif.');
  return run(async transaction => {
    const plateau = await requireBoard(transaction);
    const maxTours = resolveSeasonConfig(plateau).season.maxTours;
    if (tour > maxTours) throw new GameRuleError('TOUR', `Le tour doit être compris entre 0 et ${maxTours}.`);
    plateau.tour = tour;
    await plateau.save({ transaction });
  });
}

/** Exceptional MJ action: start a turn without enigma. */
export async function skipEnigma(random: Random = Math.random, now: Date = gameNow()): Promise<{ tour: number; maxTours: number; homestretch: HomestretchEntry | null; duels: DuelResolution[] }> {
  return run(async transaction => {
    const plateau = await requireBoard(transaction);
    if (plateau.enigme_status === 'season_ended') throw new GameRuleError('CLOSED', 'Aucune saison en cours.');
    if (plateau.enigme_status === 'active') {
      const closeHour = resolvePlanning(plateau).enigma.closeHour;
      throw new GameRuleError('ACTIVE', `Une énigme est en cours : attends sa clôture à ${formatHour(closeHour)}.`);
    }
    if (plateau.enigme_status === 'programmee') {
      if (plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined) {
        const linked = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
        if (linked && linked.statut === 'planifiee') {
          linked.statut = 'en_stock';
          linked.date_programmee = null;
          await linked.save({ transaction });
        }
      }
      Object.assign(plateau, {
        enigme_text: null,
        enigme_reponse: null,
        enigme_indice1: null,
        enigme_indice2: null,
        enigme_indice3: null,
      });
    }
    plateau.active_enigme_id = null;
    plateau.tour += 1;
    plateau.enigme_resolue = true;
    plateau.enigme_status = 'finished';
    const cfg = resolveSeasonConfig(plateau);
    const duels = await settleOpenDuelsInTransaction(transaction, now);
    const players = await Joueur.findAll({ transaction });
    const homestretch = await enterHomestretchIfDue(plateau, players, cfg, random, transaction);
    await plateau.save({ transaction });
    return { tour: plateau.tour, maxTours: cfg.season.maxTours, homestretch, duels };
  });
}

export async function kickPlayer(userId: string): Promise<void> {
  return run(async transaction => {
    await cancelDuelsOfPlayerInTransaction(userId, transaction, gameNow());
    await TourSnapshot.destroy({ where: { discord_id: userId }, transaction });
    await Joueur.destroy({ where: { discord_id: userId }, transaction });
  });
}
