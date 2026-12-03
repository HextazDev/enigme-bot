const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_SEASON_CONFIG,
  SEASON_PRESETS,
  validateSeasonConfig,
} = require('../src/domain/season-config');

const code = expected => error => error.code === expected;

// --- DUEL-01 : configuration -------------------------------------------------

test('DUEL-01: sameSpaceDuel and the duel section have their defaults in every builtin preset', () => {
  const duel = { defaultStake: 10, homestretchStake: 20, quizQuestionCount: 5 };
  assert.equal(DEFAULT_SEASON_CONFIG.homestretch.sameSpaceDuel, true);
  assert.deepEqual(DEFAULT_SEASON_CONFIG.duel, duel);
  for (const preset of Object.values(SEASON_PRESETS)) {
    assert.equal(preset.homestretch.sameSpaceDuel, true);
    assert.deepEqual(preset.duel, duel);
  }
  assert.equal(validateSeasonConfig({ preset: 'standard' }).preset, 'standard');
});

test('DUEL-01: a historical season_config without duel keys resolves to the defaults (backward compatible)', () => {
  const legacy = structuredClone(DEFAULT_SEASON_CONFIG);
  delete legacy.duel;
  delete legacy.homestretch.sameSpaceDuel;
  const cfg = validateSeasonConfig(legacy);
  assert.equal(cfg.homestretch.sameSpaceDuel, true);
  assert.deepEqual(cfg.duel, DEFAULT_SEASON_CONFIG.duel);
  assert.equal(cfg.preset, 'standard');
});

test('DUEL-01: partial duel input merges onto the base and switches the preset to custom', () => {
  const cfg = validateSeasonConfig({ preset: 'standard', duel: { homestretchStake: 30 }, homestretch: { sameSpaceDuel: false } });
  assert.equal(cfg.preset, 'custom');
  assert.deepEqual(cfg.duel, { defaultStake: 10, homestretchStake: 30, quizQuestionCount: 5 });
  assert.equal(cfg.homestretch.sameSpaceDuel, false);
});

test('DUEL-01: invalid duel values are refused with CONFIG', () => {
  const bad = [
    { duel: { defaultStake: 0 } },
    { duel: { defaultStake: 1001 } },
    { duel: { homestretchStake: 2.5 } },
    { duel: { quizQuestionCount: 2 } },
    { duel: { quizQuestionCount: 16 } },
    { duel: { unknown: 1 } },
    { duel: [] },
    { homestretch: { sameSpaceDuel: 'yes' } },
  ];
  for (const input of bad) {
    assert.throws(() => validateSeasonConfig(input), code('CONFIG'), JSON.stringify(input));
  }
});

// --- DUEL-02 : règles pures ----------------------------------------------------

const duels = require('../src/gamemodes/mario_party/duels');

const player = (discord_id, extra = {}) => ({ discord_id, pieces: 10, position: 5, est_fantome: false, ...extra });

test('DUEL-02: eligible opponents exclude self, ghosts, broke players, busy players and (same space) other cases', () => {
  const me = player('me');
  const players = [me, player('a'), player('ghost', { est_fantome: true }), player('broke', { pieces: 0 }), player('busy'), player('far', { position: 9 })];
  assert.deepEqual(duels.eligibleOpponents(me, players, new Set(['busy']), 5).map(p => p.discord_id), ['a']);
  assert.deepEqual(duels.eligibleOpponents(me, players, new Set(['busy']), null).map(p => p.discord_id), ['a', 'far']);
  assert.deepEqual(duels.eligibleOpponents(player('me', { pieces: 0 }), players, new Set(), null), [], 'a broke challenger never duels');
  assert.deepEqual(duels.eligibleOpponents(me, players, new Set(['me']), null), [], 'a busy challenger never duels');
});

test('DUEL-02: stake cap is min(both coins); default stake depends on the homestretch and is capped', () => {
  const cfg = validateSeasonConfig({ preset: 'custom', season: { maxTours: 30 }, duel: { defaultStake: 10, homestretchStake: 20 } });
  assert.equal(duels.stakeCap(15, 7), 7);
  assert.equal(duels.defaultStake(cfg, 10, 50), 10);
  assert.equal(duels.defaultStake(cfg, 26, 50), 20, 'homestretch stake from the threshold turn');
  assert.equal(duels.defaultStake(cfg, 26, 4), 4, 'capped to what both can pay');
  const off = validateSeasonConfig({ preset: 'custom', homestretch: { turns: 0 } });
  assert.equal(duels.defaultStake(off, 30, 50), 10, 'no homestretch => default stake');
});

test('DUEL-02: a chosen stake must be an integer between 1 and the cap', () => {
  assert.equal(duels.validateStake(5, 7), 5);
  assert.equal(duels.validateStake(7, 7), 7);
  for (const bad of [0, 8, -1, 2.5, Number.NaN]) assert.throws(() => duels.validateStake(bad, 7), code('STAKE'), String(bad));
  assert.throws(() => duels.validateStake(1, 0), code('STAKE'));
});

test('DUEL-02: same-space duels only trigger inside the homestretch with sameSpaceDuel on', () => {
  const on = validateSeasonConfig({ preset: 'custom' });
  const off = validateSeasonConfig({ preset: 'custom', homestretch: { sameSpaceDuel: false } });
  assert.equal(duels.sameSpaceDuelActive(on, 25), false);
  assert.equal(duels.sameSpaceDuelActive(on, 26), true);
  assert.equal(duels.sameSpaceDuelActive(off, 26), false);
});

