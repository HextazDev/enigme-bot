const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, MessageFlags } = require('discord.js');
const { Joueur, Plateau, sequelize } = require('../src/db/models');
const {
  DEFAULT_PLANNING,
  validatePlanning,
  resolvePlanning,
  hintHours,
  cronExpressions,
  rewardBracket,
  bonusDieForTranche,
  isBetDay,
  isBlackMarketDay,
  isBetsWindow,
  isBeforeBetsEnd,
  isBetBoardClosedAt,
  nextPublication,
  parseWeekdaysInput,
  parseHintOffsetsInput,
} = require('../src/domain/schedule');
const adminService = require('../src/services/admin');
const enigmaService = require('../src/services/enigma');
const seasonService = require('../src/services/season');
const marioTurn = require('../src/gamemodes/mario_party/turn');
const ileTurn = require('../src/gamemodes/ile_defis/turn');
const { interactions: ileInteractions } = require('../src/gamemodes/ile_defis/discord');
const {
  applyPlanningUpdate,
  getScheduledJobCount,
  handle17hTransition,
  handle15hReminder,
  handleSaturday8hReminder,
  handleSaturday10hBets,
  handleSaturday21hBetsResult,
  initCronJobsFromBoard,
  publishHint,
  rearmCronJobs,
  resumeAfterRestart,
  stopCronJobs,
  stopRestartTimer,
} = require('../src/game/cron');
const { triggerEnigmaEnd } = require('../src/game/enigma');
const { handleInteraction } = require('../src/discord/interaction');
const { createDispatcher } = require('../src/discord/router');
const adminCommand = require('../src/commands/admin');
const docCommand = require('../src/commands/documentation');
const jouerCommand = require('../src/commands/jouer');
const settingsCommand = require('../src/commands/settings');
const { resetDevClock, setDevClock } = require('../src/utils/clock');
const config = require('../src/config');

const code = expected => error => error.code === expected;

const CUSTOM_PLANNING = {
  enigma: {
    days: [1, 2, 3, 4], // lun-jeu
    reminderHour: 16,
    publishHour: 18,
    hintOffsets: [1, 2, 3], // 19h, 20h, 21h
    closeHour: 22,
  },
  bets: {
    day: 5, // vendredi
    reminderHour: 9,
    openHour: 12,
    closeHour: 20,
  },
  blackMarket: {
    day: 6, // samedi
    openHour: 14,
  },
};

function makeCommands() {
  const map = new Collection();
  for (const cmd of [adminCommand, docCommand, jouerCommand, settingsCommand]) map.set(cmd.data.name, cmd);
  return map;
}

function makeSlash(commandName, { userId = config.mjUserId, group = null, subcommand = null, strings = {}, ints = {}, bools = {}, client } = {}) {
  const calls = [];
  const interaction = {
    commandName,
    user: { id: userId, username: userId },
    deferred: false,
    replied: false,
    client: client ?? {
      channels: { fetch: async () => ({ send: async msg => { calls.push({ type: 'channel', msg }); } }) },
      users: { fetch: async id => ({ id, username: id, displayAvatarURL: () => '', send: async msg => { calls.push({ type: 'dm', id, msg }); } }) },
    },
    isRepliable: () => true,
    isChatInputCommand: () => true,
    isCommand: () => true,
    isMessageComponent: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    options: {
      getSubcommandGroup: () => group,
      getSubcommand: () => subcommand,
      getString: name => (name in strings ? strings[name] : null),
      getInteger: name => (name in ints ? ints[name] : null),
      getBoolean: name => (name in bools ? bools[name] : null),
    },
    deferReply: async opts => { interaction.deferred = true; calls.push({ type: 'deferReply', opts }); },
    reply: async opts => { interaction.replied = true; calls.push({ type: 'reply', opts }); },
    editReply: async opts => { calls.push({ type: 'editReply', opts }); },
    followUp: async opts => { calls.push({ type: 'followUp', opts }); },
    showModal: async modal => { calls.push({ type: 'showModal', modal }); },
  };
  return { interaction, calls };
}

