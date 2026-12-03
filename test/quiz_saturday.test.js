const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Plateau, Joueur, MagicLinkToken, QuizQuestion, QuizSession } = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const { drainGameQueue } = require('../src/game/transaction');
const { createInternalApiServer } = require('../src/api/server');
const { handleInteraction } = require('../src/discord/interaction');
const { createDispatcher } = require('../src/discord/router');
const { handleSaturday10hBets, handleSaturday21hBetsResult } = require('../src/game/cron');
const { endSeason, setEndgameWait } = require('../src/game/endgame');
const saturday = require('../src/services/saturday');
const adminService = require('../src/services/admin');
const quizService = require('../src/services/quiz');
const {
  DEFAULT_QUIZ_DUEL_CONFIG,
  validateQuizDuelConfig,
  resolveQuizArenaRanking,
} = require('../src/saturday/events/quiz-duel-config');
const { getSaturdayEvent } = require('../src/saturday/registry');
const { validateSeasonConfig } = require('../src/domain/season-config');
const { resolveMagicLinkToken, MagicLinkError } = require('../src/services/magic-link');
const config = require('../src/config');

const API_SECRET = 'test-quiz-internal-secret-32-chars';
const SAT_10H = new Date('2026-10-10T08:00:00Z'); // 10:00 Europe/Paris (CEST)
const SAT_14H = new Date('2026-10-10T12:00:00Z'); // 14:00 Europe/Paris
const SAT_21H = new Date('2026-10-10T19:00:00Z'); // 21:00 Europe/Paris

function code(expected) {
  return err => err && err.code === expected;
}

