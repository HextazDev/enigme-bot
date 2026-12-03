import { Op, Transaction } from 'sequelize';
import { BoardDuel, BoardDuelMinigameId, Joueur, Plateau, QuizQuestion, QuizRun, QuizSession, sequelize } from '../db/models';
import { marioPending } from '../domain/persisted';
import { SeasonConfig, resolveSeasonConfig } from '../domain/season-config';
import { DuelOrigin, GameRuleError, MarioDuelPending, MAX_DUEL_CANDIDATES, Random, isDuelPending, newToken, pick } from '../domain/types';
import { withGameLock } from '../game/transaction';
import {
  DUEL_MINIGAMES,
  DiceDuelRoll,
  DuelPayout,
  DuelRunView,
  DuelSettlementVerdict,
  QUIZ_1V1_ID,
  deadlineVerdict,
  defaultStake,
  duelPayout,
  eligibleOpponents,
  quizVerdict,
  rollDiceDuel,
  sameSpaceDuelActive,
  stakeCap,
  validateStake,
} from '../gamemodes/mario_party/duels';
import { DEFAULT_QUIZ_DUEL_CONFIG, QuizDuelConfig, pickQuestionIds, validateQuizDuelConfig } from '../saturday/events/quiz-duel-config';
import { gameNow } from '../utils/clock';
import { createMagicLinkTokenInTransaction, revokeMagicLinksInTransaction } from './magic-link';
import { getNextSaturdayPlan } from './saturday';

/** Board space type that starts a duel against any eligible player (#74). Not placed on `night_sky`. */
export const DUEL_SPACE_TYPE = 'Duel';
/** Magic links of a board duel live this long at most; the end-of-turn settlement revokes them anyway. */
export const DUEL_LINK_TTL_MS = 24 * 3600_000;

export interface DuelSummary {
  id: number;
  tour: number;
  challengerId: string;
  opponentId: string;
  minigameId: BoardDuelMinigameId;
  stake: number;
  pot: number;
  quizSessionId: number | null;
}
export interface DuelResolution {
  duel: DuelSummary;
  verdict: DuelSettlementVerdict;
  reason: 'quiz' | 'dice' | 'deadline';
  payout: DuelPayout;
  challengerCoins: number | null;
  opponentCoins: number | null;
  runs: { challenger: DuelRunView | null; opponent: DuelRunView | null } | null;
}
export type DuelStart =
  | { mode: 'quiz'; duel: DuelSummary; origin: DuelOrigin; questionCount: number }
  | { mode: 'dice'; duel: DuelSummary; origin: DuelOrigin; dice: DiceDuelRoll; resolution: DuelResolution; fallback: DuelBankFallback };
/** Why a duel fell back to dice: `reserved` questions are kept for the next Saturday Grand Quiz; `alert` once per turn. */
export interface DuelBankFallback { available: number; required: number; reserved: number; alert: boolean }
/** Result of a duel set-up step: a new choice to make, a started duel, or nothing (no eligible opponent / no coins). */
export type DuelStep =
  | { kind: 'pending'; pending: MarioDuelPending; challengerId: string }
  | { kind: 'started'; start: DuelStart }
  | { kind: 'skipped'; origin: DuelOrigin; challengerId: string; reason: DuelSkipReason };
export type DuelSkipReason = 'no_opponent' | 'no_coins' | 'busy';

export interface DuelOptions { random?: Random; now?: Date }
interface Ctx { random: Random; now: Date }
const withDefaults = (options: DuelOptions): Ctx => ({ random: options.random ?? Math.random, now: options.now ?? gameNow() });

function summarize(duel: BoardDuel): DuelSummary {
  return {
    id: duel.id,
    tour: duel.tour,
    challengerId: duel.challenger_id,
    opponentId: duel.opponent_id,
    minigameId: duel.minigame_id,
    stake: duel.stake,
    pot: duel.pot,
    quizSessionId: duel.quiz_session_id ?? null,
  };
}
function runView(run: QuizRun | null | undefined): DuelRunView | null {
  if (!run) return null;
  return { score: run.score, totalTimeMs: run.total_time_ms, answeredCount: run.answers.length, completed: run.completed };
}
/** Duel rows keep a real timestamp, comparable with `tour_snapshots.timestamp` for `undoTurn` (never a game rule). */
const auditNow = () => new Date();

