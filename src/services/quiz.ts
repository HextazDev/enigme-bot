import { randomBytes } from 'node:crypto';
import { Op, Transaction, WhereOptions } from 'sequelize';
import {
  BoardDuel,
  Joueur,
  Plateau,
  QUIZ_QUESTION_STATUSES,
  QuizQuestion,
  QuizQuestionStatus,
  QuizRun,
  QuizRunAnswer,
  QuizSession,
  sequelize,
} from '../db/models';
import { resolvePlanning } from '../domain/schedule';
import { at, GameRuleError } from '../domain/types';
import { withGameLock } from '../game/transaction';
import { resolveSaturdayState } from '../saturday/event-interface';
import {
  computeEffectiveTimeMs,
  computeProvisionalStanding,
  QuizDuelConfig,
  QuizProvisionalStanding,
  quizChoicePermutation,
  validateQuizDuelConfig,
} from '../saturday/events/quiz-duel-config';
import { gameNow } from '../utils/clock';
import { parisTodayAt } from '../utils/time';
import {
  createMagicLinkTokenInTransaction,
  ResolvedMagicLink,
  revokeMagicLinksInTransaction,
} from './magic-link';
import { DuelResolution, resolveDuelForSessionInTransaction } from './board-duel';

export const QUIZ_NETWORK_GRACE_MS = 1000;
export const QUIZ_MAX_IMPORT_BATCH = 200;

export interface QuizStaffActor {
  discordId: string;
  role: 'mj' | 'concepteur';
}

export interface QuizQuestionRecord {
  id: number;
  theme: string;
  question: string;
  choices: [string, string, string, string];
  correct_index: number;
  statut: QuizQuestionStatus;
  auteur_id: string | null;
  created_at: string;
}

export interface CreateQuizQuestionInput {
  theme: string;
  question: string;
  choices: unknown;
  correct_index: unknown;
  statut?: unknown;
}

export interface UpdateQuizQuestionInput {
  theme?: unknown;
  question?: unknown;
  choices?: unknown;
  correct_index?: unknown;
  statut?: unknown;
}

export interface QuizBankThemeCount {
  theme: string;
  inStock: number;
  archived: number;
}

export interface QuizBankSummary {
  totalInStock: number;
  totalArchived: number;
  themes: QuizBankThemeCount[];
}

export interface QuizCurrentQuestionView {
  index: number;
  total: number;
  theme: string;
  question: string;
  choices: [string, string, string, string];
}

export interface QuizAnswerFeedback {
  questionIndex: number;
  selectedIndex: number | null;
  correctIndex: number;
  isCorrect: boolean;
  expired: boolean;
  timeMs: number;
}

/** Player-facing recap of one answer: no question id nor choice indices (anti answer-sharing). */
export interface QuizPublicAnswer {
  questionIndex: number;
  isCorrect: boolean;
  expired: boolean;
  timeMs: number;
}

export interface QuizPlayState {
  sessionId: number;
  contextType: 'saturday_ffa' | 'board_duel';
  contextKey: string;
  phase: 'ready' | 'playing' | 'completed';
  theme: string | null;
  totalQuestions: number;
  timePerQuestionSec: number;
  piecesPerCorrectAnswer: number;
  rankingRewards: QuizDuelConfig['rankingRewards'];
  serverTime: string;
  answeredCount: number;
  currentScore: number;
  currentQuestion?: QuizCurrentQuestionView;
  questionStartedAt?: string;
  deadlineAt?: string;
  remainingMs?: number;
  summary?: {
    score: number;
    totalQuestions: number;
    totalTimeMs: number;
    effectiveTimeMs: number;
    answers: QuizPublicAnswer[];
  };
  provisionalStanding?: QuizProvisionalStanding | null;
  /** Board duel only (#74): stakes and the duel outcome for this player, never the rival's answers. */
  duel?: QuizDuelView | null;
}