test('SCHED-01: DEFAULT_PLANNING matches historical schedule 100% and is deeply frozen', () => {
  assert.equal(Object.isFrozen(DEFAULT_PLANNING), true);
  assert.equal(Object.isFrozen(DEFAULT_PLANNING.enigma), true);
  assert.equal(Object.isFrozen(DEFAULT_PLANNING.enigma.days), true);
  assert.equal(Object.isFrozen(DEFAULT_PLANNING.enigma.hintOffsets), true);
  assert.deepEqual(hintHours(DEFAULT_PLANNING), [18, 19, 20]);
  assert.deepEqual(cronExpressions(DEFAULT_PLANNING), {
    enigmaReminder: '0 15 * * 1,2,3,4,5',
    enigmaPublish: '0 17 * * 1,2,3,4,5',
    hint1: '0 18 * * 1,2,3,4,5',
    hint2: '0 19 * * 1,2,3,4,5',
    hint3: '0 20 * * 1,2,3,4,5',
    enigmaClose: '0 21 * * 1,2,3,4,5',
    betsReminder: '0 8 * * 6',
    betsOpen: '0 10 * * 6',
    betsClose: '0 21 * * 6',
    blackMarketOpen: '0 11 * * 0',
    snapshotPurge: '0 0 * * *',
  });
  assert.deepEqual(resolvePlanning(null), DEFAULT_PLANNING);
  assert.deepEqual(resolvePlanning({ planning: null }), DEFAULT_PLANNING);
});

test('SCHED-01: validatePlanning enforces strict domain invariants and rejects invalid configs', () => {
  const valid = validatePlanning(CUSTOM_PLANNING);
  assert.deepEqual(valid, CUSTOM_PLANNING);
  assert.deepEqual(hintHours(valid), [19, 20, 21]);
  assert.deepEqual(cronExpressions(valid), {
    enigmaReminder: '0 16 * * 1,2,3,4',
    enigmaPublish: '0 18 * * 1,2,3,4',
    hint1: '0 19 * * 1,2,3,4',
    hint2: '0 20 * * 1,2,3,4',
    hint3: '0 21 * * 1,2,3,4',
    enigmaClose: '0 22 * * 1,2,3,4',
    betsReminder: '0 9 * * 5',
    betsOpen: '0 12 * * 5',
    betsClose: '0 20 * * 5',
    blackMarketOpen: '0 14 * * 6',
    snapshotPurge: '0 0 * * *',
  });

  // Unsorted enigma days are canonicalized
  const unsorted = validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, days: [4, 1, 3, 2] } });
  assert.deepEqual(unsorted.enigma.days, [1, 2, 3, 4]);

  // Unknown keys
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, extra: true }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, extra: 1 } }), code('PLANNING'));

  // Empty / duplicate / out-of-range days
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, days: [] } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, days: [1, 1, 2] } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, days: [7] } }), code('PLANNING'));

  // Day collisions
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, bets: { ...CUSTOM_PLANNING.bets, day: 3 } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, blackMarket: { ...CUSTOM_PLANNING.blackMarket, day: 5 } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, blackMarket: { ...CUSTOM_PLANNING.blackMarket, day: 1 } }), code('PLANNING'));

  // Hour ordering: reminder < publish < hint1 < hint2 < hint3 < close <= 23
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, reminderHour: 18 } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, hintOffsets: [2, 2, 3] } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, hintOffsets: [0, 1, 2] } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, closeHour: 21 } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, enigma: { ...CUSTOM_PLANNING.enigma, closeHour: 24 } }), code('PLANNING'));

  // Bets hour ordering: reminder < open < close <= 23
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, bets: { ...CUSTOM_PLANNING.bets, reminderHour: 12 } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, bets: { ...CUSTOM_PLANNING.bets, closeHour: 12 } }), code('PLANNING'));
  assert.throws(() => validatePlanning({ ...CUSTOM_PLANNING, blackMarket: { ...CUSTOM_PLANNING.blackMarket, openHour: 24 } }), code('PLANNING'));
});

test('SCHED-01: parseWeekdaysInput and parseHintOffsetsInput parse French/numeric inputs and reject malformed strings', () => {
  assert.deepEqual(parseWeekdaysInput('lun-ven'), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseWeekdaysInput('1, 3, 5'), [1, 3, 5]);
  assert.deepEqual(parseWeekdaysInput('mardi, jeudi, dimanche'), [0, 2, 4]);
  assert.deepEqual(parseWeekdaysInput('ven-dim'), [0, 5, 6]);
  assert.throws(() => parseWeekdaysInput(''), code('PLANNING'));
  assert.throws(() => parseWeekdaysInput('lundi,lundi'), code('PLANNING'));
  assert.throws(() => parseWeekdaysInput('foo'), code('PLANNING'));

  assert.deepEqual(parseHintOffsetsInput('1,2,3'), [1, 2, 3]);
  assert.deepEqual(parseHintOffsetsInput('1, 2, 4'), [1, 2, 4]);
  assert.throws(() => parseHintOffsetsInput('1,2'), code('PLANNING'));
  assert.throws(() => parseHintOffsetsInput('1,3,2'), code('PLANNING'));
  assert.throws(() => parseHintOffsetsInput('a,b,c'), code('PLANNING'));
});

