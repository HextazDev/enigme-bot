const test = require('node:test');
const assert = require('node:assert/strict');
const { Joueur, Plateau, sequelize } = require('../src/db/models');
const {
  DEFAULT_SEASON_CONFIG,
  SEASON_PRESETS,
  validateSeasonConfig,
  homestretchThreshold,
  isHomestretchTurn,
} = require('../src/domain/season-config');
const season = require('../src/services/season');
const admin = require('../src/services/admin');
const shop = require('../src/gamemodes/mario_party/shop');
const { applyLanding } = require('../src/gamemodes/mario_party/landing');
const { formatHomestretchAnnouncement } = require('../src/gamemodes/mario_party/homestretch');

const code = expected => error => error.code === expected;
const WED_17H = new Date('2026-10-07T15:00:00Z');
const SUN_11H = new Date('2026-10-11T09:00:00Z');

function cfgWith(homestretch, extra = {}) {
  return validateSeasonConfig({ preset: 'custom', ...extra, homestretch });
}

async function setup(board = {}) {
  await sequelize.sync({ force: true });
  return Plateau.create({ id: 1, tour: 25, enigme_status: 'finished', ...board });
}

// --- HOME-01 : configuration -------------------------------------------------

test('HOME-01: default homestretch config is present in defaults and every builtin preset', () => {
  const expected = {
    turns: 5,
    doubleBlueRed: true,
    lastPlaceBonus: { enabled: true, pieces: 10, giveRandomItem: true },
    blackMarketShop: true,
    sameSpaceDuel: true,
  };
  assert.deepEqual(DEFAULT_SEASON_CONFIG.homestretch, expected);
  for (const preset of Object.values(SEASON_PRESETS)) assert.deepEqual(preset.homestretch, expected);
  assert.equal(validateSeasonConfig({ preset: 'standard' }).preset, 'standard');
});

test('HOME-01: a historical season_config without homestretch resolves to the defaults (backward compatible)', () => {
  const legacy = structuredClone(DEFAULT_SEASON_CONFIG);
  delete legacy.homestretch;
  const cfg = validateSeasonConfig(legacy);
  assert.deepEqual(cfg.homestretch, DEFAULT_SEASON_CONFIG.homestretch);
  assert.equal(cfg.preset, 'standard');
});

test('HOME-01: partial homestretch input merges onto the base and switches the preset to custom', () => {
  const cfg = validateSeasonConfig({ preset: 'standard', homestretch: { turns: 3, lastPlaceBonus: { pieces: 4 } } });
  assert.equal(cfg.preset, 'custom');
  assert.deepEqual(cfg.homestretch, {
    turns: 3,
    doubleBlueRed: true,
    lastPlaceBonus: { enabled: true, pieces: 4, giveRandomItem: true },
    blackMarketShop: true,
    sameSpaceDuel: true,
  });
});

test('HOME-01: invalid homestretch values are refused with CONFIG', () => {
  const bad = [
    { turns: 11 },
    { turns: -1 },
    { turns: 2.5 },
    { doubleBlueRed: 'yes' },
    { blackMarketShop: 1 },
    { lastPlaceBonus: { pieces: -1 } },
    { lastPlaceBonus: { pieces: 1001 } },
    { lastPlaceBonus: { enabled: 'true' } },
    { lastPlaceBonus: { unknown: true } },
    { lastPlaceBonus: [] },
    { sameSpaceDuel: 'true' },
    'nope',
  ];
  for (const homestretch of bad) {
    assert.throws(() => validateSeasonConfig({ homestretch }), code('CONFIG'), JSON.stringify(homestretch));
  }
});

test('HOME-01: threshold = maxTours - turns + 1, capped to the season length, null when disabled', () => {
  assert.equal(homestretchThreshold(cfgWith({ turns: 5 })), 26);
  assert.equal(homestretchThreshold(cfgWith({ turns: 5 }, { season: { maxTours: 10 } })), 6);
  assert.equal(homestretchThreshold(cfgWith({ turns: 10 }, { season: { maxTours: 3 } })), 1);
  assert.equal(homestretchThreshold(cfgWith({ turns: 1 })), 30);
  assert.equal(homestretchThreshold(cfgWith({ turns: 0 })), null);
  const cfg = cfgWith({ turns: 5 });
  assert.deepEqual([25, 26, 30].map(t => isHomestretchTurn(cfg, t)), [false, true, true]);
  assert.equal(isHomestretchTurn(cfgWith({ turns: 0 }), 30), false);
});

// --- HOME-02 : cases Bleues / Rouges ------------------------------------------