test('DUEL-02: quiz verdict = correct answers, then cumulated time, perfect tie refunds', () => {
  const run = (score, totalTimeMs, answered = 5) => ({ score, totalTimeMs, answeredCount: answered, completed: answered === 5 });
  const quiz = { questionCount: 5, timePerQuestionSec: 15 };
  assert.equal(duels.quizVerdict(run(4, 50_000), run(3, 10_000), quiz), 'challenger');
  assert.equal(duels.quizVerdict(run(3, 20_000), run(3, 10_000), quiz), 'opponent');
  assert.equal(duels.quizVerdict(run(3, 10_000), run(3, 10_000), quiz), 'tie');
  // A partial run pays the full timer for each unanswered question.
  assert.equal(duels.quizVerdict(run(2, 5_000, 2), run(2, 40_000), quiz), 'opponent');
});

test('DUEL-02: end-of-turn settlement: one player played wins by forfeit, nobody played refunds both', () => {
  const quiz = { questionCount: 5, timePerQuestionSec: 15 };
  const done = { score: 1, totalTimeMs: 70_000, answeredCount: 5, completed: true };
  assert.equal(duels.deadlineVerdict(done, null, quiz), 'challenger');
  assert.equal(duels.deadlineVerdict(null, done, quiz), 'opponent');
  assert.equal(duels.deadlineVerdict({ score: 0, totalTimeMs: 0, answeredCount: 0, completed: false }, null, quiz), 'refund', 'an opened but unanswered run is not a participation');
  assert.equal(duels.deadlineVerdict(null, null, quiz), 'refund');
  assert.equal(duels.deadlineVerdict(done, { score: 3, totalTimeMs: 9_000, answeredCount: 3, completed: false }, quiz), 'opponent', 'two participations are judged normally');
});

test('DUEL-02: dice duel = 1d6 each, highest wins, tie refunds', () => {
  const seq = values => { let i = 0; return () => values[i++]; };
  assert.deepEqual(duels.rollDiceDuel(seq([0.99, 0])), { challengerRoll: 6, opponentRoll: 1, verdict: 'challenger' });
  assert.deepEqual(duels.rollDiceDuel(seq([0, 0.99])), { challengerRoll: 1, opponentRoll: 6, verdict: 'opponent' });
  assert.deepEqual(duels.rollDiceDuel(seq([0.5, 0.5])), { challengerRoll: 4, opponentRoll: 4, verdict: 'tie' });
});

test('DUEL-02: payouts: the winner takes the pot, a tie or a refund gives each stake back', () => {
  assert.deepEqual(duels.duelPayout('challenger', 7), { challenger: 14, opponent: 0, winner: 'challenger' });
  assert.deepEqual(duels.duelPayout('opponent', 7), { challenger: 0, opponent: 14, winner: 'opponent' });
  assert.deepEqual(duels.duelPayout('tie', 7), { challenger: 7, opponent: 7, winner: null });
  assert.deepEqual(duels.duelPayout('refund', 7), { challenger: 7, opponent: 7, winner: null });
});

test('DUEL-02: the minigame registry offers at most 3 choices, quiz_1v1 first', () => {
  assert.equal(duels.DUEL_MINIGAMES.get('quiz_1v1')?.id, 'quiz_1v1');
  assert.deepEqual(duels.DUEL_MINIGAMES.choices().map(g => g.id), ['quiz_1v1']);
  const registry = new duels.DuelMinigameRegistry();
  for (const id of ['a', 'b', 'c', 'd']) registry.register({ id, name: id, emoji: '🎮', description: id });
  assert.deepEqual(registry.choices().map(g => g.id), ['a', 'b', 'c']);
  assert.throws(() => registry.register({ id: 'a', name: 'a', emoji: '🎮', description: 'a' }), /déjà/);
});

// --- DUEL-03..10 : service, séquestre & cycle de vie ------------------------------

const { BoardDuel, Joueur, Plateau, QuizQuestion, QuizRun, QuizSession, TourSnapshot, sequelize } = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const { drainGameQueue } = require('../src/game/transaction');
const { saveTurnSnapshot } = require('../src/game/snapshot');
const { endSeason, setEndgameWait } = require('../src/game/endgame');
const { marioPending } = require('../src/domain/persisted');
const { quizChoicePermutation } = require('../src/saturday/events/quiz-duel-config');
const { resolveMagicLinkToken } = require('../src/services/magic-link');
const boardDuel = require('../src/services/board-duel');
const quizService = require('../src/services/quiz');
const season = require('../src/services/season');
const saturday = require('../src/services/saturday');
const admin = require('../src/services/admin');
const turn = require('../src/gamemodes/mario_party/turn');
const config = require('../src/config');

const T0 = new Date('2026-10-07T10:00:00Z'); // Wednesday 12:00 Paris
const WED_17H = new Date('2026-10-07T15:00:00Z');
const SAT_10H = new Date('2026-10-10T08:00:00Z');
const SUN_11H = new Date('2026-10-11T09:00:00Z');
const seq = values => { let i = 0; return () => values[i++ % values.length]; };

let prevWebPublicUrl;
async function setupBoard({ tour = 10, players = [], season_config } = {}) {
  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);
  prevWebPublicUrl = config.webPublicUrl;
  config.webPublicUrl = 'https://enigme.example.test';
  setEndgameWait(async () => {});
  const plateau = await Plateau.create({
    id: 1, tour, enigme_status: 'finished', game_mode: 'mario_party', game_variant: 'standard', game_map: 'night_sky',
    mode_data: {}, ...(season_config ? { season_config } : {}),
  });
  for (const p of players) {
    await Joueur.create({ pieces: 20, etoiles: 0, est_fantome: false, a_le_droit_de_jouer: true, position: 5, ...p });
  }
  return plateau;
}
async function teardown() {
  await drainGameQueue();
  config.webPublicUrl = prevWebPublicUrl;
}
async function seedQuestions(count) {
  for (let i = 0; i < count; i += 1) {
    await QuizQuestion.create({ theme: 'Duel', question: `Q${i} ?`, choices: ['A', 'B', 'C', 'D'], correct_index: i % 4, statut: 'en_stock', auteur_id: 'test-mj', created_at: T0 });
  }
}
async function plan(userId, caseType = 'Duel', options = {}) {
  return sequelize.transaction(async transaction => {
    const joueur = await Joueur.findByPk(userId, { transaction });
    const plateau = await Plateau.findByPk(1, { transaction });
    return boardDuel.planDuelAfterLanding(joueur, plateau, caseType, transaction, { random: seq([0]), now: T0, ...options });
  });
}
const coins = async id => (await Joueur.findByPk(id)).pieces;
const pendingOf = async id => marioPending((await Joueur.findByPk(id)).action_en_attente);

