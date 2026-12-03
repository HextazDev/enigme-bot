import { Op } from 'sequelize';
import { Enigme, EnigmaAttempt, Joueur, MagicLinkToken, Plateau, sequelize } from '../db/models';
import { isMarioBonusDie, marioBonusDieLabel } from '../domain/dice';
import { BonusDieTier, resolvePlanning, rewardBracket as scheduleRewardBracket } from '../domain/schedule';
import { resolveSeasonConfig } from '../domain/season-config';
import { GameRuleError, JsonObject, MarioBonusDie } from '../domain/types';
import {
  MotusEnigmaPayload,
  MotusLetterStatus,
  evaluateMotusGuess,
  motusFormat,
  normalizeMotusWord,
  resolveMotusReward,
} from '../enigmas/formats/motus';
import { withGameLock } from '../game/transaction';
import { gameNow } from '../utils/clock';
import { parisTodayAt } from '../utils/time';
import { diceLabel } from './enigma';
import {
  CreatedMagicLink,
  MagicLinkError,
  ResolvedMagicLink,
  createMagicLinkTokenInTransaction,
  revokeMagicLinksInTransaction,
} from './magic-link';
import config = require('../config');

export interface MotusPlayerMeta {
  username: string;
  avatarUrl: string | null;
}

export interface MotusEvaluatedAttempt extends JsonObject {
  word: string;
  statuses: MotusLetterStatus[];
}

export interface MotusPlayState extends JsonObject {
  enigmaId: number;
  titre: string;
  wordLength: number;
  firstLetter: string | null;
  revealFirstLetter: boolean;
  maxAttempts: number;
  rewardsByAttempt: number[];
  participationReward: number;
  attempts: MotusEvaluatedAttempt[];
  solved: boolean;
  completed: boolean;
  rewardPieces: number;
  bonusDie: string | null;
  bonusDieLabel: string | null;
  winnerRank: number | null;
  completedAt: string | null;
  secretWord: string | null;
  expiresAt: string;
  closeHour: number;
  gameMode: string;
  bonusDiceEnabled: boolean;
  currentBracketTranche: string;
  currentBracketBonusDie: string | null;
  serverTime: string;
  player: {
    discordId: string;
    username: string;
    avatarUrl: string | null;
  };
}

export type MotusMagicLinkIssueResult =
  | {
      kind: 'link';
      link: CreatedMagicLink;
      closeHour: number;
      attemptsUsed: number;
      maxAttempts: number;
    }
  | {
      kind: 'already_completed';
      solved: boolean;
      attemptsUsed: number;
      maxAttempts: number;
      rewardPieces: number;
      bonusDie: string | null;
      gameMode: string;
      closeHour: number;
    };

function marioBonusDieFromTier(tier: BonusDieTier): MarioBonusDie | null {
  return tier === 'chocolat' ? null : tier;
}

export function formatMotusTargetId(enigmaId: number): string {
  return `enigma-${enigmaId}`;
}

export function parseMotusTargetId(targetId: string): number {
  const match = /^(?:enigma-)?(\d+)$/.exec(targetId.trim());
  if (!match) {
    throw new MagicLinkError('INVALID', 401, 'Cible Motus invalide.', 'motus');
  }
  const id = Number(match[1]);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new MagicLinkError('INVALID', 401, 'Cible Motus invalide.', 'motus');
  }
  return id;
}

function buildBonusDieLabel(gameMode: string, bonusDie: string | null): string | null {
  if (!bonusDie) return null;
  if (gameMode === 'ile_defis') return diceLabel(bonusDie);
  return isMarioBonusDie(bonusDie) ? marioBonusDieLabel(bonusDie) : null;
}

