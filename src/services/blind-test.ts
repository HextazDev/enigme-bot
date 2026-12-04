import type { ReadStream } from 'node:fs';
import { Enigme, EnigmaAttempt, EnigmaAudioMime, Joueur, Plateau, sequelize } from '../db/models';
import { resolvePlanning } from '../domain/schedule';
import { GameRuleError, JsonObject } from '../domain/types';
import {
  BLIND_TEST_SKIP,
  BLIND_TEST_STAGES,
  BlindTestPayload,
  MAX_BLIND_TEST_ANSWER_LENGTH,
  blindTestFormat,
  hasRealGuess,
  matchBlindTestAnswer,
} from '../enigmas/formats/blind-test';
import { normalizeAnswer } from '../enigmas/formats/texte';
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
import { isAudioMime, openMediaStream } from './media';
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

/**
 * Blind test play rules (#51). `enigma_attempts.attempts` holds one entry per stage played: the raw answer
 * typed, or BLIND_TEST_SKIP for a skipped stage. The unlocked stage is therefore `attempts.length + 1`;
 * the game ends on a correct answer or once every stage has been played.
 */

export interface BlindTestStageState extends JsonObject {
  stage: number;
  durationSeconds: number;
  reward: number;
  unlocked: boolean;
  guess: string | null;
  skipped: boolean;
  correct: boolean;
}

export interface BlindTestPlayState extends JsonObject {
  enigmaId: number;
  titre: string;
  stages: BlindTestStageState[];
  /** Stage the player is on (1-based), null once the game is over. */
  currentStage: number | null;
  solved: boolean;
  solvedStage: number | null;
  completed: boolean;
  rewardPieces: number;
  participationReward: number;
  bonusDie: string | null;
  bonusDieLabel: string | null;
  winnerRank: number | null;
  /** Revealed only once the player's game is over. */
  answer: string | null;
  expiresAt: string;
  closeHour: number;
  gameMode: string;
  bonusDiceEnabled: boolean;
  currentBracketTranche: string;
  currentBracketBonusDie: string | null;
  serverTime: string;
  player: { discordId: string; username: string; avatarUrl: string | null };
}

/** `stage` is the stage the player is answering (1-based): an action aimed at a stage already played is STALE. */
export type BlindTestAction = { action: 'guess'; stage: number; answer: string } | { action: 'skip'; stage: number };

export type BlindTestMagicLinkIssueResult =
  | { kind: 'link'; link: CreatedMagicLink; closeHour: number; currentStage: number; durations: number[] }
  | {
      kind: 'already_completed';
      solved: boolean;
      solvedStage: number | null;
      solvedSeconds: number | null;
      rewardPieces: number;
      bonusDie: string | null;
      gameMode: string;
      closeHour: number;
    };

function assertScope(session: ResolvedMagicLink): number {
  if (session.scope !== 'blind_test') {
    throw new MagicLinkError('SCOPE', 403, "Ce lien magique n'est pas un lien Blind Test.", session.scope);
  }
  return parseEnigmaTargetId(session.targetId, 'blind_test', 'Blind Test');
}

function closedError(): MagicLinkError {
  return new MagicLinkError('REVOKED', 410, 'Ce Blind Test a été clôturé.', 'blind_test');
}

function assertActive(plateau: Plateau | null, enigme: Enigme | null, enigmaId: number): asserts enigme is Enigme {
  if (!plateau || plateau.enigme_status === 'season_ended') {
    throw new MagicLinkError('SEASON_ENDED', 410, 'La saison est terminée : ce lien ne fonctionne plus.', 'blind_test');
  }
  if (plateau.enigme_status !== 'active' || plateau.active_enigme_id !== enigmaId) throw closedError();
  if (!enigme || enigme.type !== 'blind_test') throw closedError();
}

function isCompleted(row: EnigmaAttempt | null): boolean {
  return Boolean(row && (row.completed_at !== null || row.solved || row.attempts.length >= BLIND_TEST_STAGES));
}

