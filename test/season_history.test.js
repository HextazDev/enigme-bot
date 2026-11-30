const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, MessageFlags } = require('discord.js');
const { Joueur, Plateau, SeasonArchive, sequelize } = require('../src/db/models');
const admin = require('../src/services/admin');
const { endSeason } = require('../src/game/endgame');
const history = require('../src/services/history');
const hallOfFame = require('../src/commands/hall-of-fame');
const { createDispatcher } = require('../src/discord/router');
const { handleInteraction } = require('../src/discord/interaction');

const noDelay = async () => {};

function makeClient({ cache = new Map(), fetchUser } = {}) {
  const sent = [];
  return {
    sent,
    channels: { fetch: async () => ({ send: async msg => { sent.push(msg); } }) },
    guilds: { fetch: async () => { throw new Error('no guild in test'); } },
    users: {
      cache,
      fetch: fetchUser ?? (async id => {
        const found = cache.get(id);
        if (found) return found;
        throw new Error('Unknown User');
      }),
    },
  };
}

function slashInteraction(commandName, options = {}, { client, userId = 'viewer' } = {}) {
  const calls = [];
  return {
    calls,
    commandName,
    user: { id: userId, username: 'Viewer' },
    client: client ?? makeClient(),
    deferred: false,
    replied: false,
    options: {
      getInteger: name => (name in options ? options[name] : null),
      getSubcommand: () => null,
    },
    isRepliable: () => true,
    isChatInputCommand: () => true,
    isMessageComponent: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    deferReply: async function (payload) {
      this.deferred = true;
      calls.push(['defer', payload ?? {}]);
    },
    editReply: async function (payload) {
      this.replied = true;
      calls.push(['edit', payload]);
    },
    reply: async function (payload) {
      this.replied = true;
      calls.push(['reply', payload]);
    },
    followUp: async function (payload) {
      calls.push(['follow', payload]);
    },
  };
}

test('HIST-01: endSeason archives a Mario Party season atomically, is idempotent, and survives /admin start', async () => {
  await sequelize.sync({ force: true });
  const startedAt = new Date('2026-10-01T10:00:00Z');
  const endedAt = new Date('2026-10-31T19:00:00Z');

  await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0.1, 'turbo', startedAt);
  await Plateau.update({ tour: 15 }, { where: { id: 1 } });
  await Joueur.bulkCreate([
    {
      discord_id: 'alice',
      etoiles: 2,
      pieces: 18,
      position: 24,
      a_le_droit_de_jouer: true,
      stat_cases_chance: 5,
      stat_cases_malchance: 0,
      stat_cases_avancees: 40,
      stat_enigmes_trouvees: 4,
      stat_objets_utilises: 2,
    },
    {
      discord_id: 'bob',
      etoiles: 2,
      pieces: 10,
      position: 12,
      stat_cases_chance: 1,
      stat_cases_malchance: 3,
      stat_cases_avancees: 22,
      stat_enigmes_trouvees: 2,
      stat_objets_utilises: 1,
    },
    {
      discord_id: 'ghost1',
      est_fantome: true,
      etoiles: 9,
      pieces: 99,
      position: 30,
      stat_cases_chance: 20,
    },
  ]);

  const cache = new Map([
    ['alice', { id: 'alice', username: 'AliceChamp' }],
    ['bob', { id: 'bob', username: 'BobRunner' }],
  ]);
  const client = makeClient({ cache });

  // random () => 0 picks Chance (alice) then Malchance (bob)
  const closing = await endSeason(client, () => 0, { wait: noDelay, now: endedAt });
  assert.equal(closing.alreadyEnded, false);
  assert.equal(closing.seasonNumber, 1);

  const archives = await SeasonArchive.findAll();
  assert.equal(archives.length, 1);
  const s1 = archives[0];
  assert.equal(s1.season_number, 1);
  assert.equal(new Date(s1.started_at).toISOString(), startedAt.toISOString());
  assert.equal(new Date(s1.ended_at).toISOString(), endedAt.toISOString());
  assert.equal(s1.game_mode, 'mario_party');
  assert.equal(s1.game_variant, 'standard');
  assert.equal(s1.game_map, 'night_sky');
  assert.equal(s1.tours_played, 15);
  assert.equal(s1.winner_discord_id, 'alice');
  assert.equal(s1.config_summary.preset, 'turbo');
  assert.equal(s1.config_summary.maxTours, 15);

  // Alice got +1 bonus star (2 -> 3), Bob got +1 bonus star (2 -> 3); Alice wins on coins (18 > 10)
  assert.equal(s1.podium.length, 2, 'ghost must never appear on archived podium');
  assert.deepEqual(
    s1.podium.map(p => [p.discord_id, p.username, p.rank, p.tied, p.etoiles, p.pieces]),
    [
      ['alice', 'AliceChamp', 1, false, 3, 18],
      ['bob', 'BobRunner', 2, false, 3, 10],
    ],
  );
  assert.equal(s1.rankings.length, 3, 'rankings includes all players, with ghosts clearly marked');
  const archivedGhost = s1.rankings.find(p => p.discord_id === 'ghost1');
  assert.equal(archivedGhost.est_fantome, true);
  assert.equal(archivedGhost.rank, null);
  assert.equal(s1.bonus_stars.length, 2);
  assert.deepEqual(s1.bonus_stars[0].winners, ['alice']);
  assert.deepEqual(s1.bonus_stars[1].winners, ['bob']);

  // Double endSeason is idempotent: no duplicate archive
  const secondClose = await endSeason(client, () => 0, { wait: noDelay, now: endedAt });
  assert.equal(secondClose.alreadyEnded, true);
  assert.equal(await SeasonArchive.count(), 1);

  // /admin start wipes Joueur & TourSnapshot but preserves SeasonArchive
  const nextStart = new Date('2026-11-01T10:00:00Z');
  await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0.2, 'standard', nextStart);
  assert.equal(await Joueur.count(), 0);
  assert.equal(await SeasonArchive.count(), 1);

  // Closing season 2 increments season_number cleanly
  await Plateau.update({ tour: 30 }, { where: { id: 1 } });
  await Joueur.create({ discord_id: 'bob', etoiles: 4, pieces: 5 });
  const closing2 = await endSeason(client, () => 0, { wait: noDelay, now: new Date('2026-11-30T19:00:00Z') });
  assert.equal(closing2.seasonNumber, 2);
  assert.equal(await SeasonArchive.count(), 2);
});