/** Play a full quiz round for `userId`: `correct` good answers, `msPerAnswer` per question. */
async function playRound(userId, correct, msPerAnswer, start = T0) {
  const issued = await boardDuel.issueBoardDuelMagicLink(userId, start);
  assert.equal(issued.alreadyCompleted, false);
  const magic = await resolveMagicLinkToken(decodeURIComponent(issued.url.split('/play/')[1]), start);
  await quizService.startQuizRun(magic, start);
  const session = await QuizSession.findByPk(Number(magic.targetId));
  let now = start.getTime();
  let last;
  for (let index = 0; index < session.question_ids.length; index += 1) {
    const run = await QuizRun.findOne({ where: { session_id: session.id, discord_id: userId } });
    const question = await QuizQuestion.findByPk(session.question_ids[index]);
    const order = quizChoicePermutation(run.choice_seed, index);
    const good = order.indexOf(question.correct_index);
    now += msPerAnswer;
    last = await quizService.submitQuizAnswer(magic, { questionIndex: index, choiceIndex: index < correct ? good : (good + 1) % 4 }, new Date(now));
  }
  return last;
}

test('DUEL-03: a Duel space with one eligible opponent escrows the default stake of both players and opens a 1v1 quiz', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 7, position: 40 }, { discord_id: 'g', est_fantome: true }, { discord_id: 'z', pieces: 0 }] });
  await seedQuestions(6);
  const step = await plan('a');
  assert.equal(step.kind, 'started');
  assert.equal(step.start.mode, 'quiz');
  assert.equal(step.start.duel.stake, 7, 'default 10 capped to min(30, 7)');
  assert.equal(await coins('a'), 23);
  assert.equal(await coins('b'), 0);
  const duel = await BoardDuel.findByPk(step.start.duel.id);
  assert.deepEqual([duel.status, duel.pot, duel.minigame_id, duel.challenger_id, duel.opponent_id], ['open', 14, 'quiz_1v1', 'a', 'b']);
  const session = await QuizSession.findByPk(duel.quiz_session_id);
  assert.equal(session.context_type, 'board_duel');
  assert.equal(session.question_ids.length, 5);
  assert.equal(await QuizQuestion.count({ where: { statut: 'archivee' } }), 5, 'drawn questions are archived like on Saturday');
  assert.equal(await pendingOf('a'), null);
  await teardown();
});

test('DUEL-03: in the homestretch the Duel space uses the boosted default stake', async () => {
  await setupBoard({ tour: 27, players: [{ discord_id: 'a', pieces: 50 }, { discord_id: 'b', pieces: 50, position: 40 }] });
  await seedQuestions(5);
  const step = await plan('a');
  assert.equal(step.start.duel.stake, 20);
  await teardown();
});

test('DUEL-03: several eligible opponents => duel_pick_target (ghosts, broke and busy players excluded)', async () => {
  await setupBoard({ players: [{ discord_id: 'a' }, { discord_id: 'b', pieces: 5 }, { discord_id: 'c', pieces: 9 }, { discord_id: 'g', est_fantome: true }, { discord_id: 'z', pieces: 0 }, { discord_id: 'x' }, { discord_id: 'y' }] });
  await BoardDuel.create({ tour: 10, challenger_id: 'x', opponent_id: 'y', minigame_id: 'quiz_1v1', stake: 1, pot: 2, status: 'open', created_at: T0 });
  const step = await plan('a');
  assert.equal(step.kind, 'pending');
  assert.equal(step.pending.type, 'duel_pick_target');
  assert.deepEqual(step.pending.candidates, ['c', 'b'], 'richest first');
  assert.deepEqual(await pendingOf('a'), step.pending);
  await teardown();
});

test('DUEL-03: a Duel space without opponent or without coins is skipped cleanly; a busy challenger never duels', async () => {
  await setupBoard({ players: [{ discord_id: 'a' }, { discord_id: 'g', est_fantome: true }] });
  assert.deepEqual(await plan('a'), { kind: 'skipped', origin: 'duel_space', challengerId: 'a', reason: 'no_opponent' });
  await Joueur.create({ discord_id: 'b', pieces: 5, position: 40, est_fantome: false });
  await Joueur.update({ pieces: 0 }, { where: { discord_id: 'a' } });
  assert.equal((await plan('a')).reason, 'no_coins');
  assert.equal(await coins('b'), 5);
  await Joueur.update({ pieces: 5 }, { where: { discord_id: 'a' } });
  await Joueur.create({ discord_id: 'c', pieces: 5, position: 41, est_fantome: false });
  await BoardDuel.create({ tour: 10, challenger_id: 'a', opponent_id: 'c', minigame_id: 'quiz_1v1', stake: 1, pot: 2, status: 'open', created_at: T0 });
  assert.equal((await plan('a')).reason, 'busy', 'a challenger already in an open duel is told so');
  await teardown();
});

test('DUEL-04: same-space duel only in the homestretch, against active players with coins on the same space; asks for the stake', async () => {
  await setupBoard({ tour: 25, players: [{ discord_id: 'a' }, { discord_id: 'b', pieces: 8 }, { discord_id: 'far', position: 6 }] });
  assert.equal(await plan('a', 'Bleue'), null, 'turn 25 is not in the homestretch');
  await Plateau.update({ tour: 26 }, { where: { id: 1 } });
  const step = await plan('a', 'Bleue');
  assert.equal(step.kind, 'pending');
  assert.equal(step.pending.type, 'duel_pick_stake');
  assert.equal(step.pending.opponentId, 'b');
  assert.equal(await coins('a'), 20, 'nothing is escrowed before the stake is chosen');
  await teardown();
});

