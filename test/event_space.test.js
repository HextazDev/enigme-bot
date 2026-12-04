const test = require('node:test');
const assert = require('node:assert/strict');
const { Joueur, Plateau, sequelize } = require('../src/db/models');
const {
  DEFAULT_SEASON_CONFIG,
  EVENT_SPACE_EFFECTS,
  EVENT_SPACE_TYPE,
  SEASON_PRESETS,
  resolveEnabledStandardItems,
  resolveEventSpacePool,
  validateSeasonConfig,
} = require('../src/domain/season-config');
const { applyLanding } = require('../src/gamemodes/mario_party/landing');
const { applyEventSpace } = require('../src/gamemodes/mario_party/event-space');
const { formatLandingEvents } = require('../src/gamemodes/mario_party/format-events');
const { caseColor } = require('../src/utils/canvas');

const code = expected => error => error.code === expected;
const ids = tier => EVENT_SPACE_EFFECTS.filter(e => e.tier === tier).map(e => e.id);

/** Board with one active player ('one') on space 16; `effects` is the MJ opt-in list. */
/** `stat_cases_chance` / `stat_cases_malchance` of a reloaded player. */
const stats = p => [p.stat_cases_chance, p.stat_cases_malchance];

async function setup({ effects, tour = 1, pieces = 10, etoiles = 0, inventaire = [], others = [{ discord_id: 'two', pieces: 30 }] } = {}) {
  await sequelize.sync({ force: true });
  const season_config = effects === undefined ? null : { eventSpace: { enabledEffects: effects } };
  const plateau = await Plateau.create({ id: 1, tour, enigme_status: 'finished', position_etoile: 5, season_config });
  const joueur = await Joueur.create({ discord_id: 'one', position: 16, pieces, etoiles, inventaire });
  for (const other of others) await Joueur.create(other);
  return { joueur, plateau };
}

function land(joueur, plateau, random = () => 0) {
  return sequelize.transaction(transaction => applyLanding({
    joueur, plateau, caseArrivee: { id: 16, type: 'Événement', x: 0, y: 0, name: 'Événement', next: [] },
    actor: { id: 'one', username: 'One' }, trap: null, chooseStar: async () => 9, random,
  }, transaction));
}

const player = id => Joueur.findByPk(id);

// --- Configuration -----------------------------------------------------------

test('catalog: unique ids, each with a category, a tier and a label', () => {
  const seen = new Set();
  for (const effect of EVENT_SPACE_EFFECTS) {
    assert.ok(!seen.has(effect.id), `duplicate ${effect.id}`);
    seen.add(effect.id);
    assert.ok(['positive', 'negative', 'chaotic'].includes(effect.category));
    assert.ok(['always', 'homestretch'].includes(effect.tier));
    assert.ok(effect.label.length > 0);
  }
  assert.ok(ids('always').length > 0);
  assert.ok(ids('homestretch').length > 0);
});

test('defaults: every standard effect enabled, every Dernière Ligne Droite effect opt-in (off)', () => {
  assert.deepEqual(DEFAULT_SEASON_CONFIG.eventSpace.enabledEffects, ids('always'));
  for (const preset of Object.values(SEASON_PRESETS)) {
    assert.deepEqual(preset.eventSpace.enabledEffects, ids('always'));
  }
});

test('historical season_config without eventSpace resolves to defaults and keeps its preset', () => {
  const cfg = validateSeasonConfig({ preset: 'standard', season: { maxTours: 30 } });
  assert.deepEqual(cfg.eventSpace, DEFAULT_SEASON_CONFIG.eventSpace);
  assert.equal(cfg.preset, 'standard');
});