async function landOn(type, tour, homestretch) {
  await sequelize.sync({ force: true });
  const plateau = await Plateau.create({
    id: 1, tour, enigme_status: 'finished',
    season_config: cfgWith(homestretch),
  });
  const joueur = await Joueur.create({ discord_id: 'one', position: 16, pieces: 20 });
  await sequelize.transaction(transaction => applyLanding({ joueur, plateau,
    caseArrivee: { id: 16, type, x: 0, y: 0, name: type, next: [] },
    actor: { id: 'one', username: 'One' }, trap: null, chooseStar: async () => 3, random: () => 0 }, transaction));
  return (await joueur.reload()).pieces;
}

test('HOME-02: Blue/Red spaces double only inside the homestretch and only when doubleBlueRed is on', async () => {
  assert.equal(await landOn('Bleue', 25, { turns: 5 }), 23, 'before the threshold');
  assert.equal(await landOn('Bleue', 26, { turns: 5 }), 26, 'first homestretch turn');
  assert.equal(await landOn('Rouge', 30, { turns: 5 }), 14);
  assert.equal(await landOn('Bleue', 26, { turns: 5, doubleBlueRed: false }), 23);
  assert.equal(await landOn('Bleue', 30, { turns: 0 }), 23, 'homestretch disabled');
  assert.equal(await landOn('Bleue', 28, { turns: 3 }), 26, 'custom length (3 turns => from 28)');
  assert.equal(await landOn('Bleue', 27, { turns: 3 }), 23);
});

// --- HOME-03 : entrée, annonce idempotente & coup de pouce -------------------

test('HOME-03: entering the homestretch at 17h announces once and boosts every tied last active player', async () => {
  await setup({ tour: 25 });
  await Joueur.bulkCreate([
    { discord_id: 'leader', etoiles: 2, pieces: 5 },
    { discord_id: 'last_a', etoiles: 0, pieces: 3, inventaire: [] },
    { discord_id: 'last_b', etoiles: 0, pieces: 3, inventaire: ['🍄 Champignon', '🍄 Champignon', '🍄 Champignon'] },
    { discord_id: 'mid', etoiles: 0, pieces: 4 },
    { discord_id: 'ghost', etoiles: 0, pieces: 0, est_fantome: true },
  ]);
  const result = await season.dailyTransition(WED_17H, () => 0);
  assert.equal(result.kind, 'no_enigma');
  assert.equal(result.tour, 26);
  const entry = result.homestretch;
  assert.ok(entry, 'homestretch entry reported');
  assert.equal(entry.tour, 26);
  assert.equal(entry.turns, 5);
  assert.deepEqual(entry.effects, {
    doubleBlueRed: { blue: 6, red: 6 },
    lastPlaceBonus: { pieces: 10, giveRandomItem: true },
    blackMarketShop: true,
    sameSpaceDuel: true,
    duelSpaceStake: null,
  });
  assert.deepEqual(entry.recipients.map(r => r.discordId).sort(), ['last_a', 'last_b']);
  const a = await Joueur.findByPk('last_a');
  const b = await Joueur.findByPk('last_b');
  assert.equal(a.pieces, 13);
  assert.equal(a.inventaire.length, 1, 'random item granted when there is room');
  assert.equal(b.pieces, 13);
  assert.equal(b.inventaire.length, 3, 'full inventory: coins only, no item lost');
  assert.equal(entry.recipients.find(r => r.discordId === 'last_b').item, null);
  assert.equal((await Joueur.findByPk('ghost')).pieces, 0, 'ghosts never receive the boost');
  assert.equal((await Plateau.findByPk(1)).mode_data.homestretch_announced_tour, 26);

  const next = await season.dailyTransition(new Date('2026-10-08T15:00:00Z'), () => 0);
  assert.equal(next.tour, 27);
  assert.equal(next.homestretch, null, 'announced once per season');
  assert.equal((await Joueur.findByPk('last_a')).pieces, 13, 'boost not granted twice');
});

test('HOME-03: entry is reported on the enigma branch too and is announced late if the threshold was skipped', async () => {
  await setup({ tour: 27, enigme_status: 'programmee', enigme_text: 'Énigme' });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2', etoiles: 0 }]);
  const result = await season.dailyTransition(WED_17H, () => 0);
  assert.equal(result.kind, 'enigma');
  assert.equal(result.homestretch.tour, 28);
  assert.deepEqual(result.homestretch.recipients.map(r => r.discordId), ['p2']);
});

