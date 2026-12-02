const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, MessageFlags } = require('discord.js');
const config = require('../src/config');
const { Joueur, Plateau, SeasonArchive, TourSnapshot, sequelize } = require('../src/db/models');
const admin = require('../src/services/admin');
const adminCmd = require('../src/commands/admin');
const { handleInteraction } = require('../src/discord/interaction');
const { parseStartForce, withStartForce } = require('../src/discord/custom-ids');
const { createDispatcher } = require('../src/discord/router');
const { endSeason } = require('../src/game/endgame');
const { GameBusyError } = require('../src/game/transaction');
const { SEASON_PRESETS } = require('../src/domain/season-config');

const code = expected => error => error.code === expected;

function withDevMode(t, enabled) {
  const previous = config.devMode;
  config.devMode = enabled;
  t.after(() => { config.devMode = previous; });
}

function makeClient() {
  const sent = [];
  const client = {
    sent,
    channels: { fetch: async () => ({ send: async msg => { sent.push(msg); } }) },
    guilds: { fetch: async () => null },
    users: { fetch: async () => null, cache: new Map() },
  };
  return client;
}

function makeSlashStart(client, { userId = config.mjUserId, force = null } = {}) {
  const calls = [];
  return {
    calls,
    commandName: 'admin',
    client,
    deferred: false,
    replied: false,
    user: { id: userId, username: userId },
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => 'start',
      getBoolean: name => (name === 'force' ? force : null),
    },
    isRepliable: () => true,
    isMessageComponent: () => false,
    isChatInputCommand: () => true,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    deferReply: async function (opts) { calls.push(['defer', opts]); this.deferred = true; },
    reply: async function (payload) { calls.push(['reply', payload]); this.replied = true; },
    editReply: async function (payload) { calls.push(['edit', payload]); this.replied = true; },
    followUp: async function (payload) { calls.push(['follow', payload]); },
  };
}

function makeComponent(client, customId, { values = null, userId = config.mjUserId } = {}) {
  const calls = [];
  return {
    calls,
    customId,
    values,
    client,
    deferred: false,
    replied: false,
    user: { id: userId, username: userId },
    message: {},
    isRepliable: () => true,
    isMessageComponent: () => true,
    isChatInputCommand: () => false,
    isButton: () => !values,
    isStringSelectMenu: () => Boolean(values),
    isModalSubmit: () => false,
    deferUpdate: async function () { calls.push(['deferUpdate']); this.deferred = true; },
    reply: async function (payload) { calls.push(['reply', payload]); this.replied = true; },
    editReply: async function (payload) { calls.push(['edit', payload]); this.replied = true; },
    followUp: async function (payload) { calls.push(['follow', payload]); },
  };
}

test('ADM-06: startSeason allows fresh DB and season_ended, and refuses any active season without force', async t => {
  withDevMode(t, false);
  await sequelize.sync({ force: true });

  // 1. Fresh DB (no Plateau row at all) -> allowed
  const first = await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0);
  assert.ok(first.star > 0);
  assert.equal((await Plateau.findByPk(1)).enigme_status, 'finished');
  assert.equal((await Plateau.findByPk(1)).tour, 0);

  // 2. Tour 0 right after start (enigme_status === 'finished') -> active season -> refused
  await Joueur.create({ discord_id: 'alice', etoiles: 2, pieces: 35 });
  await TourSnapshot.create({ discord_id: 'alice', tour: 0 });
  await assert.rejects(
    admin.startSeason('mario_party', 'standard', 'night_sky', () => 0),
    err => err.code === 'SEASON_ACTIVE'
      && err.message === "Une saison est en cours (tour 0/30). Termine-la avec `/admin stop` avant d'en lancer une nouvelle.",
  );
  assert.equal(await Joueur.count(), 1, 'players must remain untouched on refusal');
  assert.equal(await TourSnapshot.count(), 1, 'snapshots must remain untouched on refusal');

  // 3. Active statuses ('programmee', 'active', 'finished') with custom/turbo maxTours -> refused with tour X/Y
  for (const status of ['programmee', 'active', 'finished']) {
    await Plateau.update({ tour: 7, enigme_status: status, season_config: SEASON_PRESETS.turbo }, { where: { id: 1 } });
    await assert.rejects(
      admin.startSeason('ile_defis', 'standard', 'board_game_island', () => 0),
      err => err.code === 'SEASON_ACTIVE'
        && err.message === "Une saison est en cours (tour 7/15). Termine-la avec `/admin stop` avant d'en lancer une nouvelle.",
    );
  }
  assert.equal((await Joueur.findByPk('alice')).etoiles, 2);

  // 4. After season_ended -> allowed again
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  const restarted = await admin.startSeason('ile_defis', 'standard', 'board_game_island', () => 0, 'turbo');
  assert.equal(restarted.seasonConfig.preset, 'turbo');
  assert.equal((await Plateau.findByPk(1)).game_mode, 'ile_defis');
  assert.equal(await Joueur.count(), 0);
  assert.equal(await TourSnapshot.count(), 0);
});

