import { Op, Transaction } from 'sequelize';
import { Enigme, EnigmaAttempt, Joueur, Plateau, sequelize } from '../db/models';
import {
  BonusDieTier,
  DEFAULT_PLANNING,
  GamePlanning,
  bonusDieForTranche,
  formatHour,
  nextPublication,
  resolvePlanning,
  rewardBracket as scheduleRewardBracket,
} from '../domain/schedule';
import { isMarioBonusDie, marioBonusDieLabel } from '../domain/dice';
import { DEFAULT_SEASON_CONFIG, resolveSeasonConfig } from '../domain/season-config';
import { GameRuleError, JsonObject, MarioBonusDie } from '../domain/types';
import {
  EnigmaCloseAttempt,
  EnigmaConfigOverride,
  EnigmaFormat,
  EnigmaMediaPlan,
  EnigmaMediaStage,
  EnigmaStatus,
  validateConfigOverride,
  validateDateProgrammee,
  validateEnigmaStatus,
  validateSynonyms,
} from '../enigmas/format-interface';
import { motusFormat } from '../enigmas/formats/motus';
import { blindTestFormat, hasRealGuess } from '../enigmas/formats/blind-test';
import { getEnigmaFormat, requireEnigmaFormat } from '../enigmas/registry';
import { withGameLock } from '../game/transaction';
import { revokeMagicLinksInTransaction } from './magic-link';
import { assertMediaReferences } from './media';
import { gameNow } from '../utils/clock';
import { parisDateKey } from '../utils/time';
import config = require('../config');

const diceLabels: Record<BonusDieTier, string> = {
  gold: "Dé d'Or 🎲✨",
  silver: "Dé d'Argent 🥈",
  bronze: 'Dé de Bronze 🥉',
  chocolat: 'Dé en Chocolat 🍫',
};
function isBonusDieTier(value: unknown): value is BonusDieTier {
  return value === 'gold' || value === 'silver' || value === 'bronze' || value === 'chocolat';
}
function marioBonusDieFromTier(tier: BonusDieTier): MarioBonusDie | null {
  return tier === 'chocolat' ? null : tier;
}
export function diceLabel(trancheOrDie: string, planning: GamePlanning = DEFAULT_PLANNING): string {
  const die = isBonusDieTier(trancheOrDie) ? trancheOrDie : bonusDieForTranche(trancheOrDie, planning);
  return diceLabels[die] ?? 'aucun dé';
}
export { marioBonusDieLabel };

/** Reward bracket of an answer, from the Paris hour at which it was submitted and the active planning. */
export function rewardBracket(
  submittedAt: Date,
  rewards: readonly [number, number, number, number] = DEFAULT_SEASON_CONFIG.economy.enigmaRewards,
  planning: GamePlanning = DEFAULT_PLANNING,
): { tranche: string; pieces: number } {
  const { tranche, pieces } = scheduleRewardBracket(submittedAt, planning, rewards);
  return { tranche, pieces };
}

/** Resolve the effective 4-bracket reward tuple: per-enigma config_override > format default > season config. */
export function resolveEffectiveRewards(
  plateau: Plateau,
  enigme: Pick<Enigme, 'type' | 'config_override'> | null,
): readonly [number, number, number, number] {
  if (enigme?.config_override?.enigmaRewards) {
    return enigme.config_override.enigmaRewards;
  }
  const format = enigme ? getEnigmaFormat(enigme.type) : null;
  if (format?.defaultConfig.enigmaRewards) {
    return format.defaultConfig.enigmaRewards;
  }
  return resolveSeasonConfig(plateau).economy.enigmaRewards;
}

export interface FinishedEnigma {
  plateau: Plateau;
  activeEnigme: Enigme | null;
  notifyPlateauOpenIds: string[];
  attempts: EnigmaCloseAttempt[];
}

/**
 * Participation reward paid at close to players of a web enigma who started without finishing:
 * any Motus attempt counts; a blind test needs at least one typed answer (skips alone earn nothing).
 */
function webParticipationRule(enigme: Enigme): { reward: number; eligible: (attempts: readonly string[]) => boolean } | null {
  if (enigme.type === 'motus') {
    return { reward: motusFormat.validatePayload(enigme.payload).participationReward, eligible: () => true };
  }
  if (enigme.type === 'blind_test') {
    return { reward: blindTestFormat.validatePayload(enigme.payload).participationReward, eligible: hasRealGuess };
  }
  return null;
}