test('validation: unknown, duplicated or malformed effect ids are rejected (CONFIG)', () => {
  assert.throws(() => validateSeasonConfig({ eventSpace: { enabledEffects: ['nope'] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ eventSpace: { enabledEffects: ['coins_5', 'coins_5'] } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ eventSpace: { enabledEffects: 'coins_5' } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ eventSpace: { other: true } }), code('CONFIG'));
  assert.throws(() => validateSeasonConfig({ eventSpace: [] }), code('CONFIG'));
});

test('validation: an empty opt-in list is accepted and changing the list marks the preset custom', () => {
  assert.deepEqual(validateSeasonConfig({ eventSpace: { enabledEffects: [] } }).eventSpace.enabledEffects, []);
  const cfg = validateSeasonConfig({ preset: 'standard', eventSpace: { enabledEffects: ['revolution'] } });
  assert.equal(cfg.preset, 'custom');
});

test('resolveEventSpacePool: homestretch effects only join the pool during the Dernière Ligne Droite', () => {
  const cfg = validateSeasonConfig({ eventSpace: { enabledEffects: ['coins_5', 'revolution'] } });
  assert.deepEqual(resolveEventSpacePool(cfg, false).map(e => e.id), ['coins_5']);
  assert.deepEqual(resolveEventSpacePool(cfg, true).map(e => e.id), ['coins_5', 'revolution']);
  const empty = validateSeasonConfig({ eventSpace: { enabledEffects: [] } });
  assert.deepEqual(resolveEventSpacePool(empty, true), []);
});

// --- Landing -----------------------------------------------------------------

test('empty active pool: the space is neutral and never throws', async () => {
  const { joueur, plateau } = await setup({ effects: ['revolution'], tour: 1 });
  const events = await land(joueur, plateau);
  assert.deepEqual(events, [{ kind: 'event_space_neutral', actorName: 'One' }]);
  assert.equal((await joueur.reload()).pieces, 10);
  assert.match(formatLandingEvents(events), /Case Événement/);
});

test('standard coin gain counts as a Chance space and is announced with the roulette header', async () => {
  const { joueur, plateau } = await setup({ effects: ['coins_15'] });
  const events = await land(joueur, plateau);
  assert.equal(events[0].kind, 'event_space_roll');
  assert.equal(events[0].effectId, 'coins_15');
  assert.equal(events[0].homestretch, false);
  const after = await joueur.reload();
  assert.equal(after.pieces, 25);
  assert.equal(after.stat_cases_chance, 1);
  assert.equal(after.stat_cases_malchance, 0);
  const text = formatLandingEvents(events);
  assert.match(text, /🎡 \*\*Case Événement !\*\*/);
  assert.doesNotMatch(text, /Dernière Ligne Droite/);
});

test('coin loss never goes below zero and counts as a Malchance space', async () => {
  const { joueur, plateau } = await setup({ effects: ['lose_10'], pieces: 4 });
  await land(joueur, plateau);
  const after = await joueur.reload();
  assert.equal(after.pieces, 0);
  assert.equal(after.stat_cases_malchance, 1);
});

test('chaotic effects count neither as Chance nor as Malchance', async () => {
  const { joueur, plateau } = await setup({ effects: ['shooting_star'] });
  const events = await land(joueur, plateau);
  assert.equal((await plateau.reload()).position_etoile, 9);
  assert.deepEqual(events.at(-1), { kind: 'event_space_star', position: 9 });
  const after = await joueur.reload();
  assert.equal(after.stat_cases_chance, 0);
  assert.equal(after.stat_cases_malchance, 0);
});

test('homestretch effect fires during the Dernière Ligne Droite and is flagged in the announcement', async () => {
  const { joueur, plateau } = await setup({ effects: ['jackpot_30'], tour: 26 });
  const events = await land(joueur, plateau);
  assert.equal(events[0].homestretch, true);
  assert.equal((await joueur.reload()).pieces, 40);
  assert.match(formatLandingEvents(events), /Dernière Ligne Droite/);
});

test('random item respects the inventory limit', async () => {
  let { joueur, plateau } = await setup({ effects: ['random_item'], inventaire: ['A', 'B', 'C'] });
  let events = await land(joueur, plateau);
  assert.equal((await joueur.reload()).inventaire.length, 3);
  assert.equal(events.at(-1).kind, 'event_space_item_full');
  ({ joueur, plateau } = await setup({ effects: ['random_item'] }));
  events = await land(joueur, plateau);
  assert.equal((await joueur.reload()).inventaire.length, 1);
  assert.equal(events.at(-1).kind, 'event_space_item');
});

test('lose_item empties one slot, or reports an empty inventory', async () => {
  let { joueur, plateau } = await setup({ effects: ['lose_item'], inventaire: ['A'] });
  await land(joueur, plateau);
  assert.deepEqual((await joueur.reload()).inventaire, []);
  ({ joueur, plateau } = await setup({ effects: ['lose_item'] }));
  const events = await land(joueur, plateau);
  assert.equal(events.at(-1).kind, 'event_space_item_none');
});

test('limited_die caps the next roll', async () => {
  const { joueur, plateau } = await setup({ effects: ['limited_die'] });
  await land(joueur, plateau);
  assert.equal((await joueur.reload()).de_limite, true);
});

test('steal never targets ghosts and never takes more than the target owns', async () => {
  const { joueur, plateau } = await setup({
    effects: ['steal_5'],
    others: [{ discord_id: 'ghost', pieces: 100, est_fantome: true }, { discord_id: 'poor', pieces: 3 }],
  });
  await land(joueur, plateau);
  assert.equal((await player('ghost')).pieces, 100);
  assert.equal((await player('poor')).pieces, 0);
  assert.equal((await joueur.reload()).pieces, 13);
});

test('multi-player effects without an active target report it instead of throwing', async () => {
  for (const effect of ['steal_5', 'swap_positions', 'swap_coins', 'swap_stars']) {
    const { joueur, plateau } = await setup({ effects: [effect], tour: 26, others: [{ discord_id: 'ghost', pieces: 50, etoiles: 3, est_fantome: true }] });
    const events = await land(joueur, plateau);
    assert.equal(events.at(-1).kind, 'event_space_no_target', effect);
    assert.equal((await player('ghost')).pieces, 50, effect);
  }
});

test('swap_positions exchanges places with an active player', async () => {
  const { joueur, plateau } = await setup({ effects: ['swap_positions'], others: [{ discord_id: 'two', position: 4 }] });
  await land(joueur, plateau);
  assert.equal((await joueur.reload()).position, 4);
  assert.equal((await player('two')).position, 16);
});

test('lottery only draws among active players', async () => {
  const { joueur, plateau } = await setup({ effects: ['lottery'], others: [{ discord_id: 'ghost', pieces: 0, est_fantome: true }] });
  const events = await land(joueur, plateau, () => 0.99);
  assert.equal((await player('ghost')).pieces, 0);
  assert.equal((await joueur.reload()).pieces, 30);
  assert.deepEqual(events.at(-1), { kind: 'event_space_lottery', targetId: 'one', targetCoins: 30 });
});

test('revolution shares coins among active players only (ghosts untouched)', async () => {
  const { joueur, plateau } = await setup({
    effects: ['revolution'], tour: 26, pieces: 10,
    others: [{ discord_id: 'two', pieces: 31 }, { discord_id: 'ghost', pieces: 500, est_fantome: true }],
  });
  const events = await land(joueur, plateau);
  assert.equal((await joueur.reload()).pieces, 20);
  assert.equal((await player('two')).pieces, 20);
  assert.equal((await player('ghost')).pieces, 500);
  assert.deepEqual(events.at(-1), { kind: 'event_space_revolution', share: 20 });
});

test('gift_to_last gives half of the coins to the last active player, never to a ghost', async () => {
  const { joueur, plateau } = await setup({
    effects: ['gift_to_last'], tour: 26, pieces: 21, etoiles: 2,
    others: [{ discord_id: 'last', pieces: 1, etoiles: 0 }, { discord_id: 'ghost', pieces: 0, etoiles: 0, est_fantome: true }],
  });
  await land(joueur, plateau);
  assert.equal((await joueur.reload()).pieces, 11);
  assert.equal((await player('last')).pieces, 11);
  assert.equal((await player('ghost')).pieces, 0);
});

test('gift_to_last spares the actor when they are already last', async () => {
  const { joueur, plateau } = await setup({ effects: ['gift_to_last'], tour: 26, pieces: 0, others: [{ discord_id: 'two', pieces: 5, etoiles: 1 }] });
  const events = await land(joueur, plateau);
  assert.equal(events.at(-1).kind, 'event_space_already_last');
  assert.equal((await player('two')).pieces, 5);
});

test('swap_coins and swap_stars exchange with an active player', async () => {
  let { joueur, plateau } = await setup({ effects: ['swap_coins'], tour: 26, pieces: 2, others: [{ discord_id: 'two', pieces: 40 }] });
  await land(joueur, plateau);
  assert.equal((await joueur.reload()).pieces, 40);
  assert.equal((await player('two')).pieces, 2);
  ({ joueur, plateau } = await setup({ effects: ['swap_stars'], tour: 26, etoiles: 0, others: [{ discord_id: 'two', etoiles: 3 }] }));
  await land(joueur, plateau);
  assert.equal((await joueur.reload()).etoiles, 3);
  assert.equal((await player('two')).etoiles, 0);
});

test('lose_star never drops below zero', async () => {
  let { joueur, plateau } = await setup({ effects: ['lose_star'], tour: 26, etoiles: 2 });
  await land(joueur, plateau);
  assert.equal((await joueur.reload()).etoiles, 1);
  ({ joueur, plateau } = await setup({ effects: ['lose_star'], tour: 26, etoiles: 0 }));
  const events = await land(joueur, plateau);
  assert.equal((await joueur.reload()).etoiles, 0);
  assert.equal(events.at(-1).kind, 'event_space_no_star');
});

test('hidden blocks resolve before the roulette and a failure rolls back every player (DB-03)', async () => {
  const { joueur, plateau } = await setup({ effects: ['revolution'], tour: 26, others: [{ discord_id: 'two', pieces: 30 }] });
  plateau.blocs_caches = { pieces_20: 16 };
  await plateau.save();
  Joueur.addHook('beforeUpdate', 'fail-two', p => { if (p.discord_id === 'two') throw new Error('Injected event failure'); });
  try { await assert.rejects(land(joueur, plateau), /Injected/); }
  finally { Joueur.removeHook('beforeUpdate', 'fail-two'); }
  assert.equal((await joueur.reload()).pieces, 10);
  assert.equal((await player('two')).pieces, 30);
  assert.deepEqual((await plateau.reload()).blocs_caches, { pieces_20: 16 });
});

test('the Événement space type has a dedicated canvas colour', () => {
  assert.equal(EVENT_SPACE_TYPE, 'Événement');
  assert.notEqual(caseColor(EVENT_SPACE_TYPE), caseColor('Inconnue'));
});

// --- Review fixes (AUD-GAME-01..04, AUD-LOCK-01, AUD-TEST-01) ----------------

test('random_item with no standard item available says so, not "inventory full", and counts nothing (AUD-GAME-01)', async () => {
  // Unreachable through validateSeasonConfig today (every pack is Sunday-only), hence the direct call.
  const { joueur, plateau } = await setup({ effects: ['random_item'] });
  const seasonConfig = structuredClone(DEFAULT_SEASON_CONFIG);
  seasonConfig.eventSpace.enabledEffects = ['random_item'];
  for (const item of resolveEnabledStandardItems()) seasonConfig.items[item.key] = { ...seasonConfig.items[item.key], enabled: false };
  const events = await sequelize.transaction(transaction => applyEventSpace({
    joueur, plateau, actor: { id: 'one', username: 'One' }, seasonConfig, random: () => 0,
    chooseStar: async () => 9, loadPlayers: async () => [joueur],
  }, transaction));
  assert.equal(events.at(-1).kind, 'event_space_item_unavailable');
  assert.doesNotMatch(formatLandingEvents(events), /plein/);
  assert.deepEqual(joueur.inventaire, []);
  assert.deepEqual(stats(joueur), [0, 0]);
});

test('a cancelled effect counts neither as Chance nor as Malchance (AUD-GAME-02)', async () => {
  const cases = [
    { effects: ['steal_5'], others: [{ discord_id: 'broke', pieces: 0 }] },
    { effects: ['random_item'], inventaire: ['A', 'B', 'C'] },
    { effects: ['lose_item'] },
    { effects: ['lose_5'], pieces: 0 },
    { effects: ['lose_star'], tour: 26, etoiles: 0 },
    { effects: ['gift_to_last'], tour: 26, pieces: 0, others: [{ discord_id: 'two', pieces: 5, etoiles: 1 }] },
    { effects: ['gift_to_last'], tour: 26, pieces: 1, etoiles: 2, others: [{ discord_id: 'last', pieces: 0 }] },
  ];
  for (const options of cases) {
    const { joueur, plateau } = await setup(options);
    await land(joueur, plateau);
    assert.deepEqual(stats(await joueur.reload()), [0, 0], JSON.stringify(options));
  }
});

test('an applied effect still counts once (AUD-GAME-02)', async () => {
  let { joueur, plateau } = await setup({ effects: ['steal_5'] });
  await land(joueur, plateau);
  assert.deepEqual(stats(await joueur.reload()), [1, 0]);
  ({ joueur, plateau } = await setup({ effects: ['gift_to_last'], tour: 26, pieces: 20, etoiles: 2, others: [{ discord_id: 'last', pieces: 0 }] }));
  await land(joueur, plateau);
  assert.deepEqual(stats(await joueur.reload()), [0, 1]);
});

test('limited_die on an already limited die counts no Malchance (AUD-GAME-05)', async () => {
  const { joueur, plateau } = await setup({ effects: ['limited_die'] });
  joueur.de_limite = true;
  await joueur.save();
  await land(joueur, plateau);
  const after = await joueur.reload();
  assert.equal(after.de_limite, true);
  assert.deepEqual(stats(after), [0, 0]);
});

test('limited_die on a free die counts one Malchance (AUD-GAME-05)', async () => {
  const { joueur, plateau } = await setup({ effects: ['limited_die'] });
  await land(joueur, plateau);
  assert.deepEqual(stats(await joueur.reload()), [0, 1]);
});

test('coin loss announces the coins actually lost', async () => {
  const { joueur, plateau } = await setup({ effects: ['lose_10'], pieces: 4 });
  const events = await land(joueur, plateau);
  assert.deepEqual(events.at(-1), { kind: 'event_space_coins', actorName: 'One', delta: -4, playerCoins: 0 });
});

test('gift_to_last with fewer than 2 coins gives nothing and announces it (AUD-GAME-03)', async () => {
  const { joueur, plateau } = await setup({ effects: ['gift_to_last'], tour: 26, pieces: 1, etoiles: 2, others: [{ discord_id: 'last', pieces: 0 }] });
  const events = await land(joueur, plateau);
  assert.deepEqual(events.at(-1), { kind: 'event_space_gift_empty', actorName: 'One' });
  assert.doesNotMatch(formatLandingEvents(events), /\(0\)/);
  assert.equal((await joueur.reload()).pieces, 1);
  assert.equal((await player('last')).pieces, 0);
});

test('gift_to_last breaks a stars/coins tie on the Discord id (AUD-TEST-01)', async () => {
  const { joueur, plateau } = await setup({
    effects: ['gift_to_last'], tour: 26, pieces: 20, etoiles: 2,
    others: [{ discord_id: 'zed', pieces: 0, etoiles: 0 }, { discord_id: 'abe', pieces: 0, etoiles: 0 }],
  });
  await land(joueur, plateau);
  assert.equal((await player('abe')).pieces, 10);
  assert.equal((await player('zed')).pieces, 0);
});

test('revolution drops the remainder of the even split, like Bowser (AUD-GAME-04)', async () => {
  const { joueur, plateau } = await setup({ effects: ['revolution'], tour: 26, pieces: 10, others: [{ discord_id: 'two', pieces: 1 }] });
  await land(joueur, plateau);
  assert.equal((await joueur.reload()).pieces, 5);
  assert.equal((await player('two')).pieces, 5);
});

test('lottery and revolution without any active player report it instead of throwing (AUD-LOCK-01)', async () => {
  for (const effect of ['lottery', 'revolution']) {
    const { joueur, plateau } = await setup({ effects: [effect], tour: 26, pieces: 7, others: [{ discord_id: 'ghost', pieces: 3, est_fantome: true }] });
    joueur.est_fantome = true;
    await joueur.save();
    const events = await land(joueur, plateau);
    assert.equal(events.at(-1).kind, 'event_space_no_target', effect);
    assert.equal((await joueur.reload()).pieces, 7, effect);
    assert.equal((await player('ghost')).pieces, 3, effect);
  }
});

test.after(() => sequelize.close());