test('DUEL-04: sameSpaceDuel off, nobody else on the space, or the other player is a ghost => no duel', async () => {
  await setupBoard({ tour: 26, players: [{ discord_id: 'a' }, { discord_id: 'g', est_fantome: true }], season_config: { preset: 'custom', homestretch: { sameSpaceDuel: false } } });
  await Joueur.create({ discord_id: 'b', position: 5, pieces: 3 });
  assert.equal(await plan('a', 'Bleue'), null);
  await Plateau.update({ season_config: null }, { where: { id: 1 } });
  await Joueur.update({ position: 9 }, { where: { discord_id: 'b' } });
  assert.equal(await plan('a', 'Bleue'), null);
  await teardown();
});

test('DUEL-04: the duel is detected after a mini-game / dropped item resolution too (landing settled)', async () => {
  await setupBoard({ tour: 26, players: [{ discord_id: 'a', position: 5, action_en_attente: { type: 'drop_item', case: 5, token: 'tok', itemKey: 'DE_0_1_2' } }, { discord_id: 'b', position: 5 }] });
  const result = await turn.resolveDroppedItem({ id: 'a', username: 'A' }, 'new', { now: T0, random: seq([0]) }, 'tok');
  assert.equal(result.duel?.kind, 'pending');
  assert.equal(result.duel.pending.type, 'duel_pick_stake');
  await teardown();
});

test('DUEL-05: the chosen stake is bounded by min(both coins) re-read at escrow; stale tokens are refused', async () => {
  await setupBoard({ tour: 26, players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 12 }] });
  await seedQuestions(5);
  const { pending } = await plan('a', 'Bleue');
  assert.deepEqual(await boardDuel.duelStakeBounds('a', pending.token), { cap: 12, defaultStake: 12, opponentId: 'b' });
  await assert.rejects(boardDuel.chooseDuelStake('a', 'old-token', 5, { now: T0 }), code('STALE'));
  await Joueur.update({ pieces: 4 }, { where: { discord_id: 'b' } }); // b spent coins meanwhile
  await assert.rejects(boardDuel.chooseDuelStake('a', pending.token, 5, { now: T0 }), code('STAKE'));
  assert.deepEqual(await pendingOf('a'), pending, 'a refused stake keeps the choice pending');
  assert.equal(await coins('a'), 30);
  const step = await boardDuel.chooseDuelStake('a', pending.token, 4, { now: T0, random: seq([0]) });
  assert.equal(step.start.duel.stake, 4);
  assert.deepEqual([await coins('a'), await coins('b')], [26, 0]);
  await assert.rejects(boardDuel.chooseDuelStake('a', pending.token, 1, { now: T0 }), code('STALE'), 'no double escrow');
  await teardown();
});

test('DUEL-05: target choice must be an offered, still eligible opponent; the 60 s expiry picks one at random then the default stake', async () => {
  await setupBoard({ tour: 26, players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 9 }, { discord_id: 'c', pieces: 15 }, { discord_id: 'far', position: 7 }] });
  await seedQuestions(5);
  const { pending } = await plan('a', 'Bleue');
  assert.equal(pending.type, 'duel_pick_target');
  await assert.rejects(boardDuel.chooseDuelTarget('a', pending.token, 'far'), code('TARGET'));
  await Joueur.update({ est_fantome: true }, { where: { discord_id: 'c' } });
  await assert.rejects(boardDuel.chooseDuelTarget('a', pending.token, 'c'), code('TARGET'));
  const next = await boardDuel.expireDuelPending('a', pending.token, { random: seq([0.99]), now: T0 });
  assert.equal(next.pending.type, 'duel_pick_stake');
  assert.equal(next.pending.opponentId, 'b', 'only b is still eligible');
  assert.equal(await boardDuel.expireDuelPending('a', pending.token, { now: T0 }), null, 'an old timer is ignored');
  const started = await boardDuel.expireDuelPending('a', next.pending.token, { random: seq([0]), now: T0 });
  assert.equal(started.start.duel.stake, 9, 'default stake 20 capped to 9');
  await teardown();
});

test('DUEL-06: QCM bank too small => instant dice duel (1d6 each), pot paid at once, fallback reported for the MJ alert', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(2);
  const step = await plan('a', 'Duel', { random: seq([0, 0.99, 0]) });
  assert.equal(step.start.mode, 'dice');
  assert.deepEqual(step.start.fallback, { available: 2, required: 5, reserved: 0, alert: true });
  assert.deepEqual([step.start.dice.challengerRoll, step.start.dice.opponentRoll], [1, 6]);
  assert.deepEqual([await coins('a'), await coins('b')], [20, 40]);
  const duel = await BoardDuel.findByPk(step.start.duel.id);
  assert.deepEqual([duel.status, duel.minigame_id, duel.winner_id, duel.quiz_session_id], ['resolved', 'dice_1v1', 'b', null]);
  assert.equal(await QuizQuestion.count({ where: { statut: 'archivee' } }), 0);
  await teardown();
});

