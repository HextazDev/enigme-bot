import { at, JsonObject } from '../domain/types';
import { Op, Transaction } from 'sequelize';
import { Enigme, Joueur, Plateau, TourSnapshot, sequelize } from '../db/models';
import {
  DEFAULT_PLANNING,
  GamePlanning,
  isBeforeBetsEnd,
  isBetBoardClosedAt,
  isBetsWindow,
  resolvePlanning,
} from '../domain/schedule';
import { resolveSeasonConfig } from '../domain/season-config';
import { GameRuleError, Random, pick } from '../domain/types';
import { EnigmaConfigOverride } from '../enigmas/format-interface';
import { requireEnigmaFormat } from '../enigmas/registry';
import { withGameLock } from '../game/transaction';
import { getActiveMode } from '../gamemodes/registry';
import { countAvailableBankEnigmas, resolveEffectiveRewards } from './enigma';
import { gameNow } from '../utils/clock';
import { parisDateKey, parisTodayAt } from '../utils/time';
import config = require('../config');

export const MAX_TOURS = 30;
export const BET_RUNNERS = ['Yoshi Vert', 'Yoshi Rouge', 'Yoshi Bleu', 'Yoshi Jaune', 'Yoshi Noir'];
const FREE_BET = 3;
const MAX_BET = 30;

export function isSeasonActive(plateau: (Pick<Plateau, 'tour' | 'enigme_status'> & { season_config?: unknown }) | null | undefined): boolean {
  if (!plateau || plateau.enigme_status === 'season_ended') return false;
  const maxTours = resolveSeasonConfig(plateau).season.maxTours;
  return plateau.tour > 0 && plateau.tour < maxTours;
}
/** Bet day board closes once bets open (`planning.bets.openHour` Paris) or explicitly via mode_data.paris_ouverts. */
export function isSaturdayClosed(
  plateau: Pick<Plateau, 'mode_data'> & { season_config?: unknown; planning?: unknown },
  now: Date = gameNow(),
): boolean {
  if (plateau.mode_data.paris_ouverts === true) return true;
  if (!resolveSeasonConfig(plateau).events.saturdayBets) return false;
  return isBetBoardClosedAt(now, resolvePlanning(plateau));
}
/** Bet day `[0, closeHour)` Paris: window during which the MJ may manually open bets. */
export function isSaturdayBeforeBetsEnd(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  return isBeforeBetsEnd(now, planning);
}
/** Bet day `[openHour, closeHour)` Paris: window during which missed bets should be opened automatically. */
export function isSaturdayBetsWindow(now: Date = gameNow(), planning: GamePlanning = DEFAULT_PLANNING): boolean {
  return isBetsWindow(now, planning);
}
function hasBets(plateau: Plateau): boolean {
  return getActiveMode(plateau).hasShop && plateau.game_mode !== 'ile_defis';
}
/** Bets can open once a season has been started (including tour 0 after /admin start), unless an enigma is active or the season is over. */
export function canOpenBets(plateau: Plateau | null | undefined): plateau is Plateau {
  if (!plateau || plateau.enigme_status === 'season_ended' || plateau.enigme_status === 'active') return false;
  const cfg = resolveSeasonConfig(plateau);
  if (!cfg.events.saturdayBets || plateau.tour >= cfg.season.maxTours) return false;
  return hasBets(plateau);
}
function run<T>(action: (transaction: Transaction) => Promise<T>): Promise<T> {
  return withGameLock('season', () => sequelize.transaction(action), true);
}

/** Players who did not play this turn get one inactive day; reaching ghostAfterDays makes them a ghost. Returns the new ghosts. */
export function applyGhostRules(players: Joueur[], ghostAfterDays = 3): string[] {
  const ghosts: string[] = [];
  for (const j of players) {
    if (!j.a_joue_ce_tour) {
      j.jours_inactifs += 1;
      if (j.jours_inactifs >= ghostAfterDays && !j.est_fantome) { j.est_fantome = true; ghosts.push(j.discord_id); }
    } else j.jours_inactifs = 0;
    j.a_joue_ce_tour = false;
  }
  return ghosts;
}
function resetDaily(j: Joueur): void {
  j.guess_du_jour = 0;
  j.boutique_du_jour = [];
  j.last_deviner_time = null;
}

