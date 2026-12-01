const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, MessageFlags } = require('discord.js');
const { Joueur, Plateau, sequelize } = require('../src/db/models');
const { createDispatcher } = require('../src/discord/router');
const { handleInteraction } = require('../src/discord/interaction');
const { clearAllPendingTimers, PENDING_TIMEOUT_MS } = require('../src/discord/pending-timers');
const { drainGameQueue } = require('../src/game/transaction');
const { validateSeasonConfig, resolveSeasonConfig, resolveAllItems, DEFAULT_SEASON_CONFIG } = require('../src/domain/season-config');
const admin = require('../src/services/admin');
const jouer = require('../src/commands/jouer');
const turn = require('../src/gamemodes/mario_party/turn');
const { formatChestMessages } = require('../src/gamemodes/mario_party/format-events');
const { interactions: marioInteractions } = require('../src/gamemodes/mario_party/discord');
const minigames = require('../src/gamemodes/mario_party/minigames');

const WEDNESDAY = new Date('2026-10-07T12:00:00Z');
const actor = { id: 'p1', username: 'P1' };
const seq = (values, rest = 0) => () => (values.length ? values.shift() : rest);
const die = n => (n - 1) / 10 + 0.01;
const opts = (values, rest = 0) => ({ random: seq([...values], rest), now: WEDNESDAY });
const code = expected => error => error.code === expected;

async function setup({ player = {}, board = {} } = {}) {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 3, enigme_status: 'finished', position_etoile: 30, ...board });
  await Joueur.create({ discord_id: 'p1', a_le_droit_de_jouer: true, position: 1, pieces: 10, ...player });
  await Joueur.create({ discord_id: 'p2', pieces: 20, etoiles: 1, position: 5 });
}

function makeComponent(customId, client, { userId = 'p1', ownerId = 'p1' } = {}) {
  const calls = [];
  return {
    calls,
    customId,
    client,
    deferred: false,
    replied: false,
    user: { id: userId, username: userId.toUpperCase() },
    message: ownerId ? { interactionMetadata: { user: { id: ownerId } } } : {},
    isRepliable: () => true,
    isMessageComponent: () => true,
    isChatInputCommand: () => false,
    isModalSubmit: () => false,
    isButton: () => true,
    isStringSelectMenu: () => false,
    deferUpdate: async function () { this.deferred = true; },
    reply: async payload => { calls.push(['reply', payload]); },
    editReply: async payload => { calls.push(['edit', payload]); },
    followUp: async payload => { calls.push(['follow', payload]); },
  };
}

function extractComponents(payload) {
  return payload.components?.flatMap(c => {
    const json = c.toJSON ? c.toJSON() : c;
    return json.type === 17 ? json.components : [json];
  }) ?? [];
}

const extractContent = payload => payload.content ?? extractComponents(payload).filter(c => c.type === 10).map(c => c.content).join('\n');

// ---------------------------------------------------------------------------
// 1. Pure Rules: Triggering, 3 Chests, Push-Your-Luck & SeasonConfig toggle
// ---------------------------------------------------------------------------

test('SeasonConfig exposes events.miniGames (default true, toggleable in custom config)', () => {
  assert.equal(DEFAULT_SEASON_CONFIG.events.miniGames, true);
  const custom = validateSeasonConfig({ events: { miniGames: false } });
  assert.equal(custom.events.miniGames, false);
  assert.equal(custom.preset, 'custom');
  assert.throws(() => validateSeasonConfig({ events: { miniGames: 'yes' } }), code('CONFIG'));
});

test('shouldTriggerMinigame triggers 100% on Verte, 50% on Chance, 0% on other cases or when disabled', () => {
  assert.equal(minigames.shouldTriggerMinigame('Verte', true, () => 0.99), true);
  assert.equal(minigames.shouldTriggerMinigame('Verte', false, () => 0), false);
  assert.equal(minigames.shouldTriggerMinigame('Chance', true, () => 0.49), true);
  assert.equal(minigames.shouldTriggerMinigame('Chance', true, () => 0.5), false);
  assert.equal(minigames.shouldTriggerMinigame('Chance', false, () => 0), false);
  assert.equal(minigames.shouldTriggerMinigame('Bleue', true, () => 0), false);
  assert.equal(minigames.shouldTriggerMinigame('Coup du Sort', true, () => 0), false);
});