export interface QuizDuelView {
  stake: number;
  pot: number;
  rivalDone: boolean;
  outcome: 'pending' | 'won' | 'lost' | 'tie' | 'cancelled';
}

async function loadDuelView(session: QuizSession, discordId: string, transaction?: Transaction): Promise<QuizDuelView | null> {
  if (session.context_type !== 'board_duel') return null;
  const duel = await BoardDuel.findOne({ where: { quiz_session_id: session.id }, transaction });
  if (!duel) return null;
  const rivalId = duel.challenger_id === discordId ? duel.opponent_id : duel.challenger_id;
  const rivalRun = await QuizRun.findOne({ attributes: ['completed'], where: { session_id: session.id, discord_id: rivalId }, transaction });
  const outcome: QuizDuelView['outcome'] = duel.status === 'open' ? 'pending'
    : duel.status === 'cancelled' ? 'cancelled'
      : duel.winner_id === null || duel.winner_id === undefined ? 'tie'
        : duel.winner_id === discordId ? 'won' : 'lost';
  return { stake: duel.stake, pot: duel.pot, rivalDone: !!rivalRun?.completed, outcome };
}

export function isQuizQuestionStatus(value: unknown): value is QuizQuestionStatus {
  return typeof value === 'string' && (QUIZ_QUESTION_STATUSES as readonly string[]).includes(value);
}

function toQuestionRecord(row: QuizQuestion): QuizQuestionRecord {
  return {
    id: row.id,
    theme: row.theme,
    question: row.question,
    choices: [row.choices[0], row.choices[1], row.choices[2], row.choices[3]],
    correct_index: row.correct_index,
    statut: row.statut,
    auteur_id: row.auteur_id,
    created_at: new Date(row.created_at).toISOString(),
  };
}

function validateQuestionFields(input: {
  theme: unknown;
  question: unknown;
  choices: unknown;
  correct_index: unknown;
  statut?: unknown;
}): {
  theme: string;
  question: string;
  choices: [string, string, string, string];
  correct_index: number;
  statut: QuizQuestionStatus;
} {
  if (typeof input.theme !== 'string' || !input.theme.trim() || input.theme.trim().length > 60) {
    throw new GameRuleError('QUIZ_VALIDATION', 'Le thème est obligatoire (1 à 60 caractères).');
  }
  if (typeof input.question !== 'string' || !input.question.trim() || input.question.trim().length > 500) {
    throw new GameRuleError('QUIZ_VALIDATION', "L'intitulé de la question est obligatoire (1 à 500 caractères).");
  }
  if (!Array.isArray(input.choices) || input.choices.length !== 4) {
    throw new GameRuleError('QUIZ_VALIDATION', 'Exactement 4 choix de réponse sont requis.');
  }
  const normalizedChoices: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const c = input.choices[i];
    if (typeof c !== 'string' || !c.trim() || c.trim().length > 200) {
      throw new GameRuleError('QUIZ_VALIDATION', `Le choix #${i + 1} doit contenir entre 1 et 200 caractères.`);
    }
    normalizedChoices.push(c.trim());
  }
  const correctIdx = typeof input.correct_index === 'number'
    ? input.correct_index
    : typeof input.correct_index === 'string' && /^\d+$/.test(input.correct_index)
      ? Number(input.correct_index)
      : NaN;
  if (!Number.isSafeInteger(correctIdx) || correctIdx < 0 || correctIdx > 3) {
    throw new GameRuleError('QUIZ_VALIDATION', 'correct_index doit être un entier entre 0 et 3.');
  }
  const statutRaw = input.statut === undefined ? 'en_stock' : input.statut;
  if (!isQuizQuestionStatus(statutRaw)) {
    throw new GameRuleError('QUIZ_VALIDATION', `Statut invalide : ${String(statutRaw)} (attendu en_stock ou archivee).`);
  }
  return {
    theme: input.theme.trim(),
    question: input.question.trim(),
    choices: normalizedChoices as [string, string, string, string],
    correct_index: correctIdx,
    statut: statutRaw,
  };
}

