import { JsonObject } from '../domain/types';
import { Op, Transaction } from 'sequelize';
import { Enigme, Joueur, Plateau, TourSnapshot, sequelize } from '../db/models';
import {
  DEFAULT_PLANNING,
  GamePlanning,
  isBeforeBetsEnd,
  isBetsWindow,
  resolvePlanning,
} from '../domain/schedule';
import { resolveSeasonConfig } from '../domain/season-config';
import { HomestretchEntry, enterHomestretchIfDue } from '../gamemodes/mario_party/homestretch';
import { Random, pick } from '../domain/types';
import { EnigmaConfigOverride, EnigmaMediaPlan } from '../enigmas/format-interface';
import { getEnigmaFormat, requireEnigmaFormat } from '../enigmas/registry';
import { applyGhostRules } from '../game/ghosts';
import { withGameLock } from '../game/transaction';
import { YOSHI_RUNNERS, isYoshiBetsCloseSummary } from '../saturday/events/yoshi-race';
import {
  canOpenSaturdayEvent,
  closeSaturdayEvent,
  isSaturdayClosed as isSaturdayClosedImpl,
  isSaturdayEventOpen,
  modeSupportsSaturdayEvents,
  openSaturdayEvent,
  placeYoshiBet,
} from './saturday';
import { DuelResolution, settleOpenDuelsInTransaction } from './board-duel';
import { countAvailableBankEnigmas, enigmaMediaPlan, resolveEffectiveRewards } from './enigma';
import { gameNow } from '../utils/clock';
import { parisDateKey, parisTodayAt } from '../utils/time';
import config = require('../config');

export const MAX_TOURS = 30;
export const BET_RUNNERS: readonly string[] = YOSHI_RUNNERS;
export { applyGhostRules };

export function isSeasonActive(plateau: (Pick<Plateau, 'tour' | 'enigme_status'> & { season_config?: unknown }) | null | undefined): boolean {
  if (!plateau || plateau.enigme_status === 'season_ended') return false;
  const maxTours = resolveSeasonConfig(plateau).season.maxTours;
  return plateau.tour > 0 && plateau.tour < maxTours;
}
/** Bet day board closes once bets open (`planning.bets.openHour` Paris) or explicitly via an open Saturday event. */
export function isSaturdayClosed(
  plateau: Pick<Plateau, 'mode_data'> & { season_config?: unknown; planning?: unknown; saturday_state?: unknown; enigme_status?: string },
  now: Date = gameNow(),
): boolean {
  return isSaturdayClosedImpl(plateau, now);
}
/** Bet day `[0, closeHour)` Paris: window during which the MJ may manually open bets. */
export function isSaturdayBeforeBetsEnd(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  return isBeforeBetsEnd(now, planning);
}
/** Bet day `[openHour, closeHour)` Paris: window during which missed bets should be opened automatically. */
export function isSaturdayBetsWindow(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  return isBetsWindow(now, planning);
}
/** Bets can open once a season has been started (including tour 0 after /admin start), unless an enigma is active or the season is over. */
export function canOpenBets(plateau: Plateau | null | undefined): plateau is Plateau {
  return canOpenSaturdayEvent(plateau);
}
function run<T>(action: (transaction: Transaction) => Promise<T>): Promise<T> {
  return withGameLock('season', () => sequelize.transaction(action), true);
}

function resetDaily(j: Joueur): void {
  j.guess_du_jour = 0;
  j.boutique_du_jour = [];
  j.last_deviner_time = null;
  j.de_bonus_enigme = null;
}

export interface LowStockAlert {
  remaining: number;
  threshold: number;
  reserveEmpty?: boolean;
}

export type Transition =
  | { kind: 'skip' }
  | { kind: 'end_season' }
  | {
      kind: 'enigma';
      tour: number;
      text: string;
      enigmaId: number | null;
      enigmaType: string;
      enigmaTitre: string;
      enigmaPayload: JsonObject;
      enigmaConfigOverride: EnigmaConfigOverride | null;
      rewards: readonly [number, number, number, number];
      forgotten: string[];
      ghosts: string[];
      seasonConfig: ReturnType<typeof resolveSeasonConfig>;
      planning: GamePlanning;
      lowStock: LowStockAlert | null;
      homestretch: HomestretchEntry | null;
      duels: DuelResolution[];
    }
  | {
      kind: 'no_enigma';
      tour: number;
      ghosts: string[];
      seasonOver: boolean;
      seasonConfig: ReturnType<typeof resolveSeasonConfig>;
      planning: GamePlanning;
      lowStock: LowStockAlert | null;
      homestretch: HomestretchEntry | null;
      duels: DuelResolution[];
    };