export interface LowStockAlert {
  remaining: number;
  threshold: number;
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
    }
  | {
      kind: 'no_enigma';
      tour: number;
      ghosts: string[];
      seasonOver: boolean;
      seasonConfig: ReturnType<typeof resolveSeasonConfig>;
      planning: GamePlanning;
      lowStock: LowStockAlert | null;
    };

/** Enigma publication time: publish programmed/planned/stock enigma and lock the board, or keep it open for another turn. */
export async function dailyTransition(now: Date = gameNow(), random: Random = Math.random): Promise<Transition> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') return { kind: 'skip' };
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
        if (enigmaType === 'texte') {
          const enonce = typeof enigmaPayload.enonce === 'string' ? enigmaPayload.enonce : selectedBank.titre;
          const indices = Array.isArray(enigmaPayload.indices) ? enigmaPayload.indices : [null, null, null];
          mirroredText = enonce;
          mirroredHints = [
            typeof indices[0] === 'string' ? indices[0] : null,
            typeof indices[1] === 'string' ? indices[1] : null,
            typeof indices[2] === 'string' ? indices[2] : null,
          ];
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
      await plateau.save({ transaction });

      const rewards = resolveEffectiveRewards(plateau, selectedBank);
      const remaining = await countAvailableBankEnigmas(transaction);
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
    await plateau.save({ transaction });

    const remaining = await countAvailableBankEnigmas(transaction);
    const lowStock: LowStockAlert | null = remaining <= threshold
      ? { remaining, threshold }
      : { remaining: 0, threshold };

    return {
      kind: 'no_enigma',
      tour: plateau.tour,
      ghosts,
      seasonOver: plateau.tour >= maxTours,
      seasonConfig: cfg,
      planning,
      lowStock,
    };
  });
}

/** Black market day (or MJ): no enigma, the board opens with the black market. Idempotent per Paris calendar day. */
export async function openBlackMarket(now: Date = gameNow()): Promise<{ opened: boolean; tour: number; seasonOver: boolean }> {
  const today = parisDateKey(now);
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || !isSeasonActive(plateau) || !hasBets(plateau)) return { opened: false, tour: plateau?.tour ?? 0, seasonOver: false };
    const cfg = resolveSeasonConfig(plateau);
    if (!cfg.events.sundayBlackMarket) return { opened: false, tour: plateau.tour, seasonOver: false };
    if (plateau.mode_data.marche_noir_date === today) return { opened: false, tour: plateau.tour, seasonOver: false };
    for (const j of await Joueur.findAll({ transaction })) {
      j.a_le_droit_de_jouer = !j.est_fantome;
      resetDaily(j);
      await j.save({ transaction });
    }
    plateau.tour += 1;
    plateau.enigme_resolue = true;
    plateau.mode_data = { ...plateau.mode_data, marche_noir_date: today };
    await plateau.save({ transaction });
    return { opened: true, tour: plateau.tour, seasonOver: plateau.tour >= cfg.season.maxTours };
  });
}

/** Bet day opening: the board closes and the Yoshi race bets open. Persisted & idempotent so a re-run never wipes bets. */
export async function openBets(): Promise<{ opened: boolean; ghosts: string[]; ghostAfterDays: number; planning: GamePlanning }> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    const planning = resolvePlanning(plateau);
    if (!canOpenBets(plateau)) return { opened: false, ghosts: [], ghostAfterDays: 3, planning };
    if (plateau.mode_data.paris_ouverts === true) return { opened: false, ghosts: [], ghostAfterDays: 3, planning };
    const cfg = resolveSeasonConfig(plateau);
    const players = await Joueur.findAll({ transaction });
    const ghosts = applyGhostRules(players, cfg.season.ghostAfterDays);
    for (const j of players) {
      j.a_le_droit_de_jouer = false;
      j.pari_coureurId = null;
      j.pari_montant = 0;
      await j.save({ transaction });
    }
    plateau.mode_data = { ...plateau.mode_data, paris_ouverts: true };
    await plateau.save({ transaction });
    return { opened: true, ghosts, ghostAfterDays: cfg.season.ghostAfterDays, planning };
  });
}