/** Config snapshot of a 1v1 quiz: Grand Quiz timer, no podium nor per-answer reward (the pot is the prize). */
export function duelQuizConfig(cfg: SeasonConfig): QuizDuelConfig {
  return validateQuizDuelConfig({
    questionCount: cfg.duel.quizQuestionCount,
    timePerQuestionSec: DEFAULT_QUIZ_DUEL_CONFIG.timePerQuestionSec,
    theme: null,
    rankingRewards: [{ pieces: 0, etoiles: 0 }, { pieces: 0, etoiles: 0 }, { pieces: 0, etoiles: 0 }],
    piecesPerCorrectAnswer: 0,
  });
}

/** Questions kept in stock for the next Saturday when it is a Grand Quiz: a board duel never starves it. */
function saturdayQuizReserve(plateau: Plateau): number {
  const plan = getNextSaturdayPlan(plateau);
  return plan.event.id === 'quiz_duel' ? validateQuizDuelConfig(plan.config).questionCount : 0;
}

/** True the first time in this turn (the MJ is alerted once per turn about the QCM bank), recorded in the board. */
async function takeBankAlert(plateau: Plateau, transaction: Transaction): Promise<boolean> {
  if (plateau.mode_data.duel_bank_alert_tour === plateau.tour) return false;
  plateau.mode_data = { ...plateau.mode_data, duel_bank_alert_tour: plateau.tour };
  await plateau.save({ transaction });
  return true;
}

/** Why a challenger cannot duel: no coin, already in an open duel, or nobody eligible. */
function skipReason(joueur: Joueur, busy: ReadonlySet<string>): DuelSkipReason {
  if (joueur.pieces <= 0) return 'no_coins';
  return busy.has(joueur.discord_id) ? 'busy' : 'no_opponent';
}

/** Players engaged in an open duel: one open duel at a time per player. */
export async function busyDuelists(transaction: Transaction): Promise<Set<string>> {
  const open = await BoardDuel.findAll({ attributes: ['challenger_id', 'opponent_id'], where: { status: 'open' }, transaction });
  return new Set(open.flatMap(d => [d.challenger_id, d.opponent_id]));
}

async function loadPlayersWith(joueur: Joueur, transaction: Transaction): Promise<Joueur[]> {
  return (await Joueur.findAll({ transaction })).map(p => (p.discord_id === joueur.discord_id ? joueur : p));
}

type DuelSetup = MarioDuelPending extends infer P ? (P extends MarioDuelPending ? Omit<P, 'case' | 'token'> : never) : never;
function pendingFor(joueur: Joueur, ctx: Ctx, setup: DuelSetup): MarioDuelPending {
  return { ...setup, case: joueur.position, token: newToken(ctx.random) } as MarioDuelPending;
}

/** Next step once the opponent is known: stake (same space) or mini-game (Duel space, only when there is a real choice). */
async function afterTarget(joueur: Joueur, plateau: Plateau, origin: DuelOrigin, opponentId: string, transaction: Transaction, ctx: Ctx): Promise<DuelStep> {
  if (origin === 'same_space') {
    const pending = pendingFor(joueur, ctx, { type: 'duel_pick_stake', origin, opponentId });
    joueur.action_en_attente = pending;
    await joueur.save({ transaction });
    return { kind: 'pending', pending, challengerId: joueur.discord_id };
  }
  const games = DUEL_MINIGAMES.choices().map(g => g.id);
  if (games.length > 1) {
    const pending = pendingFor(joueur, ctx, { type: 'duel_pick_game', origin, opponentId, games });
    joueur.action_en_attente = pending;
    await joueur.save({ transaction });
    return { kind: 'pending', pending, challengerId: joueur.discord_id };
  }
  const only = games[0];
  if (!only) throw new Error('Aucun mini-jeu de duel enregistré');
  return startDuel(joueur, plateau, origin, opponentId, only, null, transaction, ctx);
}