test('HOME-03: before the threshold, disabled homestretch, single active player or island mode => no entry', async () => {
  await setup({ tour: 10 });
  await Joueur.bulkCreate([{ discord_id: 'p1' }, { discord_id: 'p2' }]);
  assert.equal((await season.dailyTransition(WED_17H, () => 0)).homestretch, null);

  await setup({ tour: 25, season_config: cfgWith({ turns: 0 }) });
  await Joueur.bulkCreate([{ discord_id: 'p1' }, { discord_id: 'p2' }]);
  assert.equal((await season.dailyTransition(WED_17H, () => 0)).homestretch, null);

  await setup({ tour: 25 });
  await Joueur.bulkCreate([{ discord_id: 'solo', pieces: 1 }, { discord_id: 'g', est_fantome: true }]);
  const solo = await season.dailyTransition(WED_17H, () => 0);
  assert.ok(solo.homestretch, 'the announcement still happens');
  assert.deepEqual(solo.homestretch.recipients, [], 'no "last place" with a single active player');
  assert.equal((await Joueur.findByPk('solo')).pieces, 1);

  await setup({ tour: 25, game_mode: 'ile_defis', game_map: 'board_game_island' });
  await Joueur.bulkCreate([{ discord_id: 'p1' }, { discord_id: 'p2' }]);
  assert.equal((await season.dailyTransition(WED_17H, () => 0)).homestretch, null);
});

test('HOME-03: only enabled effects are announced; disabled boost grants nothing', async () => {
  await setup({ tour: 25, season_config: cfgWith({ doubleBlueRed: false, blackMarketShop: false, sameSpaceDuel: false, lastPlaceBonus: { enabled: false } }) });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2', pieces: 2 }]);
  const result = await season.dailyTransition(WED_17H, () => 0);
  assert.deepEqual(result.homestretch.effects, { doubleBlueRed: null, lastPlaceBonus: null, blackMarketShop: false, sameSpaceDuel: false, duelSpaceStake: null });
  assert.deepEqual(result.homestretch.recipients, []);
  assert.equal((await Joueur.findByPk('p2')).pieces, 2);
  const text = formatHomestretchAnnouncement(result.homestretch, id => id);
  assert.match(text, /DERNIÈRE LIGNE DROITE/);
  assert.doesNotMatch(text, /doublées/);
  assert.doesNotMatch(text, /Marché Noir/);
  assert.doesNotMatch(text, /coup de pouce/i);
});

test('HOME-03: announcement lists enabled effects and boosted players', async () => {
  const text = formatHomestretchAnnouncement({
    tour: 26, threshold: 26, turns: 5, maxTours: 30,
    effects: { doubleBlueRed: { blue: 6, red: 6 }, lastPlaceBonus: { pieces: 10, giveRandomItem: true }, blackMarketShop: true, sameSpaceDuel: false, duelSpaceStake: null },
    recipients: [{ discordId: 'x', pieces: 10, item: '🍄 Champignon' }, { discordId: 'y', pieces: 10, item: null }],
  }, id => `Nom-${id}`);
  assert.match(text, /5 derniers tours/);
  assert.match(text, /\+6/);
  assert.match(text, /-6/);
  assert.match(text, /Marché Noir/);
  assert.match(text, /Nom-x/);
  assert.match(text, /Champignon/);
  assert.match(text, /Nom-y/);
});

test('HOME-03: the black market opening and the MJ skip also enter the homestretch (idempotent)', async () => {
  await setup({ tour: 25 });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2' }]);
  const bm = await season.openBlackMarket(SUN_11H, () => 0);
  assert.equal(bm.opened, true);
  assert.equal(bm.homestretch.tour, 26);
  assert.equal((await Joueur.findByPk('p2')).pieces, 10);

  await setup({ tour: 25 });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2' }]);
  const skipped = await admin.skipEnigma(() => 0);
  assert.equal(skipped.tour, 26);
  assert.equal(skipped.homestretch.tour, 26);
  const again = await admin.skipEnigma(() => 0);
  assert.equal(again.homestretch, null);
});

test('HOME-03: a new season resets the announcement marker', async () => {
  await setup({ tour: 25 });
  await Joueur.bulkCreate([{ discord_id: 'p1' }, { discord_id: 'p2' }]);
  await season.dailyTransition(WED_17H, () => 0);
  assert.equal((await Plateau.findByPk(1)).mode_data.homestretch_announced_tour, 26);
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0.5, undefined, WED_17H);
  assert.equal((await Plateau.findByPk(1)).mode_data.homestretch_announced_tour, undefined);
});

// --- HOME-04 : Marché Noir en boutique pendant la dernière ligne droite -------