test('SCHED-01: rewardBracket, bonusDieForTranche, day predicates and nextPublication follow custom planning', () => {
  // Custom planning: enigma 18h..22h (hints 19h, 20h, 21h), bets Fri 12h..20h, black market Sat 14h
  const at1830 = new Date('2026-10-07T16:30:00Z'); // Wed 18:30 CEST
  const at1930 = new Date('2026-10-07T17:30:00Z'); // Wed 19:30 CEST
  const at2030 = new Date('2026-10-07T18:30:00Z'); // Wed 20:30 CEST
  const at2130 = new Date('2026-10-07T19:30:00Z'); // Wed 21:30 CEST

  assert.equal(rewardBracket(at1830, CUSTOM_PLANNING).tranche, '18h-19h');
  assert.equal(rewardBracket(at1830, CUSTOM_PLANNING).pieces, 10);
  assert.equal(rewardBracket(at1830, CUSTOM_PLANNING).bonusDie, 'gold');
  assert.equal(rewardBracket(at1930, CUSTOM_PLANNING).tranche, '19h-20h');
  assert.equal(rewardBracket(at1930, CUSTOM_PLANNING).bonusDie, 'silver');
  assert.equal(rewardBracket(at2030, CUSTOM_PLANNING).tranche, '20h-21h');
  assert.equal(rewardBracket(at2030, CUSTOM_PLANNING).bonusDie, 'bronze');
  assert.equal(rewardBracket(at2130, CUSTOM_PLANNING).tranche, '21h-22h');
  assert.equal(rewardBracket(at2130, CUSTOM_PLANNING).bonusDie, 'chocolat');

  assert.equal(bonusDieForTranche('18h-19h', CUSTOM_PLANNING), 'gold');
  assert.equal(bonusDieForTranche('21h-22h', CUSTOM_PLANNING), 'chocolat');

  // Non-uniform offsets [1, 3, 4], publish 17, close 23 -> 17h-18h, 18h-20h, 20h-21h, 21h-23h
  const nonUniform = validatePlanning({
    ...DEFAULT_PLANNING,
    enigma: { ...DEFAULT_PLANNING.enigma, publishHour: 17, hintOffsets: [1, 3, 4], closeHour: 23 },
  });
  assert.equal(rewardBracket(new Date('2026-10-07T17:30:00Z'), nonUniform).tranche, '18h-20h'); // 19:30 CEST
  assert.equal(rewardBracket(new Date('2026-10-07T18:30:00Z'), nonUniform).tranche, '20h-21h'); // 20:30 CEST
  assert.equal(rewardBracket(new Date('2026-10-07T20:30:00Z'), nonUniform).tranche, '21h-23h'); // 22:30 CEST

  const fri1159 = new Date('2026-10-09T09:59:00Z'); // Fri 11:59 CEST
  const fri1200 = new Date('2026-10-09T10:00:00Z'); // Fri 12:00 CEST
  const fri2000 = new Date('2026-10-09T18:00:00Z'); // Fri 20:00 CEST
  const sat1500 = new Date('2026-10-10T13:00:00Z'); // Sat 15:00 CEST
  assert.equal(isBetDay(fri1200, CUSTOM_PLANNING), true);
  assert.equal(isBetDay(sat1500, CUSTOM_PLANNING), false);
  assert.equal(isBetsWindow(fri1159, CUSTOM_PLANNING), false);
  assert.equal(isBetsWindow(fri1200, CUSTOM_PLANNING), true);
  assert.equal(isBetsWindow(fri2000, CUSTOM_PLANNING), false);
  assert.equal(isBeforeBetsEnd(fri1159, CUSTOM_PLANNING), true);
  assert.equal(isBeforeBetsEnd(fri2000, CUSTOM_PLANNING), false);
  assert.equal(isBetBoardClosedAt(fri1159, CUSTOM_PLANNING), false);
  assert.equal(isBetBoardClosedAt(fri1200, CUSTOM_PLANNING), true);
  assert.equal(isBlackMarketDay(sat1500, CUSTOM_PLANNING), true);
  assert.equal(isBlackMarketDay(fri1200, CUSTOM_PLANNING), false);

  // Thursday 19h (after 18h publish) -> Monday 12/10 at 18h (Fri/Sat/Sun are not enigma days)
  const thu1900 = new Date('2026-10-08T17:00:00Z'); // Thu 19:00 CEST
  const next = nextPublication(thu1900, CUSTOM_PLANNING);
  assert.equal(next.nextPublicationLabel, 'lundi 12/10 à 18h');
});