/**
 * Called by the turn engine once a landing is settled (no choice left, no step left).
 * A `Duel` space always offers a duel; a shared space does only in the Dernière Ligne Droite with `sameSpaceDuel`.
 */
export async function planDuelAfterLanding(joueur: Joueur, plateau: Plateau, caseType: string, transaction: Transaction, options: DuelOptions = {}): Promise<DuelStep | null> {
  const ctx = withDefaults(options);
  if (plateau.game_mode !== 'mario_party' || joueur.action_en_attente !== null || joueur.cases_restantes > 0) return null;
  const cfg = resolveSeasonConfig(plateau);
  const origin: DuelOrigin | null = caseType === DUEL_SPACE_TYPE ? 'duel_space' : sameSpaceDuelActive(cfg, plateau.tour) ? 'same_space' : null;
  if (!origin) return null;
  const players = await loadPlayersWith(joueur, transaction);
  const busy = await busyDuelists(transaction);
  const candidates = eligibleOpponents(joueur, players, busy, origin === 'same_space' ? joueur.position : null)
    .sort((a, b) => b.pieces - a.pieces || a.discord_id.localeCompare(b.discord_id))
    .slice(0, MAX_DUEL_CANDIDATES);
  if (!candidates.length) {
    if (origin === 'same_space') return null;
    return { kind: 'skipped', origin, challengerId: joueur.discord_id, reason: skipReason(joueur, busy) };
  }
  const only = candidates.length === 1 ? candidates[0] : undefined;
  if (only) return afterTarget(joueur, plateau, origin, only.discord_id, transaction, ctx);
  const pending = pendingFor(joueur, ctx, { type: 'duel_pick_target', origin, candidates: candidates.map(c => c.discord_id) });
  joueur.action_en_attente = pending;
  await joueur.save({ transaction });
  return { kind: 'pending', pending, challengerId: joueur.discord_id };
}

/**
 * Atomic escrow: both stakes leave the players in this transaction (cap re-read here), then the mini-game starts.
 * `requestedStake === null` applies the default stake. An invalid requested stake throws (the choice stays pending).
 */
async function startDuel(joueur: Joueur, plateau: Plateau, origin: DuelOrigin, opponentId: string, minigameId: string,
  requestedStake: number | null, transaction: Transaction, ctx: Ctx): Promise<DuelStep> {
  const cfg = resolveSeasonConfig(plateau);
  if (minigameId !== QUIZ_1V1_ID || !DUEL_MINIGAMES.get(minigameId)) throw new GameRuleError('DUEL_GAME', 'Mini-jeu de duel inconnu.');
  const opponent = await Joueur.findByPk(opponentId, { transaction });
  const busy = await busyDuelists(transaction);
  if (!opponent || eligibleOpponents(joueur, [opponent], busy, null).length === 0) {
    joueur.action_en_attente = null;
    await joueur.save({ transaction });
    return { kind: 'skipped', origin, challengerId: joueur.discord_id, reason: skipReason(joueur, busy) };
  }
  const cap = stakeCap(joueur.pieces, opponent.pieces);
  const stake = requestedStake === null ? defaultStake(cfg, plateau.tour, cap) : validateStake(requestedStake, cap);
  joueur.pieces -= stake;
  opponent.pieces -= stake;
  joueur.action_en_attente = null;
  await joueur.save({ transaction });
  await opponent.save({ transaction });

  const quiz = duelQuizConfig(cfg);
  const reserved = saturdayQuizReserve(plateau);
  const available = await QuizQuestion.findAll({ attributes: ['id'], where: { statut: 'en_stock' }, order: [['id', 'ASC']], transaction });
  const enoughQuestions = available.length >= quiz.questionCount + reserved;
  const duel = await BoardDuel.create({
    tour: plateau.tour,
    challenger_id: joueur.discord_id,
    opponent_id: opponent.discord_id,
    minigame_id: enoughQuestions ? 'quiz_1v1' : 'dice_1v1',
    stake,
    pot: stake * 2,
    status: 'open',
    created_at: auditNow(),
  }, { transaction });

  if (!enoughQuestions) {
    const dice = rollDiceDuel(ctx.random);
    const resolution = await applyResolution(duel, dice.verdict, 'dice', null, transaction, ctx.now, { challenger: joueur, opponent });
    const fallback = { available: available.length, required: quiz.questionCount, reserved, alert: await takeBankAlert(plateau, transaction) };
    return { kind: 'started', start: { mode: 'dice', duel: summarize(duel), origin, dice, resolution, fallback } };
  }
  const questionIds = pickQuestionIds(available.map(q => q.id), quiz.questionCount, ctx.random);
  // Drawn questions leave the stock like on Saturday: their answers are revealed to both players.
  await QuizQuestion.update({ statut: 'archivee' }, { where: { id: { [Op.in]: questionIds } }, transaction });
  const session = await QuizSession.create({
    context_type: 'board_duel',
    context_key: `duel:${duel.id}`,
    question_ids: questionIds,
    config_snapshot: structuredClone(quiz),
    status: 'open',
    created_at: ctx.now,
  }, { transaction });
  duel.quiz_session_id = session.id;
  await duel.save({ transaction });
  return { kind: 'started', start: { mode: 'quiz', duel: summarize(duel), origin, questionCount: quiz.questionCount } };
}