test('HIST-01: archive failure inside endSeason rolls back the entire closing transaction', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 30, enigme_status: 'finished', game_mode: 'mario_party' });
  await Joueur.create({
    discord_id: 'alice',
    etoiles: 1,
    pieces: 20,
    a_le_droit_de_jouer: true,
    stat_cases_chance: 5,
  });

  SeasonArchive.addHook('beforeCreate', 'fail-archive', () => {
    throw new Error('Injected archive failure');
  });
  try {
    await assert.rejects(
      endSeason(makeClient(), () => 0, { wait: noDelay }),
      /Injected archive failure/,
    );
  } finally {
    SeasonArchive.removeHook('beforeCreate', 'fail-archive');
  }

  const plateau = await Plateau.findByPk(1);
  const alice = await Joueur.findByPk('alice');
  assert.equal(plateau.enigme_status, 'finished', 'board status must be rolled back');
  assert.equal(alice.etoiles, 1, 'bonus stars must be rolled back');
  assert.equal(alice.a_le_droit_de_jouer, true, 'player lock must be rolled back');
  assert.equal(await SeasonArchive.count(), 0);
});

test('HIST-01: ile_defis archives Dragon winners as rank 1 and falls back to furthest leader without Dragon kill', async () => {
  await sequelize.sync({ force: true });
  // Season 1: Dragon defeated by hero1 & hero2
  await Plateau.create({
    id: 1,
    tour: 12,
    enigme_status: 'finished',
    game_mode: 'ile_defis',
    game_variant: 'standard',
    game_map: 'board_game_island',
    mode_data: { portails_ouverts: [20], cascade_desactivee: true, gagnants_dragon: ['hero1', 'hero2'] },
  });
  await Joueur.bulkCreate([
    { discord_id: 'hero1', position: 73, mode_data: { bonus_de: 'none', double_lancer: false } },
    { discord_id: 'hero2', position: 73, mode_data: { bonus_de: 'none', double_lancer: false } },
    { discord_id: 'explorer', position: 55, mode_data: { bonus_de: 'none', double_lancer: false } },
  ]);

  const c1 = await endSeason(makeClient(), () => 0, { wait: noDelay, now: new Date('2026-10-15T19:00:00Z') });
  assert.equal(c1.seasonNumber, 1);
  const a1 = await history.getSeasonArchive(1);
  assert.equal(a1.game_mode, 'ile_defis');
  assert.equal(a1.winner_discord_id, 'hero1');
  assert.equal(a1.rankings.find(r => r.discord_id === 'hero1').dragon_winner, true);
  assert.equal(a1.rankings.find(r => r.discord_id === 'hero2').dragon_winner, true);
  assert.equal(a1.rankings.find(r => r.discord_id === 'hero1').rank, 1);
  assert.equal(a1.rankings.find(r => r.discord_id === 'hero2').rank, 1);
  assert.equal(a1.rankings.find(r => r.discord_id === 'hero2').tied, true);

  // Season 2: Ended by tour limit without Dragon kill
  await admin.startSeason('ile_defis', 'standard', 'board_game_island', () => 0.1, 'standard');
  await Plateau.update({ tour: 30 }, { where: { id: 1 } });
  await Joueur.bulkCreate([
    { discord_id: 'leader', position: 62, mode_data: { bonus_de: 'none', double_lancer: false } },
    { discord_id: 'trailer', position: 30, mode_data: { bonus_de: 'none', double_lancer: false } },
  ]);
  await endSeason(makeClient(), () => 0, { wait: noDelay, now: new Date('2026-11-15T19:00:00Z') });
  const a2 = await history.getSeasonArchive(2);
  assert.equal(a2.winner_discord_id, 'leader');
  assert.equal(a2.podium[0].position, 62);
});