test('3 Chests: shuffle produces a fair permutation of tresor/modeste/malus and applies exact coin/item/floor rules', () => {
  const shuffled = minigames.shuffleChests(seq([0.1, 0.9]));
  assert.equal(shuffled.length, 3);
  assert.deepEqual([...shuffled].sort(), ['malus', 'modeste', 'tresor']);

  const standardItems = resolveAllItems(DEFAULT_SEASON_CONFIG).filter(i => i.enabled && !i.sundayOnly && !i.isPack);
  const chests = ['tresor', 'modeste', 'malus'];

  // Treasure: coins branch
  const tCoins = minigames.resolveChestOutcome({
    chests, choice: 0, playerCoins: 10, inventoryLength: 0, inventoryLimit: 3, standardItems, random: () => 0.6,
  });
  assert.equal(tCoins.kind, 'tresor_coins');
  assert.equal(tCoins.coinsDelta, 15);
  assert.equal(tCoins.newCoins, 25);

  // Treasure: item branch with room
  const tItem = minigames.resolveChestOutcome({
    chests, choice: 0, playerCoins: 10, inventoryLength: 1, inventoryLimit: 3, standardItems, random: seq([0.1, 0]),
  });
  assert.equal(tItem.kind, 'tresor_item');
  assert.equal(tItem.itemName, standardItems[0].name);
  assert.equal(tItem.coinsDelta, 0);

  // Treasure: item branch when inventory full falls back to +15 coins
  const tFull = minigames.resolveChestOutcome({
    chests, choice: 0, playerCoins: 10, inventoryLength: 3, inventoryLimit: 3, standardItems, random: () => 0.1,
  });
  assert.equal(tFull.kind, 'tresor_coins');
  assert.equal(tFull.coinsDelta, 15);
  assert.equal(tFull.fallbackFromFull, true);

  // Modest: +5 coins
  const modest = minigames.resolveChestOutcome({
    chests, choice: 1, playerCoins: 4, inventoryLength: 0, inventoryLimit: 3, standardItems, random: () => 0,
  });
  assert.equal(modest.kind, 'modeste');
  assert.equal(modest.coinsDelta, 5);
  assert.equal(modest.newCoins, 9);

  // Malus: -10 if >= 10, else -min(5, coins), never negative
  for (const [coins, expectedLoss, expectedNew] of [[0, 0, 0], [2, 2, 0], [5, 5, 0], [9, 5, 4], [10, 10, 0], [25, 10, 15]]) {
    const malus = minigames.resolveChestOutcome({
      chests, choice: 2, playerCoins: coins, inventoryLength: 0, inventoryLimit: 3, standardItems, random: () => 0,
    });
    assert.equal(malus.kind, 'malus');
    assert.equal(malus.loss, expectedLoss);
    assert.equal(malus.newCoins, expectedNew);
  }
});

test('Push-Your-Luck: stage 1 (3p -> 6p at 70%), stage 2 (6p -> 15p at 40%), bust to 0, secure at any stage', () => {
  assert.deepEqual(minigames.resolvePushYourLuckStep(1, 'stop', () => 0), { status: 'secured', stage: 1, gained: 3 });
  assert.deepEqual(minigames.resolvePushYourLuckStep(2, 'stop', () => 0), { status: 'secured', stage: 2, gained: 6 });

  assert.deepEqual(minigames.resolvePushYourLuckStep(1, 'continue', () => 0.69), { status: 'advanced', nextStage: 2, pot: 6 });
  assert.deepEqual(minigames.resolvePushYourLuckStep(1, 'continue', () => 0.7), { status: 'busted', stage: 1, lostPot: 3, gained: 0 });

  assert.deepEqual(minigames.resolvePushYourLuckStep(2, 'continue', () => 0.39), { status: 'jackpot', stage: 3, gained: 15 });
  assert.deepEqual(minigames.resolvePushYourLuckStep(2, 'continue', () => 0.4), { status: 'busted', stage: 2, lostPot: 6, gained: 0 });
});