/** Pay the pot out (winner, or each stake back), then close the duel and its quiz session. */
async function applyResolution(duel: BoardDuel, verdict: DuelSettlementVerdict, reason: DuelResolution['reason'],
  runs: DuelResolution['runs'], transaction: Transaction, now: Date, loaded: { challenger?: Joueur; opponent?: Joueur } = {}): Promise<DuelResolution> {
  const payout = duelPayout(verdict, duel.stake);
  const challenger = loaded.challenger ?? await Joueur.findByPk(duel.challenger_id, { transaction });
  const opponent = loaded.opponent ?? await Joueur.findByPk(duel.opponent_id, { transaction });
  if (challenger && payout.challenger) {
    challenger.pieces += payout.challenger;
    await challenger.save({ transaction });
  }
  if (opponent && payout.opponent) {
    opponent.pieces += payout.opponent;
    await opponent.save({ transaction });
  }
  duel.status = 'resolved';
  duel.winner_id = payout.winner === 'challenger' ? duel.challenger_id : payout.winner === 'opponent' ? duel.opponent_id : null;
  duel.resolved_at = auditNow();
  await duel.save({ transaction });
  // Links stay valid (read-only verdict page): the closed session refuses any further action.
  await closeDuelSession(duel, 'closed', transaction, now, false);
  return {
    duel: summarize(duel),
    verdict,
    reason,
    payout,
    challengerCoins: challenger?.pieces ?? null,
    opponentCoins: opponent?.pieces ?? null,
    runs,
  };
}

/** Close (verdict) or cancel the quiz session; a cancelled session nobody started gives its questions back to the stock. */
async function closeDuelSession(duel: BoardDuel, status: 'closed' | 'cancelled', transaction: Transaction, now: Date, revokeLinks = true): Promise<void> {
  if (duel.quiz_session_id === null || duel.quiz_session_id === undefined) return;
  const session = await QuizSession.findByPk(duel.quiz_session_id, { transaction });
  if (session && session.status === 'open') {
    if (status === 'cancelled' && await QuizRun.count({ where: { session_id: session.id }, transaction }) === 0) {
      await QuizQuestion.update({ statut: 'en_stock' }, { where: { id: { [Op.in]: session.question_ids }, statut: 'archivee' }, transaction });
    }
    session.status = status;
    await session.save({ transaction });
  }
  if (revokeLinks) await revokeMagicLinksInTransaction(transaction, { scope: 'quiz_duel', targetId: String(duel.quiz_session_id) }, now);
}