test('HIST-02: 0-player season creates no archive; 100%-ghost season archives with null winner; ties share rank 1 and wins', async () => {
  await sequelize.sync({ force: true });

  // 0-player season: skipped, no empty archive created
  await Plateau.create({ id: 1, tour: 2, enigme_status: 'finished', game_mode: 'mario_party' });
  const emptyClose = await endSeason(makeClient(), () => 0, { wait: noDelay });
  assert.equal(emptyClose.playerCount, 0);
  assert.equal(emptyClose.seasonNumber, null);
  assert.equal(await SeasonArchive.count(), 0);

  // 100%-ghost season: archived with null winner and empty podium (becomes season 1)
  await Plateau.update({ tour: 10, enigme_status: 'finished' }, { where: { id: 1 } });
  await Joueur.bulkCreate([
    { discord_id: 'g1', est_fantome: true, etoiles: 5, pieces: 50 },
    { discord_id: 'g2', est_fantome: true, etoiles: 2, pieces: 10 },
  ]);
  const ghostClose = await endSeason(makeClient(), () => 0, { wait: noDelay, now: new Date('2026-10-10T19:00:00Z') });
  assert.equal(ghostClose.seasonNumber, 1);
  const ghostArchive = await history.getSeasonArchive(1);
  assert.equal(ghostArchive.winner_discord_id, null);
  assert.deepEqual(ghostArchive.podium, []);
  assert.equal(ghostArchive.rankings.length, 2);
  assert.ok(ghostArchive.rankings.every(r => r.est_fantome && r.rank === null));

  // Tied 1st place: both active players share rank 1 and win credit
  await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0.1, {
    season: { maxTours: 10, bonusStarsCount: 0 },
  });
  await Plateau.update({ tour: 10 }, { where: { id: 1 } });
  await Joueur.bulkCreate([
    { discord_id: 'tieA', etoiles: 3, pieces: 15 },
    { discord_id: 'tieB', etoiles: 3, pieces: 15 },
    { discord_id: 'third', etoiles: 1, pieces: 5 },
  ]);
  const tieClose = await endSeason(makeClient(), () => 0, { wait: noDelay, now: new Date('2026-10-20T19:00:00Z') });
  assert.equal(tieClose.seasonNumber, 2);
  const tieArchive = await history.getSeasonArchive(2);
  assert.equal(tieArchive.podium[0].rank, 1);
  assert.equal(tieArchive.podium[0].tied, true);
  assert.equal(tieArchive.podium[1].rank, 1);
  assert.equal(tieArchive.podium[1].tied, true);
  assert.equal(tieArchive.podium[2].rank, 3);
  assert.equal(tieArchive.podium[2].tied, false);

  const hof = await history.getHallOfFame();
  assert.equal(hof.totalSeasons, 2);
  assert.equal(hof.champions.find(c => c.discord_id === 'g1'), undefined, 'ghosts never count as champions');
  assert.equal(hof.champions.find(c => c.discord_id === 'tieA').wins, 1);
  assert.equal(hof.champions.find(c => c.discord_id === 'tieB').wins, 1);
  assert.equal(hof.champions.find(c => c.discord_id === 'third').wins, 0);
  assert.equal(hof.champions.find(c => c.discord_id === 'third').podiums, 1);
});