export async function finishEnigmaWithDetails(): Promise<FinishedEnigma | null> {
  return withGameLock('enigma', () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status !== 'active') return null;
    const now = gameNow();
    const planning = resolvePlanning(plateau);
    if (plateau.game_mode === 'ile_defis') {
      for (const winner of plateau.enigme_gagnants) {
        if (typeof winner.discord_id !== 'string' || typeof winner.tranche !== 'string') throw new Error('Gagnant d’énigme invalide');
        const die = isBonusDieTier(winner.bonus_de) ? winner.bonus_de : bonusDieForTranche(winner.tranche, planning);
        const joueur = await Joueur.findByPk(winner.discord_id, { transaction });
        if (joueur) {
          joueur.mode_data = { ...joueur.mode_data, bonus_de: die };
          await joueur.save({ transaction });
        }
      }
    } else if (resolveSeasonConfig(plateau).events.enigmaBonusDice) {
      let winnersUpdated = false;
      const syncedWinners: JsonObject[] = [];
      for (const winner of plateau.enigme_gagnants) {
        if (typeof winner.discord_id !== 'string' || typeof winner.tranche !== 'string') throw new Error('Gagnant d’énigme invalide');
        const die = isMarioBonusDie(winner.bonus_de)
          ? winner.bonus_de
          : marioBonusDieFromTier(bonusDieForTranche(winner.tranche, planning));
        if (!die) {
          syncedWinners.push(winner);
          continue;
        }
        const joueur = await Joueur.findByPk(winner.discord_id, { transaction });
        if (joueur && joueur.est_fantome) {
          if (winner.bonus_de !== undefined) {
            const cleaned = { ...winner };
            delete cleaned.bonus_de;
            syncedWinners.push(cleaned);
            winnersUpdated = true;
          } else {
            syncedWinners.push(winner);
          }
          continue;
        }
        if (joueur && joueur.de_bonus_enigme !== die) {
          joueur.de_bonus_enigme = die;
          await joueur.save({ transaction });
        }
        if (winner.bonus_de !== die) {
          syncedWinners.push({ ...winner, bonus_de: die });
          winnersUpdated = true;
        } else {
          syncedWinners.push(winner);
        }
      }
      if (winnersUpdated) plateau.enigme_gagnants = syncedWinners;
    }
    let activeEnigme: Enigme | null = null;
    const attempts: EnigmaCloseAttempt[] = [];
    if (plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined) {
      activeEnigme = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
      const participation = activeEnigme ? webParticipationRule(activeEnigme) : null;
      if (activeEnigme && participation) {
        const attemptRows = await EnigmaAttempt.findAll({
          where: { enigme_id: activeEnigme.id },
          transaction,
        });
        for (const row of attemptRows) {
          if (row.attempts.length > 0 && row.completed_at === null) {
            let reward = 0;
            if (plateau.game_mode !== 'ile_defis' && participation.reward > 0 && participation.eligible(row.attempts)) {
              const joueur = await Joueur.findByPk(row.discord_id, { transaction });
              if (joueur && !joueur.est_fantome) {
                reward = participation.reward;
                joueur.pieces += reward;
                await joueur.save({ transaction });
              }
            }
            row.reward_pieces = reward;
            row.completed_at = now;
            row.updated_at = now;
            await row.save({ transaction });
          }
          attempts.push({
            discord_id: row.discord_id,
            attempts: [...row.attempts],
            solved: row.solved,
            reward_pieces: row.reward_pieces,
            bonus_die: row.bonus_die,
            completed_at: row.completed_at,
          });
        }
      }
      if (activeEnigme && activeEnigme.statut === 'active') {
        activeEnigme.statut = 'terminee';
        await activeEnigme.save({ transaction });
      }
    }
    plateau.enigme_status = 'finished';
    plateau.fin_enigme_timestamp = null;
    await plateau.save({ transaction });
    await revokeMagicLinksInTransaction(transaction, { scope: ['motus', 'blind_test'] }, now);
    await Joueur.update({ a_le_droit_de_jouer: true }, { where: { est_fantome: false }, transaction });
    await Joueur.update({ a_le_droit_de_jouer: false }, { where: { est_fantome: true }, transaction });
    const notifyPlateauOpenIds = (await Joueur.findAll({
      attributes: ['discord_id'],
      where: { est_fantome: false, auto_remind_plateau_open: true },
      transaction,
    })).map(j => j.discord_id);
    return { plateau, activeEnigme, notifyPlateauOpenIds, attempts };
  }), true);
}

export async function finishEnigma(): Promise<Plateau | null> {
  const closed = await finishEnigmaWithDetails();
  return closed?.plateau ?? null;
}

export interface EnigmaInput {
  text: string;
  answer: string;
  hints: [string | null, string | null, string | null];
  synonyms?: string[];
  autoValidate?: boolean;
  authorId?: string | null;
  title?: string;
}
export interface ProgrammedEnigma { nextPublication: Date; nextPublicationLabel: string; enigmaId: number }