async function loadRuns(duel: BoardDuel, transaction?: Transaction): Promise<{ challenger: QuizRun | null; opponent: QuizRun | null }> {
  if (duel.quiz_session_id === null || duel.quiz_session_id === undefined) return { challenger: null, opponent: null };
  const runs = await QuizRun.findAll({ where: { session_id: duel.quiz_session_id }, transaction });
  return {
    challenger: runs.find(r => r.discord_id === duel.challenger_id) ?? null,
    opponent: runs.find(r => r.discord_id === duel.opponent_id) ?? null,
  };
}

/** Quiz rules of a duel (its session snapshot); a dice duel has no session and settles at once, so never reaches here open. */
async function duelQuizRules(duel: BoardDuel, transaction: Transaction): Promise<QuizDuelConfig> {
  if (duel.quiz_session_id === null || duel.quiz_session_id === undefined) return DEFAULT_QUIZ_DUEL_CONFIG;
  const session = await QuizSession.findByPk(duel.quiz_session_id, { transaction });
  if (!session) throw new Error(`Session de duel ${duel.quiz_session_id} introuvable`);
  return validateQuizDuelConfig(session.config_snapshot);
}

/** Called by `submitQuizAnswer` in its transaction: immediate verdict as soon as both duellists completed their run. */
export async function resolveDuelForSessionInTransaction(sessionId: number, transaction: Transaction, now: Date): Promise<DuelResolution | null> {
  const duel = await BoardDuel.findOne({ where: { quiz_session_id: sessionId, status: 'open' }, transaction });
  if (!duel) return null;
  const runs = await loadRuns(duel, transaction);
  if (!runs.challenger?.completed || !runs.opponent?.completed) return null;
  const quiz = await duelQuizRules(duel, transaction);
  const views = { challenger: runView(runs.challenger), opponent: runView(runs.opponent) };
  if (!views.challenger || !views.opponent) throw new Error('Manches de duel incomplètes');
  return applyResolution(duel, quizVerdict(views.challenger, views.opponent, quiz), 'quiz', views, transaction, now);
}

/**
 * End of the turn (17h transition, black market opening, Saturday opening, MJ skip): every open duel is settled
 * (one participation => forfeit win, none => each stake back) and unfinished duel set-ups are dropped (nothing escrowed).
 */
export async function settleOpenDuelsInTransaction(transaction: Transaction, now: Date): Promise<DuelResolution[]> {
  const resolutions: DuelResolution[] = [];
  for (const duel of await BoardDuel.findAll({ where: { status: 'open' }, order: [['id', 'ASC']], transaction })) {
    const runs = await loadRuns(duel, transaction);
    const views = { challenger: runView(runs.challenger), opponent: runView(runs.opponent) };
    const quiz = await duelQuizRules(duel, transaction);
    resolutions.push(await applyResolution(duel, deadlineVerdict(views.challenger, views.opponent, quiz), 'deadline', views, transaction, now));
  }
  await dropDuelSetups(transaction);
  return resolutions;
}

async function dropDuelSetups(transaction: Transaction): Promise<void> {
  for (const joueur of await Joueur.findAll({ where: { action_en_attente: { [Op.ne]: null } }, transaction })) {
    if (!isDuelPending(marioPending(joueur.action_en_attente))) continue;
    joueur.action_en_attente = null;
    await joueur.save({ transaction });
  }
}

/** Season boundary: cancel open duels. `refund` gives each stake back (end of season); a new season resets players anyway. */
export async function cancelOpenDuelsInTransaction(transaction: Transaction, now: Date, refund: boolean): Promise<number> {
  const open = await BoardDuel.findAll({ where: { status: 'open' }, transaction });
  for (const duel of open) await cancelDuel(duel, refund ? new Set() : null, transaction, now);
  return open.length;
}