test('SCHED-02: persistence, corruption guard, active-enigma refusal and startSeason preservation', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 3, enigme_status: 'active' });

  // Refused while enigma is active
  await assert.rejects(adminService.updatePlanning(CUSTOM_PLANNING), code('ACTIVE'));
  await assert.rejects(adminService.resetPlanning(), code('ACTIVE'));

  // Allowed when finished or season_ended
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  const saved = await adminService.updatePlanning(CUSTOM_PLANNING);
  assert.deepEqual(saved, CUSTOM_PLANNING);
  assert.deepEqual(resolvePlanning(await Plateau.findByPk(1)), CUSTOM_PLANNING);

  // startSeason preserves planning across seasons
  await adminService.startSeason('mario_party', 'standard', 'night_sky');
  assert.deepEqual(resolvePlanning(await Plateau.findByPk(1)), CUSTOM_PLANNING);

  // Corrupted DB JSON throws TypeError in afterFind hook, and resetPlanning repairs it
  await sequelize.query("UPDATE plateau SET planning = '{\"enigma\":{\"days\":[]}}' WHERE id = 1");
  await assert.rejects(Plateau.findByPk(1), TypeError);
  const repaired = await adminService.resetPlanning();
  assert.deepEqual(repaired, DEFAULT_PLANNING);
  assert.deepEqual(resolvePlanning(await Plateau.findByPk(1)), DEFAULT_PLANNING);
});

test('SCHED-02: enigma, ile_defis, mario_party turn and season services honor persisted custom planning', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 2, enigme_status: 'finished', game_mode: 'ile_defis', game_map: 'board_game_island', planning: CUSTOM_PLANNING });
  await Joueur.create({ discord_id: 'p1', pieces: 5, a_le_droit_de_jouer: true });

  // programEnigma + recordGuess NOT_YET label use custom planning (Thu 19h -> Mon 12/10 à 18h)
  const thu1900 = new Date('2026-10-08T17:00:00Z');
  const programmed = await enigmaService.programEnigma({ text: 'Test ?', answer: 'ok', hints: ['h1', 'h2', 'h3'] }, thu1900);
  assert.equal(programmed.nextPublicationLabel, 'lundi 12/10 à 18h');
  await assert.rejects(enigmaService.recordGuess('p1', thu1900), err => err.code === 'NOT_YET' && err.message.includes('lundi 12/10 à 18h'));

  // dailyTransition sets fin_enigme_timestamp to closeHour (22h Paris)
  const mon1800 = new Date('2026-10-12T16:00:00Z'); // Mon 18:00 CEST
  const transition = await seasonService.dailyTransition(mon1800);
  assert.equal(transition.kind, 'enigma');
  assert.equal(Number((await Plateau.findByPk(1)).fin_enigme_timestamp), Date.parse('2026-10-12T20:00:00Z'));

  // ile_defis validateAnswer + finishEnigma with 18h-19h (gold) and 21h-22h (chocolat)
  await Joueur.create({ discord_id: 'p2', pieces: 0 });
  const v1 = await enigmaService.validateAnswer('p1', new Date('2026-10-12T16:30:00Z')); // 18:30 -> 18h-19h -> gold
  const v2 = await enigmaService.validateAnswer('p2', new Date('2026-10-12T19:30:00Z')); // 21:30 -> 21h-22h -> chocolat
  assert.equal(v1.tranche, '18h-19h');
  assert.equal(v1.ileDice, 'gold');
  assert.equal(v2.tranche, '21h-22h');
  assert.equal(v2.ileDice, 'chocolat');
  const sentEnd = [];
  await triggerEnigmaEnd({ channels: { fetch: async () => ({ send: async m => { sentEnd.push(m); } }) } });
  assert.equal((await Joueur.findByPk('p1')).mode_data.bonus_de, 'gold');
  assert.equal((await Joueur.findByPk('p2')).mode_data.bonus_de, 'chocolat');
  assert.match(sentEnd[0], /jusqu'à 18h demain/);
  assert.match(sentEnd[0], /Dé d'Or/);
  assert.match(sentEnd[0], /Dé en Chocolat/);

  // Mario Party: Friday >= 12h blocks turn, Saturday allows turn & opens Black Market shop
  await Plateau.update({ game_mode: 'mario_party', game_map: 'night_sky', enigme_status: 'finished', mode_data: {} }, { where: { id: 1 } });
  await Joueur.update({ position: 1, a_le_droit_de_jouer: true, boutique_du_jour: [] }, { where: { discord_id: 'p1' } });
  const fri1230 = new Date('2026-10-09T10:30:00Z'); // Fri 12:30 CEST (custom bet day)
  await assert.rejects(marioTurn.startTurn({ id: 'p1', username: 'p1' }, { now: fri1230 }), err => err.code === 'SATURDAY' && err.message.includes('vendredi'));

  const sat1500 = new Date('2026-10-10T13:00:00Z'); // Sat 15:00 CEST (custom Black Market day)
  // Night Sky case 23 is Boutique; from case 21 rolling 3 stops on case 23
  await Joueur.update({ position: 21, type_de: 'pipe', de_pipe_valeur: 3 }, { where: { discord_id: 'p1' } });
  const rolled = await marioTurn.startTurn({ id: 'p1', username: 'p1' }, { now: sat1500, random: () => 0 });
  assert.equal(rolled.move.kind, 'stopped');
  assert.equal(rolled.move.stop, 'boutique');
  assert.ok(rolled.move.shop.every(item => item.sundayOnly), 'Custom Black Market day must serve black market items');
});