// ---------------------------------------------------------------------------
// 2. Transactional Turn Integration (trigger, hidden blocks, traps, rollback, guards)
// ---------------------------------------------------------------------------

test('MINI-01: landing on Verte (17) triggers a mini-game after hidden block/trap, and Chest resolution is atomic & single-use', async () => {
  // Position 15 + roll 2 -> case 17 (Verte); hidden block pieces_10 on 17 resolves first
  await setup({
    player: { position: 15, pieces: 2 },
    board: { blocs_caches: { etoile: -1, pieces_20: -1, pieces_10: 17, pieces_5: -1 } },
  });
  // seq: die=2 (0.11), minigame choice -> 0.1 (< 0.5 -> coffres), shuffle [0.1, 0.9], token random 0.5
  const { move } = await turn.startTurn(actor, opts([die(2), 0.1, 0.1, 0.9, 0.5]));
  assert.equal(move.kind, 'landed');
  assert.equal(move.caseArrivee.id, 17);
  assert.ok(move.effects.some(e => e.kind === 'hidden_ten'), 'hidden block resolves before mini-game');
  assert.ok(move.minigame && move.minigame.type === 'coffres');

  let p1 = await Joueur.findByPk('p1');
  assert.equal(p1.pieces, 12, '2 + 10 from hidden block');
  assert.equal(p1.action_en_attente.type, 'coffres');
  // Cannot roll or use items while a mini-game is pending
  await Joueur.update({ a_le_droit_de_jouer: true }, { where: { discord_id: 'p1' } });
  await assert.rejects(turn.startTurn(actor, opts([die(1)])), code('IN_PROGRESS'));

  const malusIndex = move.minigame.chests.indexOf('malus');
  const res = await turn.chooseChest(actor, malusIndex, opts([]));
  assert.equal(res.outcome.kind, 'malus');
  assert.equal(res.outcome.loss, 10);
  p1 = await Joueur.findByPk('p1');
  assert.equal(p1.pieces, 2);
  assert.equal(p1.action_en_attente, null);

  // Replaying chest button is rejected as STALE
  await assert.rejects(turn.chooseChest(actor, 0, opts([])), code('STALE'));
});

test('MINI-01: landing on Chance triggers mini-game at 50% (incrementing stat_cases_chance) and classic Chance otherwise or when disabled', async () => {
  // Case 1 + roll 2 -> case 3 (Chance)
  await setup({ player: { position: 1, pieces: 5 } });
  // die=2 (0.11), triggerChance=0.2 (<0.5 -> yes), pickGame=0.8 (>=0.5 -> stop_ou_encore), token=0.5
  const { move } = await turn.startTurn(actor, opts([die(2), 0.2, 0.8, 0.5]));
  assert.equal(move.kind, 'landed');
  assert.equal(move.caseArrivee.id, 3);
  assert.equal(move.minigame.type, 'stop_ou_encore');
  assert.equal(move.minigame.stage, 1);
  assert.equal(move.minigame.pot, 3);
  const p1 = await Joueur.findByPk('p1');
  assert.equal(p1.stat_cases_chance, 1);

  // Disabled via SeasonConfig -> classic Chance even with random = 0
  await setup({
    player: { position: 1, pieces: 5 },
    board: { season_config: validateSeasonConfig({ events: { miniGames: false } }) },
  });
  const disabled = await turn.startTurn(actor, opts([die(2), 0]));
  assert.equal(disabled.move.minigame ?? null, null);
  assert.ok(disabled.move.effects.some(e => e.kind === 'chance_coins'));
  assert.equal((await Joueur.findByPk('p1')).action_en_attente, null);
});