/** Enigma publication time: publish programmed/planned/stock enigma and lock the board, or keep it open for another turn. */
export async function dailyTransition(now: Date = gameNow(), random: Random = Math.random): Promise<Transition> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended' || plateau.enigme_status === 'active') return { kind: 'skip' };
    const cfg = resolveSeasonConfig(plateau);
    const planning = resolvePlanning(plateau);
    const maxTours = cfg.season.maxTours;
    if (plateau.tour >= maxTours) return { kind: 'end_season' };
    if (plateau.game_mode === 'ile_defis' && Array.isArray(plateau.mode_data.gagnants_dragon) && plateau.mode_data.gagnants_dragon.length) return { kind: 'end_season' };

    const todayKey = parisDateKey(now);
    const legacyProgrammed = plateau.enigme_status === 'programmee' && !!plateau.enigme_text;
    let selectedBank: Enigme | null = null;

    if (legacyProgrammed && plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined) {
      const linked = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
      if (linked && (linked.statut === 'planifiee' || linked.statut === 'en_stock')) {
        selectedBank = linked;
      }
    }
    if (!legacyProgrammed && !selectedBank) {
      selectedBank = await Enigme.findOne({
        where: { statut: 'planifiee', date_programmee: todayKey },
        order: [['id', 'ASC']],
        transaction,
      });
    }
    if (!legacyProgrammed && !selectedBank && plateau.tour > 0) {
      const stockPool = await Enigme.findAll({
        where: { statut: 'en_stock' },
        order: [['id', 'ASC']],
        transaction,
      });
      if (stockPool.length) {
        selectedBank = pick(random, stockPool);
      }
    }

    const hasEnigma = legacyProgrammed || selectedBank !== null;
    if (plateau.tour === 0 && !hasEnigma) return { kind: 'skip' };

    // End of the turn: open board duels are settled (forfeit / refund) before anyone is reloaded (#74).
    const duels = await settleOpenDuelsInTransaction(transaction, now);
    const players = await Joueur.findAll({ transaction });
    const threshold = config.seuilStockAlerte;

    if (hasEnigma) {
      let enigmaId: number | null = null;
      let enigmaType = 'texte';
      let enigmaTitre = 'Énigme du jour';
      let enigmaPayload: JsonObject;
      let enigmaConfigOverride: EnigmaConfigOverride | null = null;
      let mirroredText = plateau.enigme_text ?? '';
      let mirroredAnswer = plateau.enigme_reponse ?? null;
      let mirroredHints: [string | null, string | null, string | null] = [
        plateau.enigme_indice1 ?? null,
        plateau.enigme_indice2 ?? null,
        plateau.enigme_indice3 ?? null,
      ];

      if (selectedBank) {
        const format = requireEnigmaFormat(selectedBank.type);
        enigmaPayload = format.validatePayload(selectedBank.payload);
        enigmaId = selectedBank.id;
        enigmaType = selectedBank.type;
        enigmaTitre = selectedBank.titre;
        enigmaConfigOverride = selectedBank.config_override ?? null;
        selectedBank.statut = 'active';
        await selectedBank.save({ transaction });

        mirroredAnswer = selectedBank.reponse_principale;
        if (format.extractMirror) {
          const mirror = format.extractMirror(enigmaPayload);
          mirroredText = mirror.text;
          mirroredHints = mirror.hints;
        } else {
          mirroredText = selectedBank.titre;
          mirroredHints = [null, null, null];
        }
      } else {
        enigmaTitre = mirroredText.split('\n').find(line => line.trim())?.trim().slice(0, 120) || 'Énigme du jour';
        enigmaPayload = requireEnigmaFormat('texte').validatePayload({
          enonce: mirroredText,
          indices: mirroredHints,
          autoValidate: false,
        });
      }

      const forgotten = players.filter(j => j.a_le_droit_de_jouer).map(j => j.discord_id);
      const ghosts = applyGhostRules(players, cfg.season.ghostAfterDays);
      for (const j of players) {
        j.a_le_droit_de_jouer = false;
        j.a_trouve_enigme = false;
        resetDaily(j);
        await j.save({ transaction });
      }
      const nextModeData = { ...plateau.mode_data };
      delete nextModeData.propositions_jugees;
      Object.assign(plateau, {
        active_enigme_id: enigmaId,
        enigme_text: mirroredText,
        enigme_reponse: mirroredAnswer,
        enigme_indice1: mirroredHints[0],
        enigme_indice2: mirroredHints[1],
        enigme_indice3: mirroredHints[2],
        enigme_status: 'active',
        enigme_publiee: true,
        indice1_publie: false,
        indice2_publie: false,
        indice3_publie: false,
        enigme_resolue: false,
        enigme_gagnants: [],
        fin_enigme_timestamp: parisTodayAt(planning.enigma.closeHour, now),
        mode_data: nextModeData,
      });
      plateau.tour += 1;
      const homestretch = await enterHomestretchIfDue(plateau, players, cfg, random, transaction);
      await plateau.save({ transaction });

      const rewards = resolveEffectiveRewards(plateau, selectedBank);
      const remaining = await countAvailableBankEnigmas(transaction, todayKey);
      const lowStock: LowStockAlert | null = remaining <= threshold ? { remaining, threshold } : null;

      return {
        kind: 'enigma',
        tour: plateau.tour,
        text: mirroredText,
        enigmaId,
        enigmaType,
        enigmaTitre,
        enigmaPayload,
        enigmaConfigOverride,
        rewards,
        forgotten,
        ghosts,
        seasonConfig: cfg,
        planning,
        lowStock,
        homestretch,
        duels,
      };
    }

    if (!players.length) return { kind: 'skip' };
    const ghosts = applyGhostRules(players, cfg.season.ghostAfterDays);
    for (const j of players) {
      if (!j.est_fantome) j.a_le_droit_de_jouer = true;
      j.a_trouve_enigme = false;
      resetDaily(j);
      await j.save({ transaction });
    }
    plateau.tour += 1;
    plateau.enigme_resolue = true;
    plateau.enigme_status = 'finished';
    plateau.active_enigme_id = null;
    // This transition ends the season when it reaches maxTours (see seasonOver below): no homestretch entry then.
    const homestretch = await enterHomestretchIfDue(plateau, players, cfg, random, transaction, plateau.tour >= maxTours);
    await plateau.save({ transaction });

    const remaining = await countAvailableBankEnigmas(transaction, todayKey);
    const lowStock: LowStockAlert = remaining === 0
      ? { remaining: 0, threshold }
      : { remaining, threshold, reserveEmpty: true };

    return {
      kind: 'no_enigma',
      tour: plateau.tour,
      ghosts,
      seasonOver: plateau.tour >= maxTours,
      seasonConfig: cfg,
      planning,
      lowStock,
      homestretch,
      duels,
    };
  });
}