function buildMotusState(params: {
  session: ResolvedMagicLink;
  plateau: Plateau;
  enigme: Enigme;
  payload: MotusEnigmaPayload;
  attemptRow: EnigmaAttempt | null;
  now: Date;
  playerMeta?: MotusPlayerMeta;
}): MotusPlayState {
  const { session, plateau, enigme, payload, attemptRow, now, playerMeta } = params;
  const secret = normalizeMotusWord(enigme.reponse_principale);
  if (!secret) {
    throw new GameRuleError('MOTUS_SECRET', 'Mot secret Motus invalide en base.');
  }
  const planning = resolvePlanning(plateau);
  const seasonConfig = resolveSeasonConfig(plateau);
  const ile = plateau.game_mode === 'ile_defis';
  const bonusDiceEnabled = ile || seasonConfig.events.enigmaBonusDice;
  const currentBracket = scheduleRewardBracket(now, planning);
  const currentBracketBonusDie = ile
    ? currentBracket.bonusDie
    : (seasonConfig.events.enigmaBonusDice ? marioBonusDieFromTier(currentBracket.bonusDie) : null);

  const rawAttempts = attemptRow?.attempts ?? [];
  const evaluated: MotusEvaluatedAttempt[] = rawAttempts.map(word => {
    const res = evaluateMotusGuess(secret, word);
    return { word: res.normalizedGuess, statuses: res.statuses };
  });

  const solved = Boolean(attemptRow?.solved);
  const completed = Boolean(attemptRow?.completed_at) || solved || evaluated.length >= payload.maxAttempts;
  const rewardPieces = attemptRow?.reward_pieces ?? 0;
  const bonusDie = attemptRow?.bonus_die ?? null;

  let winnerRank: number | null = null;
  if (solved) {
    const idx = plateau.enigme_gagnants.findIndex(g => g.discord_id === session.discordId);
    winnerRank = idx >= 0 ? idx + 1 : null;
  }

  return {
    enigmaId: enigme.id,
    titre: enigme.titre,
    wordLength: secret.length,
    firstLetter: payload.revealFirstLetter ? secret[0]! : null,
    revealFirstLetter: payload.revealFirstLetter,
    maxAttempts: payload.maxAttempts,
    rewardsByAttempt: [...payload.rewardsByAttempt],
    participationReward: payload.participationReward,
    attempts: evaluated,
    solved,
    completed,
    rewardPieces,
    bonusDie,
    bonusDieLabel: buildBonusDieLabel(plateau.game_mode, bonusDie),
    winnerRank,
    completedAt: attemptRow?.completed_at ? new Date(attemptRow.completed_at).toISOString() : null,
    // Anti-cheat: secret word is NEVER sent while the game is still active & incomplete.
    secretWord: completed ? secret : null,
    expiresAt: session.expiresAt,
    closeHour: planning.enigma.closeHour,
    gameMode: plateau.game_mode,
    bonusDiceEnabled,
    currentBracketTranche: currentBracket.tranche,
    currentBracketBonusDie,
    serverTime: now.toISOString(),
    player: {
      discordId: session.discordId,
      username: playerMeta?.username ?? `Joueur ${session.discordId.slice(-4)}`,
      avatarUrl: playerMeta?.avatarUrl ?? null,
    },
  };
}

/** Read-only Motus play state for a resolved magic-link session (strictly spoiler-free while in progress). */
export async function getMotusPlayState(
  session: ResolvedMagicLink,
  now: Date = gameNow(),
  playerMeta?: MotusPlayerMeta,
): Promise<MotusPlayState> {
  if (session.scope !== 'motus') {
    throw new MagicLinkError('SCOPE', 403, "Ce lien magique n'est pas un lien Motus.", session.scope);
  }
  const enigmaId = parseMotusTargetId(session.targetId);
  const [plateau, enigme, attemptRow] = await Promise.all([
    Plateau.findByPk(1),
    Enigme.findByPk(enigmaId),
    EnigmaAttempt.findOne({ where: { enigme_id: enigmaId, discord_id: session.discordId } }),
  ]);

  if (!plateau || plateau.enigme_status !== 'active' || plateau.active_enigme_id !== enigmaId) {
    throw new MagicLinkError('REVOKED', 410, 'Ce Motus a été clôturé.', 'motus');
  }
  if (!enigme || enigme.type !== 'motus') {
    throw new MagicLinkError('REVOKED', 410, 'Énigme Motus introuvable ou clôturée.', 'motus');
  }
  const payload = motusFormat.validatePayload(enigme.payload);
  return buildMotusState({ session, plateau, enigme, payload, attemptRow, now, playerMeta });
}

/**
 * Submit a Motus guess atomically under the global game lock and a single SQL transaction.
 * Rejects invalid words/lengths/duplicates without consuming an attempt.
 * Credits coins & bonus die once on completion and closes the magic-link token.
 */