function deriveTitle(text: string, explicit?: string): string {
  const candidate = (explicit?.trim() || text.split('\n').find(line => line.trim())?.trim() || 'Énigme du jour');
  return candidate.slice(0, 120);
}

/** Program the next enigma according to the active planning. Persists a planifiee texte entry in the bank and mirrors on Plateau. */
export async function programEnigma(input: EnigmaInput, now: Date = gameNow()): Promise<ProgrammedEnigma> {
  if (!input.text.trim() || !input.answer.trim()) throw new GameRuleError('EMPTY', "L'énigme et sa réponse sont obligatoires.");
  const synonyms = validateSynonyms(input.synonyms ?? [], false);
  const autoValidate = input.autoValidate ?? false;
  const texteFormat = requireEnigmaFormat('texte');
  const payload = texteFormat.validatePayload({
    enonce: input.text,
    indices: input.hints,
    autoValidate,
  });
  const mirrored = texteFormat.extractMirror
    ? texteFormat.extractMirror(payload)
    : { text: input.text.trim(), hints: input.hints };

  return withGameLock('mj', () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') throw new GameRuleError('CLOSED', 'Aucune saison en cours : lance-la avec `/admin start` avant de programmer une énigme.');
    const planning = resolvePlanning(plateau);
    if (plateau.enigme_status === 'active') {
      throw new GameRuleError('ACTIVE', `Une énigme est en cours : attends sa clôture à ${formatHour(planning.enigma.closeHour)} avant d'en programmer une nouvelle.`);
    }
    const pub = nextPublication(now, planning);
    const targetDate = parisDateKey(pub.nextPublication);
    const title = deriveTitle(mirrored.text, input.title);
    const trimmedAnswer = input.answer.trim();

    let linked: Enigme | null = null;
    if (plateau.enigme_status === 'programmee' && plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined) {
      const existing = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
      if (existing && existing.statut === 'planifiee') {
        Object.assign(existing, {
          titre: title,
          type: 'texte',
          payload,
          reponse_principale: trimmedAnswer,
          synonymes_acceptes: synonyms,
          date_programmee: targetDate,
          auteur_id: input.authorId ?? existing.auteur_id,
        });
        await existing.save({ transaction });
        linked = existing;
      }
    }
    if (!linked) {
      linked = await Enigme.create({
        titre: title,
        type: 'texte',
        payload,
        reponse_principale: trimmedAnswer,
        synonymes_acceptes: synonyms,
        config_override: null,
        date_programmee: targetDate,
        statut: 'planifiee',
        auteur_id: input.authorId ?? null,
      }, { transaction });
    }

    const nextModeData = { ...plateau.mode_data };
    delete nextModeData.propositions_jugees;
    Object.assign(plateau, {
      active_enigme_id: linked.id,
      enigme_text: mirrored.text,
      enigme_reponse: trimmedAnswer,
      enigme_indice1: mirrored.hints[0],
      enigme_indice2: mirrored.hints[1],
      enigme_indice3: mirrored.hints[2],
      enigme_status: 'programmee',
      enigme_publiee: false,
      indice1_publie: false,
      indice2_publie: false,
      indice3_publie: false,
      enigme_gagnants: [],
      enigme_resolue: false,
      fin_enigme_timestamp: null,
      mode_data: nextModeData,
    });
    await plateau.save({ transaction });
    await Joueur.update({ a_trouve_enigme: false }, { where: {}, transaction });
    return { ...pub, enigmaId: linked.id };
  }));
}

export interface Validation { tranche: string; pieces: number; ileDice: string | null; marioBonusDie: MarioBonusDie | null; late: boolean }