/** Black market day (or MJ): no enigma, the board opens with the black market. Idempotent per Paris calendar day. */
export interface BlackMarketOpening { opened: boolean; tour: number; seasonOver: boolean; homestretch: HomestretchEntry | null; duels: DuelResolution[] }

export async function openBlackMarket(now: Date = gameNow(), random: Random = Math.random): Promise<BlackMarketOpening> {
  const today = parisDateKey(now);
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || !isSeasonActive(plateau) || !modeSupportsSaturdayEvents(plateau)) return { opened: false, tour: plateau?.tour ?? 0, seasonOver: false, homestretch: null, duels: [] };
    const cfg = resolveSeasonConfig(plateau);
    if (!cfg.events.sundayBlackMarket) return { opened: false, tour: plateau.tour, seasonOver: false, homestretch: null, duels: [] };
    if (plateau.mode_data.marche_noir_date === today) return { opened: false, tour: plateau.tour, seasonOver: false, homestretch: null, duels: [] };
    const duels = await settleOpenDuelsInTransaction(transaction, now);
    const players = await Joueur.findAll({ transaction });
    for (const j of players) {
      j.a_le_droit_de_jouer = !j.est_fantome;
      resetDaily(j);
      await j.save({ transaction });
    }
    plateau.tour += 1;
    plateau.enigme_resolue = true;
    plateau.mode_data = { ...plateau.mode_data, marche_noir_date: today };
    const seasonOver = plateau.tour >= cfg.season.maxTours;
    const homestretch = await enterHomestretchIfDue(plateau, players, cfg, random, transaction, seasonOver);
    await plateau.save({ transaction });
    return { opened: true, tour: plateau.tour, seasonOver, homestretch, duels };
  });
}