export async function listQuizQuestions(filter: {
  statut?: QuizQuestionStatus;
  theme?: string;
  auteurId?: string;
} = {}): Promise<QuizQuestionRecord[]> {
  const where: WhereOptions = {};
  if (filter.statut) where.statut = filter.statut;
  if (filter.theme) where.theme = filter.theme.trim();
  if (filter.auteurId) where.auteur_id = filter.auteurId;
  const rows = await QuizQuestion.findAll({
    where,
    order: [['id', 'DESC']],
  });
  return rows.map(toQuestionRecord);
}

export async function getQuizBankSummary(): Promise<QuizBankSummary> {
  const rows = await QuizQuestion.count({ group: ['theme', 'statut'] });
  const byTheme = new Map<string, { inStock: number; archived: number }>();
  let totalInStock = 0;
  let totalArchived = 0;
  for (const r of rows) {
    const theme = String(r.theme);
    const count = Number(r.count);
    const entry = byTheme.get(theme) ?? { inStock: 0, archived: 0 };
    if (r.statut === 'en_stock') {
      entry.inStock += count;
      totalInStock += count;
    } else {
      entry.archived += count;
      totalArchived += count;
    }
    byTheme.set(theme, entry);
  }
  const themes: QuizBankThemeCount[] = [...byTheme.entries()]
    .map(([theme, counts]) => ({ theme, ...counts }))
    .sort((a, b) => a.theme.localeCompare(b.theme, 'fr'));
  return { totalInStock, totalArchived, themes };
}

/** The author is always the acting staff member: `auteur_id` is never taken from the request body. */
export async function createQuizQuestion(
  input: CreateQuizQuestionInput,
  actor: QuizStaffActor,
  now: Date = gameNow(),
): Promise<QuizQuestionRecord> {
  const validated = validateQuestionFields(input);
  const auteurId = actor.discordId;

  const created = await withGameLock('mj', () => sequelize.transaction(async transaction => (
    QuizQuestion.create({
      theme: validated.theme,
      question: validated.question,
      choices: validated.choices,
      correct_index: validated.correct_index,
      statut: validated.statut,
      auteur_id: auteurId,
      created_at: now,
    }, { transaction })
  )));
  return toQuestionRecord(created);
}

export async function importQuizQuestions(
  rawItems: unknown,
  actor: QuizStaffActor,
  now: Date = gameNow(),
): Promise<{ importedCount: number; questions: QuizQuestionRecord[] }> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new GameRuleError('QUIZ_VALIDATION', 'La liste de questions à importer ne peut pas être vide.');
  }
  if (rawItems.length > QUIZ_MAX_IMPORT_BATCH) {
    throw new GameRuleError('QUIZ_VALIDATION', `Maximum ${QUIZ_MAX_IMPORT_BATCH} questions par import.`);
  }

  const normalized = rawItems.map((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new GameRuleError('QUIZ_VALIDATION', `Entrée #${idx + 1} invalide : objet JSON attendu.`);
    }
    const obj = raw as Record<string, unknown>;
    const correctVal = obj.correct_index !== undefined ? obj.correct_index : obj.correctIndex;
    try {
      return validateQuestionFields({
        theme: obj.theme,
        question: obj.question,
        choices: obj.choices,
        correct_index: correctVal,
        statut: obj.statut,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Question invalide.';
      throw new GameRuleError('QUIZ_VALIDATION', `Question #${idx + 1} : ${msg}`);
    }
  });

  const createdRows = await withGameLock('mj', () => sequelize.transaction(async transaction => {
    const out: QuizQuestion[] = [];
    for (const item of normalized) {
      const row = await QuizQuestion.create({
        theme: item.theme,
        question: item.question,
        choices: item.choices,
        correct_index: item.correct_index,
        statut: item.statut,
        auteur_id: actor.discordId,
        created_at: now,
      }, { transaction });
      out.push(row);
    }
    return out;
  }));

  return {
    importedCount: createdRows.length,
    questions: createdRows.map(toQuestionRecord),
  };
}