test('MINI-02: Push-Your-Luck advances stage 1 -> 2 with fresh token, rejects stale stage 1 buttons, and pays 15p on stage 3 jackpot', async () => {
  await setup({
    player: {
      position: 3,
      pieces: 10,
      action_en_attente: { type: 'stop_ou_encore', case: 3, token: 'tok-s1', stage: 1, pot: 3 },
    },
  });

  // Advance stage 1 -> stage 2 (0.5 < 0.7)
  const step1 = await turn.playPushYourLuck(actor, 'continue', 1, opts([0.5, 0.42]));
  assert.equal(step1.resolution.status, 'advanced');
  assert.equal(step1.pending.stage, 2);
  assert.equal(step1.pending.pot, 6);
  assert.notEqual(step1.pending.token, 'tok-s1', 'token rotates on stage advance');

  // Old stage 1 timer cannot expire stage 2!
  assert.equal(await turn.expirePending(actor, 'tok-s1', opts([])), null);
  // Stale stage 1 button is rejected!
  await assert.rejects(turn.playPushYourLuck(actor, 'stop', 1, opts([])), code('STALE'));

  // Advance stage 2 -> stage 3 jackpot (0.2 < 0.4) -> +15 coins and cleared
  const step2 = await turn.playPushYourLuck(actor, 'continue', 2, opts([0.2]));
  assert.equal(step2.resolution.status, 'jackpot');
  assert.equal(step2.pending, null);
  const p1 = await Joueur.findByPk('p1');
  assert.equal(p1.pieces, 25);
  assert.equal(p1.action_en_attente, null);

  // Stale stage 2 button is rejected!
  await assert.rejects(turn.playPushYourLuck(actor, 'stop', 2, opts([])), code('STALE'));
});

test('MINI-02: Push-Your-Luck bust drops pot to 0 without touching existing balance; active enigma locks mini-game buttons', async () => {
  await setup({
    player: {
      position: 3,
      pieces: 10,
      action_en_attente: { type: 'stop_ou_encore', case: 3, token: 'tok-bust', stage: 2, pot: 6 },
    },
    board: { enigme_status: 'active' },
  });
  await assert.rejects(turn.playPushYourLuck(actor, 'stop', 2, opts([])), code('LOCKED'));

  await Plateau.update({ enigme_status: 'finished' }, { where: { id: 1 } });
  const busted = await turn.playPushYourLuck(actor, 'continue', 2, opts([0.8]));
  assert.equal(busted.resolution.status, 'busted');
  const p1 = await Joueur.findByPk('p1');
  assert.equal(p1.pieces, 10, 'player keeps initial coins, loses only the temporary pot');
  assert.equal(p1.action_en_attente, null);
});

test('MINI-03: 60s timeout auto-picks a random chest or auto-secures the current Push-Your-Luck pot', async () => {
  // 1. Chests expiry with low balance (never negative)
  await setup({
    player: {
      position: 17,
      pieces: 2,
      action_en_attente: { type: 'coffres', case: 17, token: 'tok-c', chests: ['malus', 'modeste', 'tresor'] },
    },
  });
  const expChest = await turn.expirePending(actor, 'tok-c', opts([0.1])); // index 0 -> malus
  assert.equal(expChest.type, 'coffres');
  assert.equal(expChest.outcome.kind, 'malus');
  assert.equal((await Joueur.findByPk('p1')).pieces, 0, 'floor at 0');
  assert.equal((await Joueur.findByPk('p1')).action_en_attente, null);
  assert.equal(await turn.expirePending(actor, 'tok-c', opts([0.1])), null, 'idempotent expiry');

  // 2. Push-Your-Luck expiry at stage 2 secures 6 coins
  await setup({
    player: {
      position: 3,
      pieces: 10,
      action_en_attente: { type: 'stop_ou_encore', case: 3, token: 'tok-p', stage: 2, pot: 6 },
    },
  });
  const expPush = await turn.expirePending(actor, 'tok-p', opts([]));
  assert.equal(expPush.type, 'stop_ou_encore');
  assert.equal(expPush.resolution.gained, 6);
  assert.equal((await Joueur.findByPk('p1')).pieces, 16);
  assert.equal((await Joueur.findByPk('p1')).action_en_attente, null);
});

// ---------------------------------------------------------------------------
// 3. Discord Flow, Security (Ownership), /jouer Recovery & 60s Timer Firing
// ---------------------------------------------------------------------------