/** A kicked player: his open duel is cancelled and the other duellist gets his stake back. */
export async function cancelDuelsOfPlayerInTransaction(userId: string, transaction: Transaction, now: Date): Promise<number> {
  const open = await BoardDuel.findAll({ where: { status: 'open', [Op.or]: [{ challenger_id: userId }, { opponent_id: userId }] }, transaction });
  for (const duel of open) await cancelDuel(duel, new Set([userId]), transaction, now);
  return open.length;
}

/** `restored`: players whose coins another mechanism already restores (undo snapshot); null = refund nobody. */
async function cancelDuel(duel: BoardDuel, restored: ReadonlySet<string> | null, transaction: Transaction, now: Date): Promise<void> {
  if (restored) {
    for (const id of [duel.challenger_id, duel.opponent_id]) {
      if (restored.has(id)) continue;
      const player = await Joueur.findByPk(id, { transaction });
      if (!player) continue;
      player.pieces += duel.stake;
      await player.save({ transaction });
    }
  }
  duel.status = 'cancelled';
  duel.resolved_at = auditNow();
  await duel.save({ transaction });
  await closeDuelSession(duel, 'cancelled', transaction, now);
}

/**
 * `undoTurn` at `tour` of a snapshot taken at `snapshotAt`, which restores the coins of every player in `restored`
 * (the undone player and `autres_joueurs_snapshot`, i.e. the whole board at that time). Every duel created or settled
 * after the snapshot is concerned, whoever its duellists are: settled => DUEL_RESOLVED (the pot was paid and announced);
 * open => cancelled, restored duellists get their pre-escrow balance back from the snapshot, the others are refunded.
 */
export async function undoDuelsInTransaction(tour: number, snapshotAt: Date, restored: ReadonlySet<string>, transaction: Transaction, now: Date): Promise<number> {
  const duels = await BoardDuel.findAll({ where: { tour, status: { [Op.ne]: 'cancelled' } }, transaction });
  const since = snapshotAt.getTime();
  const touched = duels.filter(d => new Date(d.created_at).getTime() >= since || (d.resolved_at && new Date(d.resolved_at).getTime() >= since));
  if (touched.some(d => d.status === 'resolved')) {
    throw new GameRuleError('DUEL_RESOLVED', "Impossible d'annuler ce tour : un duel a été réglé depuis ce lancer (les pièces du pot ont été versées).");
  }
  for (const duel of touched) await cancelDuel(duel, restored, transaction, now);
  return touched.length;
}

/** Anti-dodge: a player cannot roll while his round of an open duel is unfinished. */
export async function assertNoPendingDuelRound(userId: string, transaction: Transaction): Promise<void> {
  const duel = await openDuelOf(userId, transaction);
  if (!duel) return;
  const runs = await loadRuns(duel, transaction);
  const mine = duel.challenger_id === userId ? runs.challenger : runs.opponent;
  if (!mine?.completed) {
    throw new GameRuleError('DUEL_PENDING', '⚔️ Un duel t’attend ! Joue d’abord ta manche avec le bouton « Jouer mon Duel » de `/jouer`.');
  }
}

async function openDuelOf(userId: string, transaction?: Transaction): Promise<BoardDuel | null> {
  return BoardDuel.findOne({ where: { status: 'open', [Op.or]: [{ challenger_id: userId }, { opponent_id: userId }] }, transaction });
}

export interface PlayerDuelStatus { duel: DuelSummary; role: 'challenger' | 'opponent'; rivalId: string; myRoundDone: boolean; rivalRoundDone: boolean }

/** Read-only status for `/jouer`: the open duel of the player, if any. */
export async function getPlayerDuelStatus(userId: string, transaction?: Transaction): Promise<PlayerDuelStatus | null> {
  const duel = await openDuelOf(userId, transaction);
  if (!duel) return null;
  const runs = await loadRuns(duel, transaction);
  const role = duel.challenger_id === userId ? 'challenger' : 'opponent';
  const mine = role === 'challenger' ? runs.challenger : runs.opponent;
  const rival = role === 'challenger' ? runs.opponent : runs.challenger;
  return { duel: summarize(duel), role, rivalId: role === 'challenger' ? duel.opponent_id : duel.challenger_id, myRoundDone: !!mine?.completed, rivalRoundDone: !!rival?.completed };
}