async function isQuestionInOpenSession(id: number, transaction: Transaction): Promise<boolean> {
  const openSessions = await QuizSession.findAll({
    where: { status: 'open' },
    attributes: ['id', 'question_ids'],
    transaction,
  });
  return openSessions.some(s => s.question_ids.includes(id));
}

export async function updateQuizQuestion(
  id: number,
  patch: UpdateQuizQuestionInput,
  actor?: QuizStaffActor,
): Promise<QuizQuestionRecord> {
  return withGameLock('mj', () => sequelize.transaction(async transaction => {
    const row = await QuizQuestion.findByPk(id, { transaction });
    if (!row) throw new GameRuleError('NOT_FOUND', `Question QCM #${id} introuvable.`);
    if (actor?.role === 'concepteur' && row.auteur_id !== actor.discordId) {
      throw new GameRuleError('FORBIDDEN', 'Tu ne peux modifier que tes propres questions QCM.');
    }

    const validated = validateQuestionFields({
      theme: patch.theme !== undefined ? patch.theme : row.theme,
      question: patch.question !== undefined ? patch.question : row.question,
      choices: patch.choices !== undefined ? patch.choices : row.choices,
      correct_index: patch.correct_index !== undefined ? patch.correct_index : row.correct_index,
      statut: patch.statut !== undefined ? patch.statut : row.statut,
    });

    const contentChanged = validated.theme !== row.theme
      || validated.question !== row.question
      || validated.correct_index !== row.correct_index
      || validated.choices.some((c, i) => c !== row.choices[i]);
    if (contentChanged && await isQuestionInOpenSession(id, transaction)) {
      throw new GameRuleError('IN_USE', 'Impossible de modifier le contenu d’une question utilisée par un quiz en cours.');
    }

    row.theme = validated.theme;
    row.question = validated.question;
    row.choices = [...validated.choices] as [string, string, string, string];
    row.correct_index = validated.correct_index;
    row.statut = validated.statut;
    await row.save({ transaction });
    return toQuestionRecord(row);
  }));
}

export async function deleteQuizQuestion(id: number, actor?: QuizStaffActor): Promise<void> {
  await withGameLock('mj', () => sequelize.transaction(async transaction => {
    const row = await QuizQuestion.findByPk(id, { transaction });
    if (!row) throw new GameRuleError('NOT_FOUND', `Question QCM #${id} introuvable.`);
    if (actor?.role === 'concepteur' && row.auteur_id !== actor.discordId) {
      throw new GameRuleError('FORBIDDEN', 'Tu ne peux supprimer que tes propres questions QCM.');
    }
    if (await isQuestionInOpenSession(id, transaction)) {
      throw new GameRuleError('IN_USE', 'Impossible de supprimer une question utilisée par un quiz en cours.');
    }
    await row.destroy({ transaction });
  }));
}

/**
 * Cancel any open QuizSession inside an existing transaction (used by endSeason & startSeason).
 * Questions of a session nobody started were never revealed: they go back to `en_stock`.
 */
export async function cancelOpenQuizSessionsInTransaction(transaction: Transaction): Promise<number> {
  const openSessions = await QuizSession.findAll({ where: { status: 'open' }, transaction });
  if (openSessions.length === 0) return 0;
  const sessionIds = openSessions.map(s => s.id);
  const startedRuns = await QuizRun.findAll({
    attributes: ['session_id'],
    where: { session_id: { [Op.in]: sessionIds } },
    transaction,
  });
  const startedSessionIds = new Set(startedRuns.map(r => r.session_id));
  const unrevealedQuestionIds = openSessions
    .filter(s => !startedSessionIds.has(s.id))
    .flatMap(s => s.question_ids);
  if (unrevealedQuestionIds.length > 0) {
    await QuizQuestion.update(
      { statut: 'en_stock' },
      { where: { id: { [Op.in]: unrevealedQuestionIds }, statut: 'archivee' }, transaction },
    );
  }
  const [updated] = await QuizSession.update(
    { status: 'cancelled' },
    { where: { id: { [Op.in]: sessionIds } }, transaction },
  );
  return updated;
}