test('DUEL-06: the questions of the next Saturday Grand Quiz are reserved: a duel that would starve it falls back to dice', async () => {
  const season_config = { preset: 'custom', saturday: { rotation: ['quiz_duel'], eventConfigs: { quiz_duel: { questionCount: 6 } } } };
  await setupBoard({ season_config, players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(10);
  const step = await plan('a', 'Duel', { random: seq([0.5]) });
  assert.equal(step.start.mode, 'dice', '10 in stock < 5 (duel) + 6 (Saturday)');
  assert.deepEqual(step.start.fallback, { available: 10, required: 5, reserved: 6, alert: true });
  assert.equal(await QuizQuestion.count({ where: { statut: 'en_stock' } }), 10, 'the Saturday stock is untouched');
  await seedQuestions(1);
  assert.equal((await plan('b', 'Duel')).start.mode, 'quiz', '11 in stock is enough for both');
  await teardown();
});

test('DUEL-06: the MJ alert of the dice fallback is sent once per turn', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }, { discord_id: 'c', pieces: 30, position: 41 }] });
  const duelAgainst = async (challenger, opponent) => {
    const step = await plan(challenger, 'Duel', { random: seq([0.5]) });
    if (step.kind !== 'pending') return step;
    return boardDuel.chooseDuelTarget(challenger, step.pending.token, opponent, { random: seq([0.5]), now: T0 });
  };
  assert.equal((await duelAgainst('a', 'b')).start.fallback.alert, true);
  assert.equal((await duelAgainst('c', 'a')).start.fallback.alert, false, 'same turn: no second alert');
  await Plateau.update({ tour: 11 }, { where: { id: 1 } });
  assert.equal((await duelAgainst('b', 'c')).start.fallback.alert, true, 'next turn: alert again');
  await teardown();
});

test('DUEL-06: a dice tie gives each stake back', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  const step = await plan('a', 'Duel', { random: seq([0.5]) });
  assert.equal(step.start.resolution.verdict, 'tie');
  assert.deepEqual([await coins('a'), await coins('b')], [30, 30]);
  await teardown();
});

test('DUEL-07: anti-dodge: the opponent cannot roll before finishing his round; his round unblocks him', async () => {
  await setupBoard({ players: [{ discord_id: 'a', a_le_droit_de_jouer: false, a_joue_ce_tour: true }, { discord_id: 'b', position: 40 }] });
  await seedQuestions(5);
  await plan('a');
  await assert.rejects(turn.startTurn({ id: 'b', username: 'B' }, { now: T0 }), code('DUEL_PENDING'));
  const status = await boardDuel.getPlayerDuelStatus('b');
  assert.deepEqual([status.role, status.rivalId, status.myRoundDone, status.rivalRoundDone], ['opponent', 'a', false, false]);
  await playRound('b', 3, 2000);
  await sequelize.transaction(t => boardDuel.assertNoPendingDuelRound('b', t));
  assert.equal((await boardDuel.issueBoardDuelMagicLink('b', T0)).alreadyCompleted, true);
  await teardown();
});

test('DUEL-07: only duellists get a duel magic link', async () => {
  await setupBoard({ players: [{ discord_id: 'a' }, { discord_id: 'b', position: 40 }, { discord_id: 'c', position: 41 }] });
  await seedQuestions(5);
  await plan('a', 'Duel', { random: seq([0]) });
  await assert.rejects(boardDuel.issueBoardDuelMagicLink('c', T0), code('NO_DUEL'));
  await teardown();
});

test('DUEL-08: both rounds finished => immediate verdict in the answer transaction (correct answers, then time)', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  const { start } = await plan('a', 'Duel', { random: seq([0.3]) });
  const first = await playRound('a', 4, 9000);
  assert.equal(first.duelResolution, null, 'waiting for the opponent');
  assert.equal(first.state.phase, 'completed');
  assert.deepEqual(first.state.duel, { stake: 10, pot: 20, rivalDone: false, outcome: 'pending' });
  assert.equal(first.state.provisionalStanding, null, 'no FFA standing in a duel');
  const second = await playRound('b', 4, 1000);
  assert.equal(second.duelResolution.verdict, 'opponent', 'same score, b was faster');
  assert.deepEqual([await coins('a'), await coins('b')], [20, 40]);
  const duel = await BoardDuel.findByPk(start.duel.id);
  assert.deepEqual([duel.status, duel.winner_id], ['resolved', 'b']);
  assert.equal((await QuizSession.findByPk(duel.quiz_session_id)).status, 'closed');
  assert.deepEqual(second.state.duel, { stake: 10, pot: 20, rivalDone: true, outcome: 'won' });
  await teardown();
});

test('DUEL-08: a perfect tie refunds both stakes', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  await plan('a');
  await playRound('a', 2, 3000);
  const last = await playRound('b', 2, 3000);
  assert.equal(last.duelResolution.verdict, 'tie');
  assert.deepEqual([await coins('a'), await coins('b')], [30, 30]);
  await teardown();
});

test('DUEL-09: the 17h transition settles open duels: forfeit win, double forfeit refund, dropped set-ups', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }, { discord_id: 'c', pieces: 30, position: 41 }, { discord_id: 'd', pieces: 30, position: 42 }, { discord_id: 'e', pieces: 30, position: 43 }] });
  await seedQuestions(10);
  await Joueur.update({ position: 99 }, { where: {} });
  const ab = await sequelize.transaction(async t => boardDuel.planDuelAfterLanding(await Joueur.findByPk('a', { transaction: t }), await Plateau.findByPk(1, { transaction: t }), 'Duel', t, { random: seq([0]), now: T0 }));
  // a picks among b..e: pick b explicitly
  const abStep = await boardDuel.chooseDuelTarget('a', ab.pending.token, 'b', { random: seq([0]), now: T0 });
  assert.equal(abStep.kind, 'started');
  const cd = await plan('c');
  const cdStep = await boardDuel.chooseDuelTarget('c', cd.pending.token, 'd', { random: seq([0]), now: T0 });
  assert.equal(cdStep.kind, 'started');
  await Joueur.update({ action_en_attente: { type: 'duel_pick_target', case: 99, token: 'setup', origin: 'duel_space', candidates: ['a'] } }, { where: { discord_id: 'e' } });
  await playRound('a', 1, 5000);
  const result = await season.dailyTransition(WED_17H, seq([0]));
  assert.equal(result.duels.length, 2);
  const [first, second] = result.duels;
  assert.deepEqual([first.verdict, first.reason], ['challenger', 'deadline']);
  assert.equal(second.verdict, 'refund');
  assert.deepEqual([await coins('a'), await coins('b'), await coins('c'), await coins('d')], [40, 20, 30, 30]);
  assert.equal(await BoardDuel.count({ where: { status: 'open' } }), 0);
  assert.equal(await pendingOf('e'), null, 'unfinished set-up dropped, nothing escrowed');
  await teardown();
});

