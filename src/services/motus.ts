import { Enigme, EnigmaAttempt, Joueur, Plateau, sequelize } from '../db/models';
import { resolvePlanning } from '../domain/schedule';
import { GameRuleError, JsonObject } from '../domain/types';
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
import {
  CreatedMagicLink,
  MagicLinkError,
  ResolvedMagicLink,
  createMagicLinkTokenInTransaction,
  revokeMagicLinksInTransaction,
} from './magic-link';
import {
  WebPlayerMeta,
  bonusDieLabelFor,
  consumePlayToken,
  creditParticipation,
  creditWebEnigmaWin,
  currentBracketInfo,
  formatEnigmaTargetId,
  lockPlayToken,
  parseEnigmaTargetId,
} from './web-enigma';
import config = require('../config');

export type MotusPlayerMeta = WebPlayerMeta;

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

export function formatMotusTargetId(enigmaId: number): string {
  return formatEnigmaTargetId(enigmaId);
}

export function parseMotusTargetId(targetId: string): number {
  return parseEnigmaTargetId(targetId, 'motus', 'Motus');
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
  const bracket = currentBracketInfo(plateau, now);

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
    bonusDieLabel: bonusDieLabelFor(plateau.game_mode, bonusDie),
    winnerRank,
    completedAt: attemptRow?.completed_at ? new Date(attemptRow.completed_at).toISOString() : null,
    // Anti-cheat: secret word is NEVER sent while the game is still active & incomplete.
    secretWord: completed ? secret : null,
    expiresAt: session.expiresAt,
    closeHour: planning.enigma.closeHour,
    gameMode: plateau.game_mode,
    bonusDiceEnabled: bracket.bonusDiceEnabled,
    currentBracketTranche: bracket.tranche,
    currentBracketBonusDie: bracket.bonusDie,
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
    const tokenRow = await lockPlayToken(session, now, transaction);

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

    let rewardPieces = 0;
    let bonusDie: string | null = null;

    if (completed) {
      const rawReward = resolveMotusReward(payload, solved, nextAttempts.length);
      if (solved) {
        ({ rewardPieces, bonusDie } = await creditWebEnigmaWin({ plateau, joueur, reward: rawReward, now, transaction }));
      } else {
        rewardPieces = await creditParticipation(plateau, joueur, rawReward, transaction);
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
      await consumePlayToken(tokenRow, now, transaction);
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