/** Provisional FFA standing of `discordId` among completed, non-ghost runs of the session. */
async function loadProvisionalStanding(
  session: QuizSession,
  discordId: string,
  quizCfg: QuizDuelConfig,
  transaction?: Transaction,
): Promise<QuizProvisionalStanding | null> {
  const allRuns = await QuizRun.findAll({ where: { session_id: session.id }, transaction });
  const players = await Joueur.findAll({ attributes: ['discord_id', 'est_fantome'], transaction });
  const ghostSet = new Set(players.filter(p => p.est_fantome).map(p => p.discord_id));
  return computeProvisionalStanding(
    allRuns.map(r => ({
      discordId: r.discord_id,
      score: r.score,
      totalTimeMs: r.total_time_ms,
      answeredCount: r.answers.length,
      completed: r.completed,
      isGhost: ghostSet.has(r.discord_id),
    })),
    discordId,
    quizCfg,
  );
}

export type IssueSaturdayQuizLinkResult =
  | {
    alreadyCompleted: true;
    score: number;
    totalQuestions: number;
    totalTimeMs: number;
    provisionalStanding: QuizProvisionalStanding | null;
  }
  | {
    alreadyCompleted: false;
    url: string;
    expiresAt: string;
    sessionId: number;
  };

/** Issue (or report completed) a personal magic-link token for the active Saturday Grand Quiz. */
export async function issueSaturdayQuizMagicLink(
  userId: string,
  now: Date = gameNow(),
): Promise<IssueSaturdayQuizLinkResult> {
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau || plateau.enigme_status === 'season_ended') {
      throw new GameRuleError('CLOSED', 'Le Grand Quiz du samedi n’est pas ouvert.');
    }
    const satState = resolveSaturdayState(plateau);
    if (!satState.active || satState.active.status !== 'open' || satState.active.eventId !== 'quiz_duel') {
      throw new GameRuleError('CLOSED', 'Le Grand Quiz du samedi n’est pas ouvert.');
    }
    const rawSessionId = satState.active.state.sessionId;
    if (typeof rawSessionId !== 'number' || !Number.isSafeInteger(rawSessionId)) {
      throw new GameRuleError('CLOSED', 'Session de Grand Quiz introuvable.');
    }
    const session = await QuizSession.findByPk(rawSessionId, { transaction });
    if (!session || session.status !== 'open') {
      throw new GameRuleError('CLOSED', 'Ce Grand Quiz est déjà clôturé.');
    }

    const joueur = await Joueur.findByPk(userId, { transaction });
    if (!joueur) {
      throw new GameRuleError('PLAYER_MISSING', "Tu n'es pas inscrit au jeu. Utilise `/jouer` ou `/deviner` d'abord.");
    }
    if (joueur.est_fantome) {
      throw new GameRuleError('GHOST', 'Tu es en mode fantôme, tu ne peux pas participer au Grand Quiz.');
    }

    const quizCfg = validateQuizDuelConfig(session.config_snapshot);
    const existingRun = await QuizRun.findOne({
      where: { session_id: session.id, discord_id: userId },
      transaction,
    });
    if (existingRun?.completed) {
      const standing = await loadProvisionalStanding(session, userId, quizCfg, transaction);
      return {
        alreadyCompleted: true,
        score: existingRun.score,
        totalQuestions: session.question_ids.length,
        totalTimeMs: existingRun.total_time_ms,
        provisionalStanding: standing,
      };
    }

    const planning = resolvePlanning(plateau);
    const plannedCloseMs = parisTodayAt(planning.bets.closeHour, now);
    const expiresAt = plannedCloseMs > now.getTime()
      ? new Date(plannedCloseMs)
      : new Date(now.getTime() + 12 * 3600_000);

    await revokeMagicLinksInTransaction(transaction, {
      scope: 'quiz_duel',
      targetId: String(session.id),
      discordId: userId,
    }, now);

    const created = await createMagicLinkTokenInTransaction(transaction, {
      discordId: userId,
      scope: 'quiz_duel',
      targetId: String(session.id),
      expiresAt,
      now,
    });
    if (!created.url) {
      // Throwing rolls back the revocation and the token creation above.
      throw new GameRuleError('CONFIG', "L'URL publique de la WebApp (WEB_PUBLIC_URL) n'est pas configurée.");
    }

    return {
      alreadyCompleted: false,
      url: created.url,
      expiresAt: created.expiresAt,
      sessionId: session.id,
    };
  }));
}