test('MINI-03 & DISC-04: full Discord flow rejects another user clicking mini-game buttons, /jouer re-renders pending mini-game, and 60s timer resolves cleanly', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: WEDNESDAY });
  await setup({ player: { position: 15, pieces: 10 } });

  const sent = [];
  const client = {
    channels: { fetch: async () => ({ send: async payload => { sent.push(payload); } }) },
    users: { fetch: async () => { throw new Error('offline'); }, cache: new Map() },
  };
  const dispatch = createDispatcher(new Collection([['jouer', jouer]]));

  const originalRandom = Math.random;
  // die=2 (0.11 -> case 17 Verte), pickGame=0.8 (stop_ou_encore), token=0.5
  const draws = [die(2), 0.8, 0.5];
  Math.random = () => (draws.length ? draws.shift() : 0.2);

  try {
    // Roll into Verte -> triggers Stop-ou-Encore
    const roll = makeComponent('lancer_de', client);
    await handleInteraction(roll, dispatch);
    await drainGameQueue();

    const p1 = await Joueur.findByPk('p1');
    assert.equal(p1.action_en_attente.type, 'stop_ou_encore');
    const prompt = roll.calls.at(-1)[1];
    assert.match(extractContent(prompt), /Stop-ou-Encore/i);

    // Another user trying to click p1's button is rejected fail-closed at the boundary
    const intruder = makeComponent('minigame_stop_1', client, { userId: 'p2', ownerId: 'p1' });
    await handleInteraction(intruder, dispatch);
    assert.equal(intruder.calls[0][0], 'reply');
    assert.equal(intruder.calls[0][1].flags, MessageFlags.Ephemeral);
    assert.match(intruder.calls[0][1].content, /pas pour toi/i);
    assert.equal((await Joueur.findByPk('p1')).action_en_attente.type, 'stop_ou_encore', 'state untouched');

    // /jouer renders the active mini-game prompt
    let jouerReply;
    await jouer.execute({ user: { id: 'p1' }, client, editReply: async payload => { jouerReply = payload; } });
    await drainGameQueue();
    const jouerIds = extractComponents(jouerReply).filter(c => c.type === 1).flatMap(r => r.components.map(b => b.custom_id));
    assert.ok(jouerIds.includes('minigame_stop_1') && jouerIds.includes('minigame_continue_1'));

    // Click continue on stage 1 (Math.random returns 0.2 < 0.7 -> advances to stage 2!)
    const cont = makeComponent('minigame_continue_1', client);
    await handleInteraction(cont, dispatch);
    await drainGameQueue();
    assert.equal((await Joueur.findByPk('p1')).action_en_attente.stage, 2);

    // Let 60s timer expire -> automatically secures stage 2 (6 coins)
    t.mock.timers.tick(PENDING_TIMEOUT_MS + 50);
    for (let k = 0; k < 200 && (await Joueur.findByPk('p1')).action_en_attente !== null; k++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    await drainGameQueue();

    const after = await Joueur.findByPk('p1');
    assert.equal(after.action_en_attente, null);
    assert.equal(after.pieces, 16, '10 initial + 6 auto-secured on timeout');
    assert.ok(sent.some(m => /6 pièces/.test(String(m.content ?? m))));
  } finally {
    Math.random = originalRandom;
    clearAllPendingTimers();
  }
});

