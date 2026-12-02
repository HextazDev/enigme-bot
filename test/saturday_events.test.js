const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');
const { Joueur, Plateau, TourSnapshot, sequelize } = require('../src/db/models');
const {
  DEFAULT_SEASON_CONFIG,
  SEASON_PRESETS,
  validateSeasonConfig,
} = require('../src/domain/season-config');
const {
  SaturdayEventRegistry,
  getSaturdayEvent,
  requireSaturdayEvent,
  registerSaturdayEvent,
  unregisterSaturdayEvent,
  listSaturdayEvents,
} = require('../src/saturday/registry');
const {
  YOSHI_RUNNERS,
  splitDiscordMessage,
  yoshiRaceEvent,
} = require('../src/saturday/events/yoshi-race');
const { validatePersistedSaturdayState } = require('../src/saturday/event-interface');
const saturday = require('../src/services/saturday');
const admin = require('../src/services/admin');
const {
  handleSaturday10hBets,
  handleSaturday21hBetsResult,
  catchUpSaturdayBets,
  resumeAfterRestart,
  stopCronJobs,
} = require('../src/game/cron');
const { endSeason } = require('../src/game/endgame');
const { getLockedUser, withScheduledLock } = require('../src/game/transaction');
const { handleInteraction, opensModal } = require('../src/discord/interaction');
const { createDispatcher } = require('../src/discord/router');
const { ids } = require('../src/discord/custom-ids');
const adminCmd = require('../src/commands/admin');
const jouerCmd = require('../src/commands/jouer');
const config = require('../src/config');

const code = expected => error => error && error.code === expected;

function makeClient() {
  const sent = [];
  return {
    sent,
    channels: {
      fetch: async id => ({
        send: async payload => { sent.push({ id, payload }); },
      }),
    },
    users: {
      fetch: async id => ({ username: `User_${id}`, send: async () => {} }),
      cache: new Map(),
    },
  };
}

function makeMockPlugin(id = 'mock_duel') {
  return {
    id,
    name: 'Duel Test',
    emoji: '⚔️',
    uiMode: 'web',
    description: 'Plugin de test pour la rotation du samedi.',
    defaultConfig: { rounds: 5, starReward: false },
    validateConfig(raw) {
      const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      const rounds = obj.rounds === undefined ? 5 : obj.rounds;
      const starReward = obj.starReward === undefined ? false : obj.starReward;
      if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20) {
        const err = new Error('rounds invalide');
        err.code = 'CONFIG';
        throw err;
      }
      return { rounds, starReward: Boolean(starReward) };
    },
    async open({ players, config: cfg }) {
      return {
        state: {
          participants: players.filter(p => !p.est_fantome).map(p => p.discord_id),
          rounds: cfg.rounds,
        },
      };
    },
    async close({ players, config: cfg, state, transaction }) {
      const rewarded = [];
      for (const p of players) {
        if (state.participants.includes(p.discord_id) && !p.est_fantome) {
          p.pieces += cfg.rounds;
          if (cfg.starReward) p.etoiles += 1;
          await p.save({ transaction });
          rewarded.push(p.discord_id);
        }
      }
      return { summary: { rewarded, rounds: cfg.rounds, starReward: cfg.starReward } };
    },
    async announceOpen(client, ctx) {
      const ch = await client.channels.fetch(config.boardChannelId);
      await ch.send({ content: `⚔️ ${ctx.config.rounds} manches ouvertes (${ctx.manual ? 'MJ' : 'auto'})` });
    },
    async announceClose(client, ctx) {
      const ch = await client.channels.fetch(config.boardChannelId);
      await ch.send({ content: `⚔️ Clôture Duel (${ctx.summary.rewarded.length} récompensés)` });
    },
    jouerNotice() {
      return '⚔️ Duel Test en cours !';
    },
  };
}

async function setupBoard(overrides = {}) {
  await sequelize.sync({ force: true });
  return Plateau.create({
    id: 1,
    tour: 5,
    enigme_status: 'finished',
    game_mode: 'mario_party',
    game_variant: 'standard',
    game_map: 'night_sky',
    mode_data: {},
    ...overrides,
  });
}

test('SAT-01: SaturdayEventRegistry validates contracts, registers yoshi_race by default and rejects duplicates/invalid uiMode', () => {
  const registered = listSaturdayEvents();
  assert.ok(registered.some(e => e.id === 'yoshi_race'));
  const yoshi = getSaturdayEvent('yoshi_race');
  assert.equal(yoshi.id, 'yoshi_race');
  assert.equal(yoshi.uiMode, 'discord');
  assert.equal(yoshi.defaultConfig.mode, 'bets');
  assert.equal(yoshi.defaultConfig.freeBet, 3);
  assert.equal(yoshi.defaultConfig.maxBet, 30);

  assert.throws(() => requireSaturdayEvent('inexistant'), code('SATURDAY_EVENT'));

  const localReg = new SaturdayEventRegistry();
  localReg.register(yoshiRaceEvent);
  assert.throws(() => localReg.register(yoshiRaceEvent), /déjà enregistré/);
  assert.throws(() => localReg.register({ ...makeMockPlugin('bad_ui'), uiMode: 'mobile' }), TypeError);
  assert.throws(() => localReg.register({ ...makeMockPlugin('no_open'), open: null }), TypeError);
  assert.equal(localReg.unregister('yoshi_race'), true);
  assert.equal(localReg.get('yoshi_race'), null);
});