function parseSessionId(targetId: string): number {
  if (!/^\d+$/.test(targetId)) {
    throw new GameRuleError('NOT_FOUND', 'Session de quiz invalide.');
  }
  const n = Number(targetId);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new GameRuleError('NOT_FOUND', 'Session de quiz invalide.');
  }
  return n;
}

async function buildQuizPlayState(
  session: QuizSession,
  run: QuizRun | null,
  discordId: string,
  now: Date,
  transaction?: Transaction,
): Promise<QuizPlayState> {
  const quizCfg = validateQuizDuelConfig(session.config_snapshot);
  const totalQuestions = session.question_ids.length;
  const base: QuizPlayState = {
    sessionId: session.id,
    contextType: session.context_type,
    contextKey: session.context_key,
    phase: 'ready',
    theme: quizCfg.theme,
    totalQuestions,
    timePerQuestionSec: quizCfg.timePerQuestionSec,
    piecesPerCorrectAnswer: quizCfg.piecesPerCorrectAnswer,
    rankingRewards: quizCfg.rankingRewards,
    serverTime: now.toISOString(),
    answeredCount: run ? run.answers.length : 0,
    currentScore: run ? run.score : 0,
  };

  if (session.context_type === 'board_duel') base.duel = await loadDuelView(session, discordId, transaction);
  if (!run || (!run.completed && run.question_started_at === null && run.current_index === 0)) {
    return base;
  }

  if (run.completed) {
    let provisionalStanding: QuizProvisionalStanding | null = null;
    if (session.context_type === 'saturday_ffa') {
      provisionalStanding = await loadProvisionalStanding(session, discordId, quizCfg, transaction);
    }

    return {
      ...base,
      phase: 'completed',
      summary: {
        score: run.score,
        totalQuestions,
        totalTimeMs: run.total_time_ms,
        effectiveTimeMs: computeEffectiveTimeMs(
          run.total_time_ms,
          run.answers.length,
          totalQuestions,
          quizCfg.timePerQuestionSec,
        ),
        answers: run.answers.map(a => ({
          questionIndex: a.questionIndex,
          isCorrect: a.isCorrect,
          expired: a.expired,
          timeMs: a.timeMs,
        })),
      },
      provisionalStanding,
    };
  }

  const questionId = session.question_ids[run.current_index];
  if (questionId === undefined) {
    throw new GameRuleError('CLOSED', 'Question courante introuvable pour cette session.');
  }
  const qRow = await QuizQuestion.findByPk(questionId, { transaction });
  if (!qRow) {
    throw new GameRuleError('NOT_FOUND', `Question QCM #${questionId} introuvable.`);
  }

  const startedAt = new Date(run.question_started_at ?? now);
  const order = quizChoicePermutation(run.choice_seed, run.current_index);
  const deadlineMs = startedAt.getTime() + quizCfg.timePerQuestionSec * 1000;
  const remainingMs = Math.max(0, deadlineMs - now.getTime());

  // STRICT ANTI-CHEAT: never include correct_index or future questions.
  return {
    ...base,
    phase: 'playing',
    currentQuestion: {
      index: run.current_index,
      total: totalQuestions,
      theme: qRow.theme,
      question: qRow.question,
      choices: [at(qRow.choices, order[0]), at(qRow.choices, order[1]), at(qRow.choices, order[2]), at(qRow.choices, order[3])],
    },
    questionStartedAt: startedAt.toISOString(),
    deadlineAt: new Date(deadlineMs).toISOString(),
    remainingMs,
  };
}

