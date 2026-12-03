const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');
const { Joueur, Plateau, sequelize } = require('../src/db/models');
const {
  DEFAULT_SEASON_CONFIG,
  SEASON_PRESETS,
  validateSeasonConfig,
  resolveSeasonConfig,
  resolveItemByKey,
} = require('../src/domain/season-config');
const season = require('../src/services/season');
const enigma = require('../src/services/enigma');
const admin = require('../src/services/admin');
const turn = require('../src/gamemodes/mario_party/turn');
const shop = require('../src/gamemodes/mario_party/shop');
const { interactions: marioInteractions } = require('../src/gamemodes/mario_party/discord');
const { applyLanding } = require('../src/gamemodes/mario_party/landing');
const { endgame } = require('../src/gamemodes/mario_party/endgame');
const { createDispatcher } = require('../src/discord/router');
const { handleInteraction } = require('../src/discord/interaction');
const { ids } = require('../src/discord/custom-ids');
const { generateBoardImage } = require('../src/utils/canvas');
const adminCmd = require('../src/commands/admin');
const docCmd = require('../src/commands/documentation');
const config = require('../src/config');

const code = expected => error => error.code === expected;

function makeClient() {
  const sent = [];
  return {
    sent,
    channels: { fetch: async () => ({ send: async payload => { sent.push(payload); } }) },
    users: { fetch: async () => ({ username: 'Player' }), cache: new Map() },
  };
}

test('CFG-01: DEFAULT_SEASON_CONFIG and presets validate cleanly and round-trip JSON', () => {
  assert.equal(DEFAULT_SEASON_CONFIG.preset, 'standard');
  assert.equal(DEFAULT_SEASON_CONFIG.season.maxTours, 30);
  assert.equal(DEFAULT_SEASON_CONFIG.season.ghostAfterDays, 3);
  assert.equal(DEFAULT_SEASON_CONFIG.season.bonusStarsCount, 2);
  assert.equal(DEFAULT_SEASON_CONFIG.season.enabledBonusStars.length, 6);
  assert.equal(DEFAULT_SEASON_CONFIG.economy.starPrice, 20);
  assert.equal(DEFAULT_SEASON_CONFIG.economy.booStarPrice, 50);
  assert.equal(DEFAULT_SEASON_CONFIG.economy.blueCoins, 3);
  assert.equal(DEFAULT_SEASON_CONFIG.economy.redCoins, 3);
  assert.equal(DEFAULT_SEASON_CONFIG.economy.inventoryLimit, 3);
  assert.deepEqual(DEFAULT_SEASON_CONFIG.economy.enigmaRewards, [10, 7, 4, 2]);

  for (const presetId of ['standard', 'turbo', 'chaos']) {
    const preset = SEASON_PRESETS[presetId];
    assert.ok(preset, `preset ${presetId} exists`);
    const roundTripped = validateSeasonConfig(JSON.parse(JSON.stringify(preset)));
    assert.deepEqual(roundTripped, preset);
  }
  assert.equal(SEASON_PRESETS.turbo.season.maxTours, 15);
  assert.equal(SEASON_PRESETS.turbo.economy.starPrice, 15);
  assert.equal(SEASON_PRESETS.chaos.economy.inventoryLimit, 4);
  assert.equal(SEASON_PRESETS.chaos.items.DE_TRIPLE.sundayOnly, false);

  // TUYAU_DORE description reflects active starPrice dynamically
  assert.match(resolveItemByKey('TUYAU_DORE', SEASON_PRESETS.standard).description, /20 pièces/);
  assert.match(resolveItemByKey('TUYAU_DORE', SEASON_PRESETS.turbo).description, /15 pièces/);

  assert.deepEqual(resolveSeasonConfig(null), DEFAULT_SEASON_CONFIG);
  assert.deepEqual(resolveSeasonConfig({ season_config: null }), DEFAULT_SEASON_CONFIG);

  const partial = resolveSeasonConfig({ season_config: { economy: { starPrice: 12 } } });
  assert.equal(partial.preset, 'custom');
  assert.equal(partial.economy.starPrice, 12);
  assert.equal(partial.economy.booStarPrice, 50);
  assert.equal(partial.season.maxTours, 30);
  assert.equal(DEFAULT_SEASON_CONFIG.economy.starPrice, 20, 'defaults must not be mutated');

  // Overriding a builtin preset automatically normalizes preset to 'custom'
  const overridden = validateSeasonConfig({ preset: 'standard', economy: { starPrice: 12 } });
  assert.equal(overridden.preset, 'custom');
  assert.equal(overridden.economy.starPrice, 12);
});