test('DUEL-09: the black market opening, the Saturday opening and the MJ skip also settle open duels', async () => {
  for (const [label, run] of [
    ['black market', () => season.openBlackMarket(SUN_11H, seq([0]))],
    ['saturday', () => saturday.openSaturdayEvent({ now: SAT_10H })],
    ['skip', () => admin.skipEnigma(seq([0]))],
  ]) {
    await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
    await seedQuestions(5);
    await plan('a');
    const result = await run();
    assert.equal(result.duels?.length, 1, label);
    assert.equal(result.duels[0].verdict, 'refund', label);
    assert.deepEqual([await coins('a'), await coins('b')], [30, 30], label);
    await teardown();
  }
});

test('DUEL-10: end of season refunds and cancels open duels before the ranking; a new season cancels them', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  const { start } = await plan('a');
  const fake = { channels: { cache: new Map(), fetch: async () => null }, users: { fetch: async id => ({ username: id }) } };
  await endSeason(fake, seq([0]), { now: WED_17H, awaitAnnounce: false });
  assert.equal((await BoardDuel.findByPk(start.duel.id)).status, 'cancelled');
  assert.deepEqual([await coins('a'), await coins('b')], [30, 30]);
  assert.equal(await QuizQuestion.count({ where: { statut: 'en_stock' } }), 5, 'unplayed questions go back to stock');

  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  const second = await plan('a');
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } }); // defensive: a duel left open by an older version
  await admin.startSeason('mario_party', 'standard', 'night_sky', seq([0.1, 0.2, 0.3, 0.4, 0.5]), undefined, WED_17H);
  assert.equal((await BoardDuel.findByPk(second.start.duel.id)).status, 'cancelled');
  await teardown();
});

test('DUEL-11: undoTurn of the challenger cancels his open duel without double refund', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  await sequelize.transaction(async t => saveTurnSnapshot(await Joueur.findByPk('a', { transaction: t }), await Plateau.findByPk(1, { transaction: t }), t));
  await new Promise(resolve => setTimeout(resolve, 5));
  const { start } = await plan('a');
  await admin.undoTurn('a');
  assert.equal((await BoardDuel.findByPk(start.duel.id)).status, 'cancelled');
  assert.deepEqual([await coins('a'), await coins('b')], [30, 30], 'stakes restored exactly once');
  await teardown();
});

const snapshotOf = id => sequelize.transaction(async t => saveTurnSnapshot(await Joueur.findByPk(id, { transaction: t }), await Plateau.findByPk(1, { transaction: t }), t));
const totalCoins = async () => (await Joueur.findAll()).reduce((sum, j) => sum + j.pieces, 0);

test('DUEL-11: undoTurn of an opponent whose snapshot predates the escrow cancels the duel without creating coins', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  await snapshotOf('b');
  await new Promise(resolve => setTimeout(resolve, 5));
  const { start } = await plan('a');
  await admin.undoTurn('b');
  assert.equal((await BoardDuel.findByPk(start.duel.id)).status, 'cancelled');
  assert.deepEqual([await coins('a'), await coins('b')], [30, 30], 'both restored to their pre-escrow balance, once');
  await teardown();
});