function buildState(params: {
  session: ResolvedMagicLink;
  plateau: Plateau;
  enigme: Enigme;
  payload: BlindTestPayload;
  attemptRow: EnigmaAttempt | null;
  now: Date;
  playerMeta?: WebPlayerMeta;
}): BlindTestPlayState {
  const { session, plateau, enigme, payload, attemptRow, now, playerMeta } = params;
  const played = attemptRow?.attempts ?? [];
  const solved = Boolean(attemptRow?.solved);
  const completed = isCompleted(attemptRow);
  const bonusDie = attemptRow?.bonus_die ?? null;
  const bracket = currentBracketInfo(plateau, now);
  const winnerIdx = solved ? plateau.enigme_gagnants.findIndex(g => g.discord_id === session.discordId) : -1;
  return {
    enigmaId: enigme.id,
    titre: enigme.titre,
    stages: payload.durations.map((durationSeconds, idx) => {
      const entry = played[idx];
      return {
        stage: idx + 1,
        durationSeconds,
        reward: payload.rewardsByStage[idx]!,
        unlocked: idx <= played.length && (idx < played.length || !completed),
        guess: entry !== undefined && entry !== BLIND_TEST_SKIP ? entry : null,
        skipped: entry === BLIND_TEST_SKIP,
        correct: solved && idx === played.length - 1,
      };
    }),
    currentStage: completed ? null : played.length + 1,
    solved,
    solvedStage: solved ? played.length : null,
    completed,
    rewardPieces: attemptRow?.reward_pieces ?? 0,
    participationReward: payload.participationReward,
    bonusDie,
    bonusDieLabel: bonusDieLabelFor(plateau.game_mode, bonusDie),
    winnerRank: winnerIdx >= 0 ? winnerIdx + 1 : null,
    // Anti-spoil: the answer is sent only once this player's game is over.
    answer: completed ? enigme.reponse_principale : null,
    expiresAt: session.expiresAt,
    closeHour: resolvePlanning(plateau).enigma.closeHour,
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

/** Read-only, spoiler-free play state of a resolved blind test session. */
export async function getBlindTestPlayState(
  session: ResolvedMagicLink,
  now: Date = gameNow(),
  playerMeta?: WebPlayerMeta,
): Promise<BlindTestPlayState> {
  const enigmaId = assertScope(session);
  const [plateau, enigme, attemptRow] = await Promise.all([
    Plateau.findByPk(1),
    Enigme.findByPk(enigmaId),
    EnigmaAttempt.findOne({ where: { enigme_id: enigmaId, discord_id: session.discordId } }),
  ]);
  assertActive(plateau, enigme, enigmaId);
  const payload = blindTestFormat.validatePayload(enigme.payload);
  return buildState({ session, plateau: plateau!, enigme, payload, attemptRow, now, playerMeta });
}

function parseAction(raw: unknown): BlindTestAction {
  if (!raw || typeof raw !== 'object') throw new GameRuleError('BLIND_ACTION', 'Action de Blind Test invalide.');
  const body = raw as Record<string, unknown>;
  if (body.action !== 'skip' && body.action !== 'guess') {
    throw new GameRuleError('BLIND_ACTION', 'Action de Blind Test inconnue (guess ou skip).');
  }
  const stage = body.stage;
  if (typeof stage !== 'number' || !Number.isSafeInteger(stage) || stage < 1 || stage > BLIND_TEST_STAGES) {
    throw new GameRuleError('BLIND_ACTION', 'Palier de Blind Test manquant ou invalide.');
  }
  if (body.action === 'skip') return { action: 'skip', stage };
  const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
  if (!normalizeAnswer(answer)) throw new GameRuleError('BLIND_EMPTY', 'Écris une réponse avant de valider.');
  if (answer.length > MAX_BLIND_TEST_ANSWER_LENGTH) {
    throw new GameRuleError('BLIND_EMPTY', `Ta réponse ne doit pas dépasser ${MAX_BLIND_TEST_ANSWER_LENGTH} caractères.`);
  }
  return { action: 'guess', stage, answer };
}

/**
 * Play the current stage (answer or skip) under the game lock and one SQL transaction.
 * Invalid, empty or repeated answers, and actions aimed at another stage (STALE), are refused without
 * consuming the stage. Coins / bonus die are credited once when the game ends, and the magic link is consumed.
 */
export async function submitBlindTestAction(
  session: ResolvedMagicLink,
  rawAction: unknown,
  now: Date = gameNow(),
  playerMeta?: WebPlayerMeta,
): Promise<BlindTestPlayState> {
  const enigmaId = assertScope(session);
  const action = parseAction(rawAction);

  return withGameLock(session.discordId, () => sequelize.transaction(async transaction => {
    const tokenRow = await lockPlayToken(session, now, transaction);
    const plateau = await Plateau.findByPk(1, { transaction });
    const enigme = await Enigme.findByPk(enigmaId, { transaction });
    assertActive(plateau, enigme, enigmaId);
    const payload = blindTestFormat.validatePayload(enigme.payload);

    const [joueur] = await Joueur.findOrCreate({ where: { discord_id: session.discordId }, transaction });
    if (joueur.est_fantome) {
      throw new MagicLinkError('GHOST', 403, 'Tu es en mode fantôme : utilise /jouer sur Discord pour te débloquer.', 'blind_test');
    }

    let attemptRow = await EnigmaAttempt.findOne({ where: { enigme_id: enigmaId, discord_id: session.discordId }, transaction });
    if (isCompleted(attemptRow)) throw new GameRuleError('ALREADY', 'Tu as déjà terminé le Blind Test du jour !');
    const played = attemptRow?.attempts ?? [];
    // Re-read under the lock: a double tap or a second tab must not play (and lose) the next stage unheard.
    if (action.stage !== played.length + 1) {
      throw new GameRuleError('STALE', 'Ce palier a déjà été joué : recharge la page pour reprendre ta partie.');
    }

    let entry = BLIND_TEST_SKIP;
    let solved = false;
    if (action.action === 'guess') {
      const normalized = normalizeAnswer(action.answer);
      if (played.some(previous => previous !== BLIND_TEST_SKIP && normalizeAnswer(previous) === normalized)) {
        throw new GameRuleError('BLIND_DUPLICATE', 'Tu as déjà proposé cette réponse !');
      }
      entry = action.answer;
      solved = matchBlindTestAnswer(action.answer, [enigme.reponse_principale, ...enigme.synonymes_acceptes]);
    }

    const nextPlayed = [...played, entry];
    const completed = solved || nextPlayed.length >= BLIND_TEST_STAGES;
    let rewardPieces = 0;
    let bonusDie: string | null = null;
    if (solved) {
      const reward = payload.rewardsByStage[nextPlayed.length - 1]!;
      ({ rewardPieces, bonusDie } = await creditWebEnigmaWin({ plateau: plateau!, joueur, reward, now, transaction }));
    } else if (completed && hasRealGuess(nextPlayed)) {
      rewardPieces = await creditParticipation(plateau!, joueur, payload.participationReward, transaction);
    }

    if (!attemptRow) {
      attemptRow = await EnigmaAttempt.create({
        enigme_id: enigmaId,
        discord_id: session.discordId,
        attempts: nextPlayed,
        solved,
        reward_pieces: rewardPieces,
        bonus_die: bonusDie,
        completed_at: completed ? now : null,
        created_at: now,
        updated_at: now,
      }, { transaction });
    } else {
      attemptRow.attempts = nextPlayed;
      attemptRow.solved = solved;
      attemptRow.reward_pieces = rewardPieces;
      attemptRow.bonus_die = bonusDie;
      attemptRow.completed_at = completed ? now : null;
      attemptRow.updated_at = now;
      await attemptRow.save({ transaction });
    }
    if (completed) await consumePlayToken(tokenRow, now, transaction);

    return buildState({ session, plateau: plateau!, enigme, payload, attemptRow, now, playerMeta });
  }));
}

/**
 * Clip of a stage (1-based) for a resolved session. A stage the player has not unlocked yet answers
 * 403 STAGE_LOCKED: the 5 s clip cannot be fetched by editing the URL during the 1 s stage.
 */
export async function openBlindTestClip(
  session: ResolvedMagicLink,
  stage: number,
): Promise<{ mime: EnigmaAudioMime; size: number; stream: ReadStream }> {
  const enigmaId = assertScope(session);
  if (!Number.isSafeInteger(stage) || stage < 1 || stage > BLIND_TEST_STAGES) {
    throw new GameRuleError('BLIND_STAGE', 'Palier de Blind Test invalide.');
  }
  const [plateau, enigme, attemptRow] = await Promise.all([
    Plateau.findByPk(1),
    Enigme.findByPk(enigmaId),
    EnigmaAttempt.findOne({ where: { enigme_id: enigmaId, discord_id: session.discordId } }),
  ]);
  assertActive(plateau, enigme, enigmaId);
  const payload = blindTestFormat.validatePayload(enigme.payload);
  const unlocked = Math.min((attemptRow?.attempts.length ?? 0) + 1, BLIND_TEST_STAGES);
  if (stage > unlocked) {
    throw new GameRuleError('STAGE_LOCKED', 'Ce palier n’est pas encore débloqué : réponds ou passe le palier en cours.');
  }
  const opened = await openMediaStream(payload.clips[stage - 1]!);
  if (!opened || !isAudioMime(opened.mime)) {
    opened?.stream.destroy();
    console.warn(`[WARN] Blind test ${enigmaId} : extrait du palier ${stage} introuvable.`);
    throw new GameRuleError('NOT_FOUND', 'Extrait audio indisponible : préviens le Maître du Jeu.');
  }
  // Streamed by the caller: a clip is never held whole in memory (AUD-PERF-01).
  return { mime: opened.mime, size: opened.size, stream: opened.stream };
}

/** Issue (or rotate) the personal blind test link; a player who already finished gets their recap instead. */
export async function createBlindTestMagicLinkForPlayer(
  discordId: string,
  now: Date = gameNow(),
): Promise<BlindTestMagicLinkIssueResult> {
  return withGameLock(discordId, () => sequelize.transaction(async transaction => {
    const [joueur] = await Joueur.findOrCreate({ where: { discord_id: discordId }, transaction });
    if (joueur.est_fantome) {
      throw new GameRuleError('GHOST', '👻 Tu es en mode fantôme ! Utilise la commande `/jouer` pour te débloquer avant de jouer au Blind Test.');
    }
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') throw new GameRuleError('CLOSED', '🏆 La saison est terminée ! Le Blind Test est clos.');
    if (plateau.enigme_status !== 'active' || plateau.active_enigme_id === null || plateau.active_enigme_id === undefined) {
      throw new GameRuleError('FINISHED', "Le Blind Test du jour n'est plus actif !");
    }
    const enigme = await Enigme.findByPk(plateau.active_enigme_id, { transaction });
    if (!enigme || enigme.type !== 'blind_test') throw new GameRuleError('INACTIVE', "L'énigme active n'est pas un Blind Test.");
    const payload = blindTestFormat.validatePayload(enigme.payload);
    const planning = resolvePlanning(plateau);
    const existing = await EnigmaAttempt.findOne({ where: { enigme_id: enigme.id, discord_id: discordId }, transaction });

    if (existing && isCompleted(existing)) {
      const solvedStage = existing.solved ? existing.attempts.length : null;
      return {
        kind: 'already_completed',
        solved: existing.solved,
        solvedStage,
        solvedSeconds: solvedStage ? payload.durations[solvedStage - 1] ?? null : null,
        rewardPieces: existing.reward_pieces,
        bonusDie: existing.bonus_die,
        gameMode: plateau.game_mode,
        closeHour: planning.enigma.closeHour,
      };
    }
    if (!config.webPublicUrl.trim()) {
      throw new GameRuleError('WEB_UNAVAILABLE', "La WebApp n'est pas configurée sur cette instance (WEB_PUBLIC_URL manquant). Contacte le Maître du Jeu.");
    }
    const closeTs = plateau.fin_enigme_timestamp ? Number(plateau.fin_enigme_timestamp) : parisTodayAt(planning.enigma.closeHour, now);
    if (!Number.isFinite(closeTs) || closeTs <= now.getTime()) throw new GameRuleError('FINISHED', 'Le Blind Test du jour est terminé !');

    const targetId = formatEnigmaTargetId(enigme.id);
    await revokeMagicLinksInTransaction(transaction, { scope: 'blind_test', targetId, discordId }, now);
    const link = await createMagicLinkTokenInTransaction(transaction, {
      discordId, scope: 'blind_test', targetId, expiresAt: new Date(closeTs), now,
    });
    return {
      kind: 'link',
      link,
      closeHour: planning.enigma.closeHour,
      currentStage: (existing?.attempts.length ?? 0) + 1,
      durations: [...payload.durations],
    };
  }));
}