test('SAT-01: yoshi_race config validation & SeasonConfig.saturday validation enforce strict bounds', () => {
  const def = yoshiRaceEvent.validateConfig({});
  assert.deepEqual(def, yoshiRaceEvent.defaultConfig);

  const customBets = yoshiRaceEvent.validateConfig({ mode: 'bets', freeBet: 0, maxBet: 50 });
  assert.equal(customBets.freeBet, 0);
  assert.equal(customBets.maxBet, 50);

  const superSat = yoshiRaceEvent.validateConfig({
    mode: 'event_ranking',
    rankingRewards: [
      { pieces: 20, etoiles: 1 },
      { pieces: 10, etoiles: 0 },
      { pieces: 5, etoiles: 0 },
    ],
  });
  assert.equal(superSat.mode, 'event_ranking');
  assert.equal(superSat.rankingRewards[0].etoiles, 1);

  assert.throws(() => yoshiRaceEvent.validateConfig({ mode: 'invalid' }), code('CONFIG'));
  assert.throws(() => yoshiRaceEvent.validateConfig({ freeBet: 40, maxBet: 30 }), code('CONFIG'));
  assert.throws(() => yoshiRaceEvent.validateConfig({ freeBet: -1 }), code('CONFIG'));
  assert.throws(() => yoshiRaceEvent.validateConfig({ extraKey: true }), code('CONFIG'));
  assert.throws(() => yoshiRaceEvent.validateConfig({ rankingRewards: [{ pieces: 10, etoiles: 0 }] }), code('CONFIG'));
  assert.throws(() => yoshiRaceEvent.validateConfig({
    rankingRewards: [{ pieces: -5, etoiles: 0 }, { pieces: 5, etoiles: 0 }, { pieces: 2, etoiles: 0 }],
  }), code('CONFIG'));
  assert.throws(() => yoshiRaceEvent.validateConfig({
    rankingRewards: [{ pieces: 10, etoiles: 6 }, { pieces: 5, etoiles: 0 }, { pieces: 2, etoiles: 0 }],
  }), code('CONFIG'));

  // SeasonConfig.saturday defaults & validation
  assert.deepEqual(DEFAULT_SEASON_CONFIG.saturday, { rotation: ['yoshi_race'], eventConfigs: {} });
  for (const presetId of ['standard', 'turbo', 'chaos']) {
    assert.deepEqual(validateSeasonConfig(JSON.parse(JSON.stringify(SEASON_PRESETS[presetId]))), SEASON_PRESETS[presetId]);
  }
  const customSeason = validateSeasonConfig({
    preset: 'standard',
    saturday: {
      rotation: ['yoshi_race'],
      eventConfigs: { yoshi_race: { mode: 'event_ranking' } },
    },
  });
  assert.equal(customSeason.preset, 'custom');
  assert.equal(customSeason.saturday.eventConfigs.yoshi_race.mode, 'event_ranking');

  assert.throws(() => validateSeasonConfig({ saturday: { rotation: [] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ saturday: { rotation: ['unknown_event'] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ saturday: { eventConfigs: { unknown_event: {} } } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ saturday: { unknownKey: 1 } }), code('CONFIG'));
});

test('SAT-01: rotation order, one-off override preservation of rotationIndex, frozen configSnapshot and clearSaturdayOverride', async () => {
  const plugin = makeMockPlugin('mock_duel');
  registerSaturdayEvent(plugin);
  try {
    await setupBoard();
    await Joueur.bulkCreate([{ discord_id: 'p1', pieces: 50 }, { discord_id: 'p2', pieces: 50 }]);
    await saturday.setSaturdayRotation(['yoshi_race', 'mock_duel'], {
      yoshi_race: { mode: 'bets', freeBet: 5, maxBet: 40 },
      mock_duel: { rounds: 6, starReward: false },
    });

    // Saturday 1 (2026-10-10): rotation[0] = yoshi_race
    const sat1 = new Date('2026-10-10T08:00:00Z');
    const open1 = await saturday.openSaturdayEvent({ now: sat1 });
    assert.equal(open1.opened, true);
    assert.equal(open1.eventId, 'yoshi_race');
    assert.equal(open1.config.freeBet, 5);
    assert.equal(open1.config.maxBet, 40);

    // Mutate rotation & set override while Saturday 1 is still open
    await saturday.setSaturdayOverride('mock_duel', { rounds: 12, starReward: true });
    await saturday.placeYoshiBet('p1', 0, 40); // uses frozen maxBet=40, freeBet=5 -> costs 35
    assert.equal((await Joueur.findByPk('p1')).pieces, 15);
    await assert.rejects(saturday.placeYoshiBet('p2', 0, 41), code('AMOUNT'));

    const close1 = await saturday.closeSaturdayEvent({ now: new Date('2026-10-10T19:00:00Z'), random: () => 0 });
    assert.equal(close1.eventId, 'yoshi_race');
    assert.equal((await Joueur.findByPk('p1')).pieces, 55); // 15 + 40

    // Preview next Saturday: override takes priority over rotation[1]
    const planBeforeSat2 = saturday.getNextSaturdayPlan(await Plateau.findByPk(1));
    assert.equal(planBeforeSat2.source, 'override');
    assert.equal(planBeforeSat2.event.id, 'mock_duel');
    assert.equal(planBeforeSat2.config.rounds, 12);
    assert.equal(planBeforeSat2.config.starReward, true);
    assert.equal(planBeforeSat2.rotationIndex, 1);

    // Saturday 2 (2026-10-17): consumes override, does NOT increment rotationIndex (stays 1)
    const sat2 = new Date('2026-10-17T08:00:00Z');
    const open2 = await saturday.openSaturdayEvent({ now: sat2 });
    assert.equal(open2.opened, true);
    assert.equal(open2.eventId, 'mock_duel');
    assert.equal(open2.config.rounds, 12);
    assert.equal((await Plateau.findByPk(1)).saturday_state.nextOverride, null);
    assert.equal((await Plateau.findByPk(1)).saturday_state.rotationIndex, 1);

    const close2 = await saturday.closeSaturdayEvent({ now: new Date('2026-10-17T19:00:00Z') });
    assert.equal(close2.eventId, 'mock_duel');
    assert.equal((await Joueur.findByPk('p1')).etoiles, 1);

    // Saturday 3 (2026-10-24): resumes rotation at index 1 (mock_duel with default 6 rounds, no star)
    const sat3 = new Date('2026-10-24T08:00:00Z');
    const open3 = await saturday.openSaturdayEvent({ now: sat3 });
    assert.equal(open3.eventId, 'mock_duel');
    assert.equal(open3.config.rounds, 6);
    assert.equal(open3.config.starReward, false);
    assert.equal((await Plateau.findByPk(1)).saturday_state.rotationIndex, 2);
    await saturday.closeSaturdayEvent({ now: new Date('2026-10-24T19:00:00Z') });

    // Set and clear override
    await saturday.setSaturdayOverride('mock_duel', { rounds: 9 });
    assert.equal(saturday.getNextSaturdayPlan(await Plateau.findByPk(1)).source, 'override');
    await saturday.clearSaturdayOverride();
    const afterClear = saturday.getNextSaturdayPlan(await Plateau.findByPk(1));
    assert.equal(afterClear.source, 'rotation');
    assert.equal(afterClear.event.id, 'yoshi_race'); // index 2 % 2 === 0
  } finally {
    unregisterSaturdayEvent('mock_duel');
  }
});

test('SAT-02: yoshi_race mode event_ranking awards coins and Super Samedi Star atomically, enforces free picks and rejects ghosts/duplicates', async () => {
  await setupBoard();
  await Joueur.bulkCreate([
    { discord_id: 'first', pieces: 10, etoiles: 0 },
    { discord_id: 'second', pieces: 10, etoiles: 0 },
    { discord_id: 'third', pieces: 10, etoiles: 0 },
    { discord_id: 'fourth', pieces: 10, etoiles: 0 },
    { discord_id: 'ghost', pieces: 10, etoiles: 0, est_fantome: true },
  ]);

  await saturday.setSaturdayOverride('yoshi_race', {
    mode: 'event_ranking',
    rankingRewards: [
      { pieces: 15, etoiles: 1 },
      { pieces: 8, etoiles: 0 },
      { pieces: 4, etoiles: 0 },
    ],
  });

  const sat1 = new Date('2026-10-10T08:00:00Z');
  const opened = await saturday.openSaturdayEvent({ now: sat1 });
  assert.equal(opened.opened, true);
  assert.equal(opened.config.mode, 'event_ranking');

  // With Fisher-Yates using random = () => 0.9999 (identity permutation [0, 1, 2, 3, 4]):
  // 1st = 0 (Yoshi Vert), 2nd = 1 (Yoshi Rouge), 3rd = 2 (Yoshi Bleu), 4th = 3, 5th = 4
  await saturday.pickYoshiRunner('first', 0);
  await saturday.pickYoshiRunner('second', 1);
  await saturday.pickYoshiRunner('third', 2);
  await saturday.pickYoshiRunner('fourth', 3);

  // Free pick: no coins deducted
  assert.equal((await Joueur.findByPk('first')).pieces, 10);

  // Guardrails
  await assert.rejects(saturday.pickYoshiRunner('first', 1), code('ALREADY'));
  await assert.rejects(saturday.pickYoshiRunner('ghost', 0), code('GHOST'));
  await assert.rejects(saturday.pickYoshiRunner('nobody', 0), code('PLAYER_MISSING'));
  await assert.rejects(saturday.pickYoshiRunner('fourth', 99), code('RUNNER'));
  await assert.rejects(saturday.placeYoshiBet('fourth', 0, 10), code('CLOSED'));

  const closed = await saturday.closeSaturdayEvent({ now: new Date('2026-10-10T19:00:00Z'), random: () => 0.9999 });
  assert.equal(closed.summary.mode, 'event_ranking');
  assert.deepEqual(closed.summary.ranking, YOSHI_RUNNERS);
  assert.equal(closed.summary.participantCount, 4);
  assert.equal(closed.summary.winners.length, 3);

  const p1 = await Joueur.findByPk('first');
  const p2 = await Joueur.findByPk('second');
  const p3 = await Joueur.findByPk('third');
  const p4 = await Joueur.findByPk('fourth');
  assert.deepEqual([p1.pieces, p1.etoiles, p1.pari_coureurId], [25, 1, null]);
  assert.deepEqual([p2.pieces, p2.etoiles, p2.pari_coureurId], [18, 0, null]);
  assert.deepEqual([p3.pieces, p3.etoiles, p3.pari_coureurId], [14, 0, null]);
  assert.deepEqual([p4.pieces, p4.etoiles, p4.pari_coureurId], [10, 0, null]);

  // Double close is a no-op
  assert.equal(await saturday.closeSaturdayEvent({ now: new Date('2026-10-10T19:05:00Z') }), null);
  assert.equal((await Joueur.findByPk('first')).etoiles, 1);
});

test('SAT-02: yoshi_race mode bets supports freeBet=0 (no free ticket) and enforces custom min/max', async () => {
  await setupBoard();
  await Joueur.create({ discord_id: 'p1', pieces: 20 });
  await saturday.setSaturdayOverride('yoshi_race', { mode: 'bets', freeBet: 0, maxBet: 15 });
  await saturday.openSaturdayEvent({ now: new Date('2026-10-10T08:00:00Z') });

  await assert.rejects(saturday.placeYoshiBet('p1', 0, 0), code('AMOUNT'));
  await assert.rejects(saturday.placeYoshiBet('p1', 0, 16), code('AMOUNT'));
  const res = await saturday.placeYoshiBet('p1', 0, 10);
  assert.deepEqual(res, { cost: 10, balance: 10 });
  await assert.rejects(saturday.pickYoshiRunner('p1', 0), code('CLOSED'));
});

test('SAT-03: same-day idempotence prevents reopening after close, restart catches up overdue close, and undoTurn preserves saturday_state', async () => {
  await setupBoard();
  await Joueur.create({ discord_id: 'p1', pieces: 20, jours_inactifs: 0, a_joue_ce_tour: false });

  const sat10 = new Date('2026-10-10T08:00:00Z'); // Sat 10:00 CEST
  const sat2130 = new Date('2026-10-10T19:30:00Z'); // Sat 21:30 CEST
  const sat15 = new Date('2026-10-10T13:00:00Z'); // Sat 15:00 CEST

  // Open at 10h
  assert.equal((await saturday.openSaturdayEvent({ now: sat10 })).opened, true);
  await saturday.placeYoshiBet('p1', 0, 10);

  // Overdue close catch-up on restart at 21h30 Saturday
  const client = makeClient();
  await resumeAfterRestart(client, sat2130);
  const afterClose = await Plateau.findByPk(1);
  assert.equal(afterClose.saturday_state.active, null);
  assert.equal(afterClose.saturday_state.lastCompletedDate, '2026-10-10');
  assert.equal(afterClose.mode_data.paris_ouverts, false);

  // Re-opening on the SAME Paris day must be a no-op (prevents double rewards!)
  assert.equal((await saturday.openSaturdayEvent({ now: sat15 })).opened, false);
  assert.equal(await catchUpSaturdayBets(client, sat15), false);

  // Undo turn must NOT overwrite saturday_state (override + rotationIndex preserved)
  await saturday.setSaturdayOverride('yoshi_race', { mode: 'event_ranking' });
  await TourSnapshot.create({
    discord_id: 'p1',
    tour: 5,
    position: 1,
    pieces: 20,
    etoiles: 0,
    inventaire: [],
    plateau_position_etoile: 1,
    plateau_pieges_actifs: [],
    plateau_blocs_caches: {},
    plateau_mode_data: {},
    autres_joueurs_snapshot: [],
  });
  await admin.undoTurn('p1');
  const afterUndo = await Plateau.findByPk(1);
  assert.equal(afterUndo.saturday_state.nextOverride.eventId, 'yoshi_race');
  assert.equal(afterUndo.saturday_state.nextOverride.config.mode, 'event_ranking');
  assert.equal(afterUndo.saturday_state.lastCompletedDate, '2026-10-10');

  // Corrupted saturday_state JSON throws TypeError in afterFind, startSeason self-heals after season end
  await sequelize.query(`UPDATE plateau SET enigme_status = 'season_ended', saturday_state = '{"rotationIndex": "bad"}' WHERE id = 1`);
  await assert.rejects(Plateau.findByPk(1), TypeError);
  await admin.startSeason('mario_party', 'standard', 'night_sky');
  const healed = await Plateau.findByPk(1);
  assert.equal(healed.saturday_state, null);

  stopCronJobs();
});

test('SAT-03: Discord flow — /admin saturday MJ-only + override/rotation/ouvrir, public sat_yoshi_pick_* button & /jouer notice', async t => {
  await setupBoard();
  await Joueur.bulkCreate([
    { discord_id: 'alice', pieces: 15, a_le_droit_de_jouer: true },
    { discord_id: 'bob', pieces: 15, a_le_droit_de_jouer: true },
  ]);

  const client = makeClient();
  const commands = new Collection([
    ['admin', adminCmd],
    ['jouer', jouerCmd],
  ]);
  const dispatch = createDispatcher(commands);

  const makeAdminSaturday = (subcommand, opts = {}, userId = config.mjUserId) => {
    const calls = [];
    return {
      calls,
      commandName: 'admin',
      client,
      deferred: false,
      replied: false,
      user: { id: userId, username: 'User' },
      options: {
        getSubcommandGroup: () => 'saturday',
        getSubcommand: () => subcommand,
        getString: name => (Object.hasOwn(opts, name) ? opts[name] : null),
        getInteger: name => (Object.hasOwn(opts, name) ? opts[name] : null),
        getBoolean: name => (Object.hasOwn(opts, name) ? opts[name] : null),
      },
      isRepliable: () => true,
      isMessageComponent: () => false,
      isChatInputCommand: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferReply: async function (o) { calls.push(['defer', o]); this.deferred = true; },
      reply: async function (p) { calls.push(['reply', p]); this.replied = true; },
      editReply: async function (p) { calls.push(['edit', p]); this.replied = true; },
      followUp: async p => { calls.push(['follow', p]); },
    };
  };

  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-10T07:00:00Z') }); // Sat 09:00 CEST

  // 1. Non-MJ refused at interaction boundary
  const intruder = makeAdminSaturday('voir', {}, 'not-mj');
  await handleInteraction(intruder, dispatch);
  assert.match(intruder.calls[0][1].content, /Maître du Jeu/);

  // 2. MJ views saturday state (ephemeral)
  const viewCmd = makeAdminSaturday('voir');
  await handleInteraction(viewCmd, dispatch);
  assert.equal(viewCmd.calls[0][0], 'defer');
  assert.ok(viewCmd.calls[0][1]?.flags, 'admin saturday subcommand must be ephemeral');
  const viewEdit = viewCmd.calls.find(([k]) => k === 'edit')[1];
  assert.ok(viewEdit.embeds && viewEdit.embeds.length === 1);

  // 3. MJ configures override for Super Samedi event_ranking
  const ovCmd = makeAdminSaturday('override', {
    evenement: 'yoshi_race',
    mode: 'event_ranking',
    pieces_top3: '20,10,5',
    etoile_1er: true,
  });
  await handleInteraction(ovCmd, dispatch);
  assert.match(ovCmd.calls.find(([k]) => k === 'edit')[1].content || ovCmd.calls.find(([k]) => k === 'edit')[1], /override/i);

  // 4. MJ opens Saturday manually via /admin saturday ouvrir
  const openCmd = makeAdminSaturday('ouvrir');
  await handleInteraction(openCmd, dispatch);
  const announced = client.sent.find(m => typeof m.payload === 'object' && m.payload.components);
  assert.ok(announced, 'must announce ranking race with 5 pick buttons');
  const buttons = announced.payload.components[0].toJSON().components;
  assert.equal(buttons.length, 5);
  assert.equal(buttons[0].custom_id, ids.saturdayYoshiPick.encode(0));
  assert.match(announced.payload.content, /SUPER SAMEDI|Étoile/i);

  // 5. Public button sat_yoshi_pick_0: NOT opensModal, allowed for any player (no owner metadata)
  const pickBtn = {
    calls: [],
    customId: ids.saturdayYoshiPick.encode(0),
    client,
    deferred: false,
    replied: false,
    user: { id: 'alice', username: 'Alice' },
    message: { interactionMetadata: null, interaction: null },
    isRepliable: () => true,
    isMessageComponent: () => true,
    isChatInputCommand: () => false,
    isButton: () => true,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    deferUpdate: async function () { this.calls.push(['deferUpdate']); this.deferred = true; },
    reply: async function (p) { this.calls.push(['reply', p]); this.replied = true; },
    editReply: async function (p) { this.calls.push(['edit', p]); this.replied = true; },
    followUp: async function (p) { this.calls.push(['follow', p]); },
  };
  assert.equal(opensModal(pickBtn), false, 'event_ranking pick button must NOT open a modal');
  await handleInteraction(pickBtn, dispatch);
  assert.equal(pickBtn.calls[0][0], 'deferUpdate');
  const follow = pickBtn.calls.find(([k]) => k === 'follow');
  assert.ok(follow, 'must confirm pick privately via ephemeral followUp');
  assert.ok(follow[1].flags, 'confirmation must be ephemeral');
  assert.match(follow[1].content, /Yoshi Vert/);
  assert.equal((await Joueur.findByPk('alice')).pari_coureurId, 0);

  // 5b. Event-aware notice for /jouer reflects active event_ranking mode
  const openBoard = await Plateau.findByPk(1);
  assert.match(saturday.getSaturdayJouerNotice(openBoard), /classement gratuit/i);

  // 6. Close event and verify announcement
  await handleSaturday21hBetsResult(client, 0);
  await new Promise(r => setTimeout(r, 20));
  assert.equal((await Plateau.findByPk(1)).saturday_state.active, null);

  // 7. /admin saturday rotation & annuler_override
  const rotCmd = makeAdminSaturday('rotation', { ordre: 'yoshi_race' });
  await handleInteraction(rotCmd, dispatch);
  assert.match(rotCmd.calls.find(([k]) => k === 'edit')[1].content || rotCmd.calls.find(([k]) => k === 'edit')[1], /Rotation/i);

  const ovBets = makeAdminSaturday('override', { evenement: 'yoshi_race', mode: 'bets', mise_gratuite: 5, mise_max: 50 });
  await handleInteraction(ovBets, dispatch);
  assert.equal((await Plateau.findByPk(1)).saturday_state.nextOverride.config.maxBet, 50);

  // Open on next Saturday (2026-10-17) and check dynamic modal label on pari_0
  t.mock.timers.setTime(new Date('2026-10-17T08:00:00Z').getTime());
  await handleInteraction(makeAdminSaturday('ouvrir'), dispatch);
  const modals = [];
  const betBtn = {
    calls: [],
    customId: ids.bet.encode(0),
    client,
    deferred: false,
    replied: false,
    user: { id: 'bob', username: 'Bob' },
    message: { interactionMetadata: null, interaction: null },
    isRepliable: () => true,
    isMessageComponent: () => true,
    isChatInputCommand: () => false,
    isButton: () => true,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    showModal: async modal => { modals.push(modal.toJSON()); },
    deferUpdate: async function () { this.calls.push(['deferUpdate']); this.deferred = true; },
    reply: async function (p) { this.calls.push(['reply', p]); this.replied = true; },
    editReply: async function (p) { this.calls.push(['edit', p]); this.replied = true; },
    followUp: async p => { this.calls.push(['follow', p]); },
  };
  assert.equal(opensModal(betBtn), true, 'bets button pari_0 must still open a modal');
  await handleInteraction(betBtn, dispatch);
  assert.equal(modals.length, 1);
  assert.match(modals[0].components[0].components[0].label, /Max 50, 5 offerts/);

  // Close & test annuler_override
  await saturday.closeSaturdayEvent({ now: new Date('2026-10-17T19:00:00Z'), random: () => 0 });
  await handleInteraction(makeAdminSaturday('override', { evenement: 'yoshi_race', mode: 'event_ranking' }), dispatch);
  const cancelOv = makeAdminSaturday('annuler_override');
  await handleInteraction(cancelOv, dispatch);
  assert.equal((await Plateau.findByPk(1)).saturday_state.nextOverride, null);

  // 8. Outside Saturday: /admin saturday ouvrir refuses with NOT_SATURDAY
  t.mock.timers.setTime(new Date('2026-10-07T10:00:00Z').getTime()); // Wed
  await assert.rejects(dispatch(makeAdminSaturday('ouvrir')), code('NOT_SATURDAY'));

  // 9. Mode without shop (ile_defis) or events.saturdayBets=false never opens
  await Plateau.update({ game_mode: 'ile_defis', game_map: 'board_game_island', saturday_state: null, mode_data: {} }, { where: { id: 1 } });
  assert.equal((await saturday.openSaturdayEvent({ now: new Date('2026-10-24T08:00:00Z') })).opened, false);
  await Plateau.update({
    game_mode: 'mario_party',
    game_map: 'night_sky',
    season_config: { events: { saturdayBets: false } },
  }, { where: { id: 1 } });
  assert.equal((await saturday.openSaturdayEvent({ now: new Date('2026-10-24T08:00:00Z') })).opened, false);

  stopCronJobs();
});

test('SAT-03: endSeason closes active Saturday event and blocks post-season bets, picks and settlement', async () => {
  await setupBoard();
  await Joueur.bulkCreate([
    { discord_id: 'alice', pieces: 30, etoiles: 1 },
    { discord_id: 'bob', pieces: 20, etoiles: 0 },
  ]);
  const sat10 = new Date('2026-10-10T08:00:00Z');
  const sat22 = new Date('2026-10-10T20:00:00Z');

  assert.equal((await saturday.openSaturdayEvent({ now: sat10 })).opened, true);
  await saturday.placeYoshiBet('alice', 0, 15);

  const client = makeClient();
  const closing = await endSeason(client, () => 0, { now: sat10, wait: async () => {}, renderPodium: async () => Buffer.from('png') });
  assert.equal(closing.alreadyEnded, false);

  const endedBoard = await Plateau.findByPk(1);
  assert.equal(endedBoard.enigme_status, 'season_ended');
  assert.equal(endedBoard.saturday_state.active, null);
  assert.equal(endedBoard.mode_data.paris_ouverts, false);
  assert.equal((await Joueur.findByPk('alice')).pari_coureurId, null);
  assert.equal(saturday.isSaturdayEventOpen(endedBoard), false);
  assert.equal(saturday.isSaturdayEventOverdue(endedBoard, sat22), false);

  await assert.rejects(saturday.placeYoshiBet('bob', 1, 10), code('CLOSED'));
  await assert.rejects(saturday.pickYoshiRunner('bob', 1), code('CLOSED'));
  assert.equal(await saturday.closeSaturdayEvent({ now: sat22 }), null);

  // Even a legacy DB row stuck with paris_ouverts=true on an ended season cannot be settled or bet on
  await Plateau.update({ mode_data: { paris_ouverts: true } }, { where: { id: 1 } });
  const staleEnded = await Plateau.findByPk(1);
  assert.equal(saturday.isSaturdayEventOpen(staleEnded), false);
  assert.equal(saturday.isSaturdayEventOverdue(staleEnded, sat22), false);
  assert.equal(await saturday.closeSaturdayEvent({ now: sat22 }), null);
});

test('SAT-03: legacy paris_ouverts=true without saturday_state is caught up on restart after closeHour or next day', async () => {
  await setupBoard({ mode_data: { paris_ouverts: true }, saturday_state: null });
  await Joueur.create({ discord_id: 'alice', pieces: 10, pari_coureurId: 0, pari_montant: 10 });

  const sat14 = new Date('2026-10-10T12:00:00Z'); // Sat 14:00 CEST (within window)
  const sat2130 = new Date('2026-10-10T19:30:00Z'); // Sat 21:30 CEST (past closeHour)
  const sun10 = new Date('2026-10-11T08:00:00Z'); // Sun 10:00 CEST (next day)

  const legacyBoard = await Plateau.findByPk(1);
  assert.equal(saturday.isSaturdayEventOverdue(legacyBoard, sat14), false);
  assert.equal(saturday.isSaturdayEventOverdue(legacyBoard, sat2130), true);
  assert.equal(saturday.isSaturdayEventOverdue(legacyBoard, sun10), true);

  const client = makeClient();
  await resumeAfterRestart(client, sat2130);
  const after = await Plateau.findByPk(1);
  assert.equal(after.mode_data.paris_ouverts, false);
  assert.equal(after.saturday_state.active, null);
  assert.equal((await Joueur.findByPk('alice')).pari_coureurId, null);
  stopCronJobs();
});

test('DISC-04 & LOCK: only sat_yoshi_pick_* is public (other sat_* stay fail-closed) and plugin announcements run outside game lock', async () => {
  const lockSnapshots = [];
  const plugin = {
    ...makeMockPlugin('lock_check_event'),
    async announceOpen(client, ctx) {
      lockSnapshots.push(['open', getLockedUser()]);
      const ch = await client.channels.fetch(config.boardChannelId);
      await ch.send({ content: `open ${ctx.config.rounds}` });
    },
    async announceClose(client, ctx) {
      lockSnapshots.push(['close', getLockedUser()]);
      const ch = await client.channels.fetch(config.boardChannelId);
      await ch.send({ content: `close ${ctx.summary.rounds}` });
    },
  };
  registerSaturdayEvent(plugin);
  try {
    await setupBoard();
    await Joueur.create({ discord_id: 'alice', pieces: 20 });
    await saturday.setSaturdayOverride('lock_check_event', { rounds: 4 });

    const client = makeClient();
    await withScheduledLock('cron-test', () => handleSaturday10hBets(client, false, new Date('2026-10-10T08:00:00Z')));
    await withScheduledLock('cron-test', () => handleSaturday21hBetsResult(client, 0, new Date('2026-10-10T19:00:00Z')));
    assert.deepEqual(lockSnapshots, [['open', null], ['close', null]]);

    // Non-public sat_* customId without owner metadata must be rejected (fail-closed)
    const dispatch = createDispatcher(new Collection([['admin', adminCmd]]));
    const privateSatBtn = {
      calls: [],
      customId: 'sat_private_duel_accept',
      client,
      deferred: false,
      replied: false,
      user: { id: 'alice', username: 'Alice' },
      message: { interactionMetadata: null, interaction: null },
      isRepliable: () => true,
      isMessageComponent: () => true,
      isChatInputCommand: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferUpdate: async function () { this.calls.push(['deferUpdate']); this.deferred = true; },
      reply: async function (p) { this.calls.push(['reply', p]); this.replied = true; },
      editReply: async function (p) { this.calls.push(['edit', p]); this.replied = true; },
      followUp: async function (p) { this.calls.push(['follow', p]); },
    };
    await handleInteraction(privateSatBtn, dispatch);
    assert.equal(privateSatBtn.calls[0][0], 'reply');
    assert.match(privateSatBtn.calls[0][1].content, /pas pour toi/i);
  } finally {
    unregisterSaturdayEvent('lock_check_event');
  }
});

test('SAT-02: partial /admin saturday override preserves season rankingRewards, rejects mismatched options, handleModalPari enforces custom bounds, ghost-at-close gets no award, and long close messages chunk safely', async () => {
  const plugin = makeMockPlugin('other_event');
  registerSaturdayEvent(plugin);
  try {
    await setupBoard();
    await Joueur.bulkCreate([
      { discord_id: 'alice', pieces: 40, etoiles: 0 },
      { discord_id: 'ghost_late', pieces: 10, etoiles: 0 },
    ]);

    // Configure custom season ranking rewards [30, 20, 10] with 1 star on 1st
    await saturday.setSaturdayRotation(['yoshi_race'], {
      yoshi_race: {
        mode: 'event_ranking',
        rankingRewards: [
          { pieces: 30, etoiles: 1 },
          { pieces: 20, etoiles: 0 },
          { pieces: 10, etoiles: 0 },
        ],
      },
    });

    const client = makeClient();
    const dispatch = createDispatcher(new Collection([['admin', adminCmd]]));
    const makeOverride = opts => {
      const calls = [];
      return {
        calls,
        commandName: 'admin',
        client,
        deferred: false,
        replied: false,
        user: { id: config.mjUserId, username: 'MJ' },
        options: {
          getSubcommandGroup: () => 'saturday',
          getSubcommand: () => 'override',
          getString: name => (Object.hasOwn(opts, name) ? opts[name] : null),
          getInteger: name => (Object.hasOwn(opts, name) ? opts[name] : null),
          getBoolean: name => (Object.hasOwn(opts, name) ? opts[name] : null),
        },
        isRepliable: () => true,
        isMessageComponent: () => false,
        isChatInputCommand: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        deferReply: async function (o) { calls.push(['defer', o]); this.deferred = true; },
        reply: async function (p) { calls.push(['reply', p]); this.replied = true; },
        editReply: async function (p) { calls.push(['edit', p]); this.replied = true; },
        followUp: async p => { calls.push(['follow', p]); },
      };
    };

    // Partial override setting only pieces_top3 preserves existing etoiles=1 on 1st place
    await handleInteraction(makeOverride({ evenement: 'yoshi_race', pieces_top3: '25,15,5' }), dispatch);
    let ov = (await Plateau.findByPk(1)).saturday_state.nextOverride.config;
    assert.deepEqual(ov.rankingRewards, [
      { pieces: 25, etoiles: 1 },
      { pieces: 15, etoiles: 0 },
      { pieces: 5, etoiles: 0 },
    ]);

    // Partial override toggling only etoile_1er preserves season coins [30, 20, 10]
    await handleInteraction(makeOverride({ evenement: 'yoshi_race', etoile_1er: false }), dispatch);
    ov = (await Plateau.findByPk(1)).saturday_state.nextOverride.config;
    assert.deepEqual(ov.rankingRewards, [
      { pieces: 30, etoiles: 0 },
      { pieces: 20, etoiles: 0 },
      { pieces: 10, etoiles: 0 },
    ]);

    // Mismatched options rejected cleanly with CONFIG
    await assert.rejects(dispatch(makeOverride({ evenement: 'yoshi_race', mode: 'bets', etoile_1er: true })), code('CONFIG'));
    await assert.rejects(dispatch(makeOverride({ evenement: 'yoshi_race', mode: 'event_ranking', mise_max: 50 })), code('CONFIG'));
    await assert.rejects(dispatch(makeOverride({ evenement: 'other_event', mode: 'bets' })), code('CONFIG'));

    // Ghost-at-close in event_ranking: picks while active, becomes ghost before close -> receives no reward, pick cleared
    await saturday.openSaturdayEvent({ now: new Date('2026-10-10T08:00:00Z') });
    await saturday.pickYoshiRunner('ghost_late', 0);
    await Joueur.update({ est_fantome: true }, { where: { discord_id: 'ghost_late' } });
    const closedRank = await saturday.closeSaturdayEvent({ now: new Date('2026-10-10T19:00:00Z'), random: () => 0.9999 });
    assert.equal(closedRank.summary.winners.length, 0);
    const ghostRow = await Joueur.findByPk('ghost_late');
    assert.deepEqual([ghostRow.pieces, ghostRow.etoiles, ghostRow.pari_coureurId], [10, 0, null]);

    // E2E handleModalPari with custom freeBet=5, maxBet=40
    await saturday.setSaturdayOverride('yoshi_race', { mode: 'bets', freeBet: 5, maxBet: 40 });
    await saturday.openSaturdayEvent({ now: new Date('2026-10-17T08:00:00Z') });
    const modal = {
      calls: [],
      customId: ids.betModal.encode(0),
      client,
      deferred: false,
      replied: false,
      user: { id: 'alice', username: 'Alice' },
      fields: { getTextInputValue: () => '35' },
      isRepliable: () => true,
      isMessageComponent: () => false,
      isChatInputCommand: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => true,
      deferReply: async function (o) { this.calls.push(['defer', o]); this.deferred = true; },
      reply: async function (p) { this.calls.push(['reply', p]); this.replied = true; },
      editReply: async function (p) { this.calls.push(['edit', p]); this.replied = true; },
      followUp: async function (p) { this.calls.push(['follow', p]); },
    };
    await handleInteraction(modal, dispatch);
    assert.equal((await Joueur.findByPk('alice')).pieces, 10); // 40 - (35 - 5)
    assert.equal((await Joueur.findByPk('alice')).pari_montant, 35);

    // Invalid openedAt ISO string rejected by persisted state validator
    assert.throws(() => validatePersistedSaturdayState({
      rotationIndex: 0,
      nextOverride: null,
      active: {
        eventId: 'yoshi_race',
        status: 'open',
        saturdayKey: '2026-10-10',
        openedAt: 'not-an-iso-date',
        fromOverride: false,
        configSnapshot: {},
        state: {},
      },
      lastCompletedDate: null,
    }, true), TypeError);

    // Long close announcement splits cleanly under Discord's 2000-char limit
    const bigText = Array.from({ length: 40 }, (_, i) => `🥇 <@1000000000000000${i}> (Yoshi Vert) remporte **15 pièces** + **1 Étoile ⭐** ! *(Total: 1 ⭐ · 55 🪙)*`).join('\n');
    assert.ok(bigText.length > 2000);
    const chunks = splitDiscordMessage(bigText);
    assert.ok(chunks.length >= 2);
    assert.ok(chunks.every(c => c.length <= 1950));
    assert.equal(chunks.join('\n'), bigText);
  } finally {
    unregisterSaturdayEvent('other_event');
  }
});

test.after(() => sequelize.close());