export type IssueDuelLinkResult =
  | { alreadyCompleted: true; duel: DuelSummary }
  | { alreadyCompleted: false; duel: DuelSummary; url: string; expiresAt: string };

/** Personal magic link of the duellist for the 1v1 quiz (scope `quiz_duel`, target = quiz session). */
export async function issueBoardDuelMagicLink(userId: string, now: Date = gameNow()): Promise<IssueDuelLinkResult> {
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') throw new GameRuleError('CLOSED', '🏆 La saison est terminée !');
    const duel = await openDuelOf(userId, transaction);
    if (!duel || duel.quiz_session_id === null || duel.quiz_session_id === undefined) {
      throw new GameRuleError('NO_DUEL', "Tu n'as aucun duel en cours.");
    }
    const sessionId = duel.quiz_session_id;
    const run = await QuizRun.findOne({ where: { session_id: sessionId, discord_id: userId }, transaction });
    if (run?.completed) return { alreadyCompleted: true, duel: summarize(duel) };
    await revokeMagicLinksInTransaction(transaction, { scope: 'quiz_duel', targetId: String(sessionId), discordId: userId }, now);
    const created = await createMagicLinkTokenInTransaction(transaction, {
      discordId: userId,
      scope: 'quiz_duel',
      targetId: String(sessionId),
      expiresAt: new Date(now.getTime() + DUEL_LINK_TTL_MS),
      now,
    });
    if (!created.url) throw new GameRuleError('CONFIG', "L'URL publique de la WebApp (WEB_PUBLIC_URL) n'est pas configurée.");
    return { alreadyCompleted: false, duel: summarize(duel), url: created.url, expiresAt: created.expiresAt };
  }));
}

// --- Choices of the challenger (action_en_attente) ------------------------------------------------

async function loadChallenger(userId: string, transaction: Transaction): Promise<{ joueur: Joueur; plateau: Plateau }> {
  const joueur = await Joueur.findByPk(userId, { transaction });
  if (!joueur) throw new GameRuleError('PLAYER_MISSING', "Tu n'as pas encore rejoint la partie. Utilise /jouer.");
  const plateau = await Plateau.findByPk(1, { transaction });
  if (!plateau || plateau.enigme_status === 'season_ended') throw new GameRuleError('CLOSED', '🏆 La saison est terminée !');
  return { joueur, plateau };
}
function requireDuelPending<T extends MarioDuelPending['type']>(joueur: Joueur, type: T, token: string): Extract<MarioDuelPending, { type: T }> {
  const pending = marioPending(joueur.action_en_attente);
  if (!pending || pending.type !== type || pending.token !== token) throw new GameRuleError('STALE', "Ce choix de duel n'est plus d'actualité.");
  return pending as Extract<MarioDuelPending, { type: T }>;
}
function runChoice<T>(userId: string, action: (transaction: Transaction) => Promise<T>): Promise<T> {
  return withGameLock(userId, () => sequelize.transaction(action));
}

export function chooseDuelTarget(userId: string, token: string, targetId: string, options: DuelOptions = {}): Promise<DuelStep> {
  const ctx = withDefaults(options);
  return runChoice(userId, async transaction => {
    const { joueur, plateau } = await loadChallenger(userId, transaction);
    const pending = requireDuelPending(joueur, 'duel_pick_target', token);
    if (!pending.candidates.includes(targetId)) throw new GameRuleError('TARGET', "Ce joueur ne fait pas partie des adversaires proposés.");
    const target = await Joueur.findByPk(targetId, { transaction });
    if (!target || eligibleOpponents(joueur, [target], await busyDuelists(transaction), pending.origin === 'same_space' ? joueur.position : null).length === 0) {
      throw new GameRuleError('TARGET', "Ce joueur ne peut plus être défié (fantôme, sans pièce ou déjà en duel). Choisis-en un autre.");
    }
    return afterTarget(joueur, plateau, pending.origin, targetId, transaction, ctx);
  });
}