function makeFakeClient({ concepteurIds = ['designer-1'], alertEnabled = true } = {}) {
  const boardSent = [];
  const alertSent = [];
  const boardChannel = {
    id: 'test-board',
    send: async payload => { boardSent.push(payload); return { id: `b-${boardSent.length}` }; },
  };
  const alertChannel = {
    id: 'test-alert',
    send: async payload => { alertSent.push(payload); return { id: `a-${alertSent.length}` }; },
  };
  const usersMap = new Map([
    ['u1', { id: 'u1', username: 'Alice', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1/a.png' }],
    ['u2', { id: 'u2', username: 'Bob', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/2/b.png' }],
    ['u3', { id: 'u3', username: 'Charlie', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/3/c.png' }],
    ['u4', { id: 'u4', username: 'Diana', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/4/d.png' }],
  ]);
  const guild = {
    members: {
      fetch: async id => {
        if (concepteurIds.includes(id)) {
          return {
            id,
            roles: { cache: new Map([[config.roleConcepteurEnigmeId || 'role-concepteur', { id: config.roleConcepteurEnigmeId || 'role-concepteur' }]]) },
          };
        }
        return { id, roles: { cache: new Map() } };
      },
    },
  };
  const channels = new Map([['test-board', boardChannel]]);
  if (alertEnabled) channels.set('test-alert', alertChannel);
  return {
    boardSent,
    alertSent,
    isReady: () => true,
    uptime: 1000,
    users: {
      cache: usersMap,
      fetch: async id => {
        const u = usersMap.get(id);
        if (!u) throw new Error('Unknown user');
        return u;
      },
    },
    guilds: {
      cache: new Map([['test-guild', guild]]),
      fetch: async () => guild,
    },
    channels: {
      cache: channels,
      fetch: async id => channels.get(id) ?? null,
    },
  };
}

async function seedQuestions(count = 6, theme = 'Culture', auteurId = 'test-mj') {
  const created = [];
  for (let i = 0; i < count; i += 1) {
    const q = await QuizQuestion.create({
      theme,
      question: `Question ${theme} #${i + 1} ?`,
      choices: [`Choix A-${i + 1}`, `Choix B-${i + 1}`, `Choix C-${i + 1}`, `Choix D-${i + 1}`],
      correct_index: i % 4,
      statut: 'en_stock',
      auteur_id: auteurId,
      created_at: SAT_10H,
    });
    created.push(q);
  }
  return created;
}

async function setupActiveBoard() {
  await Plateau.create({
    id: 1,
    tour: 5,
    enigme_status: 'finished',
    game_mode: 'mario_party',
    game_variant: 'standard',
    game_map: 'night_sky',
    mode_data: {},
  });
  await Joueur.bulkCreate([
    { discord_id: 'u1', pieces: 10, etoiles: 0, est_fantome: false, a_le_droit_de_jouer: true },
    { discord_id: 'u2', pieces: 10, etoiles: 0, est_fantome: false, a_le_droit_de_jouer: true },
    { discord_id: 'u3', pieces: 10, etoiles: 0, est_fantome: false, a_le_droit_de_jouer: true },
    { discord_id: 'ghost1', pieces: 10, etoiles: 0, est_fantome: true, a_le_droit_de_jouer: false },
  ]);
}

let prevWebPublicUrl;
let prevAlertChannelId;
let prevGuildId;
let prevConcepteurRole;
let prevMjUserId;

beforeEach(async () => {
  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);
  prevWebPublicUrl = config.webPublicUrl;
  prevAlertChannelId = config.alertChannelId;
  prevGuildId = config.guildId;
  prevConcepteurRole = config.roleConcepteurEnigmeId;
  prevMjUserId = config.mjUserId;
  config.webPublicUrl = 'https://enigme.example.test';
  config.alertChannelId = 'test-alert';
  config.guildId = 'test-guild';
  config.roleConcepteurEnigmeId = 'role-concepteur';
  config.mjUserId = 'test-mj';
  setEndgameWait(async () => {});
});

afterEach(async () => {
  await drainGameQueue();
  config.webPublicUrl = prevWebPublicUrl;
  config.alertChannelId = prevAlertChannelId;
  config.guildId = prevGuildId;
  config.roleConcepteurEnigmeId = prevConcepteurRole;
  config.mjUserId = prevMjUserId;
});

test('QUIZ-01: quiz_duel is registered in SaturdayEventRegistry and validates config strictly', () => {
  const ev = getSaturdayEvent('quiz_duel');
  assert.ok(ev);
  assert.equal(ev.id, 'quiz_duel');
  assert.equal(ev.uiMode, 'web');

  const def = validateQuizDuelConfig({});
  assert.deepEqual(def, DEFAULT_QUIZ_DUEL_CONFIG);

  const custom = validateQuizDuelConfig({
    questionCount: 8,
    timePerQuestionSec: 20,
    theme: '  Cinéma  ',
    rankingRewards: [
      { pieces: 20, etoiles: 1 },
      { pieces: 10, etoiles: 0 },
      { pieces: 5, etoiles: 0 },
    ],
    piecesPerCorrectAnswer: 2,
  });
  assert.equal(custom.questionCount, 8);
  assert.equal(custom.timePerQuestionSec, 20);
  assert.equal(custom.theme, 'Cinéma');
  assert.equal(custom.rankingRewards[0].etoiles, 1);
  assert.equal(custom.piecesPerCorrectAnswer, 2);

  assert.throws(() => validateQuizDuelConfig({ questionCount: 2 }), code('CONFIG'));
  assert.throws(() => validateQuizDuelConfig({ questionCount: 16 }), code('CONFIG'));
  assert.throws(() => validateQuizDuelConfig({ timePerQuestionSec: 4 }), code('CONFIG'));
  assert.throws(() => validateQuizDuelConfig({ timePerQuestionSec: 61 }), code('CONFIG'));
  assert.throws(() => validateQuizDuelConfig({ piecesPerCorrectAnswer: -1 }), code('CONFIG'));
  assert.throws(() => validateQuizDuelConfig({ piecesPerCorrectAnswer: 51 }), code('CONFIG'));
  assert.throws(() => validateQuizDuelConfig({ unknownKey: true }), code('CONFIG'));

  const sc = validateSeasonConfig({
    saturday: {
      rotation: ['yoshi_race', 'quiz_duel'],
      eventConfigs: { quiz_duel: { questionCount: 6, timePerQuestionSec: 12 } },
    },
  });
  assert.deepEqual(sc.saturday.rotation, ['yoshi_race', 'quiz_duel']);
  assert.equal(sc.saturday.eventConfigs.quiz_duel.questionCount, 6);
});

test('QUIZ-01: resolveQuizArenaRanking ranks by score DESC then effectiveTimeMs ASC, handles ties, abandonment and < 3 players', () => {
  const cfg = validateQuizDuelConfig({
    questionCount: 5,
    timePerQuestionSec: 15,
    rankingRewards: [
      { pieces: 15, etoiles: 1 },
      { pieces: 8, etoiles: 0 },
      { pieces: 4, etoiles: 0 },
    ],
    piecesPerCorrectAnswer: 1,
  });

  // Perfect tie on 1st place (both get rank 1 & 1st reward), 3rd player gets rank 3 & 3rd reward.
  // Abandoned run (3/5 answered in 10s -> +2*15s = 40s effective time) cannot beat completed 3/5 in 25s!
  const ranking = resolveQuizArenaRanking([
    { discordId: 'u1', score: 4, totalTimeMs: 20_000, answeredCount: 5, completed: true, isGhost: false },
    { discordId: 'u2', score: 4, totalTimeMs: 20_000, answeredCount: 5, completed: true, isGhost: false },
    { discordId: 'u3', score: 3, totalTimeMs: 25_000, answeredCount: 5, completed: true, isGhost: false },
    { discordId: 'u4', score: 3, totalTimeMs: 10_000, answeredCount: 3, completed: false, isGhost: false },
    { discordId: 'ghost1', score: 5, totalTimeMs: 5_000, answeredCount: 5, completed: true, isGhost: true },
    { discordId: 'noplay', score: 0, totalTimeMs: 0, answeredCount: 0, completed: false, isGhost: false },
  ], cfg);

  assert.equal(ranking.length, 4);
  assert.equal(ranking[0].rank, 1);
  assert.equal(ranking[0].tied, true);
  assert.equal(ranking[0].pieces, 15 + 4);
  assert.equal(ranking[0].etoiles, 1);
  assert.equal(ranking[1].rank, 1);
  assert.equal(ranking[1].tied, true);
  assert.equal(ranking[1].pieces, 15 + 4);
  assert.equal(ranking[1].etoiles, 1);
  // u3 (completed 3/5 in 25s) beats u4 (abandoned 3/5 -> 10s + 30s = 40s)
  assert.equal(ranking[2].discordId, 'u3');
  assert.equal(ranking[2].rank, 3);
  assert.equal(ranking[2].pieces, 4 + 3);
  assert.equal(ranking[3].discordId, 'u4');
  assert.equal(ranking[3].rank, 4);
  assert.equal(ranking[3].effectiveTimeMs, 40_000);
  assert.equal(ranking[3].pieces, 3); // only piecesPerCorrectAnswer, off-podium

  // Fewer than 3 participants
  const small = resolveQuizArenaRanking([
    { discordId: 'solo', score: 2, totalTimeMs: 12_000, answeredCount: 5, completed: true, isGhost: false },
  ], cfg);
  assert.equal(small.length, 1);
  assert.equal(small[0].rank, 1);
  assert.equal(small[0].pieces, 15 + 2);
  assert.equal(small[0].etoiles, 1);

  // Zero participants
  assert.deepEqual(resolveQuizArenaRanking([], cfg), []);
});

test('QUIZ-01: openSaturdayEvent falls back atomically to yoshi_race and alerts MJ when question bank is insufficient', async () => {
  await setupActiveBoard();
  await seedQuestions(2, 'Science'); // Need 5 -> insufficient!
  await saturday.setSaturdayOverride('quiz_duel', { questionCount: 5, theme: 'Science' });

  const client = makeFakeClient();
  const opened = await handleSaturday10hBets(client, false, SAT_10H);
  await drainGameQueue();

  assert.equal(opened, true);
  const plateau = await Plateau.findByPk(1);
  assert.equal(plateau.saturday_state.active.eventId, 'yoshi_race');
  assert.equal(await QuizSession.count(), 0);
  // Alert sent to MJ/alertChannel + yoshi_race announced in board channel
  assert.equal(client.alertSent.length, 1);
  assert.match(String(client.alertSent[0]), /yoshi_race|Course de Yoshis/i);
  assert.equal(client.boardSent.length, 1);
});

test('QUIZ-02 & QUIZ-03: full Grand Quiz FFA lifecycle — open, Discord magic-link button, anti-cheat API, close podium & token revocation', async () => {
  await setupActiveBoard();
  await seedQuestions(5, 'Culture');
  await saturday.setSaturdayOverride('quiz_duel', {
    questionCount: 3,
    timePerQuestionSec: 15,
    theme: 'Culture',
    rankingRewards: [
      { pieces: 15, etoiles: 1 },
      { pieces: 8, etoiles: 0 },
      { pieces: 4, etoiles: 0 },
    ],
    piecesPerCorrectAnswer: 2,
  });

  const client = makeFakeClient();
  const opened = await handleSaturday10hBets(client, false, SAT_10H);
  await drainGameQueue();
  assert.equal(opened, true);
  assert.equal(client.alertSent.length, 0);
  assert.equal(client.boardSent.length, 1);

  const sessionRow = await QuizSession.findOne({ where: { status: 'open' } });
  assert.ok(sessionRow);
  assert.equal(sessionRow.context_type, 'saturday_ffa');
  assert.equal(sessionRow.question_ids.length, 3);

  // Discord button sat_quiz_play: public component -> ephemeral magic link for active player, refused for ghost
  const dispatch = createDispatcher(new Map());
  const followUps = [];
  const makeButton = userId => ({
    isRepliable: () => true,
    isChatInputCommand: () => false,
    isCommand: () => false,
    isModalSubmit: () => false,
    isMessageComponent: () => true,
    isButton: () => true,
    isStringSelectMenu: () => false,
    customId: 'sat_quiz_play',
    user: { id: userId },
    message: { interactionMetadata: null, interaction: null },
    deferred: false,
    replied: false,
    deferUpdate: async function () { this.deferred = true; },
    reply: async function (p) { this.replied = true; followUps.push({ userId, kind: 'reply', payload: p }); },
    followUp: async function (p) { followUps.push({ userId, kind: 'followUp', payload: p }); },
  });

  await handleInteraction(makeButton('ghost1'), dispatch);
  await drainGameQueue();
  assert.match(followUps.at(-1).payload.content, /fantôme/i);

  await handleInteraction(makeButton('u1'), dispatch);
  await handleInteraction(makeButton('u2'), dispatch);
  await drainGameQueue();

  const u1LinkMsg = followUps.find(f => f.userId === 'u1');
  const u2LinkMsg = followUps.find(f => f.userId === 'u2');
  assert.ok(u1LinkMsg?.payload?.components?.[0]);
  const extractToken = msg => {
    const json = msg.payload.components[0].toJSON();
    const url = json.components[0].url;
    return decodeURIComponent(url.split('/play/')[1]);
  };
  const u1Token = extractToken(u1LinkMsg);
  const u2Token = extractToken(u2LinkMsg);
  assert.ok(u1Token && u2Token && u1Token !== u2Token);

  // Start internal API with controllable clock
  let currentTime = new Date(SAT_14H.getTime());
  const server = createInternalApiServer({
    secret: API_SECRET,
    client,
    now: () => currentTime,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const api = async (path, method = 'GET', body) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${API_SECRET}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };

  try {
    // Ready state: NO question text, NO correct_index, NO provisionalRank leaked!
    const readyRes = await api(`/internal/play/${u1Token}/quiz`);
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.json.phase, 'ready');
    assert.equal(readyRes.json.currentQuestion, undefined);
    assert.equal(readyRes.json.provisionalRank, undefined);
    assert.equal(JSON.stringify(readyRes.json).includes('correct_index'), false);
    assert.equal(JSON.stringify(readyRes.json).includes('correctIndex'), false);

    // Start run for u1
    const startRes = await api(`/internal/play/${u1Token}/action`, 'POST', { action: 'start' });
    assert.equal(startRes.status, 200);
    const startedState = startRes.json.result;
    assert.equal(startedState.phase, 'playing');
    assert.equal(startedState.currentQuestion.index, 0);
    assert.equal('correctIndex' in startedState.currentQuestion, false);
    assert.equal('correct_index' in startedState.currentQuestion, false);
    const q0StartedAt = startedState.questionStartedAt;

    // Refresh 5s later MUST NOT reset question_started_at!
    currentTime = new Date(currentTime.getTime() + 5000);
    const refreshRes = await api(`/internal/play/${u1Token}/quiz`);
    assert.equal(refreshRes.status, 200);
    assert.equal(refreshRes.json.questionStartedAt, q0StartedAt);
    assert.equal(refreshRes.json.remainingMs, 10_000);

    // Load real question rows to answer accurately in test
    const qRows = await QuizQuestion.findAll({ where: { id: sessionRow.question_ids } });
    const qById = new Map(qRows.map(q => [q.id, q]));
    const orderedQs = sessionRow.question_ids.map(id => qById.get(id));

    // Q0: u1 answers correctly in 5s
    const a0 = await api(`/internal/play/${u1Token}/quiz/answer`, 'POST', {
      questionIndex: 0,
      choiceIndex: orderedQs[0].correct_index,
    });
    assert.equal(a0.status, 200);
    assert.equal(a0.json.feedback.isCorrect, true);
    assert.equal(a0.json.feedback.correctIndex, orderedQs[0].correct_index);
    assert.equal(a0.json.state.currentQuestion.index, 1);
    assert.equal('correctIndex' in a0.json.state.currentQuestion, false);

    // Stale double-submit for questionIndex 0 MUST be rejected (STALE)
    const staleRes = await api(`/internal/play/${u1Token}/quiz/answer`, 'POST', {
      questionIndex: 0,
      choiceIndex: orderedQs[0].correct_index,
    });
    assert.equal(staleRes.status, 400);
    assert.equal(staleRes.json.error, 'STALE');

    // Q1: u1 submits after 17s (> 15s + 1s grace) -> server MUST mark expired (0 pt, 15_000ms penalty) even with right choice!
    currentTime = new Date(currentTime.getTime() + 17_000);
    const a1 = await api(`/internal/play/${u1Token}/quiz/answer`, 'POST', {
      questionIndex: 1,
      choiceIndex: orderedQs[1].correct_index,
    });
    assert.equal(a1.status, 200);
    assert.equal(a1.json.feedback.expired, true);
    assert.equal(a1.json.feedback.isCorrect, false);
    assert.equal(a1.json.feedback.timeMs, 15_000);

    // Q2: u1 answers correctly in 4s -> run completes (2/3, 5000 + 15000 + 4000 = 24000ms)
    currentTime = new Date(currentTime.getTime() + 4000);
    const a2 = await api(`/internal/play/${u1Token}/quiz/answer`, 'POST', {
      questionIndex: 2,
      choiceIndex: orderedQs[2].correct_index,
    });
    assert.equal(a2.status, 200);
    assert.equal(a2.json.state.phase, 'completed');
    assert.equal(a2.json.state.summary.score, 2);
    assert.equal(a2.json.state.summary.totalTimeMs, 24_000);
    assert.deepEqual(a2.json.state.provisionalStanding, { rank: 1, totalCompleted: 1, tied: false });

    // u2 gets 3/3 in 9s (3s per question) -> takes provisional rank 1!
    await api(`/internal/play/${u2Token}/action`, 'POST', { action: 'start' });
    for (let idx = 0; idx < 3; idx += 1) {
      currentTime = new Date(currentTime.getTime() + 3000);
      const ans = await api(`/internal/play/${u2Token}/quiz/answer`, 'POST', {
        questionIndex: idx,
        choiceIndex: orderedQs[idx].correct_index,
      });
      if (idx === 2) {
        assert.equal(ans.json.state.phase, 'completed');
        assert.equal(ans.json.state.summary.score, 3);
        assert.deepEqual(ans.json.state.provisionalStanding, { rank: 1, totalCompleted: 2, tied: false });
      }
    }

    // Re-clicking Discord button after completion tells u2 their score directly without minting new active link
    await handleInteraction(makeButton('u2'), dispatch);
    await drainGameQueue();
    assert.match(followUps.at(-1).payload.content, /3\/3/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  // Close Saturday at 21h: atomic podium payouts + Super Samedi Star + token revocation
  await handleSaturday21hBetsResult(client, 0, SAT_21H);
  await drainGameQueue();

  const u2After = await Joueur.findByPk('u2');
  const u1After = await Joueur.findByPk('u1');
  const u3After = await Joueur.findByPk('u3');
  // u2: 10 initial + 15 (1st) + 3*2 (per correct) = 31 pieces, 1 star
  assert.equal(u2After.pieces, 31);
  assert.equal(u2After.etoiles, 1);
  // u1: 10 initial + 8 (2nd) + 2*2 (per correct) = 22 pieces, 0 star
  assert.equal(u1After.pieces, 22);
  assert.equal(u1After.etoiles, 0);
  // u3 didn't play: untouched
  assert.equal(u3After.pieces, 10);

  const closedSession = await QuizSession.findByPk(sessionRow.id);
  assert.equal(closedSession.status, 'closed');

  // Magic links revoked atomically on close
  await assert.rejects(
    resolveMagicLinkToken(u1Token, SAT_21H),
    err => err instanceof MagicLinkError && err.code === 'REVOKED',
  );
  // Podium announced in board channel
  assert.equal(client.boardSent.length, 2);
  assert.match(String(client.boardSent[1]), /GRAND QUIZ/i);
});

test('QUIZ-03: Quiz question bank RBAC (MJ vs Concepteur), bulk import, open-session delete protection & season cleanup', async () => {
  const client = makeFakeClient({ concepteurIds: ['designer-1', 'designer-2'] });
  const server = createInternalApiServer({ secret: API_SECRET, client, now: () => SAT_10H });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const req = async (path, { method = 'GET', actorId = 'test-mj', body } = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${API_SECRET}`,
        'X-Actor-Id': actorId,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };

  try {
    // Non-staff refused (403)
    const noRole = await req('/internal/admin/quiz-questions', { actorId: 'random-user' });
    assert.equal(noRole.status, 403);

    // Concepteur creates a question (auteur_id forced to designer-1 even if spoofed)
    const c1 = await req('/internal/admin/quiz-questions', {
      method: 'POST',
      actorId: 'designer-1',
      body: {
        theme: 'Jeux vidéo',
        question: 'Quel est le plombier de Nintendo ?',
        choices: ['Sonic', 'Mario', 'Link', 'Kirby'],
        correct_index: 1,
        auteur_id: 'test-mj',
      },
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.json.auteur_id, 'designer-1');

    // Bulk import by MJ
    const imp = await req('/internal/admin/quiz-questions/import', {
      method: 'POST',
      actorId: 'test-mj',
      body: {
        questions: [
          { theme: 'Jeux vidéo', question: 'Q2 ?', choices: ['A', 'B', 'C', 'D'], correct_index: 0 },
          { theme: 'Jeux vidéo', question: 'Q3 ?', choices: ['A', 'B', 'C', 'D'], correct_index: 2 },
        ],
      },
    });
    assert.equal(imp.status, 201);
    assert.equal(imp.json.importedCount, 2);

    // Concepteur-1 only sees their own 1 question, MJ sees all 3
    const listC1 = await req('/internal/admin/quiz-questions', { actorId: 'designer-1' });
    assert.equal(listC1.status, 200);
    assert.equal(listC1.json.questions.length, 1);
    const listMj = await req('/internal/admin/quiz-questions', { actorId: 'test-mj' });
    assert.equal(listMj.json.questions.length, 3);

    // Concepteur-2 CANNOT edit or delete Concepteur-1's question (403)
    const badEdit = await req(`/internal/admin/quiz-questions/${c1.json.id}`, {
      method: 'PUT',
      actorId: 'designer-2',
      body: { question: 'Hijacked ?' },
    });
    assert.equal(badEdit.status, 403);
    const badDel = await req(`/internal/admin/quiz-questions/${c1.json.id}`, {
      method: 'DELETE',
      actorId: 'designer-2',
    });
    assert.equal(badDel.status, 403);

    // Open a Saturday Grand Quiz using those 3 questions -> deleting an active question is refused (409 IN_USE)
    await setupActiveBoard();
    await saturday.setSaturdayOverride('quiz_duel', { questionCount: 3, theme: 'Jeux vidéo' });
    const openRes = await saturday.openSaturdayEvent({ now: SAT_10H });
    assert.equal(openRes.opened, true);

    const delInUse = await req(`/internal/admin/quiz-questions/${c1.json.id}`, {
      method: 'DELETE',
      actorId: 'test-mj',
    });
    assert.equal(delInUse.status, 409);
    assert.equal(delInUse.json.error, 'IN_USE');

    // endSeason cancels open QuizSession -> question can now be deleted cleanly
    await endSeason(client, Math.random, { now: SAT_14H, awaitAnnounce: false });
    const cancelledSession = await QuizSession.findOne();
    assert.equal(cancelledSession.status, 'cancelled');

    const delOk = await req(`/internal/admin/quiz-questions/${c1.json.id}`, {
      method: 'DELETE',
      actorId: 'designer-1',
    });
    assert.equal(delOk.status, 200);
    assert.equal(delOk.json.deleted, true);

    // Verify GET /internal/admin/saturday exposes quizBank stock summary
    const satOverview = await req('/internal/admin/saturday', { actorId: 'test-mj' });
    assert.equal(satOverview.status, 200);
    assert.equal(satOverview.json.quizBank.totalInStock, 2);
    assert.ok(satOverview.json.registeredEvents.some(e => e.id === 'quiz_duel'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('QUIZ-03: startSeason cancels any leftover open quiz sessions and preserves quiz_questions bank', async () => {
  await setupActiveBoard();
  await seedQuestions(3, 'Histoire');
  await QuizSession.create({
    context_type: 'saturday_ffa',
    context_key: '2026-10-10',
    question_ids: [1, 2, 3],
    config_snapshot: DEFAULT_QUIZ_DUEL_CONFIG,
    status: 'open',
    created_at: SAT_10H,
  });
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });

  await adminService.startSeason('mario_party', 'standard', 'night_sky', Math.random, 'standard', SAT_14H);
  const s = await QuizSession.findOne();
  assert.equal(s.status, 'cancelled');
  assert.equal(await QuizQuestion.count(), 3);
  assert.equal(await quizService.getQuizBankSummary().then(r => r.totalInStock), 3);
});

test('QUIZ-02 & QUIZ-03: rejects missing WEB_PUBLIC_URL, wrong magic-link scope, NOT_STARTED, ALREADY, INVALID_CHOICE, atomic bulk import rollback & 0-participant close', async () => {
  await setupActiveBoard();
  await seedQuestions(4, 'Histoire');

  // Bulk import atomic rollback: 2nd item invalid -> 0 items inserted
  await assert.rejects(
    quizService.importQuizQuestions([
      { theme: 'Histoire', question: 'Valide ?', choices: ['A', 'B', 'C', 'D'], correct_index: 0 },
      { theme: 'Histoire', question: 'Invalide', choices: ['A', 'B'], correct_index: 0 },
    ], { discordId: 'test-mj', role: 'mj' }, SAT_10H),
    code('QUIZ_VALIDATION'),
  );
  assert.equal(await QuizQuestion.count(), 4);

  // Open Grand Quiz with 3 questions
  await saturday.setSaturdayOverride('quiz_duel', { questionCount: 3, theme: 'Histoire' });
  const openRes = await saturday.openSaturdayEvent({ now: SAT_10H });
  assert.equal(openRes.opened, true);

  // Missing WEB_PUBLIC_URL -> CONFIG error
  config.webPublicUrl = '';
  await assert.rejects(quizService.issueSaturdayQuizMagicLink('u1', SAT_14H), code('CONFIG'));
  config.webPublicUrl = 'https://enigme.example.test';

  const issued = await quizService.issueSaturdayQuizMagicLink('u1', SAT_14H);
  assert.equal(issued.alreadyCompleted, false);
  const token = decodeURIComponent(issued.url.split('/play/')[1]);

  const client = makeFakeClient();
  const server = createInternalApiServer({ secret: API_SECRET, client, now: () => SAT_14H });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const api = async (path, method = 'GET', body) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${API_SECRET}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };

  try {
    // Wrong scope token (motus) on /internal/play/:token/quiz -> 403 SCOPE
    const motusTokenRes = await api('/internal/play/tokens', 'POST', {
      discordId: 'u1',
      scope: 'motus',
      targetId: 'enigma-1',
      expiresAt: SAT_21H.toISOString(),
    });
    assert.equal(motusTokenRes.status, 201);
    const wrongScope = await api(`/internal/play/${motusTokenRes.json.token}/quiz`);
    assert.equal(wrongScope.status, 403);
    assert.equal(wrongScope.json.error, 'SCOPE');

    // Answer before starting -> 400 NOT_STARTED
    const beforeStart = await api(`/internal/play/${token}/quiz/answer`, 'POST', { choiceIndex: 0 });
    assert.equal(beforeStart.status, 400);
    assert.equal(beforeStart.json.error, 'NOT_STARTED');

    // Start run, then invalid choiceIndex -> 400 INVALID_CHOICE
    await api(`/internal/play/${token}/action`, 'POST', { action: 'start' });
    const badChoice = await api(`/internal/play/${token}/quiz/answer`, 'POST', { choiceIndex: 9 });
    assert.equal(badChoice.status, 400);
    assert.equal(badChoice.json.error, 'INVALID_CHOICE');

    // Complete all 3 questions via timeout (choiceIndex: null)
    for (let i = 0; i < 3; i += 1) {
      const r = await api(`/internal/play/${token}/quiz/answer`, 'POST', { questionIndex: i, choiceIndex: null });
      assert.equal(r.status, 200);
      assert.equal(r.json.feedback.expired, true);
    }

    // Extra submission after completion -> 409 ALREADY
    const extra = await api(`/internal/play/${token}/quiz/answer`, 'POST', { choiceIndex: 0 });
    assert.equal(extra.status, 409);
    assert.equal(extra.json.error, 'ALREADY');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  // Test 0-participant sober close on a fresh Saturday
  await saturday.closeSaturdayEvent({ now: SAT_21H });
  const nextSat = new Date('2026-10-17T08:00:00Z');
  const nextSatClose = new Date('2026-10-17T19:00:00Z');
  await saturday.setSaturdayOverride('quiz_duel', { questionCount: 3, theme: 'Histoire' });
  const open2 = await saturday.openSaturdayEvent({ now: nextSat });
  assert.equal(open2.opened, true);
  await handleSaturday21hBetsResult(client, 0, nextSatClose);
  await drainGameQueue();
  assert.match(String(client.boardSent.at(-1)), /Aucun participant/i);
  assert.equal(await MagicLinkToken.count({ where: { scope: 'quiz_duel', revoked_at: null } }), 0);
});