/** Read-only play state for a verified magic-link session. Never resets question_started_at and never leaks answers. */
export async function getQuizPlayState(
  magicSession: ResolvedMagicLink,
  now: Date = gameNow(),
): Promise<QuizPlayState> {
  const sessionId = parseSessionId(magicSession.targetId);
  const session = await QuizSession.findByPk(sessionId);
  if (!session) throw new GameRuleError('NOT_FOUND', 'Session de quiz introuvable.');
  const run = await QuizRun.findOne({
    where: { session_id: session.id, discord_id: magicSession.discordId },
  });
  // A settled board duel stays readable by a duellist who completed his round (verdict page); actions stay refused.
  const readableAfterVerdict = session.context_type === 'board_duel' && session.status === 'closed' && !!run?.completed;
  if (session.status !== 'open' && !readableAfterVerdict) throw new GameRuleError('CLOSED', 'Ce quiz est clôturé.');
  return buildQuizPlayState(session, run, magicSession.discordId, now);
}

/** Start a player's quiz run atomically (idempotent: refreshing or re-calling start never resets question_started_at). */
export async function startQuizRun(
  magicSession: ResolvedMagicLink,
  now: Date = gameNow(),
): Promise<QuizPlayState> {
  const sessionId = parseSessionId(magicSession.targetId);
  return withGameLock(magicSession.discordId, () => sequelize.transaction(async transaction => {
    const session = await QuizSession.findByPk(sessionId, { transaction });
    if (!session) throw new GameRuleError('NOT_FOUND', 'Session de quiz introuvable.');
    if (session.status !== 'open') throw new GameRuleError('CLOSED', 'Ce quiz est clôturé.');

    let run = await QuizRun.findOne({
      where: { session_id: session.id, discord_id: magicSession.discordId },
      transaction,
    });
    if (!run) {
      run = await QuizRun.create({
        session_id: session.id,
        discord_id: magicSession.discordId,
        current_index: 0,
        question_started_at: now,
        answers: [],
        score: 0,
        total_time_ms: 0,
        completed: false,
        choice_seed: randomBytes(16).toString('hex'),
      }, { transaction });
    } else if (!run.completed && run.question_started_at === null) {
      run.question_started_at = now;
      await run.save({ transaction });
    }

    return buildQuizPlayState(session, run, magicSession.discordId, now, transaction);
  }));
}