function judgedProposals(plateau: Plateau): string[] {
  const raw = plateau.mode_data.propositions_jugees;
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

async function applyWinnerCredit(params: {
  plateau: Plateau;
  joueur: Joueur | null;
  userId: string;
  submittedAt: Date;
  activeEnigme: Enigme | null;
  proposalId?: string;
  transaction: Transaction;
}): Promise<Validation> {
  const { plateau, joueur, userId, submittedAt, activeEnigme, proposalId, transaction } = params;
  const judged = judgedProposals(plateau);
  if (proposalId && judged.includes(proposalId)) throw new GameRuleError('ALREADY', 'Cette proposition a déjà été traitée.');
  if (plateau.enigme_gagnants.some(g => g.discord_id === userId)) throw new GameRuleError('ALREADY', 'Cette réponse a déjà été validée.');
  const planning = resolvePlanning(plateau);
  const rewards = resolveEffectiveRewards(plateau, activeEnigme);
  const { tranche, pieces, bonusDie } = scheduleRewardBracket(submittedAt, planning, rewards);
  const ile = plateau.game_mode === 'ile_defis';
  const late = plateau.enigme_status === 'finished';
  const bonusDiceEnabled = !ile && resolveSeasonConfig(plateau).events.enigmaBonusDice;
  const candidateMarioDie = bonusDiceEnabled ? marioBonusDieFromTier(bonusDie) : null;
  const marioBonusDie: MarioBonusDie | null =
    joueur?.est_fantome
    || (late && (!joueur || !joueur.a_le_droit_de_jouer || joueur.a_joue_ce_tour))
      ? null
      : candidateMarioDie;
  const winner: JsonObject = ile
    ? { discord_id: userId, pieces: 0, tranche, bonus_de: bonusDie }
    : { discord_id: userId, pieces, tranche, ...(marioBonusDie ? { bonus_de: marioBonusDie } : {}) };
  plateau.enigme_gagnants = [...plateau.enigme_gagnants, winner];
  if (proposalId) plateau.mode_data = { ...plateau.mode_data, propositions_jugees: [...judged, proposalId] };
  await plateau.save({ transaction });
  if (joueur) {
    if (ile) {
      joueur.mode_data = { ...joueur.mode_data, bonus_de: bonusDie };
    } else {
      joueur.pieces += pieces;
      if (marioBonusDie) joueur.de_bonus_enigme = marioBonusDie;
    }
    joueur.a_trouve_enigme = true;
    joueur.stat_enigmes_trouvees += 1;
    await joueur.save({ transaction });
  }
  return { tranche, pieces, ileDice: ile ? bonusDie : null, marioBonusDie, late };
}

/** MJ accepts an answer. A second validation of the same player or DM message is refused, so a double click never pays twice. */
export async function validateAnswer(userId: string, submittedAt: Date, proposalId?: string): Promise<Validation> {
  return withGameLock('mj', () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || (plateau.enigme_status !== 'active' && plateau.enigme_status !== 'finished')) throw new GameRuleError('INACTIVE', "L'énigme n'est pas active.");
    const activeEnigme = plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined
      ? await Enigme.findByPk(plateau.active_enigme_id, { transaction })
      : null;
    const joueur = await Joueur.findByPk(userId, { transaction });
    return applyWinnerCredit({ plateau, joueur, userId, submittedAt, activeEnigme, proposalId, transaction });
  }));
}

/** MJ rejects a proposal (and optionally removes 1 coin for spam). Idempotent per DM proposalId. */
export async function rejectProposal(userId: string, spam: boolean, proposalId?: string): Promise<void> {
  return withGameLock('mj', () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (plateau && proposalId) {
      const judged = judgedProposals(plateau);
      if (judged.includes(proposalId)) throw new GameRuleError('ALREADY', 'Cette proposition a déjà été traitée.');
      plateau.mode_data = { ...plateau.mode_data, propositions_jugees: [...judged, proposalId] };
      await plateau.save({ transaction });
    }
    if (!spam) return;
    const joueur = await Joueur.findByPk(userId, { transaction });
    if (joueur && joueur.pieces > 0) {
      joueur.pieces -= 1;
      await joueur.save({ transaction });
    }
  }));
}

/** Non-compliant proposal: the participation coin is taken back (idempotent when proposalId is supplied). */
export async function penalizeProposal(userId: string, proposalId?: string): Promise<void> {
  return rejectProposal(userId, true, proposalId);
}

export interface Guess {
  coinGranted: boolean;
  autoRemind: boolean;
  previousLastGuess: Date | null;
  autoValidated: Validation | null;
}
const COOLDOWN_MS = 30 * 60_000;
export function guessCooldownRemaining(lastGuess: Date | null, now: Date): number {
  if (!lastGuess) return 0;
  return Math.max(0, Math.ceil((COOLDOWN_MS - (now.getTime() - new Date(lastGuess).getTime())) / 60_000));
}