export function chooseDuelGame(userId: string, token: string, gameId: string, options: DuelOptions = {}): Promise<DuelStep> {
  const ctx = withDefaults(options);
  return runChoice(userId, async transaction => {
    const { joueur, plateau } = await loadChallenger(userId, transaction);
    const pending = requireDuelPending(joueur, 'duel_pick_game', token);
    if (!pending.games.includes(gameId)) throw new GameRuleError('DUEL_GAME', "Ce mini-jeu n'est pas proposé.");
    return startDuel(joueur, plateau, pending.origin, pending.opponentId, gameId, null, transaction, ctx);
  });
}

/** `stake === null`: default stake. Otherwise an integer in 1..min(both coins) re-read in the transaction. */
export function chooseDuelStake(userId: string, token: string, stake: number | null, options: DuelOptions = {}): Promise<DuelStep> {
  const ctx = withDefaults(options);
  return runChoice(userId, async transaction => {
    const { joueur, plateau } = await loadChallenger(userId, transaction);
    const pending = requireDuelPending(joueur, 'duel_pick_stake', token);
    return startDuel(joueur, plateau, pending.origin, pending.opponentId, QUIZ_1V1_ID, stake, transaction, ctx);
  });
}

/** Read-only bounds shown in the stake modal (the escrow re-validates them). */
export async function duelStakeBounds(userId: string, token: string): Promise<{ cap: number; defaultStake: number; opponentId: string }> {
  return sequelize.transaction(async transaction => {
    const { joueur, plateau } = await loadChallenger(userId, transaction);
    const pending = requireDuelPending(joueur, 'duel_pick_stake', token);
    const opponent = await Joueur.findByPk(pending.opponentId, { transaction });
    const cap = stakeCap(joueur.pieces, opponent?.pieces ?? 0);
    if (cap < 1) throw new GameRuleError('STAKE', "L'un des duellistes n'a plus de pièces : laisse le choix expirer ou prends la mise par défaut.");
    return { cap, defaultStake: defaultStake(resolveSeasonConfig(plateau), plateau.tour, cap), opponentId: pending.opponentId };
  });
}

/** 60 s timer: random eligible opponent, first mini-game, default stake. Null when the choice is gone or the board is locked. */
export function expireDuelPending(userId: string, token: string, options: DuelOptions = {}): Promise<DuelStep | null> {
  const ctx = withDefaults(options);
  return runChoice(userId, async transaction => {
    const joueur = await Joueur.findByPk(userId, { transaction });
    const pending = joueur ? marioPending(joueur.action_en_attente) : null;
    if (!joueur || !isDuelPending(pending) || pending.token !== token) return null;
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status !== 'finished') return null;
    if (pending.type === 'duel_pick_target') {
      const players = await Joueur.findAll({ where: { discord_id: { [Op.in]: pending.candidates } }, transaction });
      const busy = await busyDuelists(transaction);
      const still = eligibleOpponents(joueur, players, busy, pending.origin === 'same_space' ? joueur.position : null);
      if (!still.length) {
        joueur.action_en_attente = null;
        await joueur.save({ transaction });
        return { kind: 'skipped', origin: pending.origin, challengerId: userId, reason: skipReason(joueur, busy) };
      }
      return afterTarget(joueur, plateau, pending.origin, pick(ctx.random, still).discord_id, transaction, ctx);
    }
    if (pending.type === 'duel_pick_game') {
      const first = pending.games[0];
      if (!first) throw new Error('Choix de mini-jeu vide');
      return startDuel(joueur, plateau, pending.origin, pending.opponentId, first, null, transaction, ctx);
    }
    return startDuel(joueur, plateau, pending.origin, pending.opponentId, QUIZ_1V1_ID, null, transaction, ctx);
  });
}