test('SCHED-02: rearmCronJobs never duplicates jobs and cron handlers + restart catch-up follow custom planning', async t => {
  const prevDev = config.devMode;
  config.devMode = true;
  t.after(() => { config.devMode = prevDev; resetDevClock(); stopCronJobs(); stopRestartTimer(); });
  await sequelize.sync({ force: true });
  await Plateau.create({
    id: 1,
    tour: 2,
    enigme_status: 'programmee',
    enigme_text: 'Énigme custom',
    enigme_reponse: 'rep',
    enigme_indice1: 'premier indice',
    enigme_indice2: 'deuxième indice',
    enigme_indice3: 'troisième indice',
    planning: CUSTOM_PLANNING,
  });
  await Joueur.create({ discord_id: 'p1', a_le_droit_de_jouer: true, auto_remind_turn: true });

  const messages = [];
  const dms = [];
  const mockClient = {
    channels: { fetch: async id => ({ send: async msg => { messages.push({ id, msg }); } }) },
    users: { fetch: async id => ({ id, username: id, send: async msg => { dms.push({ id, msg }); } }) },
  };

  // Repeated rearming keeps exact count (11 jobs), zero duplicates
  await rearmCronJobs(mockClient, DEFAULT_PLANNING);
  assert.equal(getScheduledJobCount(), 11);
  await rearmCronJobs(mockClient, CUSTOM_PLANNING);
  assert.equal(getScheduledJobCount(), 11);

  // Reminder texts follow custom hours
  await handle15hReminder(mockClient);
  assert.match(dms.at(-1).msg, /dans 2 heures/);
  await handleSaturday8hReminder(mockClient);
  assert.match(dms.at(-1).msg, /dans 3 heures.*12h00/);

  // Publish enigma + hint announcement texts use custom hours
  setDevClock(new Date('2026-10-12T16:00:00Z')); // Mon 18:00 CEST
  try {
    await handle17hTransition(mockClient);
  } finally {
    resetDevClock();
  }
  const pubText = messages.map(m => String(m.msg)).join('\n');
  assert.match(pubText, /19h, 20h et 21h/);
  assert.match(pubText, /18h-19h.*19h-20h.*20h-21h.*21h-22h/);
  assert.match(pubText, /verrouillé jusqu'à 22h/);

  messages.length = 0;
  await publishHint(mockClient, 1);
  assert.match(messages[0].msg, /Indice 1 \(19h\)/);

  // Restart catch-up at 20:15 Paris publishes hint 2 (20h) but NOT hint 3 (21h)
  messages.length = 0;
  const mon2015 = new Date('2026-10-12T18:15:00Z');
  await resumeAfterRestart(mockClient, mon2015);
  assert.equal(messages.length, 1);
  assert.match(messages[0].msg, /Indice 2 \(20h\)/);
  assert.equal((await Plateau.findByPk(1)).indice3_publie, false);

  // Restart catch-up on custom bet day (Friday 13:00 Paris) opens bets
  messages.length = 0;
  await Plateau.update({ enigme_status: 'finished', fin_enigme_timestamp: null, mode_data: {}, saturday_state: null }, { where: { id: 1 } });
  const fri1300 = new Date('2026-10-09T11:00:00Z');
  await resumeAfterRestart(mockClient, fri1300);
  assert.equal((await Plateau.findByPk(1)).mode_data.paris_ouverts, true);
  assert.match(messages[0].msg.content, /LES PARIS DU VENDREDI/);
  assert.match(messages[0].msg.content, /20h00/);

  // Explicit bets open text also uses custom day & close hour
  messages.length = 0;
  await Plateau.update({ mode_data: {}, saturday_state: null }, { where: { id: 1 } });
  await handleSaturday10hBets(mockClient, true);
  assert.match(messages.at(-1).msg.content, /LES PARIS DU VENDREDI/);
});

test('SCHED-02: /admin planning (MJ-only, voir/modifier/reinitialiser), open_bets/open_black_market and /documentation', async t => {
  const prevDev = config.devMode;
  config.devMode = true;
  t.after(() => { config.devMode = prevDev; stopCronJobs(); resetDevClock(); });
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 2, enigme_status: 'finished', game_mode: 'mario_party', mode_data: {} });
  const dispatch = createDispatcher(makeCommands());

  // Non-MJ rejected on /admin planning voir & modifier
  for (const sub of ['voir', 'modifier', 'reinitialiser']) {
    const { interaction, calls } = makeSlash('admin', { userId: 'regular-player', group: 'planning', subcommand: sub });
    await handleInteraction(interaction, dispatch);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, 'reply');
    assert.equal(calls[0].opts.flags, MessageFlags.Ephemeral);
    assert.match(calls[0].opts.content, /Maître du Jeu/);
  }

  // MJ /admin planning voir returns ephemeral embed
  const voir = makeSlash('admin', { group: 'planning', subcommand: 'voir' });
  await handleInteraction(voir.interaction, dispatch);
  assert.equal(voir.calls[0].opts.flags, MessageFlags.Ephemeral);
  assert.equal(voir.calls.at(-1).type, 'editReply');
  assert.ok(voir.calls.at(-1).opts.embeds?.length === 1);

  // MJ /admin planning modifier updates DB, rearms crons, announces publicly
  const mod = makeSlash('admin', {
    group: 'planning',
    subcommand: 'modifier',
    strings: { jours_enigme: 'lun-jeu', indices: '1,2,3' },
    ints: {
      rappel_enigme: 16, publication: 18, cloture: 22,
      jour_paris: 5, rappel_paris: 9, debut_paris: 12, fin_paris: 20,
      jour_marche_noir: 6, heure_marche_noir: 14,
    },
  });
  await handleInteraction(mod.interaction, dispatch);
  assert.deepEqual(resolvePlanning(await Plateau.findByPk(1)), CUSTOM_PLANNING);
  assert.equal(getScheduledJobCount(), 11);
  assert.ok(mod.calls.some(c => c.type === 'channel' && /planning/i.test(String(c.msg))));

  // /documentation reflects custom planning
  const doc = makeSlash('documentation', { userId: 'regular-player' });
  await handleInteraction(doc.interaction, dispatch);
  const docText = JSON.stringify(doc.calls.at(-1).opts.embeds.map(e => e.toJSON()));
  assert.match(docText, /18h-22h/);
  assert.match(docText, /19h.*20h.*21h/);
  assert.match(docText, /Vendredi/i);
  assert.match(docText, /12h.*20h/);
  assert.match(docText, /Samedi/i);

  // /admin open_bets enforced on Friday (<20h), rejected on Saturday
  setDevClock(new Date('2026-10-10T10:00:00Z')); // Sat 12:00 CEST
  const wrongBetDay = makeSlash('admin', { subcommand: 'open_bets' });
  await handleInteraction(wrongBetDay.interaction, dispatch);
  assert.match(wrongBetDay.calls.at(-1).opts.content, /vendredi avant 20h/);

  // /admin open_black_market allowed on Saturday (custom blackMarket.day)
  const rightBmDay = makeSlash('admin', { subcommand: 'open_black_market' });
  await handleInteraction(rightBmDay.interaction, dispatch);
  const bmReply = rightBmDay.calls.find(c => c.type === 'editReply');
  assert.match(typeof bmReply.opts === 'string' ? bmReply.opts : bmReply.opts.content, /Marché Noir a été ouvert/);

  // /admin planning modifier refused during active enigma
  await Plateau.update({ enigme_status: 'active' }, { where: { id: 1 } });
  const blocked = makeSlash('admin', { group: 'planning', subcommand: 'modifier', ints: { publication: 17 } });
  await handleInteraction(blocked.interaction, dispatch);
  assert.match(blocked.calls.at(-1).opts.content, /énigme est en cours/);

  // /admin planning reinitialiser restores default planning
  await Plateau.update({ enigme_status: 'finished' }, { where: { id: 1 } });
  const reset = makeSlash('admin', { group: 'planning', subcommand: 'reinitialiser' });
  await handleInteraction(reset.interaction, dispatch);
  assert.deepEqual(resolvePlanning(await Plateau.findByPk(1)), DEFAULT_PLANNING);
  assert.equal(getScheduledJobCount(), 11);

  // /jouer on Friday with bets active (or default Saturday) shows configured bet day
  await Plateau.update({ planning: CUSTOM_PLANNING, mode_data: {} }, { where: { id: 1 } });
  await Joueur.create({ discord_id: 'regular-player', position: 1, a_le_droit_de_jouer: true });
  setDevClock(new Date('2026-10-09T11:00:00Z')); // Fri 13:00 CEST
  const jouer = makeSlash('jouer', { userId: 'regular-player' });
  await handleInteraction(jouer.interaction, dispatch);
  const jouerReply = jouer.calls.find(c => c.type === 'editReply');
  const jouerText = JSON.stringify(jouerReply.opts.components.map(c => c.toJSON()));
  assert.match(jouerText, /C'est vendredi/);

  // /admin planning modifier with 0 options is rejected cleanly
  const emptyMod = makeSlash('admin', { group: 'planning', subcommand: 'modifier' });
  await handleInteraction(emptyMod.interaction, dispatch);
  assert.match(emptyMod.calls.at(-1).opts.content, /au moins un paramètre/);

  // /admin planning modifier with partial patch preserves other custom fields
  const partialMod = makeSlash('admin', {
    group: 'planning',
    subcommand: 'modifier',
    ints: { rappel_enigme: 15, publication: 19, cloture: 23 },
  });
  await handleInteraction(partialMod.interaction, dispatch);
  const partialSaved = resolvePlanning(await Plateau.findByPk(1));
  assert.deepEqual(partialSaved.enigma.days, [1, 2, 3, 4]);
  assert.equal(partialSaved.enigma.reminderHour, 15);
  assert.equal(partialSaved.enigma.publishHour, 19);
  assert.equal(partialSaved.enigma.closeHour, 23);
  assert.deepEqual(partialSaved.bets, CUSTOM_PLANNING.bets);
  assert.deepEqual(partialSaved.blackMarket, CUSTOM_PLANNING.blackMarket);

  // /admin programmer_enigme modal hint labels follow active planning (20h, 21h, 22h)
  const progModal = makeSlash('admin', { subcommand: 'programmer_enigme', strings: { reponse: 'soleil' } });
  await handleInteraction(progModal.interaction, dispatch);
  const modalCall = progModal.calls.find(c => c.type === 'showModal');
  assert.ok(modalCall, 'programmer_enigme must open a modal');
  const modalJson = JSON.stringify(modalCall.modal.toJSON());
  assert.match(modalJson, /Indice 20h/);
  assert.match(modalJson, /Indice 21h/);
  assert.match(modalJson, /Indice 22h/);

  // /settings displays the configured reminder delta (19h - 15h = 4 heures avant) and closeHour (23h)
  const settings = makeSlash('settings', { userId: 'regular-player' });
  await handleInteraction(settings.interaction, dispatch);
  const settingsReply = settings.calls.find(c => c.type === 'editReply');
  const settingsJson = JSON.stringify(settingsReply.opts.embeds.map(e => e.toJSON()));
  assert.match(settingsJson, /4 heures avant/);
  assert.match(settingsJson, /23h/);
});