test('HIST-02: corrupted JSON in season_archives throws TypeError on read instead of masking corruption', async () => {
  await sequelize.sync({ force: true });
  await sequelize.query(
    `INSERT INTO season_archives (season_number, ended_at, game_mode, game_variant, game_map, tours_played, podium, rankings, bonus_stars, config_summary)
     VALUES (1, '2026-10-01T00:00:00.000Z', 'mario_party', 'standard', 'night_sky', 10, '"not-an-array"', '[]', '[]', '{}')`,
  );
  await assert.rejects(SeasonArchive.findAll(), TypeError);
});

test('HIST-03: /hall_of_fame handles empty history, global view, season detail, NOT_FOUND, offline/left users and >25 players', async () => {
  await sequelize.sync({ force: true });
  const commands = new Collection([['hall_of_fame', hallOfFame]]);
  const dispatch = createDispatcher(commands);

  // 1. Empty history -> ephemeral clean message
  const emptyIx = slashInteraction('hall_of_fame');
  await handleInteraction(emptyIx, dispatch);
  assert.deepEqual(emptyIx.calls[0], ['defer', { flags: MessageFlags.Ephemeral }]);
  assert.match(emptyIx.calls[1][1].content, /Aucune saison/);

  // 2. Seed two seasons including a former player whose fetch fails (one with archived username, one without) + >25 players
  await SeasonArchive.create({
    season_number: 1,
    started_at: new Date('2026-09-01T10:00:00Z'),
    ended_at: new Date('2026-09-30T19:00:00Z'),
    game_mode: 'mario_party',
    game_variant: 'standard',
    game_map: 'night_sky',
    tours_played: 30,
    winner_discord_id: 'left_cached',
    podium: [
      { discord_id: 'left_cached', username: 'AncienPseudo', rank: 1, tied: false, etoiles: 5, pieces: 20, position: 10, est_fantome: false },
      { discord_id: 'left_unknown', username: null, rank: 2, tied: false, etoiles: 3, pieces: 12, position: 8, est_fantome: false },
    ],
    rankings: [
      { discord_id: 'left_cached', username: 'AncienPseudo', rank: 1, tied: false, etoiles: 5, pieces: 20, position: 10, est_fantome: false },
      { discord_id: 'left_unknown', username: null, rank: 2, tied: false, etoiles: 3, pieces: 12, position: 8, est_fantome: false },
      ...Array.from({ length: 30 }, (_, idx) => ({
        discord_id: `p_${idx + 3}`,
        username: `Player${idx + 3}`,
        rank: idx + 3,
        tied: false,
        etoiles: 0,
        pieces: 30 - idx,
        position: 1,
        est_fantome: false,
      })),
    ],
    bonus_stars: [{ id: 'chance', name: 'Étoile de la Chance 🍀', desc: 'plus de cases Chance', winners: ['left_cached'] }],
    config_summary: { preset: 'standard', maxTours: 30, ghostAfterDays: 3, bonusStarsCount: 2, starPrice: 20, inventoryLimit: 3 },
  });

  // Client whose users.fetch ALWAYS throws (simulating departed/unreachable users)
  const offlineClient = makeClient({
    cache: new Map(),
    fetchUser: async () => { throw new Error('Unknown User 10013'); },
  });

  // Global view
  const globalIx = slashInteraction('hall_of_fame', {}, { client: offlineClient });
  await handleInteraction(globalIx, dispatch);
  const globalEmbed = globalIx.calls.find(([k]) => k === 'edit')[1].embeds[0].toJSON();
  assert.match(globalEmbed.title, /Hall of Fame/);
  const globalText = JSON.stringify(globalEmbed);
  assert.ok(globalText.includes('AncienPseudo') || globalText.includes('<@left_cached>'));
  assert.ok(globalText.includes('Saison #1'));

  // Season detail view (including >25 players truncation & fallback for departed user without cached username)
  const detailIx = slashInteraction('hall_of_fame', { saison: 1 }, { client: offlineClient });
  await handleInteraction(detailIx, dispatch);
  const detailEmbed = detailIx.calls.find(([k]) => k === 'edit')[1].embeds[0].toJSON();
  assert.match(detailEmbed.title, /Saison #1/);
  assert.ok((detailEmbed.fields?.length ?? 0) <= 25, 'must respect Discord 25-field embed limit');
  for (const field of detailEmbed.fields ?? []) {
    assert.ok(field.value.length <= 1024, `field "${field.name}" must respect Discord 1024-char limit`);
  }
  const detailText = JSON.stringify(detailEmbed);
  assert.ok(detailText.includes('AncienPseudo'), 'uses archived username fallback for departed user');
  assert.ok(detailText.includes('<@left_unknown>'), 'falls back to <@id> when neither fetch nor archived username is available');
  assert.ok(detailText.includes('Étoile de la Chance'));

  // Unknown season -> GameRuleError('NOT_FOUND'), ephemeral, zero [ERROR] logs
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const missingIx = slashInteraction('hall_of_fame', { saison: 99 }, { client: offlineClient });
    await handleInteraction(missingIx, dispatch);
    assert.deepEqual(errors, [], 'NOT_FOUND must not log [ERROR]');
    const follow = missingIx.calls.find(([k]) => k === 'follow')[1];
    assert.equal(follow.flags, MessageFlags.Ephemeral);
    assert.match(follow.content, /introuvable|n'existe pas/i);
  } finally {
    console.error = origError;
  }

  // WebApp pagination & invalid inputs
  await SeasonArchive.create({
    season_number: 2,
    started_at: null,
    ended_at: new Date('2026-10-15T19:00:00Z'),
    game_mode: 'ile_defis',
    game_variant: 'standard',
    game_map: 'board_game_island',
    tours_played: 18,
    winner_discord_id: null,
    podium: [],
    rankings: [
      { discord_id: 'ghost_only', username: null, rank: null, tied: false, etoiles: 0, pieces: 0, position: 12, est_fantome: true },
    ],
    bonus_stars: [],
    config_summary: { preset: 'standard', maxTours: 30, ghostAfterDays: 3, bonusStarsCount: 2, starPrice: 20, inventoryLimit: 3 },
  });

  const page1 = await history.listSeasonArchives({ limit: 1, offset: 0 });
  const page2 = await history.listSeasonArchives({ limit: 1, offset: 1 });
  assert.deepEqual(page1.map(a => a.season_number), [2]);
  assert.deepEqual(page2.map(a => a.season_number), [1]);
  assert.equal(await history.getSeasonArchive(0), null);
  assert.equal(await history.getSeasonArchive(-3), null);
  await assert.rejects(history.listSeasonArchives({ limit: 0 }), RangeError);
  await assert.rejects(history.listSeasonArchives({ offset: -1 }), RangeError);

  // Detail view for a 100%-ghost ile_defis season with null started_at
  const ghostDetailIx = slashInteraction('hall_of_fame', { saison: 2 }, { client: offlineClient });
  await handleInteraction(ghostDetailIx, dispatch);
  const ghostDetailEmbed = ghostDetailIx.calls.find(([k]) => k === 'edit')[1].embeds[0].toJSON();
  const ghostDetailText = JSON.stringify(ghostDetailEmbed);
  assert.match(ghostDetailEmbed.title, /Saison #2/);
  assert.ok(ghostDetailText.includes('Clôturée le'));
  assert.ok(ghostDetailText.includes('Aucun joueur actif'));
  assert.ok(ghostDetailText.includes('fantôme'));
});