test('MINI-01 & MINI-03: Discord click on chest_1 grants Treasure item, rolls back on DB error, and blocks on season_ended/Saturday', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WEDNESDAY });
  await setup({
    player: {
      position: 17,
      pieces: 10,
      inventaire: [],
      action_en_attente: { type: 'coffres', case: 17, token: 'tok-item', chests: ['tresor', 'modeste', 'malus'] },
    },
  });

  // Rollback on DB failure leaves pending state and coins intact
  Joueur.addHook('beforeUpdate', 'fail-chest', () => { throw new Error('Injected chest failure'); });
  try {
    await assert.rejects(turn.chooseChest(actor, 0, opts([0.1, 0])), /Injected chest failure/);
  } finally {
    Joueur.removeHook('beforeUpdate', 'fail-chest');
  }
  const intact = await Joueur.findByPk('p1');
  assert.equal(intact.action_en_attente.type, 'coffres');
  assert.deepEqual(intact.inventaire, []);

  // Saturday blocks mini-game resolution
  const SATURDAY = new Date('2026-10-10T12:00:00Z');
  await assert.rejects(turn.chooseChest(actor, 0, { random: seq([0.1, 0]), now: SATURDAY }), code('SATURDAY'));

  // Full Discord click on chest_1 grants a standard non-pack item and clears pending
  const sent = [];
  const client = {
    channels: { fetch: async () => ({ send: async payload => { sent.push(payload); } }) },
    users: { fetch: async () => { throw new Error('offline'); }, cache: new Map() },
  };
  const dispatch = createDispatcher(new Collection());
  const originalRandom = Math.random;
  Math.random = () => 0.1; // wants item + first enabled standard item
  try {
    const click = makeComponent('chest_1', client);
    await handleInteraction(click, dispatch);
    await drainGameQueue();
    const after = await Joueur.findByPk('p1');
    assert.equal(after.action_en_attente, null);
    assert.equal(after.inventaire.length, 1);
    assert.ok(!after.inventaire[0].includes('Pack Promo'), 'pack items excluded from Treasure chest');
    assert.ok(sent.some(m => /Coffre 1/i.test(String(m.content ?? m))));
  } finally {
    Math.random = originalRandom;
    clearAllPendingTimers();
  }

  // Season ended rejects mini-game actions cleanly
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  await Joueur.update(
    { action_en_attente: { type: 'coffres', case: 17, token: 'tok-closed', chests: ['tresor', 'modeste', 'malus'] } },
    { where: { discord_id: 'p1' } },
  );
  await assert.rejects(turn.chooseChest(actor, 0, opts([])), code('CLOSED'));
});

test('MINI-03: rearmTimers recovers a persisted 3-Chests mini-game after restart and auto-resolves on timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: WEDNESDAY });
  await setup({
    player: {
      position: 17,
      pieces: 10,
      action_en_attente: { type: 'coffres', case: 17, token: 'restart-chest', chests: ['modeste', 'tresor', 'malus'] },
    },
  });
  const sent = [];
  const fakeClient = {
    channels: { fetch: async () => ({ send: async payload => { sent.push(payload); } }) },
    users: { fetch: async () => ({ username: 'Alice' }), cache: new Map() },
  };
  const originalRandom = Math.random;
  Math.random = () => 0.01; // picks chest 0 -> modeste (+5)
  try {
    await marioInteractions.rearmTimers(fakeClient);
    t.mock.timers.tick(PENDING_TIMEOUT_MS + 50);
    for (let k = 0; k < 200 && (await Joueur.findByPk('p1')).action_en_attente !== null; k++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    await drainGameQueue();
    const p1 = await Joueur.findByPk('p1');
    assert.equal(p1.action_en_attente, null);
    assert.equal(p1.pieces, 15);
    assert.ok(sent.some(m => /Coffre 1/i.test(String(m.content ?? m))));
  } finally {
    Math.random = originalRandom;
    clearAllPendingTimers();
  }
});

test('MINI-01: landing on a trap + Verte resolves the trap atomically before triggering the mini-game, and legacy season_config without miniGames loads cleanly', async () => {
  await setup({
    player: { position: 15, pieces: 12 },
    board: {
      pieges_actifs: [{ position: 17, type: 'pieces', poseur: 'p2' }],
    },
  });
  // Persist a pre-PR legacy season_config JSON lacking events.miniGames directly via raw SQL
  const legacyCfg = JSON.parse(JSON.stringify(DEFAULT_SEASON_CONFIG));
  delete legacyCfg.events.miniGames;
  await sequelize.query('UPDATE plateau SET season_config = :cfg WHERE id = 1', {
    replacements: { cfg: JSON.stringify(legacyCfg) },
  });
  const loaded = await Plateau.findByPk(1);
  assert.equal(resolveSeasonConfig(loaded).events.miniGames, true, 'legacy season_config defaults miniGames to true');

  const { move } = await turn.startTurn(actor, opts([die(2), 0.1, 0.1, 0.9, 0.5]));
  assert.equal(move.kind, 'landed');
  assert.ok(move.effects.some(e => e.kind === 'coin_trap_transfer' && e.amount === 10), 'trap resolves first');
  assert.equal(move.minigame.type, 'coffres');
  assert.equal((await Joueur.findByPk('p1')).pieces, 2, '12 - 10 stolen by trap');
  assert.equal((await Joueur.findByPk('p2')).pieces, 30, '20 + 10 received by trap owner');
  assert.deepEqual((await Plateau.findByPk(1)).pieges_actifs, [], 'trap consumed');

  // Zero-coin malus formatting uses clear wording
  const zeroMalus = minigames.resolveChestOutcome({
    chests: ['malus', 'modeste', 'tresor'], choice: 0, playerCoins: 0, inventoryLength: 0, inventoryLimit: 3, standardItems: [], random: () => 0,
  });
  const formatted = formatChestMessages('p1', zeroMalus, false);
  assert.match(formatted.privateText, /Aucune pièce à perdre/);
});