test('SCHED-01/02: prototype keys rejected, BETS_OPEN guard, corrupted startup fallback, commentary timer preservation & ile_defis Dragon hour', async t => {
  t.after(() => { stopCronJobs(); stopRestartTimer(); });

  // Prototype keys must not pass parseWeekdaysInput
  for (const bad of ['toString', 'constructor', 'valueOf', '__proto__']) {
    assert.throws(() => parseWeekdaysInput(bad), code('PLANNING'));
  }

  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 2, enigme_status: 'finished', game_mode: 'mario_party', mode_data: { paris_ouverts: true }, planning: CUSTOM_PLANNING });

  // Refused while bets are open (both updatePlanning and resetPlanning)
  await assert.rejects(adminService.updatePlanning({ bets: { day: 6 } }), code('BETS_OPEN'));
  await assert.rejects(adminService.resetPlanning(), code('BETS_OPEN'));

  // Race commentary timers survive rearmCronJobs / applyPlanningUpdate
  await Joueur.create({ discord_id: 'bettor', pieces: 10, pari_coureurId: 0, pari_montant: 5 });
  const raceMessages = [];
  const mockClient = {
    channels: { fetch: async () => ({ send: async msg => { raceMessages.push(String(msg)); } }) },
  };
  await handleSaturday21hBetsResult(mockClient, 35);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(raceMessages.length, 1);
  // Bets are now closed (paris_ouverts === false), so applyPlanningUpdate succeeds during commentary
  const applied = await applyPlanningUpdate(mockClient, () => adminService.updatePlanning({ enigma: { reminderHour: 15 } }));
  assert.equal(applied.enigma.reminderHour, 15);
  assert.equal(getScheduledJobCount(), 11);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(raceMessages.length, 4, 'Rearming crons must never cancel active race commentary timers');
  assert.match(raceMessages[3], /REMPORTE LA COURSE/);

  // Startup cron init falls back to DEFAULT_PLANNING if plateau.planning is corrupted (does not throw)
  await sequelize.query("UPDATE plateau SET planning = '{\"enigma\":{\"days\":[]}}' WHERE id = 1");
  const prevError = console.error;
  const errorLogs = [];
  console.error = (...args) => { errorLogs.push(args.map(String).join(' ')); };
  let bootedPlanning;
  try {
    bootedPlanning = await initCronJobsFromBoard(mockClient);
  } finally {
    console.error = prevError;
  }
  assert.deepEqual(bootedPlanning, DEFAULT_PLANNING);
  assert.equal(getScheduledJobCount(), 11);
  assert.ok(errorLogs.some(l => l.includes('[ERROR]')));
  // And resetPlanning still repairs it cleanly
  assert.deepEqual(await adminService.resetPlanning(), DEFAULT_PLANNING);

  // ile_defis Dragon victory carries custom publishHour without extra DB query in discord.ts
  await Plateau.update({ game_mode: 'ile_defis', game_map: 'board_game_island', enigme_status: 'finished', mode_data: {}, planning: CUSTOM_PLANNING }, { where: { id: 1 } });
  await Joueur.create({
    discord_id: 'hero',
    position: 50,
    a_le_droit_de_jouer: false,
    action_en_attente: { type: 'dragon', case: 50, token: 'tok' },
    mode_data: { bonus_de: 'gold', double_lancer: false },
  });
  const direct = await ileTurn.resolveChallenge({ id: 'hero', username: 'hero' }, 'dragon', null, { random: () => 0.99 });
  assert.equal(direct.success, true);
  assert.equal(direct.publishHour, 18);

  // Verify ile_defis/discord.ts renders the configured hour (18h) in both public & private messages
  await Joueur.update({ action_en_attente: { type: 'dragon', case: 50, token: 'tok2' }, mode_data: { bonus_de: 'gold', double_lancer: false } }, { where: { discord_id: 'hero' } });
  await Plateau.update({ mode_data: {} }, { where: { id: 1 } });
  const origRandom = Math.random;
  Math.random = () => 0.99;
  const dragonPublic = [];
  let dragonPrivate = '';
  try {
    await ileInteractions.handle({
      customId: 'ile_tenter_dragon',
      user: { id: 'hero', username: 'hero' },
      client: { channels: { fetch: async () => ({ send: async msg => { dragonPublic.push(String(msg)); } }) } },
      editReply: async payload => {
        dragonPrivate = typeof payload === 'string'
          ? payload
          : JSON.stringify(payload.components ? payload.components.map(c => (typeof c.toJSON === 'function' ? c.toJSON() : c)) : payload);
      },
    });
  } finally {
    Math.random = origRandom;
  }
  assert.match(dragonPrivate, /officiellement à 18h/);
  assert.match(dragonPublic[0], /clôturée à 18h/);
});