test('CFG-01: validateSeasonConfig rejects invalid bounds, unknown root/section keys, inconsistent bonus stars and empty active shop', () => {
  assert.throws(() => validateSeasonConfig('invalid'), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ economie: { starPrice: 12 } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ unknownRoot: true }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ season: { maxTours: 0 } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ season: { maxTours: 400 } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ season: { ghostAfterDays: 0 } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ season: { bonusStarsCount: 3, enabledBonusStars: ['chance', 'genie'] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ season: { enabledBonusStars: ['inconnue'] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ season: { enabledBonusStars: ['chance', 'chance'] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ economy: { starPrice: -1 } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ economy: { inventoryLimit: 0 } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ economy: { inventoryLimit: 6 } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ economy: { enigmaRewards: [10, 7, 4] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ economy: { enigmaRewards: [10, -1, 4, 2] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ items: { OBJET_INCONNU: { enabled: true } } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ items: { CHAMPIGNON: { enabled: true, price: -5 } } }), code('CONFIG'));

  const disableAllNormal = {};
  for (const key of ['CHAMPIGNON', 'PIEGE_PIECES', 'TUYAU', 'DE_PIPE', 'DOUBLE_DE', 'MIROIR', 'SIFFLET', 'CLE']) {
    disableAllNormal[key] = { enabled: false };
  }
  assert.throws(() => validateSeasonConfig({ items: disableAllNormal }), code('CONFIG'));

  const disableAllSunday = {};
  for (const key of ['DE_TRIPLE', 'TUYAU_DORE', 'PIEGE_ETOILE', 'PACK_PROMO_1', 'PACK_PROMO_2']) {
    disableAllSunday[key] = { enabled: false };
  }
  assert.throws(() => validateSeasonConfig({ items: disableAllSunday }), code('CONFIG'));

  // Allowed when sundayBlackMarket event is explicitly disabled
  const noBlackMarket = validateSeasonConfig({ events: { sundayBlackMarket: false }, items: disableAllSunday });
  assert.equal(noBlackMarket.events.sundayBlackMarket, false);
});

test('SeasonConfig drives maxTours, ghostAfterDays, starPrice, booStarPrice, blue/red coins, enigmaRewards and inventoryLimit', async () => {
  await sequelize.sync({ force: true });
  await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0.1, {
    preset: 'custom',
    season: { maxTours: 12, ghostAfterDays: 2, bonusStarsCount: 1, enabledBonusStars: ['genie'] },
    economy: { starPrice: 12, booStarPrice: 25, blueCoins: 6, redCoins: 4, inventoryLimit: 2, enigmaRewards: [20, 15, 8, 5] },
    events: { hiddenBlocks: false, saturdayBets: false, sundayBlackMarket: false, bowser: false, coupDuSort: false, specialDice: false },
  });

  const plateau = await Plateau.findByPk(1);
  assert.deepEqual(plateau.blocs_caches, {}, 'hidden blocks skipped when disabled');
  assert.equal(season.canOpenBets(plateau), false, 'saturday bets disabled by config');

  // setTour respects custom maxTours
  await admin.setTour(12);
  assert.equal((await Plateau.findByPk(1)).tour, 12);
  await assert.rejects(admin.setTour(13), code('TOUR'));
  assert.equal(season.isSeasonActive(await Plateau.findByPk(1)), false);

  // dailyTransition ends season at custom maxTours
  await Joueur.create({ discord_id: 'p1', pieces: 30, etoiles: 1, position: 8, a_joue_ce_tour: false, jours_inactifs: 1 });
  assert.equal((await season.dailyTransition()).kind, 'end_season');

  // Ghost threshold = 2 turns
  await admin.setTour(3);
  await Plateau.update({ enigme_status: 'finished' }, { where: { id: 1 } });
  const trans = await season.dailyTransition();
  assert.equal(trans.kind, 'no_enigma');
  assert.deepEqual(trans.ghosts, ['p1']);
  assert.equal((await Joueur.findByPk('p1')).est_fantome, true);

  // Sunday black market disabled by config
  const bm = await season.openBlackMarket(new Date('2026-10-11T10:00:00Z'));
  assert.equal(bm.opened, false);

  // Custom enigma rewards
  await Plateau.update({ enigme_status: 'active', enigme_gagnants: [] }, { where: { id: 1 } });
  await Joueur.update({ est_fantome: false, pieces: 0, a_trouve_enigme: false }, { where: { discord_id: 'p1' } });
  const val = await enigma.validateAnswer('p1', new Date('2026-10-07T15:30:00Z')); // 17h30 Paris -> bracket 0
  assert.equal(val.pieces, 20);
  assert.equal((await Joueur.findByPk('p1')).pieces, 20);

  // Custom starPrice (12) and booStarPrice (25)
  await Plateau.update({ enigme_status: 'finished', position_etoile: 10, tour: 4 }, { where: { id: 1 } });
  await Joueur.update({ position: 10, pieces: 11, etoiles: 0, action_en_attente: { type: 'etoile', case: 10, token: 't' } }, { where: { discord_id: 'p1' } });
  await assert.rejects(turn.resolveStar({ id: 'p1', username: 'P1' }, true, { random: () => 0.1, now: new Date('2026-10-07T12:00:00Z') }), code('FUNDS'));
  await Joueur.update({ pieces: 12 }, { where: { discord_id: 'p1' } });
  const starRes = await turn.resolveStar({ id: 'p1', username: 'P1' }, true, { random: () => 0.1, now: new Date('2026-10-07T12:00:00Z') });
  assert.equal(starRes.bought, true);
  // 12 - 12 (custom starPrice) + 6 (custom blueCoins on landing case 10) = 6
  assert.equal((await Joueur.findByPk('p1')).pieces, 6);
  assert.equal((await Joueur.findByPk('p1')).etoiles, 1);

  await Joueur.create({ discord_id: 'p2', pieces: 10, etoiles: 2, est_fantome: false });
  await Joueur.update({ position: 52, pieces: 24, action_en_attente: { type: 'boo', case: 52, token: 'b' } }, { where: { discord_id: 'p1' } });
  await assert.rejects(turn.booSteal({ id: 'p1', username: 'P1' }, 'p2', 'etoile', { random: () => 0.1, now: new Date('2026-10-07T12:00:00Z') }), code('FUNDS'));
  await Joueur.update({ pieces: 25 }, { where: { discord_id: 'p1' } });
  await turn.booSteal({ id: 'p1', username: 'P1' }, 'p2', 'etoile', { random: () => 0.1, now: new Date('2026-10-07T12:00:00Z') });
  assert.equal((await Joueur.findByPk('p1')).pieces, 0);
  assert.equal((await Joueur.findByPk('p1')).etoiles, 2);
  assert.equal((await Joueur.findByPk('p2')).etoiles, 1);

  // Custom inventoryLimit (2) in admin.giveItem
  await admin.giveItem('p1', '🍄 Champignon');
  await admin.giveItem('p1', '🍄 Champignon');
  await assert.rejects(admin.giveItem('p1', '🍄 Champignon'), code('FULL'));

  // Custom blue/red coins + doubling from the Dernière Ligne Droite (5 turns of 12 => tour 8) + disabled Bowser/Coup du Sort
  const b = await Plateau.findByPk(1);
  const p1 = await Joueur.findByPk('p1');
  p1.pieces = 10;
  b.tour = 7;
  await sequelize.transaction(async t => {
    await applyLanding({ joueur: p1, plateau: b, caseArrivee: { id: 2, x: 0, y: 0, type: 'Bleue', name: 'Bleue', next: [3] }, actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.1 }, t);
  });
  assert.equal(p1.pieces, 16, 'blueCoins = 6 before the homestretch threshold');

  await sequelize.transaction(async t => {
    await applyLanding({ joueur: p1, plateau: b, caseArrivee: { id: 3, x: 0, y: 0, type: 'Rouge', name: 'Rouge', next: [4] }, actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.1 }, t);
  });
  assert.equal(p1.pieces, 12, 'redCoins = 4 before the homestretch threshold');

  // At tour 8 (homestretchThreshold = 12 - 5 + 1): blue (+12) and red (-8) are doubled
  b.tour = 8;
  await sequelize.transaction(async t => {
    await applyLanding({ joueur: p1, plateau: b, caseArrivee: { id: 2, x: 0, y: 0, type: 'Bleue', name: 'Bleue', next: [3] }, actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.1 }, t);
  });
  assert.equal(p1.pieces, 24, 'blueCoins doubled at threshold');
  await sequelize.transaction(async t => {
    await applyLanding({ joueur: p1, plateau: b, caseArrivee: { id: 3, x: 0, y: 0, type: 'Rouge', name: 'Rouge', next: [4] }, actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.1 }, t);
  });
  assert.equal(p1.pieces, 16, 'redCoins doubled at threshold');

  // Bowser disabled -> no event on Bowser case, and Malchance excludes tp_bowser even at random = 0.99
  const bowserEvents = await sequelize.transaction(async t =>
    applyLanding({ joueur: p1, plateau: b, caseArrivee: { id: 9, x: 0, y: 0, type: 'Bowser', name: 'Bowser', next: [10] }, actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.1 }, t));
  assert.deepEqual(bowserEvents, []);

  const unluckyEvents = await sequelize.transaction(async t =>
    applyLanding({ joueur: p1, plateau: b, caseArrivee: { id: 11, x: 0, y: 0, type: 'Malchance', name: 'Malchance', next: [12] }, actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.99 }, t));
  assert.ok(unluckyEvents.every(e => e.kind !== 'unlucky_bowser'), 'tp_bowser excluded when events.bowser is false');

  // Coup du Sort disabled -> no event
  const fateEvents = await sequelize.transaction(async t =>
    applyLanding({ joueur: p1, plateau: b, caseArrivee: { id: 12, x: 0, y: 0, type: 'Coup du Sort', name: 'Coup du Sort', next: [13] }, actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.1 }, t));
  assert.deepEqual(fateEvents, []);

  // Custom enabledBonusStars & bonusStarsCount & maxTours announcement
  await Joueur.update({ stat_enigmes_trouvees: 5, stat_cases_chance: 99 }, { where: { discord_id: 'p1' } });
  const players = await Joueur.findAll();
  const summary = await sequelize.transaction(t => endgame.close(players, b, t, () => 0.1));
  assert.equal(summary.bonus.length, 1);
  assert.match(summary.bonus[0].name, /Génie/);
  assert.equal(summary.maxTours, 12);

  const client = makeClient();
  await endgame.announce(client, summary, players.length, { wait: async () => {} });
  assert.ok(client.sent.some(msg => /FIN DU PLATEAU 12 TOURS/.test(typeof msg === 'string' ? msg : String(msg?.content ?? ''))));
});

test('CFG-01: disabled items vanish from shop & pending prompt, remain usable from inventory, and Chance never grants packs', async () => {
  await sequelize.sync({ force: true });
  const customCfg = validateSeasonConfig({
    preset: 'custom',
    economy: { inventoryLimit: 2 },
    items: {
      CHAMPIGNON: { enabled: false },
      PIEGE_PIECES: { enabled: false },
      TUYAU: { enabled: false },
      DE_PIPE: { enabled: false },
      DOUBLE_DE: { enabled: false },
      MIROIR: { enabled: false },
      SIFFLET: { enabled: true, price: 7 },
      CLE: { enabled: false },
      DE_TRIPLE: { enabled: true, price: 11, sundayOnly: false },
      PACK_PROMO_1: { enabled: true, sundayOnly: false },
    },
  });
  const plateau = await Plateau.create({ id: 1, tour: 3, enigme_status: 'finished', position_etoile: 20, season_config: customCfg });
  const joueur = await Joueur.create({
    discord_id: 'p1', pieces: 30, a_le_droit_de_jouer: true, position: 5,
    inventaire: ['🍄 Champignon'],
  });

  // 1. Disabled item ALREADY in inventory can still be used!
  const used = await turn.useItem({ id: 'p1', username: 'P1' }, 'CHAMPIGNON', 0, null, { now: new Date('2026-10-07T12:00:00Z') });
  assert.equal(used.effect.kind, 'modifier');
  assert.equal((await Joueur.findByPk('p1')).bonus_prochain_lancer, 3);

  // 2. Normal shop only proposes enabled non-sunday items with custom prices
  const offer = await sequelize.transaction(t => shop.prepareShop(joueur, t, () => 0.1, false, customCfg));
  assert.ok(offer.length > 0);
  assert.ok(offer.every(i => i.id === 'sifflet' || i.id === 'de_triple' || i.id === 'pack_promo_1'));
  assert.equal(resolveItemByKey('SIFFLET', customCfg).price, 7);
  assert.equal(resolveItemByKey('DE_TRIPLE', customCfg).price, 11);

  // 3. renderPending/shopPrompt filters items disabled mid-season AND handles empty offers safely
  joueur.position = 5;
  joueur.action_en_attente = { type: 'boutique', case: 5, token: 'tok' };
  joueur.boutique_du_jour = ['champignon', 'sifflet'];
  const partialPrompt = marioInteractions.renderPending(joueur, plateau);
  assert.ok(partialPrompt);
  const partialButtons = partialPrompt.components[0].toJSON().components.map(c => c.custom_id);
  assert.deepEqual(partialButtons, ['buy_sifflet', 'buy_cancel']);

  joueur.boutique_du_jour = ['champignon'];
  const emptyPrompt = marioInteractions.renderPending(joueur, plateau);
  assert.ok(emptyPrompt);
  assert.match(emptyPrompt.content, /Aucun objet/);
  assert.deepEqual(emptyPrompt.components[0].toJSON().components.map(c => c.custom_id), ['buy_cancel']);

  // 4. Chance 'sac' respects inventoryLimit (2) and NEVER grants non-sunday pack items into inventory
  joueur.inventaire = [];
  await sequelize.transaction(async t => {
    // random() = 0.99 picks gains[5] ('sac') and the last element of enabledStandardItems()
    await applyLanding({
      joueur, plateau,
      caseArrivee: { id: 6, x: 0, y: 0, type: 'Chance', name: 'Chance', next: [7] },
      actor: { id: 'p1', username: 'P1' }, trap: null, chooseStar: async () => 5, random: () => 0.99,
    }, t);
  });
  assert.equal(joueur.inventaire.length, 2, 'filled up to custom inventoryLimit=2');
  assert.ok(!joueur.inventaire.some(name => name.includes('Pack Promo')), 'pack items excluded from Chance rewards');

  // 5. Purchase charges custom effective price
  joueur.boutique_du_jour = ['sifflet', 'de_triple'];
  joueur.inventaire = [];
  joueur.pieces = 20;
  const bought = shop.applyPurchase(joueur, 'de_triple', undefined, customCfg);
  assert.equal(bought.kind, 'bought');
  assert.equal(joueur.pieces, 9);

  // 6. Empty shop fallback never crashes even with a forced empty pool
  const emptySundayCfg = validateSeasonConfig({
    preset: 'custom',
    events: { sundayBlackMarket: false },
    items: {
      DE_TRIPLE: { enabled: false },
      TUYAU_DORE: { enabled: false },
      PIEGE_ETOILE: { enabled: false },
      PACK_PROMO_1: { enabled: false },
      PACK_PROMO_2: { enabled: false },
    },
  });
  joueur.boutique_du_jour = [];
  const emptyOffer = await sequelize.transaction(t => shop.prepareShop(joueur, t, () => 0.1, true, emptySundayCfg));
  assert.deepEqual(emptyOffer, []);
});

test('CFG-01: corrupted season_config throws TypeError on findByPk while /admin start & updateSeasonConfig still self-heal, and updateSeasonConfig guards tour/ended', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 18, enigme_status: 'finished' });

  // Mid-season updateSeasonConfig rejects maxTours < current tour
  await assert.rejects(admin.updateSeasonConfig('turbo'), code('CONFIG'));

  // Ended season rejects updateSeasonConfig
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  await assert.rejects(admin.updateSeasonConfig('standard'), code('CLOSED'));

  // Simulate corrupted JSON in SQLite directly
  await sequelize.query("UPDATE plateau SET enigme_status = 'finished', tour = 5, season_config = '{\"season\":{\"maxTours\":0}}' WHERE id = 1");
  await assert.rejects(Plateau.findByPk(1), err => err instanceof TypeError, 'afterFind throws TypeError so interaction.ts logs [ERROR]');

  // MJ can self-heal via updateSeasonConfig without lockout
  const repaired = await admin.updateSeasonConfig('turbo');
  assert.equal(repaired.preset, 'turbo');
  assert.equal(resolveSeasonConfig(await Plateau.findByPk(1)).season.maxTours, 15);

  // MJ can also reset via startSeason after season end even when stored season_config is corrupted
  await sequelize.query("UPDATE plateau SET enigme_status = 'season_ended', season_config = '{\"unknownRoot\":true}' WHERE id = 1");
  const restarted = await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0.1, 'chaos');
  assert.equal(restarted.seasonConfig.preset, 'chaos');
  assert.equal(resolveSeasonConfig(await Plateau.findByPk(1)).preset, 'chaos');
});