export async function betsOpen(): Promise<boolean> {
  const plateau = await Plateau.findByPk(1);
  return plateau?.mode_data.paris_ouverts === true;
}

export async function placeBet(userId: string, runner: number, amount: number): Promise<{ cost: number; balance: number }> {
  if (!Number.isInteger(amount) || amount < FREE_BET || amount > MAX_BET) throw new GameRuleError('AMOUNT', `Montant invalide. Doit être entre ${FREE_BET} et ${MAX_BET} (${FREE_BET} pièces sont offertes).`);
  if (!BET_RUNNERS[runner]) throw new GameRuleError('RUNNER', 'Coureur inconnu.');
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (plateau?.mode_data.paris_ouverts !== true) throw new GameRuleError('CLOSED', 'Les paris sont fermés !');
    const joueur = await Joueur.findByPk(userId, { transaction });
    if (!joueur) throw new GameRuleError('PLAYER_MISSING', "Tu n'es pas inscrit au jeu.");
    if (joueur.est_fantome) throw new GameRuleError('GHOST', 'Tu es en mode fantôme, tu ne peux pas parier.');
    if (joueur.pari_coureurId !== null) throw new GameRuleError('ALREADY', 'Tu as déjà parié !');
    const cost = amount - FREE_BET;
    if (joueur.pieces < cost) throw new GameRuleError('FUNDS', `Tu n'as pas assez de pièces. Il te faut ${cost} pièces (${FREE_BET} sont offertes).`);
    joueur.pieces -= cost;
    joueur.pari_coureurId = runner;
    joueur.pari_montant = amount;
    await joueur.save({ transaction });
    return { cost, balance: joueur.pieces };
  }));
}

export interface BetResult { winner: string; pot: number; payouts: { discord_id: string; gain: number; stake: number; balance: number }[] }

/** Saturday 21h: draw the winner and share the pot proportionally, all in one transaction. */
export async function settleBets(random: Random = Math.random): Promise<BetResult | null> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (plateau?.mode_data.paris_ouverts !== true) return null;
    plateau.mode_data = { ...plateau.mode_data, paris_ouverts: false };
    await plateau.save({ transaction });
    const winnerIndex = BET_RUNNERS.indexOf(pick(random, BET_RUNNERS));
    const bettors = await Joueur.findAll({ where: { pari_coureurId: { [Op.ne]: null } }, transaction });
    const pot = bettors.reduce((sum, j) => sum + j.pari_montant, 0);
    const winningStake = bettors.filter(j => j.pari_coureurId === winnerIndex).reduce((sum, j) => sum + j.pari_montant, 0);
    const payouts: BetResult['payouts'] = [];
    for (const j of bettors) {
      if (winningStake > 0 && j.pari_coureurId === winnerIndex) {
        const gain = Math.floor(j.pari_montant / winningStake * pot);
        j.pieces += gain;
        payouts.push({ discord_id: j.discord_id, gain, stake: j.pari_montant, balance: j.pieces });
      }
      j.pari_coureurId = null;
      j.pari_montant = 0;
      await j.save({ transaction });
    }
    return { winner: at(BET_RUNNERS, winnerIndex), pot, payouts };
  });
}

/** Atomically claim an unpublished hint before sending it outside the game lock. */
export async function claimHint(index: 1 | 2 | 3): Promise<string | null> {
  return (await claimHintDetails(index))?.text ?? null;
}

/** Claim an unpublished hint together with the active planning so the announcement uses the configured hint hour. */
export async function claimHintDetails(index: 1 | 2 | 3): Promise<{ text: string; planning: GamePlanning } | null> {
  return run(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status !== 'active') return null;
    const text = plateau[`enigme_indice${index}`];
    if (!text || plateau[`indice${index}_publie`]) return null;
    plateau[`indice${index}_publie`] = true;
    await plateau.save({ transaction });
    return { text, planning: resolvePlanning(plateau) };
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