/** Submit an answer (or timeout null) for the current question with strict server-side timer validation. */
export async function submitQuizAnswer(
  magicSession: ResolvedMagicLink,
  input: { questionIndex?: unknown; choiceIndex: unknown },
  now: Date = gameNow(),
): Promise<{ feedback: QuizAnswerFeedback; state: QuizPlayState; duelResolution: DuelResolution | null }> {
  const sessionId = parseSessionId(magicSession.targetId);

  let parsedChoice: number | null;
  if (input.choiceIndex === null || input.choiceIndex === undefined) {
    parsedChoice = null;
  } else if (
    typeof input.choiceIndex === 'number'
    && Number.isSafeInteger(input.choiceIndex)
    && input.choiceIndex >= 0
    && input.choiceIndex <= 3
  ) {
    parsedChoice = input.choiceIndex;
  } else {
    throw new GameRuleError('INVALID_CHOICE', 'Choix invalide (attendu 0..3 ou null).');
  }

  let expectedIndex: number | undefined;
  if (input.questionIndex !== undefined) {
    if (typeof input.questionIndex !== 'number' || !Number.isSafeInteger(input.questionIndex) || input.questionIndex < 0) {
      throw new GameRuleError('STALE', 'Index de question invalide.');
    }
    expectedIndex = input.questionIndex;
  }

  return withGameLock(magicSession.discordId, () => sequelize.transaction(async transaction => {
    const session = await QuizSession.findByPk(sessionId, { transaction });
    if (!session) throw new GameRuleError('NOT_FOUND', 'Session de quiz introuvable.');
    if (session.status !== 'open') throw new GameRuleError('CLOSED', 'Ce quiz est clôturé.');

    const run = await QuizRun.findOne({
      where: { session_id: session.id, discord_id: magicSession.discordId },
      transaction,
    });
    if (run?.completed) {
      throw new GameRuleError('ALREADY', 'Tu as déjà terminé cette manche.');
    }
    if (!run || run.question_started_at === null) {
      throw new GameRuleError('NOT_STARTED', 'Commence la manche avant de soumettre une réponse.');
    }
    const questionStartedAt = run.question_started_at;
    if (expectedIndex !== undefined && expectedIndex !== run.current_index) {
      throw new GameRuleError('STALE', 'Cette question a déjà été traitée.');
    }

    const questionId = session.question_ids[run.current_index];
    if (questionId === undefined) {
      throw new GameRuleError('ALREADY', 'Tu as déjà terminé cette manche.');
    }
    const qRow = await QuizQuestion.findByPk(questionId, { transaction });
    if (!qRow) {
      throw new GameRuleError('NOT_FOUND', `Question QCM #${questionId} introuvable.`);
    }

    const quizCfg = validateQuizDuelConfig(session.config_snapshot);
    const startedAtMs = new Date(questionStartedAt).getTime();
    const elapsedMs = Math.max(0, now.getTime() - startedAtMs);
    const maxAllowedMs = quizCfg.timePerQuestionSec * 1000 + QUIZ_NETWORK_GRACE_MS;
    const expired = parsedChoice === null || elapsedMs > maxAllowedMs;
    // The player answers in display space: map it back to the stored choice order.
    const order = quizChoicePermutation(run.choice_seed, run.current_index);
    const displayCorrectIndex = order.indexOf(qRow.correct_index);
    const isCorrect = !expired && parsedChoice !== null && order[parsedChoice] === qRow.correct_index;
    const recordedTimeMs = expired
      ? quizCfg.timePerQuestionSec * 1000
      : Math.min(elapsedMs, quizCfg.timePerQuestionSec * 1000);

    const answerEntry: QuizRunAnswer = {
      questionId: qRow.id,
      questionIndex: run.current_index,
      // Indices are stored in the player's display order (what the WebApp showed and feedback returns).
      selectedIndex: expired ? null : parsedChoice,
      correctIndex: displayCorrectIndex,
      isCorrect,
      expired,
      timeMs: recordedTimeMs,
    };

    // Reassign a brand-new array reference so Sequelize always persists JSON mutations (DB-04).
    run.answers = [...run.answers, answerEntry];
    if (isCorrect) run.score += 1;
    run.total_time_ms += recordedTimeMs;
    run.current_index += 1;

    if (run.current_index >= session.question_ids.length) {
      run.completed = true;
      run.question_started_at = null;
    } else {
      run.question_started_at = now;
    }

    await run.save({ transaction });

    // Board duel (#74): the second completed round settles the pot in this same transaction.
    const duelResolution = session.context_type === 'board_duel' && run.completed
      ? await resolveDuelForSessionInTransaction(session.id, transaction, now)
      : null;
    const nextState = await buildQuizPlayState(session, run, magicSession.discordId, now, transaction);
    return {
      duelResolution,
      feedback: {
        questionIndex: answerEntry.questionIndex,
        selectedIndex: answerEntry.selectedIndex,
        correctIndex: answerEntry.correctIndex,
        isCorrect: answerEntry.isCorrect,
        expired: answerEntry.expired,
        timeMs: answerEntry.timeMs,
      },
      state: nextState,
    };
  }));
}