/** Record a /deviner attempt: cooldown, max 3 participation coins per day, and optional atomic auto-validation. */
export async function recordGuess(
  userId: string,
  now: Date,
  guessText?: string,
): Promise<Guess & { remainingMinutes: number }> {
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const [joueur] = await Joueur.findOrCreate({ where: { discord_id: userId }, transaction });
    if (joueur.est_fantome) throw new GameRuleError('GHOST', '👻 Tu es en mode fantôme ! Utilise la commande `/jouer` pour te débloquer avant de pouvoir deviner.');
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') throw new GameRuleError('CLOSED', '🏆 La saison est terminée ! Le vainqueur a été couronné et les énigmes sont closes.');
    if (plateau.enigme_status === 'programmee') {
      const { nextPublicationLabel } = nextPublication(now, resolvePlanning(plateau));
      throw new GameRuleError('NOT_YET', `⏳ L'énigme n'est pas encore publiée ! Reviens **${nextPublicationLabel}** pour tenter ta chance.`);
    }
    if (plateau.enigme_status !== 'active') throw new GameRuleError('FINISHED', "L'énigme du jour est déjà terminée !");
    const activeEnigme = plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined
      ? await Enigme.findByPk(plateau.active_enigme_id, { transaction })
      : null;
    const format = activeEnigme ? getEnigmaFormat(activeEnigme.type) : null;
    if (format?.uiMode === 'web') {
      throw new GameRuleError('WEB_ENIGMA', "🌐 L'énigme du jour se joue sur la WebApp ! Utilise le lien publié dans le salon énigme.");
    }
    if (joueur.a_trouve_enigme) throw new GameRuleError('FOUND', "🎉 Tu as déjà trouvé la bonne réponse aujourd'hui ! Tu ne peux plus deviner.");
    const remainingMinutes = guessCooldownRemaining(joueur.last_deviner_time, now);
    if (remainingMinutes > 0) {
      return {
        coinGranted: false,
        remainingMinutes,
        autoRemind: joueur.auto_remind_guess,
        previousLastGuess: joueur.last_deviner_time,
        autoValidated: null,
      };
    }
    const previousLastGuess = joueur.last_deviner_time;
    const coinGranted = joueur.guess_du_jour < 3;
    if (coinGranted) { joueur.pieces += 1; joueur.guess_du_jour += 1; }
    joueur.last_deviner_time = now;

    if (guessText !== undefined && activeEnigme && format?.evaluateGuess) {
      const evaluation = format.evaluateGuess(guessText, {
        payload: activeEnigme.payload,
        reponse_principale: activeEnigme.reponse_principale,
        synonymes_acceptes: activeEnigme.synonymes_acceptes,
      });
      if (evaluation.autoValidated) {
        const autoValidated = await applyWinnerCredit({
          plateau,
          joueur,
          userId,
          submittedAt: now,
          activeEnigme,
          transaction,
        });
        return {
          coinGranted,
          remainingMinutes: 0,
          autoRemind: joueur.auto_remind_guess,
          previousLastGuess,
          autoValidated,
        };
      }
    }

    await joueur.save({ transaction });
    return {
      coinGranted,
      remainingMinutes: 0,
      autoRemind: joueur.auto_remind_guess,
      previousLastGuess,
      autoValidated: null,
    };
  }));
}

/** Undo a committed guess if the DM to the MJ could not be delivered so the player is not locked out for 30 minutes. */
export async function rollbackFailedGuess(userId: string, coinGranted: boolean, previousLastGuess: Date | null): Promise<void> {
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const joueur = await Joueur.findByPk(userId, { transaction });
    if (!joueur) return;
    joueur.last_deviner_time = previousLastGuess;
    if (coinGranted) {
      joueur.pieces = Math.max(0, joueur.pieces - 1);
      joueur.guess_du_jour = Math.max(0, joueur.guess_du_jour - 1);
    }
    await joueur.save({ transaction });
  }), true);
}

/**
 * Media plan of a stored enigma for a stage. The payload is re-validated; a corrupted payload
 * never blocks the (text) publication: it is logged and published without media.
 */
export function enigmaMediaPlan(
  format: EnigmaFormat<JsonObject>,
  rawPayload: unknown,
  stage: EnigmaMediaStage,
): EnigmaMediaPlan | null {
  if (!format.mediaPlan) return null;
  try {
    return format.mediaPlan(format.validatePayload(rawPayload), stage);
  } catch (error) {
    console.warn(`[WARN] Payload d'énigme invalide, publication (${stage}) sans média :`, error);
    return null;
  }
}

function payloadMediaIds(format: EnigmaFormat<JsonObject>, rawPayload: unknown): string[] {
  if (!format.mediaReferences) return [];
  try {
    return format.mediaReferences(format.validatePayload(rawPayload)).map(ref => ref.id);
  } catch (error) {
    // A previous payload that no longer validates grants no "already attached" media.
    console.warn('[WARN] Payload précédent invalide : aucun média considéré comme déjà joint.', error);
    return [];
  }
}

/**
 * Whether a media file is referenced by an enigma authored by `authorId` (back-office preview:
 * a Concepteur must see the image the MJ attached to their own proposal).
 */
export async function isMediaAttachedToAuthoredEnigma(mediaId: string, authorId: string): Promise<boolean> {
  const rows = await Enigme.findAll({ where: { auteur_id: authorId } });
  return rows.some(row => {
    const format = getEnigmaFormat(row.type);
    return format ? payloadMediaIds(format, row.payload).includes(mediaId) : false;
  });
}