test('CFG-01: /admin start preset step, legacy 3-segment customId, /admin config (Mario & Ile), showInventory 5-button rows, Canvas HUD and /documentation', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 2, enigme_status: 'finished' });
  const client = makeClient();
  const dispatch = createDispatcher(new Collection([['admin', adminCmd], ['documentation', docCmd]]));

  const makeCmd = (commandName, subcommand, subcommandGroup, strOpt, userId = config.mjUserId) => {
    const calls = [];
    return {
      calls, commandName, client, deferred: false, replied: false,
      user: { id: userId, username: userId },
      options: {
        getSubcommand: () => subcommand,
        getSubcommandGroup: () => subcommandGroup,
        getString: () => strOpt,
      },
      isRepliable: () => true, isMessageComponent: () => false, isChatInputCommand: () => true,
      isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false,
      deferReply: async function (opts) { calls.push(['defer', opts]); this.deferred = true; },
      reply: async function (payload) { calls.push(['reply', payload]); this.replied = true; },
      editReply: async function (payload) { calls.push(['edit', payload]); this.replied = true; },
      followUp: async payload => { calls.push(['follow', payload]); },
    };
  };

  // Non-MJ refused on /admin config preset
  const intruder = makeCmd('admin', 'preset', 'config', 'turbo', 'not-mj');
  await handleInteraction(intruder, dispatch);
  assert.match(intruder.calls[0][1].content, /Maître du Jeu/);
  assert.equal((await Plateau.findByPk(1)).season_config, null);

  // MJ updates preset via /admin config preset turbo
  const setTurbo = makeCmd('admin', 'preset', 'config', 'turbo');
  await handleInteraction(setTurbo, dispatch);
  const updatedBoard = await Plateau.findByPk(1);
  assert.equal(resolveSeasonConfig(updatedBoard).preset, 'turbo');
  assert.equal(resolveSeasonConfig(updatedBoard).season.maxTours, 15);
  assert.equal(resolveSeasonConfig(updatedBoard).economy.starPrice, 15);

  // Canvas HUD renders effective maxTours (turbo 15 != standard 30)
  const boardStandard = await generateBoardImage([], { game_mode: 'mario_party', game_map: 'night_sky', tour: 5, position_etoile: 20, season_config: SEASON_PRESETS.standard }, null);
  const boardTurbo = await generateBoardImage([], { game_mode: 'mario_party', game_map: 'night_sky', tour: 5, position_etoile: 20, season_config: SEASON_PRESETS.turbo }, null);
  assert.ok(!boardStandard.equals(boardTurbo), 'Canvas board image must render active SeasonConfig maxTours (5/15 vs 5/30)');

  // MJ views config via /admin config voir
  const viewCfg = makeCmd('admin', 'voir', 'config', null);
  await handleInteraction(viewCfg, dispatch);
  const viewPayload = viewCfg.calls.find(([k]) => k === 'edit')[1];
  assert.ok(viewPayload.embeds?.length === 1);
  const viewJson = JSON.stringify(viewPayload.embeds[0].toJSON());
  assert.match(viewJson, /turbo/i);
  assert.match(viewJson, /15/);

  // /documentation reflects active turbo config dynamically (including Tuyau Doré 15p)
  const doc = makeCmd('documentation', null, null, null, 'regular-player');
  await handleInteraction(doc, dispatch);
  const docPayload = doc.calls.find(([k]) => k === 'edit')[1];
  const docText = docPayload.embeds.map(e => e.toJSON().description).join('\n');
  assert.match(docText, /15 pièces/);
  assert.match(docText, /tour 15/);
  assert.match(docText, /14\/10\/6\/3/);

  // showInventory splits >5 active items into multiple ActionRows (max 5 buttons/row)
  await Joueur.create({
    discord_id: 'inv-user',
    inventaire: ['🍄 Champignon', '🍄 Champignon', '🍄 Champignon', '🍄 Champignon', '🍄 Champignon', '🧪 Tuyau'],
  });
  const invCalls = [];
  const invInteraction = {
    customId: 'utiliser_objet',
    user: { id: 'inv-user', username: 'Inv' },
    client, deferred: true, replied: false,
    isButton: () => true, isStringSelectMenu: () => false,
    editReply: async payload => { invCalls.push(payload); },
    followUp: async payload => { invCalls.push(payload); },
  };
  await marioInteractions.handle(invInteraction);
  assert.equal(invCalls.length, 1);
  const containerChildren = invCalls[0].components[0].toJSON().components;
  // Filter item ActionRows (excluding the trailing 'Actualiser mon menu' row added by gameView)
  const itemRows = containerChildren.filter(c => c.type === 1 && c.components.every(b => b.custom_id.startsWith('use_')));
  assert.equal(itemRows.length, 2, '6 buttons split across 2 rows');
  assert.equal(itemRows[0].components.length, 5);
  assert.equal(itemRows[1].components.length, 1);

  // /admin start wizard: map -> preset -> confirm persists preset
  const mjComponent = (customId, values) => {
    const calls = [];
    return {
      calls, customId, values, client, deferred: false, replied: false,
      user: { id: config.mjUserId, username: 'MJ' },
      message: {},
      isRepliable: () => true, isMessageComponent: () => true, isChatInputCommand: () => false,
      isButton: () => !values, isStringSelectMenu: () => !!values, isModalSubmit: () => false,
      deferUpdate: async function () { calls.push(['deferUpdate']); this.deferred = true; },
      reply: async function (payload) { calls.push(['reply', payload]); this.replied = true; },
      editReply: async function (payload) { calls.push(['edit', payload]); this.replied = true; },
      followUp: async payload => { calls.push(['follow', payload]); },
    };
  };

  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  const mapStep = mjComponent('admin_start_map::mario_party::standard', ['night_sky']);
  await handleInteraction(mapStep, dispatch);
  const presetMenu = mapStep.calls.find(([k]) => k === 'edit')[1];
  assert.equal(presetMenu.components[0].toJSON().components[0].custom_id, 'admin_start_preset::mario_party::standard::night_sky');

  const presetStep = mjComponent('admin_start_preset::mario_party::standard::night_sky', ['chaos']);
  await handleInteraction(presetStep, dispatch);
  const confirmPayload = presetStep.calls.find(([k]) => k === 'edit')[1];
  assert.equal(confirmPayload.components[0].toJSON().components[0].custom_id, 'admin_start_confirm::mario_party::standard::night_sky::chaos');

  const confirmStep = mjComponent('admin_start_confirm::mario_party::standard::night_sky::chaos');
  await handleInteraction(confirmStep, dispatch);
  assert.equal(resolveSeasonConfig(await Plateau.findByPk(1)).preset, 'chaos');

  // Legacy 3-segment customId remains backward-compatible -> defaults to 'standard'
  assert.deepEqual(ids.adminConfirm.decode('admin_start_confirm::mario_party::standard::night_sky'), {
    modeId: 'mario_party', variantId: 'standard', mapId: 'night_sky', presetId: 'standard',
  });
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  const legacyConfirm = mjComponent('admin_start_confirm::mario_party::standard::night_sky');
  await handleInteraction(legacyConfirm, dispatch);
  assert.equal(resolveSeasonConfig(await Plateau.findByPk(1)).preset, 'standard');

  // ile_defis mode-aware /admin config voir hides Mario-only economy/items sections
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  await admin.startSeason('ile_defis', 'standard', 'board_game_island', () => 0.1, 'turbo');
  const viewIle = makeCmd('admin', 'voir', 'config', null);
  await handleInteraction(viewIle, dispatch);
  const ileEmbed = viewIle.calls.find(([k]) => k === 'edit')[1].embeds[0].toJSON();
  assert.equal(ileEmbed.fields.length, 1);
  assert.match(ileEmbed.fields[0].name, /course/i);
});

test.after(() => sequelize.close());