test('ADM-06: startSeason force option is forbidden outside DEV_MODE and works in DEV_MODE', async t => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 5, enigme_status: 'active' });
  await Joueur.create({ discord_id: 'bob', etoiles: 1, pieces: 20 });

  // Outside DEV_MODE -> force: true rejected with DEV_ONLY
  withDevMode(t, false);
  await assert.rejects(
    admin.startSeason('mario_party', 'standard', 'night_sky', () => 0, 'standard', undefined, { force: true }),
    code('DEV_ONLY'),
  );
  assert.equal(await Joueur.count(), 1, 'forced start outside DEV_MODE must not wipe players');

  // In DEV_MODE -> force: true succeeds despite active season
  config.devMode = true;
  const forced = await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0, 'chaos', undefined, { force: true });
  assert.equal(forced.seasonConfig.preset, 'chaos');
  assert.equal((await Plateau.findByPk(1)).tour, 0);
  assert.equal(await Joueur.count(), 0);
});

test('ADM-06: /admin start slash command definition exposes force only when devMode is true', () => {
  const prodJson = adminCmd.buildAdminCommandData(false).toJSON();
  const prodStart = prodJson.options.find(opt => opt.name === 'start');
  assert.ok(prodStart);
  assert.equal((prodStart.options ?? []).some(opt => opt.name === 'force'), false, 'force option must not exist in production');

  const devJson = adminCmd.buildAdminCommandData(true).toJSON();
  const devStart = devJson.options.find(opt => opt.name === 'start');
  assert.ok(devStart);
  const forceOpt = (devStart.options ?? []).find(opt => opt.name === 'force');
  assert.ok(forceOpt, 'force option must exist in devMode');
  assert.equal(forceOpt.required ?? false, false);
});