export interface BankEnigmaInput {
  titre: string;
  type?: string;
  payload: JsonObject;
  reponse_principale: string;
  synonymes_acceptes?: string[];
  config_override?: EnigmaConfigOverride | null;
  date_programmee?: string | null;
  statut?: EnigmaStatus;
  auteur_id?: string | null;
  /** Who attaches the payload media (Concepteurs may only reference their own uploads). */
  mediaActor?: EnigmaMutationActor | null;
}

/** Add a new enigma into the polymorphic bank under the MJ lock. */
export async function addEnigmaToBank(input: BankEnigmaInput): Promise<Enigme> {
  const type = input.type ?? 'texte';
  const format = requireEnigmaFormat(type);
  const payload = format.validatePayload(input.payload);
  const titre = input.titre.trim();
  const rawReponse = input.reponse_principale.trim();
  if (!titre || !rawReponse) {
    throw new GameRuleError('EMPTY', "Le titre et la réponse principale de l'énigme sont obligatoires.");
  }
  const reponsePrincipale = format.validateAnswer ? format.validateAnswer(rawReponse, payload) : rawReponse;
  const statut = validateEnigmaStatus(input.statut ?? (input.date_programmee ? 'planifiee' : 'en_stock'), false);
  if (statut === 'active' || statut === 'terminee') {
    throw new GameRuleError('ENIGMA_STATUS', 'Une nouvelle énigme ne peut être créée qu’en statut brouillon, en_stock ou planifiee.');
  }
  const dateProgrammee = validateDateProgrammee(input.date_programmee ?? null, false);
  if (statut === 'planifiee' && !dateProgrammee) {
    throw new GameRuleError('ENIGMA_DATE', 'Une énigme planifiée doit avoir une date_programmee (YYYY-MM-DD).');
  }
  const synonyms = validateSynonyms(input.synonymes_acceptes ?? [], false);
  const configOverride = validateConfigOverride(input.config_override ?? null, false);

  return withGameLock('mj', () => sequelize.transaction(async transaction => {
    await assertMediaReferences(format.mediaReferences?.(payload) ?? [], { actor: input.mediaActor ?? null, transaction });
    return Enigme.create({
      titre: titre.slice(0, 120),
      type,
      payload,
      reponse_principale: reponsePrincipale,
      synonymes_acceptes: synonyms,
      config_override: configOverride,
      date_programmee: dateProgrammee,
      statut,
      auteur_id: input.auteur_id ?? null,
    }, { transaction });
  }));
}

export interface EnigmaMutationActor {
  role: 'mj' | 'concepteur';
  discordId: string;
}

/** Delete an enigma from the bank (refuses deleting the currently active enigma; enforces Concepteur scope atomically). */
export async function deleteEnigmaFromBank(id: number, actor?: EnigmaMutationActor): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new GameRuleError('ENIGMA_ID', "Identifiant d'énigme invalide.");
  }
  return withGameLock('mj', () => sequelize.transaction(async transaction => {
    const enigme = await Enigme.findByPk(id, { transaction });
    if (!enigme) throw new GameRuleError('NOT_FOUND', `Énigme #${id} introuvable dans la banque.`);
    if (actor?.role === 'concepteur') {
      if (enigme.auteur_id !== actor.discordId || enigme.statut !== 'brouillon') {
        throw new GameRuleError('FORBIDDEN', 'Un concepteur ne peut supprimer que ses propres brouillons.');
      }
    }
    if (enigme.statut === 'active') {
      throw new GameRuleError('ACTIVE', "Impossible de supprimer l'énigme actuellement active.");
    }
    const plateau = await Plateau.findByPk(1, { transaction });
    if (plateau && plateau.active_enigme_id === id) {
      plateau.active_enigme_id = null;
      if (plateau.enigme_status === 'programmee') {
        Object.assign(plateau, {
          enigme_status: 'finished',
          enigme_text: null,
          enigme_reponse: null,
          enigme_indice1: null,
          enigme_indice2: null,
          enigme_indice3: null,
        });
      }
      await plateau.save({ transaction });
    }
    await EnigmaAttempt.destroy({ where: { enigme_id: id }, transaction });
    await enigme.destroy({ transaction });
  }));
}

export interface EnigmaBankItemSummary {
  id: number;
  titre: string;
  type: string;
  statut: EnigmaStatus;
  date_programmee: string | null;
}

export interface EnigmaBankSummary {
  enStock: number;
  planifiees: number;
  expiredPlanifiees: number;
  brouillons: number;
  actives: number;
  terminees: number;
  available: number;
  threshold: number;
  isLow: boolean;
  upcoming: EnigmaBankItemSummary[];
}