/** Bet day opening: delegates to the modular Saturday event orchestrator. */
export async function openBets(now: Date = gameNow()): Promise<{ opened: boolean; ghosts: string[]; ghostAfterDays: number; planning: GamePlanning }> {
  const res = await openSaturdayEvent({ now });
  return { opened: res.opened, ghosts: res.ghosts, ghostAfterDays: res.ghostAfterDays, planning: res.planning };
}

export async function betsOpen(): Promise<boolean> {
  const plateau = await Plateau.findByPk(1);
  return isSaturdayEventOpen(plateau);
}

export async function placeBet(userId: string, runner: number, amount: number): Promise<{ cost: number; balance: number }> {
  return placeYoshiBet(userId, runner, amount);
}

export interface BetResult { winner: string; pot: number; payouts: { discord_id: string; gain: number; stake: number; balance: number }[] }

/** Saturday 21h: delegates to closeSaturdayEvent and returns the legacy BetResult shape when settling Yoshi bets. */
export async function settleBets(random: Random = Math.random): Promise<BetResult | null> {
  const closed = await closeSaturdayEvent({ random });
  if (!closed) return null;
  if (closed.eventId === 'yoshi_race' && isYoshiBetsCloseSummary(closed.summary)) {
    return { winner: closed.summary.winner, pot: closed.summary.pot, payouts: closed.summary.payouts };
  }
  return null;
}

/** Atomically claim an unpublished hint before sending it outside the game lock. */
export async function claimHint(index: 1 | 2 | 3): Promise<string | null> {
  return (await claimHintDetails(index))?.text ?? null;
}

/**
 * Claim an unpublished hint together with the active planning so the announcement uses the configured hint hour.
 * A hint is publishable when it has a text OR reveals a new media (e.g. one more image of the "4 images" grid).
 */
export async function claimHintDetails(index: 1 | 2 | 3): Promise<{ text: string | null; planning: GamePlanning; media: EnigmaMediaPlan | null } | null> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status !== 'active' || plateau[`indice${index}_publie`]) return null;
    const text = plateau[`enigme_indice${index}`] || null;
    let media: EnigmaMediaPlan | null = null;
    if (plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined) {
      const enigme = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
      const format = enigme ? getEnigmaFormat(enigme.type) : null;
      if (enigme && format) media = enigmaMediaPlan(format, enigme.payload, `hint${index}`);
    }
    if (!text && !media) return null;
    plateau[`indice${index}_publie`] = true;
    await plateau.save({ transaction });
    return { text, planning: resolvePlanning(plateau), media };
  });
}

/** Release a claimed hint if Discord delivery failed so a subsequent retry/restart can publish it. */
export async function unclaimHint(index: 1 | 2 | 3): Promise<void> {
  await run(async transaction => {
    await Plateau.update({ [`indice${index}_publie`]: false }, { where: { id: 1, enigme_status: 'active' }, transaction });
  });
}

export async function markHintPublished(index: 1 | 2 | 3): Promise<void> {
  await run(async transaction => {
    await Plateau.update({ [`indice${index}_publie`]: true }, { where: { id: 1 }, transaction });
  });
}

export async function purgeOldSnapshots(now: Date = gameNow()): Promise<number> {
  return run(async transaction => TourSnapshot.destroy({
    where: { timestamp: { [Op.lt]: new Date(now.getTime() - 7 * 86_400_000) } },
    transaction,
  }));
}