test('ADM-06: Discord /admin start blocks opening & stale confirm during active season, blocks forged ::force outside DEV_MODE, and allows dev forced wizard', async t => {
  withDevMode(t, false);
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 7, enigme_status: 'finished', season_config: SEASON_PRESETS.turbo });
  await Joueur.create({ discord_id: 'alice', etoiles: 3, pieces: 40 });

  const client = makeClient();
  const dispatch = createDispatcher(new Collection([['admin', adminCmd]]));

  const errors = [];
  const origError = console.error;
  console.error = (...args) => { errors.push(args); };
  t.after(() => { console.error = origError; });

  // 1. /admin start during active season -> ephemeral defer + ephemeral refusal, wizard does not open, zero [ERROR]
  const openCmd = makeSlashStart(client);
  await handleInteraction(openCmd, dispatch);
  assert.deepEqual(openCmd.calls[0], ['defer', { flags: MessageFlags.Ephemeral }], '/admin start must defer ephemerally so Discord honors ephemeral refusals');
  assert.equal(openCmd.calls.some(([kind]) => kind === 'edit'), false, 'wizard must not open');
  const follow = openCmd.calls.find(([kind]) => kind === 'follow');
  assert.ok(follow, 'refusal sent via ephemeral followUp');
  assert.equal(follow[1].flags, MessageFlags.Ephemeral);
  assert.equal(
    follow[1].content,
    "Une saison est en cours (tour 7/15). Termine-la avec `/admin stop` avant d'en lancer une nouvelle.",
  );
  assert.equal(errors.length, 0, 'GameRuleError must not log [ERROR]');

  // 2. Stale confirm button (opened before season started) -> ephemeral refusal, players intact
  const staleConfirm = makeComponent(client, 'admin_start_confirm::mario_party::standard::night_sky::standard');
  await handleInteraction(staleConfirm, dispatch);
  assert.equal(staleConfirm.calls.some(([kind]) => kind === 'edit'), false);
  const staleFollow = staleConfirm.calls.find(([kind]) => kind === 'follow');
  assert.ok(staleFollow);
  assert.equal(staleFollow[1].flags, MessageFlags.Ephemeral);
  assert.match(staleFollow[1].content, /tour 7\/15.*\/admin stop/);
  assert.equal((await Joueur.findByPk('alice')).etoiles, 3);

  // 3. Stale intermediate wizard step also refused; cancel button still works
  const staleMap = makeComponent(client, 'admin_start_map::mario_party::standard', { values: ['night_sky'] });
  await handleInteraction(staleMap, dispatch);
  assert.equal(staleMap.calls.find(([kind]) => kind === 'follow')[1].flags, MessageFlags.Ephemeral);
  assert.match(staleMap.calls.find(([kind]) => kind === 'follow')[1].content, /Une saison est en cours/);

  const cancelBtn = makeComponent(client, 'admin_start_cancel');
  await handleInteraction(cancelBtn, dispatch);
  assert.match(cancelBtn.calls.find(([kind]) => kind === 'edit')[1].content, /annulée/);

  // 4. Forged force option or forged ::force customIds outside DEV_MODE -> refused with DEV_ONLY
  const forgedSlash = makeSlashStart(client, { force: true });
  await handleInteraction(forgedSlash, dispatch);
  assert.deepEqual(forgedSlash.calls[0], ['defer', { flags: MessageFlags.Ephemeral }]);
  assert.equal(forgedSlash.calls.some(([kind]) => kind === 'edit'), false);
  assert.equal(forgedSlash.calls.find(([kind]) => kind === 'follow')[1].flags, MessageFlags.Ephemeral);
  assert.match(forgedSlash.calls.find(([kind]) => kind === 'follow')[1].content, /DEV_MODE/);

  for (const forgedId of [
    'admin_start_mode::force',
    'admin_start_variant_mario_party::force',
    'admin_start_map::mario_party::standard::force',
    'admin_start_preset::mario_party::standard::night_sky::force',
    'admin_start_confirm::mario_party::standard::night_sky::standard::force',
    'admin_start_confirm::mario_party::standard::night_sky::force',
    'admin_start_cancel::force',
  ]) {
    const isSelect = !forgedId.startsWith('admin_start_confirm') && !forgedId.startsWith('admin_start_cancel');
    const forged = makeComponent(client, forgedId, { values: isSelect ? ['mario_party'] : null });
    await handleInteraction(forged, dispatch);
    assert.equal(forged.calls.some(([kind]) => kind === 'edit'), false, `forged ${forgedId} must be refused`);
    const f = forged.calls.find(([kind]) => kind === 'follow');
    assert.ok(f && f[1].flags === MessageFlags.Ephemeral);
    assert.match(f[1].content, /DEV_MODE/);
  }
  assert.equal(await Joueur.count(), 1, 'forged force attempts must never wipe players');

  // 5. Non-MJ refused at boundary even with DEV_MODE=true and ::force
  config.devMode = true;
  const intruderSlash = makeSlashStart(client, { userId: 'intruder', force: true });
  await handleInteraction(intruderSlash, dispatch);
  assert.equal(intruderSlash.calls[0][0], 'reply');
  assert.equal(intruderSlash.calls[0][1].flags, MessageFlags.Ephemeral);
  assert.match(intruderSlash.calls[0][1].content, /Maître du Jeu/);

  const intruderBtn = makeComponent(client, 'admin_start_confirm::mario_party::standard::night_sky::standard::force', { userId: 'intruder' });
  await handleInteraction(intruderBtn, dispatch);
  assert.equal(intruderBtn.calls[0][0], 'reply');
  assert.equal(intruderBtn.calls[0][1].flags, MessageFlags.Ephemeral);
  assert.match(intruderBtn.calls[0][1].content, /Maître du Jeu/);

  // 6. In DEV_MODE, MJ full forced wizard works end-to-end despite active season
  const devOpen = makeSlashStart(client, { force: true });
  await handleInteraction(devOpen, dispatch);
  assert.deepEqual(devOpen.calls[0], ['defer', { flags: MessageFlags.Ephemeral }]);
  const step1 = devOpen.calls.find(([kind]) => kind === 'edit')[1];
  assert.equal(step1.components[0].toJSON().components[0].custom_id, 'admin_start_mode::force');

  const step2 = makeComponent(client, 'admin_start_mode::force', { values: ['mario_party'] });
  await handleInteraction(step2, dispatch);
  assert.equal(step2.calls.find(([kind]) => kind === 'edit')[1].components[0].toJSON().components[0].custom_id, 'admin_start_variant_mario_party::force');

  const step3 = makeComponent(client, 'admin_start_variant_mario_party::force', { values: ['standard'] });
  await handleInteraction(step3, dispatch);
  assert.equal(step3.calls.find(([kind]) => kind === 'edit')[1].components[0].toJSON().components[0].custom_id, 'admin_start_map::mario_party::standard::force');

  const step4 = makeComponent(client, 'admin_start_map::mario_party::standard::force', { values: ['night_sky'] });
  await handleInteraction(step4, dispatch);
  assert.equal(step4.calls.find(([kind]) => kind === 'edit')[1].components[0].toJSON().components[0].custom_id, 'admin_start_preset::mario_party::standard::night_sky::force');

  const step5 = makeComponent(client, 'admin_start_preset::mario_party::standard::night_sky::force', { values: ['chaos'] });
  await handleInteraction(step5, dispatch);
  const confirmPayload = step5.calls.find(([kind]) => kind === 'edit')[1];
  assert.equal(confirmPayload.components[0].toJSON().components[0].custom_id, 'admin_start_confirm::mario_party::standard::night_sky::chaos::force');

  const step6 = makeComponent(client, 'admin_start_confirm::mario_party::standard::night_sky::chaos::force');
  await handleInteraction(step6, dispatch);
  assert.match(step6.calls.find(([kind]) => kind === 'edit')[1].content, /initialisée avec succès/);
  assert.equal((await Plateau.findByPk(1)).tour, 0);
  assert.equal(await Joueur.count(), 0);
  assert.equal(errors.length, 0);
});