test('MINI-01 & ADM-03: /admin annuler_tour rolls back a completed or in-progress mini-game cleanly', async () => {
  await setup({ player: { position: 15, pieces: 10, inventaire: [] } });
  const { move } = await turn.startTurn(actor, opts([die(2), 0.1, 0.1, 0.9, 0.5]));
  assert.equal(move.minigame.type, 'coffres');
  const tresorIdx = move.minigame.chests.indexOf('tresor');
  await turn.chooseChest(actor, tresorIdx, opts([0.9])); // +15 coins
  assert.equal((await Joueur.findByPk('p1')).pieces, 25);

  await admin.undoTurn('p1');
  const restored = await Joueur.findByPk('p1');
  assert.equal(restored.position, 15);
  assert.equal(restored.pieces, 10);
  assert.equal(restored.action_en_attente, null);
  assert.equal(restored.a_le_droit_de_jouer, true);
});

test('MINI-02: playPushYourLuck rolls back on DB failure and enforces SATURDAY & CLOSED guards', async () => {
  await setup({
    player: {
      position: 3,
      pieces: 10,
      action_en_attente: { type: 'stop_ou_encore', case: 3, token: 'tok-p2', stage: 1, pot: 3 },
    },
  });

  Joueur.addHook('beforeUpdate', 'fail-push', () => { throw new Error('Injected push failure'); });
  try {
    await assert.rejects(turn.playPushYourLuck(actor, 'stop', 1, opts([])), /Injected push failure/);
  } finally {
    Joueur.removeHook('beforeUpdate', 'fail-push');
  }
  const intact = await Joueur.findByPk('p1');
  assert.equal(intact.pieces, 10);
  assert.equal(intact.action_en_attente.stage, 1);

  const SATURDAY = new Date('2026-10-10T12:00:00Z');
  await assert.rejects(turn.playPushYourLuck(actor, 'stop', 1, { random: seq([]), now: SATURDAY }), code('SATURDAY'));

  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  await assert.rejects(turn.playPushYourLuck(actor, 'stop', 1, opts([])), code('CLOSED'));
});

test('MINI-03: Miroir position swap during a pending mini-game keeps it playable and visible in /jouer, while /admin set_position cancels it', async () => {
  await setup({
    player: {
      position: 17,
      pieces: 10,
      action_en_attente: { type: 'stop_ou_encore', case: 17, token: 'tok-swap', stage: 1, pot: 3 },
    },
  });
  await Joueur.update(
    { a_le_droit_de_jouer: true, inventaire: ['🪞 Miroir'], position: 5 },
    { where: { discord_id: 'p2' } },
  );

  // p2 uses Miroir and swaps positions with p1 while p1's mini-game is pending
  await turn.useItem({ id: 'p2', username: 'P2' }, 'MIROIR', 0, null, opts([0]));
  const p1AfterSwap = await Joueur.findByPk('p1');
  const plateau = await Plateau.findByPk(1);
  assert.equal(p1AfterSwap.position, 5, 'p1 moved to case 5');
  assert.ok(marioInteractions.renderPending(p1AfterSwap, plateau), '/jouer still displays the active mini-game');

  // p1 can advance stage 1 -> 2 and secure stage 2 without STALE error
  const adv = await turn.playPushYourLuck(actor, 'continue', 1, opts([0.1, 0.5]));
  assert.equal(adv.resolution.status, 'advanced');
  assert.equal(adv.pending.stage, 2);

  // /admin set_position still cancels the pending mini-game (ADM-02)
  await admin.setPosition('p1', 10);
  assert.equal((await Joueur.findByPk('p1')).action_en_attente, null);
  await assert.rejects(turn.playPushYourLuck(actor, 'stop', 2, opts([])), code('STALE'));
});