const MAX_BANK_UPCOMING = 15;

/** Read-only summary of the enigma bank (never exposes secret answers or synonyms). */
export async function getEnigmaBankSummary(
  threshold: number = config.seuilStockAlerte,
  now: Date = gameNow(),
): Promise<EnigmaBankSummary> {
  const todayKey = parisDateKey(now);
  const [enStock, planifiees, expiredPlanifiees, brouillons, actives, terminees, plannedRows] = await Promise.all([
    Enigme.count({ where: { statut: 'en_stock' } }),
    Enigme.count({ where: { statut: 'planifiee', date_programmee: { [Op.gte]: todayKey } } }),
    Enigme.count({ where: { statut: 'planifiee', date_programmee: { [Op.lt]: todayKey } } }),
    Enigme.count({ where: { statut: 'brouillon' } }),
    Enigme.count({ where: { statut: 'active' } }),
    Enigme.count({ where: { statut: 'terminee' } }),
    Enigme.findAll({
      attributes: ['id', 'titre', 'type', 'statut', 'date_programmee'],
      where: { statut: 'planifiee', date_programmee: { [Op.gte]: todayKey } },
      order: [['date_programmee', 'ASC'], ['id', 'ASC']],
      limit: MAX_BANK_UPCOMING,
    }),
  ]);

  const remainingSlots = MAX_BANK_UPCOMING - plannedRows.length;
  const stockRows = remainingSlots > 0
    ? await Enigme.findAll({
        attributes: ['id', 'titre', 'type', 'statut', 'date_programmee'],
        where: { statut: 'en_stock' },
        order: [['id', 'ASC']],
        limit: remainingSlots,
      })
    : [];

  const upcoming: EnigmaBankItemSummary[] = [...plannedRows, ...stockRows].map(row => ({
    id: row.id,
    titre: row.titre,
    type: row.type,
    statut: row.statut,
    date_programmee: row.date_programmee,
  }));

  const available = enStock + planifiees;
  return {
    enStock,
    planifiees,
    expiredPlanifiees,
    brouillons,
    actives,
    terminees,
    available,
    threshold,
    isLow: available <= threshold,
    upcoming,
  };
}

/** Count remaining available enigmas (en_stock + planifiee for today or later), inside a transaction when given. */
export async function countAvailableBankEnigmas(
  transaction: Transaction | undefined,
  todayKey: string = parisDateKey(gameNow()),
): Promise<number> {
  return Enigme.count({
    where: {
      [Op.or]: [
        { statut: 'en_stock' },
        { statut: 'planifiee', date_programmee: { [Op.gte]: todayKey } },
      ],
    },
    transaction,
  });
}

export interface BankEnigmaRecord {
  id: number;
  titre: string;
  type: string;
  payload: JsonObject;
  reponse_principale: string;
  synonymes_acceptes: string[];
  config_override: EnigmaConfigOverride | null;
  date_programmee: string | null;
  statut: EnigmaStatus;
  auteur_id: string | null;
}

function toBankRecord(row: Enigme): BankEnigmaRecord {
  return {
    id: row.id,
    titre: row.titre,
    type: row.type,
    payload: structuredClone(row.payload),
    reponse_principale: row.reponse_principale,
    synonymes_acceptes: [...row.synonymes_acceptes],
    config_override: row.config_override ? structuredClone(row.config_override) : null,
    date_programmee: row.date_programmee,
    statut: row.statut,
    auteur_id: row.auteur_id,
  };
}

export interface ListBankEnigmasFilter {
  statut?: EnigmaStatus;
  type?: string;
  auteurId?: string;
}

/** List enigmas from the bank for the back-office (caller enforces MJ vs Concepteur scope). */
export async function listBankEnigmas(filter: ListBankEnigmasFilter = {}): Promise<BankEnigmaRecord[]> {
  const where: Record<string, unknown> = {};
  if (filter.statut) where.statut = validateEnigmaStatus(filter.statut, false);
  if (filter.type) where.type = filter.type;
  if (filter.auteurId) where.auteur_id = filter.auteurId;
  const rows = await Enigme.findAll({
    where,
    order: [['date_programmee', 'ASC'], ['id', 'DESC']],
  });
  return rows.map(toBankRecord);
}

/** Fetch one enigma from the bank by id. */
export async function getBankEnigma(id: number): Promise<BankEnigmaRecord | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = await Enigme.findByPk(id);
  return row ? toBankRecord(row) : null;
}