test('HOME-04: with includeBlackMarket, black market items join the rare tier of the daily shop', async () => {
  await sequelize.sync({ force: true });
  const joueur = await Joueur.create({ discord_id: 'p' });
  const cfg = DEFAULT_SEASON_CONFIG;
  const blackMarketIds = new Set(['de_triple', 'tuyau_dore', 'piege_etoile', 'pack_promo_1', 'pack_promo_2']);
  // random 0.99 => tier 3 every slot, last item of the pool.
  const offer = await sequelize.transaction(t => shop.prepareShop(joueur, t, () => 0.99, false, cfg, true));
  assert.ok(offer.some(item => blackMarketIds.has(item.id)), offer.map(i => i.id).join(','));

  joueur.boutique_du_jour = [];
  const normal = await sequelize.transaction(t => shop.prepareShop(joueur, t, () => 0.99, false, cfg, false));
  assert.ok(normal.every(item => !blackMarketIds.has(item.id)), 'outside homestretch the normal shop is unchanged');
});

// --- HOME-05 : entrée qui coïnciderait avec la clôture de saison (AUD-GAME-01) ---

test('HOME-05: a no-enigma transition that ends the season never enters the homestretch (no silent boost)', async () => {
  await setup({ tour: 29, season_config: cfgWith({ turns: 1 }) });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2', pieces: 2 }]);
  const result = await season.dailyTransition(WED_17H, () => 0);
  assert.equal(result.kind, 'no_enigma');
  assert.equal(result.seasonOver, true);
  assert.equal(result.homestretch, null);
  const p2 = await Joueur.findByPk('p2');
  assert.equal(p2.pieces, 2, 'the final ranking is not changed by an unannounced boost');
  assert.deepEqual(p2.inventaire, []);
  assert.equal((await Plateau.findByPk(1)).mode_data.homestretch_announced_tour, undefined);
});

test('HOME-05: a late entry landing on the closing turn (skipped threshold) grants nothing either', async () => {
  await setup({ tour: 29 });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2', pieces: 2 }]);
  const result = await season.dailyTransition(WED_17H, () => 0);
  assert.equal(result.seasonOver, true);
  assert.equal(result.homestretch, null);
  assert.equal((await Joueur.findByPk('p2')).pieces, 2);
});

test('HOME-05: a black market opening that ends the season never enters the homestretch', async () => {
  await setup({ tour: 29, season_config: cfgWith({ turns: 1 }) });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2', pieces: 2 }]);
  const bm = await season.openBlackMarket(SUN_11H, () => 0);
  assert.equal(bm.opened, true);
  assert.equal(bm.seasonOver, true);
  assert.equal(bm.homestretch, null);
  assert.equal((await Joueur.findByPk('p2')).pieces, 2);
});

test('HOME-05: the MJ skip to the last turn keeps the board open, so the homestretch is still entered', async () => {
  await setup({ tour: 29, season_config: cfgWith({ turns: 1 }) });
  await Joueur.bulkCreate([{ discord_id: 'p1', etoiles: 1 }, { discord_id: 'p2', pieces: 2 }]);
  const skipped = await admin.skipEnigma(() => 0);
  assert.equal(skipped.tour, 30);
  assert.equal(skipped.homestretch.tour, 30);
  assert.equal((await Joueur.findByPk('p2')).pieces, 12);
});

// --- HOME-06 : annonce d'une entrée tardive (AUD-CLN-01) ---

test('HOME-06: a late entry announces the turns actually left, not the configured duration', () => {
  const entry = {
    tour: 28, threshold: 26, turns: 5, maxTours: 30,
    effects: { doubleBlueRed: null, lastPlaceBonus: null, blackMarketShop: false, sameSpaceDuel: false, duelSpaceStake: null },
    recipients: [],
  };
  const text = formatHomestretchAnnouncement(entry, id => id);
  assert.doesNotMatch(text, /5 derniers tours/);
  assert.match(text, /3 derniers tours/);
  assert.match(text, /depuis le tour 26/);
  assert.match(text, /tour 28\/30/);
});

test('HOME-06: the last turn alone is announced in the singular', () => {
  const text = formatHomestretchAnnouncement({
    tour: 30, threshold: 30, turns: 1, maxTours: 30,
    effects: { doubleBlueRed: null, lastPlaceBonus: null, blackMarketShop: false, sameSpaceDuel: false, duelSpaceStake: null },
    recipients: [],
  }, id => id);
  assert.match(text, /dernier tour/);
  assert.doesNotMatch(text, /derniers tours/);
});