test('MINI-03: dismissed ephemeral message during 60s mini-game expiry logs [WARN] without [ERROR] and carries over turn notice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: WEDNESDAY });
  await setup({ player: { position: 15, pieces: 10 } });

  const sent = [];
  const client = {
    channels: { fetch: async () => ({ send: async payload => { sent.push(payload); } }) },
    users: { fetch: async () => { throw new Error('offline'); }, cache: new Map() },
  };
  const dispatch = createDispatcher(new Collection());

  const warnings = [];
  const errors = [];
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = (...args) => warnings.push(args.join(' '));
  console.error = (...args) => errors.push(args.join(' '));

  const originalRandom = Math.random;
  // die=2 (case 17 Verte), pickGame=0.8 (stop_ou_encore), token=0.5
  const draws = [die(2), 0.8, 0.5];
  Math.random = () => (draws.length ? draws.shift() : 0.2);

  try {
    const roll = makeComponent('lancer_de', client);
    await handleInteraction(roll, dispatch);
    await drainGameQueue();

    // Simulate user dismissing the ephemeral message (10008 Unknown Message) before the 60s expiry fires
    roll.editReply = async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); };

    t.mock.timers.tick(PENDING_TIMEOUT_MS + 50);
    for (let k = 0; k < 200 && (await Joueur.findByPk('p1')).action_en_attente !== null; k++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    await drainGameQueue();

    const p1 = await Joueur.findByPk('p1');
    assert.equal(p1.action_en_attente, null);
    assert.equal(p1.pieces, 13, '10 + 3 auto-secured');
    assert.ok(sent.some(m => /3 pièces/.test(String(m.content ?? m))));
    assert.ok(warnings.some(w => /\[WARN\]/.test(w)), 'ephemeral failure logged as [WARN]');
    assert.equal(errors.length, 0, 'no [ERROR] logged when ephemeral message was dismissed');
  } finally {
    console.warn = origWarn;
    console.error = origError;
    Math.random = originalRandom;
    clearAllPendingTimers();
  }
});

test('MINI-03: expirePending and rearmTimers defer mini-games while board is locked by active enigma or Saturday', async t => {
  const SATURDAY = new Date('2026-10-10T12:00:00Z');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: WEDNESDAY });
  await setup({
    player: {
      position: 17,
      pieces: 10,
      action_en_attente: { type: 'coffres', case: 17, token: 'tok-lock', chests: ['modeste', 'tresor', 'malus'] },
    },
    board: { enigme_status: 'active' },
  });

  // Direct expirePending defers silently while enigma is active
  assert.equal(await turn.expirePending(actor, 'tok-lock', opts([0.1])), null);
  assert.equal((await Joueur.findByPk('p1')).action_en_attente.token, 'tok-lock');

  // rearmTimers does not arm a timer that would auto-expire during an active enigma
  const sent = [];
  const fakeClient = {
    channels: { fetch: async () => ({ send: async payload => { sent.push(payload); } }) },
    users: { fetch: async () => ({ username: 'Alice' }), cache: new Map() },
  };
  try {
    await marioInteractions.rearmTimers(fakeClient);
    t.mock.timers.tick(PENDING_TIMEOUT_MS + 50);
    await new Promise(resolve => setImmediate(resolve));
    await drainGameQueue();
    assert.equal((await Joueur.findByPk('p1')).action_en_attente.token, 'tok-lock', 'still pending after 60s during enigma');
    assert.equal(sent.length, 0, 'no announcement during active enigma');

    // Direct expirePending also defers on closed Saturday
    await Plateau.update({ enigme_status: 'finished' }, { where: { id: 1 } });
    assert.equal(await turn.expirePending(actor, 'tok-lock', { random: seq([0.1]), now: SATURDAY }), null);
    assert.equal((await Joueur.findByPk('p1')).action_en_attente.token, 'tok-lock');
  } finally {
    clearAllPendingTimers();
  }
});

test.after(() => sequelize.close());