export interface UpdateBankEnigmaInput {
  titre?: string;
  type?: string;
  payload?: JsonObject;
  reponse_principale?: string;
  synonymes_acceptes?: string[];
  config_override?: EnigmaConfigOverride | null;
  date_programmee?: string | null;
  statut?: EnigmaStatus;
}

/** Update an existing bank enigma atomically under the global MJ lock (refuses mutating active or finished enigmas; enforces Concepteur scope atomically). */
export async function updateBankEnigma(
  id: number,
  patch: UpdateBankEnigmaInput,
  actor?: EnigmaMutationActor,
): Promise<BankEnigmaRecord> {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new GameRuleError('ENIGMA_ID', "Identifiant d'énigme invalide.");
  }
  return withGameLock('mj', () => sequelize.transaction(async transaction => {
    const row = await Enigme.findByPk(id, { transaction });
    if (!row) throw new GameRuleError('NOT_FOUND', `Énigme #${id} introuvable dans la banque.`);
    if (actor?.role === 'concepteur') {
      if (row.auteur_id !== actor.discordId) {
        throw new GameRuleError('FORBIDDEN', 'Tu ne peux modifier que tes propres propositions.');
      }
      if (row.statut !== 'brouillon' && row.statut !== 'en_stock') {
        throw new GameRuleError('FORBIDDEN', 'Cette proposition est déjà programmée ou publiée et ne peut plus être modifiée.');
      }
      if (patch.statut !== undefined && patch.statut !== 'brouillon' && patch.statut !== 'en_stock') {
        throw new GameRuleError('FORBIDDEN', 'Un concepteur ne peut enregistrer qu’en statut brouillon ou en_stock.');
      }
      if (patch.date_programmee !== undefined && patch.date_programmee !== null && patch.date_programmee !== '') {
        throw new GameRuleError('FORBIDDEN', 'Seul le Maître du Jeu peut programmer une date.');
      }
    }
    if (row.statut === 'active' || row.statut === 'terminee') {
      throw new GameRuleError('ACTIVE', 'Impossible de modifier une énigme active ou déjà terminée.');
    }

    const nextType = patch.type ?? row.type;
    const format = requireEnigmaFormat(nextType);
    const nextPayload = patch.payload !== undefined
      ? format.validatePayload(patch.payload)
      : format.validatePayload(row.payload);
    const previousFormat = getEnigmaFormat(row.type);
    await assertMediaReferences(format.mediaReferences?.(nextPayload) ?? [], {
      actor: actor ?? null,
      alreadyAttached: previousFormat ? payloadMediaIds(previousFormat, row.payload) : [],
      transaction,
    });

    const nextTitre = patch.titre !== undefined ? patch.titre.trim() : row.titre;
    const rawNextAnswer = patch.reponse_principale !== undefined ? patch.reponse_principale.trim() : row.reponse_principale;
    if (!nextTitre || !rawNextAnswer) {
      throw new GameRuleError('EMPTY', "Le titre et la réponse principale de l'énigme sont obligatoires.");
    }
    const nextAnswer = format.validateAnswer ? format.validateAnswer(rawNextAnswer, nextPayload) : rawNextAnswer;

    const nextStatut = patch.statut !== undefined ? validateEnigmaStatus(patch.statut, false) : row.statut;
    if (nextStatut === 'active' || nextStatut === 'terminee') {
      throw new GameRuleError('ENIGMA_STATUS', 'Seuls les statuts brouillon, en_stock et planifiee sont autorisés à l’édition.');
    }

    const rawDate = patch.date_programmee !== undefined ? patch.date_programmee : row.date_programmee;
    const nextDate = nextStatut === 'planifiee'
      ? validateDateProgrammee(rawDate, false)
      : (patch.date_programmee !== undefined ? validateDateProgrammee(patch.date_programmee, false) : null);
    if (nextStatut === 'planifiee' && !nextDate) {
      throw new GameRuleError('ENIGMA_DATE', 'Une énigme planifiée doit avoir une date_programmee (YYYY-MM-DD).');
    }

    const nextSynonyms = patch.synonymes_acceptes !== undefined
      ? validateSynonyms(patch.synonymes_acceptes, false)
      : row.synonymes_acceptes;
    const nextOverride = patch.config_override !== undefined
      ? validateConfigOverride(patch.config_override, false)
      : row.config_override;

    Object.assign(row, {
      titre: nextTitre.slice(0, 120),
      type: nextType,
      payload: nextPayload,
      reponse_principale: nextAnswer,
      synonymes_acceptes: nextSynonyms,
      config_override: nextOverride,
      date_programmee: nextStatut === 'planifiee' ? nextDate : null,
      statut: nextStatut,
    });
    await row.save({ transaction });
    return toBankRecord(row);
  }));
}