test('ADM-06: custom-ids force helpers enforce Discord 100-char limit and round-trip cleanly', () => {
  assert.equal(withStartForce('admin_start_mode', false), 'admin_start_mode');
  assert.equal(withStartForce('admin_start_mode', true), 'admin_start_mode::force');
  assert.deepEqual(parseStartForce('admin_start_mode'), { id: 'admin_start_mode', wantsForce: false });
  assert.deepEqual(parseStartForce('admin_start_mode::force'), { id: 'admin_start_mode', wantsForce: true });
  assert.throws(() => withStartForce('a'.repeat(94), true), TypeError);
  assert.doesNotThrow(() => withStartForce('a'.repeat(93), true));
});

test('ADM-06: concurrent race with endSeason — lock rejects overlapping startSeason/assertCanStartSeason, then startSeason succeeds after commit', async t => {
  withDevMode(t, false);
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 30, enigme_status: 'finished' });
  await Joueur.create({ discord_id: 'winner', etoiles: 4, pieces: 10 });
  const client = makeClient();

  let markInTx;
  const inEndSeasonTx = new Promise(resolve => { markInTx = resolve; });
  let releaseEndSeason;
  const holdEndSeason = new Promise(resolve => { releaseEndSeason = resolve; });

  Plateau.addHook('beforeUpdate', 'hold-end-season', async () => {
    markInTx();
    await holdEndSeason;
  });
  t.after(() => { Plateau.removeHook('beforeUpdate', 'hold-end-season'); });

  const closingPromise = endSeason(client, () => 0, { wait: async () => {} });
  await inEndSeasonTx;

  // While endSeason holds the global game lock inside its transaction, both startSeason and assertCanStartSeason fail fast.
  await assert.rejects(admin.startSeason('mario_party', 'standard', 'night_sky', () => 0), GameBusyError);
  await assert.rejects(admin.assertCanStartSeason(), GameBusyError);

  Plateau.removeHook('beforeUpdate', 'hold-end-season');
  releaseEndSeason();
  await closingPromise;

  assert.equal((await Plateau.findByPk(1)).enigme_status, 'season_ended');
  assert.equal(await SeasonArchive.count(), 1, 'Hall of Fame archive must be preserved');

  // Once endSeason commits and releases the lock, startSeason succeeds cleanly and keeps the archive intact.
  const started = await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0);
  assert.ok(started.star > 0);
  assert.equal((await Plateau.findByPk(1)).tour, 0);
  assert.equal((await Plateau.findByPk(1)).enigme_status, 'finished');
  assert.equal(await SeasonArchive.count(), 1);
});

test.after(() => sequelize.close());