test('DUEL-11: undoTurn of a third player restores both duellists: their open duel is cancelled, no coins are created at the deadline', async () => {
  await setupBoard({ players: [{ discord_id: 'x', pieces: 0, position: 60 }, { discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  await snapshotOf('x');
  await new Promise(resolve => setTimeout(resolve, 5));
  const { start } = await plan('a');
  assert.equal(start.duel.opponentId, 'b');
  await playRound('a', 3, 1000);
  await admin.undoTurn('x');
  assert.equal((await BoardDuel.findByPk(start.duel.id)).status, 'cancelled');
  assert.equal(await totalCoins(), 60, 'the escrowed pot is not paid on top of the restored balances');
  await sequelize.transaction(t => boardDuel.settleOpenDuelsInTransaction(t, WED_17H));
  assert.equal(await totalCoins(), 60, 'nothing left to settle');
  await teardown();
});

test('DUEL-11: undoTurn is refused when a duel was settled after the snapshot, even between two other players (DUEL_RESOLVED)', async () => {
  await setupBoard({ players: [{ discord_id: 'x', pieces: 0, position: 60 }, { discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  for (const id of ['x', 'a']) await snapshotOf(id);
  await new Promise(resolve => setTimeout(resolve, 5));
  await plan('a');
  await playRound('a', 1, 1000);
  await playRound('b', 2, 1000);
  await assert.rejects(admin.undoTurn('a'), code('DUEL_RESOLVED'));
  await assert.rejects(admin.undoTurn('x'), code('DUEL_RESOLVED'));
  assert.equal(await TourSnapshot.count(), 2, 'refused undo keeps the snapshots');
  await teardown();
});

test('DUEL-12: a kicked duellist: the open duel is cancelled and the other player gets his stake back', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  const { start } = await plan('a');
  await admin.kickPlayer('b');
  assert.equal((await BoardDuel.findByPk(start.duel.id)).status, 'cancelled');
  assert.equal(await coins('a'), 30);
  await teardown();
});

test('DUEL-13: persisted duel choices and duel rows are validated', async () => {
  assert.throws(() => marioPending({ type: 'duel_pick_target', case: 3, token: 't', origin: 'duel_space', candidates: [] }), TypeError);
  assert.throws(() => marioPending({ type: 'duel_pick_stake', case: 3, token: 't', origin: 'duel_space', opponentId: 'b' }), TypeError);
  assert.throws(() => marioPending({ type: 'duel_pick_game', case: 3, token: 't', origin: 'duel_space', opponentId: 'b', games: ['a', 'b', 'c', 'd'] }), TypeError);
  assert.deepEqual(marioPending({ type: 'duel_pick_stake', case: 3, token: 't', origin: 'same_space', opponentId: 'b' }), { type: 'duel_pick_stake', case: 3, token: 't', origin: 'same_space', opponentId: 'b' });
  await setupBoard();
  await assert.rejects(BoardDuel.create({ tour: 1, challenger_id: 'a', opponent_id: 'b', minigame_id: 'quiz_1v1', stake: 1, pot: 2, status: 'weird', created_at: T0 }), TypeError);
  await assert.rejects(BoardDuel.create({ tour: 1, challenger_id: 'a', opponent_id: 'a', minigame_id: 'quiz_1v1', stake: 1, pot: 2, created_at: T0 }), TypeError);
  await teardown();
});

// --- DUEL-14 : Discord (/jouer, modale, routeur, annonces) ------------------------------

const { Collection } = require('discord.js');
const { createDispatcher } = require('../src/discord/router');
const { opensModal } = require('../src/discord/interaction');
const { clearAllPendingTimers } = require('../src/discord/pending-timers');
const { ids } = require('../src/discord/custom-ids');
const jouer = require('../src/commands/jouer');
const duelDiscord = require('../src/gamemodes/mario_party/duel-discord');

const sentBoard = [];
const fakeClient = {
  channels: { fetch: async () => ({ send: async payload => { sentBoard.push(payload); } }), cache: new Map() },
  users: { fetch: async id => ({ username: `user-${id}`, send: async () => {} }), cache: new Map() },
};
const dispatch = createDispatcher(new Collection([['jouer', jouer]]));
function flatComponents(payload) {
  return payload.components?.flatMap(c => { const json = c.toJSON ? c.toJSON() : c; return json.type === 17 ? json.components : [json]; }) ?? [];
}
const textOf = payload => payload.content ?? flatComponents(payload).filter(c => c.type === 10).map(c => c.content).join('\n');
const customIds = payload => flatComponents(payload).filter(c => c.type === 1).flatMap(row => row.components.map(c => c.custom_id));
function fakeComponent(userId, customId, values) {
  const calls = [];
  return {
    calls, customId, values, client: fakeClient, deferred: true, replied: false, user: { id: userId, username: userId },
    isChatInputCommand: () => false, isModalSubmit: () => false, isButton: () => !values, isStringSelectMenu: () => !!values,
    editReply: async payload => { calls.push(['edit', payload]); },
    followUp: async payload => { calls.push(['follow', payload]); },
    showModal: async modal => { calls.push(['modal', modal]); },
  };
}

test('DUEL-14: /jouer shows the duel button and disables the die while the round is unfinished', async () => {
  await setupBoard({ players: [{ discord_id: 'a', a_le_droit_de_jouer: false }, { discord_id: 'b', position: 40 }] });
  await seedQuestions(5);
  await plan('a');
  let reply;
  await jouer.execute({ user: { id: 'b' }, client: fakeClient, editReply: async payload => { reply = payload; } });
  await drainGameQueue();
  assert.match(textOf(reply), /Duel en cours contre <@a>/);
  assert.ok(customIds(reply).includes('duel_play'));
  const roll = flatComponents(reply).filter(c => c.type === 1).flatMap(r => r.components).find(c => c.custom_id === 'lancer_de');
  assert.equal(roll.disabled, true, 'the die is blocked (anti-dodge)');
  await playRound('b', 1, 1000);
  await jouer.execute({ user: { id: 'b' }, client: fakeClient, editReply: async payload => { reply = payload; } });
  await drainGameQueue();
  assert.match(textOf(reply), /en attente de <@a>/);
  assert.ok(!customIds(reply).includes('duel_play'));
  await teardown();
});

test('DUEL-14: the stake modal button is declared in opensModal; the router walks prompt -> modal -> escrow', async () => {
  assert.equal(opensModal({ isChatInputCommand: () => false, isButton: () => true, customId: ids.duelStakeModal.encode('abc') }), true);
  assert.equal(opensModal({ isChatInputCommand: () => false, isButton: () => true, customId: ids.duelStakeDefault.encode('abc') }), false);
  await setupBoard({ tour: 26, players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 12 }] });
  await seedQuestions(5);
  try {
    const { pending } = await plan('a', 'Bleue');
    const open = fakeComponent('a', ids.duelStakeModal.encode(pending.token));
    await dispatch(open);
    const modal = open.calls.find(([kind]) => kind === 'modal')[1].toJSON();
    assert.equal(modal.custom_id, `modal_duel_stake_${pending.token}`);
    assert.match(modal.components[0].components[0].label, /1 à 12/);
    const calls = [];
    const submit = {
      customId: modal.custom_id, client: fakeClient, deferred: true, replied: false, user: { id: 'a', username: 'A' },
      isChatInputCommand: () => false, isModalSubmit: () => true, isButton: () => false, isStringSelectMenu: () => false,
      fields: { getTextInputValue: () => '13' },
      editReply: async payload => { calls.push(payload); },
    };
    await assert.rejects(dispatch(submit), code('STAKE'));
    submit.fields.getTextInputValue = () => '12abc';
    await assert.rejects(dispatch(submit), code('STAKE'), 'digits only');
    submit.fields.getTextInputValue = () => '5';
    await dispatch(submit);
    await drainGameQueue();
    assert.deepEqual([await coins('a'), await coins('b')], [25, 7]);
    assert.match(textOf(calls.at(-1)), /Duel lancé contre <@b>/);
    assert.ok(customIds(calls.at(-1)).includes('duel_play'));
    assert.ok(sentBoard.some(m => typeof m === 'string' && /DUEL !/.test(m)), 'public announcement after commit');
    await assert.rejects(dispatch(fakeComponent('a', ids.duelStakeDefault.encode(pending.token))), code('STALE'));
  } finally {
    clearAllPendingTimers();
    await teardown();
  }
});

test('DUEL-14: the stake input is sized on the cap, whatever its number of digits (no hidden 4-digit limit)', () => {
  const { stakeMaxLength } = require('../src/gamemodes/mario_party/duel-discord');
  assert.equal(stakeMaxLength(12), 2);
  assert.equal(stakeMaxLength(12345), 5);
});

test('DUEL-14: the target select menu, the duel button (magic link) and announcements of settled duels', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }, { discord_id: 'c', pieces: 30, position: 41 }] });
  await seedQuestions(5);
  try {
    const { pending } = await plan('a');
    const pickMenu = fakeComponent('a', ids.duelTarget.encode(pending.token), ['c']);
    await dispatch(pickMenu);
    await drainGameQueue();
    assert.equal((await BoardDuel.findOne()).opponent_id, 'c');
    const play = fakeComponent('c', 'duel_play');
    await dispatch(play);
    await drainGameQueue();
    const follow = play.calls.find(([kind]) => kind === 'follow')[1];
    assert.equal(follow.flags, 64, 'the magic link is ephemeral');
    assert.match(follow.components[0].toJSON().components[0].url, /^https:\/\/enigme\.example\.test\/play\//);
    const result = await season.dailyTransition(WED_17H, seq([0]));
    const text = duelDiscord.formatDuelResolution(result.duels[0]);
    assert.match(text, /personne n'a joué/);
  } finally {
    clearAllPendingTimers();
    await teardown();
  }
});

test('DUEL-14: the WebApp answer response never carries the duel resolution', async () => {
  const { getPlaySessionHandler } = require('../src/services/magic-link');
  require('../src/api/routes/play-quiz');
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  await plan('a');
  await playRound('a', 5, 1000);
  const issued = await boardDuel.issueBoardDuelMagicLink('b', T0);
  const magic = await resolveMagicLinkToken(decodeURIComponent(issued.url.split('/play/')[1]), T0);
  const handler = getPlaySessionHandler('quiz_duel');
  await handler.handleAction(magic, { action: 'start' }, T0, { client: fakeClient });
  let payload;
  for (let index = 0; index < 5; index += 1) {
    payload = await handler.handleAction(magic, { action: 'answer', questionIndex: index, choiceIndex: null }, new Date(T0.getTime() + 1000 * (index + 1)), { client: fakeClient });
  }
  assert.equal('duelResolution' in payload, false);
  assert.equal((await BoardDuel.findOne()).status, 'resolved');
  await drainGameQueue();
  assert.ok(sentBoard.some(m => typeof m === 'string' && /remporte le pot/.test(m)));
  await teardown();
});

// --- DUEL-15 : Canvas, plateau & annonce de Dernière Ligne Droite -------------------------

test('DUEL-15: the Duel space has its own Canvas colour and night_sky is unchanged (no Duel space)', () => {
  const { caseColor } = require('../src/utils/canvas');
  const { getMode } = require('../src/gamemodes/registry');
  assert.notEqual(caseColor('Duel'), caseColor('Inconnue'));
  assert.notEqual(caseColor('Duel'), caseColor('Bleue'));
  assert.equal(getMode('mario_party').getBoardCases('night_sky').some(c => c.type === 'Duel'), false);
});

test('DUEL-15: the homestretch announcement lists the same-space duel (and the boosted Duel space stake) only when enabled', async () => {
  const { formatHomestretchAnnouncement } = require('../src/gamemodes/mario_party/homestretch');
  const base = { tour: 26, threshold: 26, turns: 5, maxTours: 30, recipients: [] };
  const effects = { doubleBlueRed: null, lastPlaceBonus: null, blackMarketShop: false };
  const on = formatHomestretchAnnouncement({ ...base, effects: { ...effects, sameSpaceDuel: true, duelSpaceStake: 20 } }, id => id);
  assert.match(on, /Duel 1v1/);
  assert.match(on, /20 pièces/);
  const off = formatHomestretchAnnouncement({ ...base, effects: { ...effects, sameSpaceDuel: false, duelSpaceStake: null } }, id => id);
  assert.doesNotMatch(off, /Duel/);

  await setupBoard({ tour: 25, players: [{ discord_id: 'a', etoiles: 1 }, { discord_id: 'b' }] });
  const entered = await admin.skipEnigma(seq([0]));
  assert.equal(entered.homestretch.effects.sameSpaceDuel, true);
  assert.equal(entered.homestretch.effects.duelSpaceStake, null, 'night_sky has no Duel space');
  await teardown();
});

test('DUEL-08: after the verdict the finished page stays readable (verdict shown) but no action is accepted', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  await plan('a');
  const issued = await boardDuel.issueBoardDuelMagicLink('a', T0);
  const magicA = await resolveMagicLinkToken(decodeURIComponent(issued.url.split('/play/')[1]), T0);
  await playRound('a', 1, 1000);
  await playRound('b', 3, 1000);
  const state = await quizService.getQuizPlayState(magicA, T0);
  assert.equal(state.phase, 'completed');
  assert.equal(state.duel.outcome, 'lost');
  await assert.rejects(quizService.startQuizRun(magicA, T0), code('CLOSED'));
  await teardown();
});

test('DUEL-08: a duel quiz nobody started cannot be opened once the duel is settled', async () => {
  await setupBoard({ players: [{ discord_id: 'a', pieces: 30 }, { discord_id: 'b', pieces: 30, position: 40 }] });
  await seedQuestions(5);
  await plan('a');
  const issued = await boardDuel.issueBoardDuelMagicLink('b', T0);
  const magicB = await resolveMagicLinkToken(decodeURIComponent(issued.url.split('/play/')[1]), T0);
  await season.dailyTransition(WED_17H, seq([0]));
  await assert.rejects(quizService.getQuizPlayState(magicB, T0), code('CLOSED'));
  await teardown();
});