export async function submitMotusGuess(
  session: ResolvedMagicLink,
  rawWord: string,
  now: Date = gameNow(),
  playerMeta?: MotusPlayerMeta,
): Promise<MotusPlayState> {
  if (session.scope !== 'motus') {
    throw new MagicLinkError('SCOPE', 403, "Ce lien magique n'est pas un lien Motus.", session.scope);
  }
  const enigmaId = parseMotusTargetId(session.targetId);

  return withGameLock(session.discordId, () => sequelize.transaction(async transaction => {
    // Re-verify the magic-link token atomically inside the lock & transaction
    const tokenRow = await MagicLinkToken.findByPk(session.id, { transaction });
    if (!tokenRow) {
      throw new MagicLinkError('INVALID', 401, 'Lien de jeu introuvable ou invalide.', 'motus');
    }
    if (tokenRow.revoked_at !== null) {
      throw new MagicLinkError('REVOKED', 410, 'Ce lien personnel a été clôturé.', 'motus');
    }
    if (tokenRow.used_at !== null) {
      throw new MagicLinkError('USED', 410, 'Ce lien personnel a déjà été utilisé pour cette partie.', 'motus');
    }
    if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
      throw new MagicLinkError('EXPIRED', 410, 'Ce lien personnel a expiré.', 'motus');
    }

    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') {
      throw new MagicLinkError('SEASON_ENDED', 410, 'La saison est terminée : ce lien ne fonctionne plus.', 'motus');
    }
    if (plateau.enigme_status !== 'active' || plateau.active_enigme_id !== enigmaId) {
      throw new MagicLinkError('REVOKED', 410, 'Ce Motus a été clôturé.', 'motus');
    }

    const enigme = await Enigme.findByPk(enigmaId, { transaction });
    if (!enigme || enigme.type !== 'motus') {
      throw new MagicLinkError('REVOKED', 410, 'Énigme Motus introuvable ou clôturée.', 'motus');
    }
    const payload = motusFormat.validatePayload(enigme.payload);
    const secret = normalizeMotusWord(enigme.reponse_principale);
    if (!secret) {
      throw new GameRuleError('MOTUS_SECRET', 'Mot secret Motus invalide en base.');
    }

    const [joueur] = await Joueur.findOrCreate({ where: { discord_id: session.discordId }, transaction });
    if (joueur.est_fantome) {
      throw new MagicLinkError('GHOST', 403, 'Tu es en mode fantôme : utilise /jouer sur Discord pour te débloquer.', 'motus');
    }

    let attemptRow = await EnigmaAttempt.findOne({
      where: { enigme_id: enigmaId, discord_id: session.discordId },
      transaction,
    });
    const existingAttempts = attemptRow?.attempts ?? [];
    if (attemptRow?.completed_at || attemptRow?.solved || existingAttempts.length >= payload.maxAttempts) {
      throw new GameRuleError('ALREADY', 'Tu as déjà terminé le Motus du jour !');
    }

    // Validate guess BEFORE consuming an attempt
    const evaluation = evaluateMotusGuess(secret, rawWord);
    if (payload.revealFirstLetter && evaluation.normalizedGuess[0] !== secret[0]) {
      throw new GameRuleError('MOTUS_FIRST_LETTER', `Le mot doit commencer par la lettre ${secret[0]!}.`);
    }
    if (existingAttempts.includes(evaluation.normalizedGuess)) {
      throw new GameRuleError('MOTUS_DUPLICATE', 'Tu as déjà proposé ce mot !');
    }

    const nextAttempts = [...existingAttempts, evaluation.normalizedGuess];
    const solved = evaluation.solved;
    const completed = solved || nextAttempts.length >= payload.maxAttempts;

    const planning = resolvePlanning(plateau);
    const seasonConfig = resolveSeasonConfig(plateau);
    const ile = plateau.game_mode === 'ile_defis';

    let rewardPieces = 0;
    let bonusDie: string | null = null;

    if (completed) {
      const rawReward = resolveMotusReward(payload, solved, nextAttempts.length);
      if (solved) {
        const bracket = scheduleRewardBracket(now, planning);
        if (ile) {
          bonusDie = bracket.bonusDie;
          joueur.mode_data = { ...joueur.mode_data, bonus_de: bonusDie };
        } else {
          rewardPieces = rawReward;
          joueur.pieces += rewardPieces;
          if (seasonConfig.events.enigmaBonusDice) {
            const marioDie = marioBonusDieFromTier(bracket.bonusDie);
            if (marioDie) {
              bonusDie = marioDie;
              joueur.de_bonus_enigme = marioDie;
            }
          }
        }
        joueur.a_trouve_enigme = true;
        joueur.stat_enigmes_trouvees += 1;
        await joueur.save({ transaction });

        if (!plateau.enigme_gagnants.some(g => g.discord_id === session.discordId)) {
          const winner: JsonObject = ile
            ? { discord_id: session.discordId, pieces: 0, tranche: bracket.tranche, bonus_de: bonusDie }
            : {
                discord_id: session.discordId,
                pieces: rewardPieces,
                tranche: bracket.tranche,
                ...(bonusDie ? { bonus_de: bonusDie } : {}),
              };
          plateau.enigme_gagnants = [...plateau.enigme_gagnants, winner];
          await plateau.save({ transaction });
        }
      } else if (!ile && rawReward > 0) {
        rewardPieces = rawReward;
        joueur.pieces += rewardPieces;
        await joueur.save({ transaction });
      }
    }

    if (!attemptRow) {
      attemptRow = await EnigmaAttempt.create({
        enigme_id: enigmaId,
        discord_id: session.discordId,
        attempts: nextAttempts,
        solved,
        reward_pieces: rewardPieces,
        bonus_die: bonusDie,
        completed_at: completed ? now : null,
        created_at: now,
        updated_at: now,
      }, { transaction });
    } else {
      attemptRow.attempts = nextAttempts;
      attemptRow.solved = solved;
      attemptRow.reward_pieces = rewardPieces;
      attemptRow.bonus_die = bonusDie;
      attemptRow.completed_at = completed ? now : null;
      attemptRow.updated_at = now;
      await attemptRow.save({ transaction });
    }

    if (completed) {
      tokenRow.used_at = now;
      await tokenRow.save({ transaction });
      // Revoke any other lingering tokens for this player & Motus target
      await MagicLinkToken.update(
        { revoked_at: now },
        {
          where: {
            id: { [Op.ne]: tokenRow.id },
            discord_id: session.discordId,
            scope: 'motus',
            target_id: session.targetId,
            revoked_at: { [Op.is]: null },
          },
          transaction,
        },
      );
    }

    return buildMotusState({ session, plateau, enigme, payload, attemptRow, now, playerMeta });
  }));
}

/**
 * Issue (or rotate) a personal 1-click Motus magic link for a Discord player.
 * If the player already completed today's Motus, returns their personal recap without creating a new link.
 */
export async function createMotusMagicLinkForPlayer(
  discordId: string,
  now: Date = gameNow(),
): Promise<MotusMagicLinkIssueResult> {
  return withGameLock(discordId, () => sequelize.transaction(async transaction => {
    const [joueur] = await Joueur.findOrCreate({ where: { discord_id: discordId }, transaction });
    if (joueur.est_fantome) {
      throw new GameRuleError(
        'GHOST',
        '👻 Tu es en mode fantôme ! Utilise la commande `/jouer` pour te débloquer avant de pouvoir jouer au Motus.',
      );
    }

    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') {
      throw new GameRuleError('CLOSED', '🏆 La saison est terminée ! Le Motus est clos.');
    }
    if (plateau.enigme_status !== 'active' || plateau.active_enigme_id === null || plateau.active_enigme_id === undefined) {
      throw new GameRuleError('FINISHED', "Le Motus du jour n'est plus actif !");
    }

    const activeEnigme = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
    if (!activeEnigme || activeEnigme.type !== 'motus') {
      throw new GameRuleError('INACTIVE', "L'énigme active n'est pas un Motus.");
    }

    const payload = motusFormat.validatePayload(activeEnigme.payload);
    const planning = resolvePlanning(plateau);
    const existing = await EnigmaAttempt.findOne({
      where: { enigme_id: activeEnigme.id, discord_id: discordId },
      transaction,
    });

    if (existing && (existing.completed_at !== null || existing.solved || existing.attempts.length >= payload.maxAttempts)) {
      return {
        kind: 'already_completed',
        solved: existing.solved,
        attemptsUsed: existing.attempts.length,
        maxAttempts: payload.maxAttempts,
        rewardPieces: existing.reward_pieces,
        bonusDie: existing.bonus_die,
        gameMode: plateau.game_mode,
        closeHour: planning.enigma.closeHour,
      };
    }

    if (!config.webPublicUrl.trim()) {
      throw new GameRuleError(
        'WEB_UNAVAILABLE',
        "La WebApp n'est pas configurée sur cette instance (WEB_PUBLIC_URL manquant). Contacte le Maître du Jeu.",
      );
    }

    const closeTs = plateau.fin_enigme_timestamp
      ? Number(plateau.fin_enigme_timestamp)
      : parisTodayAt(planning.enigma.closeHour, now);
    if (!Number.isFinite(closeTs) || closeTs <= now.getTime()) {
      throw new GameRuleError('FINISHED', 'Le Motus du jour est terminé !');
    }

    const targetId = formatMotusTargetId(activeEnigme.id);
    await revokeMagicLinksInTransaction(transaction, { scope: 'motus', targetId, discordId }, now);
    const link = await createMagicLinkTokenInTransaction(transaction, {
      discordId,
      scope: 'motus',
      targetId,
      expiresAt: new Date(closeTs),
      now,
    });

    return {
      kind: 'link',
      link,
      closeHour: planning.enigma.closeHour,
      attemptsUsed: existing?.attempts.length ?? 0,
      maxAttempts: payload.maxAttempts,
    };
  }));
}
