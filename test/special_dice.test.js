const test = require('node:test');
const assert = require('node:assert/strict');
const { Joueur, Plateau, Enigme, sequelize } = require('../src/db/models');
const { ITEMS } = require('../src/domain/items');
const {
  DEFAULT_SEASON_CONFIG,
  SEASON_PRESETS,
  validateSeasonConfig,
  resolveEnabledStandardItems,
  resolveEnabledSpecialDice,
  toPersistedSeasonConfig,
} = require('../src/domain/season-config');
const { parsePending } = require('../src/domain/persisted');
const {
  SPECIAL_DICE_FACES,
  rollDice,
  rollTurnDice,
  rollEnigmaBonusDie,
} = require('../src/gamemodes/mario_party/rules');
const { prepareShop } = require('../src/gamemodes/mario_party/shop');
const { applyLanding } = require('../src/gamemodes/mario_party/landing');
const { formatDroppedItemMessages, formatLandingEvent, formatRollHeader, formatRollOutcome } = require('../src/gamemodes/mario_party/format-events');
const turn = require('../src/gamemodes/mario_party/turn');
const { interactions: marioInteractions } = require('../src/gamemodes/mario_party/discord');
const enigma = require('../src/services/enigma');
const season = require('../src/services/season');
const saturday = require('../src/services/saturday');
const adminService = require('../src/services/admin');
const { texteFormat } = require('../src/enigmas/formats/texte');
const { DEFAULT_PLANNING } = require('../src/domain/schedule');
const { ids } = require('../src/discord/custom-ids');
const { PENDING_TIMEOUT_MS, clearAllPendingTimers } = require('../src/discord/pending-timers');
const { drainGameQueue } = require('../src/game/transaction');

const code = expected => error => error.code === expected;
const WEDNESDAY_NOON = new Date('2026-10-07T10:00:00Z');
const AT_17H30 = new Date('2026-10-07T15:30:00Z');
const AT_18H30 = new Date('2026-10-07T16:30:00Z');
const AT_19H30 = new Date('2026-10-07T17:30:00Z');
const AT_20H30 = new Date('2026-10-07T18:30:00Z');

async function setupBoard({ board = {}, player = {}, others = [] } = {}) {
  await sequelize.sync({ force: true });
  const plateau = await Plateau.create({
    id: 1,
    tour: 2,
    position_etoile: 30,
    enigme_status: 'finished',
    pieges_actifs: [],
    blocs_caches: {},
    ...board,
  });
  const joueur = await Joueur.create({
    discord_id: 'p1',
    position: 1,
    pieces: 20,
    a_le_droit_de_jouer: true,
    inventaire: [],
    ...player,
  });
  for (const extra of others) {
    await Joueur.create({ pieces: 10, position: 1, inventaire: [], ...extra });
  }
  return { plateau, joueur };
}

function sequence(values) {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

test('DICE-01: catalog defines the 4 MP10 special dice as dropOnly and keeps shop & Chance pools unchanged', async () => {
  for (const key of ['DE_0_1_2', 'DE_4_5_6', 'DE_PAIR', 'DE_IMPAIR']) {
    assert.ok(ITEMS[key], `missing catalog key ${key}`);
    assert.equal(ITEMS[key].dropOnly, true);
  }
  assert.equal(DEFAULT_SEASON_CONFIG.events.specialDice, true);
  assert.equal(DEFAULT_SEASON_CONFIG.events.enigmaBonusDice, true);
  for (const presetId of ['standard', 'turbo', 'chaos']) {
    assert.equal(SEASON_PRESETS[presetId].events.specialDice, true);
    assert.equal(SEASON_PRESETS[presetId].events.enigmaBonusDice, true);
  }

  // Legacy stored JSON without the new flags remains valid and defaults to true
  const legacyCfg = validateSeasonConfig({
    preset: 'standard',
    events: { hiddenBlocks: true, saturdayBets: true, sundayBlackMarket: true, bowser: true, coupDuSort: true, miniGames: true },
  });
  assert.equal(legacyCfg.events.specialDice, true);
  assert.equal(legacyCfg.events.enigmaBonusDice, true);
  assert.equal(legacyCfg.preset, 'standard');

  // Disabling enigmaBonusDice switches preset to custom
  const customCfg = validateSeasonConfig({
    preset: 'standard',
    events: { enigmaBonusDice: false },
  });
  assert.equal(customCfg.events.enigmaBonusDice, false);
  assert.equal(customCfg.preset, 'custom');

  // Standard pool excludes dropOnly items; special dice pool contains only the 4 dice
  const standardKeys = resolveEnabledStandardItems(DEFAULT_SEASON_CONFIG).map(i => i.key);
  const specialKeys = resolveEnabledSpecialDice(DEFAULT_SEASON_CONFIG).map(i => i.key);
  assert.deepEqual(specialKeys.sort(), ['DE_0_1_2', 'DE_4_5_6', 'DE_IMPAIR', 'DE_PAIR']);
  for (const key of specialKeys) {
    assert.ok(!standardKeys.includes(key), `${key} must not enter Chance/minigame standard pool`);
  }

  // Normal and Sunday shops never offer dropOnly special dice
  const { joueur } = await setupBoard();
  for (const isSunday of [false, true]) {
    for (let s = 0; s < 50; s++) {
      joueur.boutique_du_jour = [];
      const offer = await sequelize.transaction(t => prepareShop(joueur, t, () => (s % 10) / 10, isSunday));
      for (const item of offer) {
        assert.ok(!item.dropOnly, `shop offered dropOnly item ${item.id}`);
      }
    }
  }
});

test('DICE-01: special dice faces and enigma bonus dice follow exact uniform distributions', () => {
  assert.deepEqual(SPECIAL_DICE_FACES.de_0_1_2, [0, 1, 2]);
  assert.deepEqual(SPECIAL_DICE_FACES.de_4_5_6, [4, 5, 6]);
  assert.deepEqual(SPECIAL_DICE_FACES.de_pair, [2, 4, 6, 8, 10]);
  assert.deepEqual(SPECIAL_DICE_FACES.de_impair, [1, 3, 5, 7, 9]);

  const N = 1200;
  for (const [typeDe, expectedFaces] of Object.entries(SPECIAL_DICE_FACES)) {
    const counts = new Map(expectedFaces.map(f => [f, 0]));
    for (let i = 0; i < N; i++) {
      const r = rollTurnDice(
        { type_de: typeDe, de_pipe_valeur: 0, de_limite: false, bonus_prochain_lancer: 0, de_bonus_enigme: null },
        () => i / N,
      );
      assert.ok(counts.has(r.baseRoll), `unexpected face ${r.baseRoll} for ${typeDe}`);
      assert.equal(r.total, r.baseRoll);
      assert.equal(r.bonusRoll, 0);
      assert.equal(r.state.type_de, 'normal');
      counts.set(r.baseRoll, counts.get(r.baseRoll) + 1);
    }
    const perFace = N / expectedFaces.length;
    for (const [face, count] of counts) {
      assert.equal(count, perFace, `non-uniform count for ${typeDe} face ${face}`);
    }
  }

  // Enigma bonus dice distributions
  for (const [tier, max] of [['gold', 10], ['silver', 6], ['bronze', 3]]) {
    const seen = new Set();
    for (let i = 0; i < 600; i++) {
      const val = rollEnigmaBonusDie(tier, () => i / 600);
      assert.ok(val >= 1 && val <= max, `${tier} out of range: ${val}`);
      seen.add(val);
    }
    assert.equal(seen.size, max, `${tier} did not hit all faces 1..${max}`);
  }
  let calls = 0;
  assert.equal(rollEnigmaBonusDie(null, () => { calls++; return 0.5; }), 0);
  assert.equal(calls, 0, 'null bonus die must not consume random()');
});

test('DICE-02: rollTurnDice stacks base die, de_limite cap, enigma bonus die and Champignon, then consumes all modifiers', () => {
  // Base 7 (0.6 -> 1+6=7) + Gold 8 (0.7 -> 1+7=8) = 15
  const simple = rollTurnDice(
    { type_de: 'normal', de_pipe_valeur: 0, de_limite: false, bonus_prochain_lancer: 0, de_bonus_enigme: 'gold' },
    sequence([0.6, 0.7]),
  );
  assert.equal(simple.baseRoll, 7);
  assert.equal(simple.bonusRoll, 8);
  assert.equal(simple.bonusDie, 'gold');
  assert.equal(simple.mushroomBonus, 0);
  assert.equal(simple.total, 15);
  assert.equal(simple.state.de_bonus_enigme, null);

  // Stacking: DE_4_5_6 (6) + Gold (10) + Champignon (+3) = 19
  const stacked = rollTurnDice(
    { type_de: 'de_4_5_6', de_pipe_valeur: 0, de_limite: false, bonus_prochain_lancer: 3, de_bonus_enigme: 'gold' },
    sequence([0.99, 0.99]),
  );
  assert.equal(stacked.baseRoll, 6);
  assert.equal(stacked.bonusRoll, 10);
  assert.equal(stacked.mushroomBonus, 3);
  assert.equal(stacked.total, 19);
  assert.deepEqual(stacked.state, {
    type_de: 'normal',
    de_pipe_valeur: 0,
    de_limite: false,
    bonus_prochain_lancer: 0,
    de_bonus_enigme: null,
  });

  // de_limite caps base die (10 -> 3) BEFORE Champignon (+3) and Bronze (+2) => 3 + 2 + 3 = 8
  const limited = rollTurnDice(
    { type_de: 'normal', de_pipe_valeur: 0, de_limite: true, bonus_prochain_lancer: 3, de_bonus_enigme: 'bronze' },
    sequence([0.99, 0.5]),
  );
  assert.equal(limited.baseRoll, 3);
  assert.equal(limited.limited, true);
  assert.equal(limited.bonusRoll, 2);
  assert.equal(limited.total, 8);

  // Backwards-compatible rollDice still works on special dice
  assert.equal(rollDice({ type_de: 'de_0_1_2', de_pipe_valeur: 0, de_limite: false, bonus_prochain_lancer: 0 }, () => 0).value, 0);
});

test('DICE-01: using special dice from inventory sets type_de, rejects stale slots, and rolling 0 resolves current case safely', async () => {
  await setupBoard({
    player: {
      position: 2, // case 2 is Bleue on night_sky
      pieces: 10,
      inventaire: [ITEMS.DE_0_1_2.name, ITEMS.DE_PAIR.name],
    },
  });
  const actor = { id: 'p1', username: 'P1' };

  const used = await turn.useItem(actor, 'DE_0_1_2', 0, null, { now: WEDNESDAY_NOON });
  assert.equal(used.effect.kind, 'modifier');
  assert.equal(used.effect.modifier, 'de_0_1_2');
  let p1 = await Joueur.findByPk('p1');
  assert.equal(p1.type_de, 'de_0_1_2');
  assert.deepEqual(p1.inventaire, [ITEMS.DE_PAIR.name]);
  assert.equal(p1.stat_objets_utilises, 1);

  // Stale slot check: slot 0 now holds DE_PAIR, not DE_0_1_2
  await assert.rejects(turn.useItem(actor, 'DE_0_1_2', 0, null, { now: WEDNESDAY_NOON }), code('STALE'));

  // Roll 0 with DE_0_1_2 (random=0 -> face 0, then random=0.9 -> no blue drop)
  const res = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0, 0.9]) });
  assert.equal(res.de, 0);
  assert.equal(res.roll.baseRoll, 0);
  assert.equal(res.move.kind, 'landed');
  assert.equal(res.move.walked, 0);
  assert.equal(res.move.caseArrivee.id, 2);
  p1 = await Joueur.findByPk('p1');
  assert.equal(p1.position, 2);
  assert.equal(p1.pieces, 13, 'staying on blue case 2 resolves its +3 coins');
  assert.equal(p1.type_de, 'normal');
});

test('DICE-02: Mario Party enigma awards degressive bonus die per bracket (and respects events.enigmaBonusDice toggle)', async () => {
  await setupBoard({
    board: { enigme_status: 'active', enigme_gagnants: [] },
    player: { discord_id: 'p1', pieces: 0, a_le_droit_de_jouer: false },
    others: [
      { discord_id: 'p2', pieces: 0 },
      { discord_id: 'p3', pieces: 0 },
      { discord_id: 'p4', pieces: 0 },
    ],
  });

  const v1 = await enigma.validateAnswer('p1', AT_17H30);
  const v2 = await enigma.validateAnswer('p2', AT_18H30);
  const v3 = await enigma.validateAnswer('p3', AT_19H30);
  const v4 = await enigma.validateAnswer('p4', AT_20H30);

  assert.equal(v1.marioBonusDie, 'gold');
  assert.equal(v2.marioBonusDie, 'silver');
  assert.equal(v3.marioBonusDie, 'bronze');
  assert.equal(v4.marioBonusDie, null);

  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, 'gold');
  assert.equal((await Joueur.findByPk('p2')).de_bonus_enigme, 'silver');
  assert.equal((await Joueur.findByPk('p3')).de_bonus_enigme, 'bronze');
  assert.equal((await Joueur.findByPk('p4')).de_bonus_enigme, null);

  // Closing at 21h keeps bonus dice intact and syncs any winner missing it
  await Joueur.update({ de_bonus_enigme: null }, { where: { discord_id: 'p2' } });
  const closed = await enigma.finishEnigmaWithDetails();
  assert.ok(closed);
  assert.equal((await Joueur.findByPk('p2')).de_bonus_enigme, 'silver');
  assert.equal((await Joueur.findByPk('p4')).de_bonus_enigme, null);

  // Close message mentions bonus dice for brackets 0-2 and not bracket 3
  const msg = texteFormat.close({
    enigmaId: null,
    titre: null,
    payload: null,
    reponsePrincipale: 'Soleil',
    gagnants: closed.plateau.enigme_gagnants,
    gameMode: 'mario_party',
    planning: DEFAULT_PLANNING,
    roleEnigmeId: null,
    diceLabel: enigma.diceLabel,
  });
  assert.match(msg, /<@p1>.*\+10 pièces.*Dé d'Or/);
  assert.match(msg, /<@p2>.*\+7 pièces.*Dé d'Argent/);
  assert.match(msg, /<@p3>.*\+4 pièces.*Dé de Bronze/);
  assert.doesNotMatch(msg, /<@p4>.*Dé/);

  // Toggle events.enigmaBonusDice = false disables bonus die award completely
  await setupBoard({
    board: {
      enigme_status: 'active',
      enigme_gagnants: [],
      season_config: toPersistedSeasonConfig(validateSeasonConfig({ events: { enigmaBonusDice: false } })),
    },
    player: { discord_id: 'p1', pieces: 0 },
  });
  const disabledRes = await enigma.validateAnswer('p1', AT_17H30);
  assert.equal(disabledRes.pieces, 10);
  assert.equal(disabledRes.marioBonusDie, null);
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, null);
  await enigma.finishEnigmaWithDetails();
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, null);
});

test('DICE-02: auto-validation, late validation (ENIG-02), 17h expiration, Black Market expiration, undoTurn & ile_defis isolation', async () => {
  // 1. Auto-validation grants bonus die
  await setupBoard({
    board: { enigme_status: 'active', enigme_gagnants: [] },
    player: { discord_id: 'p1', pieces: 0, a_le_droit_de_jouer: false },
  });
  const autoEnigme = await Enigme.create({
    titre: 'Auto',
    type: 'texte',
    payload: { enonce: 'Capitale ?', indices: [null, null, null], autoValidate: true },
    reponse_principale: 'Paris',
    synonymes_acceptes: [],
    statut: 'active',
  });
  await Plateau.update({ active_enigme_id: autoEnigme.id }, { where: { id: 1 } });
  const guess = await enigma.recordGuess('p1', AT_17H30, 'paris');
  assert.equal(guess.autoValidated.marioBonusDie, 'gold');
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, 'gold');

  // 2. Late validation after 21h: player who already played does NOT receive a lingering bonus die; player who hasn't played DOES
  await setupBoard({
    board: { enigme_status: 'finished', enigme_gagnants: [] },
    player: { discord_id: 'p1', pieces: 0, a_joue_ce_tour: true, a_le_droit_de_jouer: false },
    others: [{ discord_id: 'p2', pieces: 0, a_joue_ce_tour: false, a_le_droit_de_jouer: true }],
  });
  const latePlayed = await enigma.validateAnswer('p1', AT_17H30);
  const lateNotPlayed = await enigma.validateAnswer('p2', AT_17H30);
  assert.equal(latePlayed.marioBonusDie, null);
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, null);
  assert.equal(lateNotPlayed.marioBonusDie, 'gold');
  assert.equal((await Joueur.findByPk('p2')).de_bonus_enigme, 'gold');

  // 3. Roll consumes de_bonus_enigme, and undoTurn restores it
  const actor = { id: 'p2', username: 'P2' };
  const rolled = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0.2, 0.3, 0.9]) });
  assert.equal(rolled.roll.bonusDie, 'gold');
  assert.equal((await Joueur.findByPk('p2')).de_bonus_enigme, null);
  await adminService.undoTurn('p2');
  assert.equal((await Joueur.findByPk('p2')).de_bonus_enigme, 'gold');

  // 4. 17h dailyTransition expires unspent de_bonus_enigme (both with and without enigma)
  await Joueur.update({ de_bonus_enigme: 'silver', a_joue_ce_tour: false, a_le_droit_de_jouer: true }, { where: { discord_id: 'p1' } });
  await season.dailyTransition(new Date('2026-10-08T15:00:00Z'));
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, null);
  assert.equal((await Joueur.findByPk('p2')).de_bonus_enigme, null);

  // 5. Black Market opening also expires unspent de_bonus_enigme
  await Joueur.update({ de_bonus_enigme: 'bronze' }, { where: { discord_id: 'p1' } });
  await season.openBlackMarket(new Date('2026-10-11T09:00:00Z'));
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, null);

  // 6. ile_defis remains completely isolated (uses mode_data.bonus_de, leaves de_bonus_enigme null)
  await setupBoard({
    board: { game_mode: 'ile_defis', game_map: 'board_game_island', enigme_status: 'active', enigme_gagnants: [] },
    player: { discord_id: 'p1', pieces: 0 },
  });
  const ileRes = await enigma.validateAnswer('p1', AT_17H30);
  assert.equal(ileRes.ileDice, 'gold');
  assert.equal(ileRes.marioBonusDie, null);
  const pIle = await Joueur.findByPk('p1');
  assert.equal(pIle.mode_data.bonus_de, 'gold');
  assert.equal(pIle.de_bonus_enigme, null);

  // 7. Corrupted de_bonus_enigme in SQLite raises TypeError in Joueur.afterFind
  await sequelize.query("UPDATE joueurs SET de_bonus_enigme = 'diamond' WHERE discord_id = 'p1'");
  await assert.rejects(Joueur.findByPk('p1'), TypeError);
});

test('DICE-03: blue space drops a special die at 15% when inventory has space, and respects events.specialDice', async () => {
  // Position 1 + roll 1 -> case 2 (Bleue)
  await setupBoard({ player: { position: 1, pieces: 5, inventaire: [] } });
  const actor = { id: 'p1', username: 'P1' };
  // random: 0 (roll=1 -> lands on case 2 Bleue), 0.14 (< 0.15 drop!), 0.0 (picks first enabled special die = DE_0_1_2)
  const hit = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0, 0.14, 0]) });
  assert.equal(hit.move.kind, 'landed');
  assert.equal(hit.move.caseArrivee.type, 'Bleue');
  assert.equal(hit.move.dropItem, null);
  assert.ok(hit.move.effects.some(e => e.kind === 'blue_special_die'));
  const p1 = await Joueur.findByPk('p1');
  assert.equal(p1.pieces, 8);
  assert.deepEqual(p1.inventaire, [ITEMS.DE_0_1_2.name]);

  // Roll >= 0.15 -> no drop
  await setupBoard({ player: { position: 1, pieces: 5, inventaire: [] } });
  const miss = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0, 0.15]) });
  assert.equal(miss.move.kind, 'landed');
  assert.ok(!miss.move.effects.some(e => e.kind === 'blue_special_die'));
  assert.deepEqual((await Joueur.findByPk('p1')).inventaire, []);

  // events.specialDice: false -> never drops even when random < 0.15
  await setupBoard({
    board: { season_config: toPersistedSeasonConfig(validateSeasonConfig({ events: { specialDice: false } })) },
    player: { position: 1, pieces: 5, inventaire: [] },
  });
  const off = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0, 0.01]) });
  assert.equal(off.move.kind, 'landed');
  assert.deepEqual((await Joueur.findByPk('p1')).inventaire, []);
});

test('DICE-03: blue space with FULL inventory opens 4-item discard choice, supports replacement, keeping existing, timeout & STALE guards', async () => {
  const fullInv = [ITEMS.CHAMPIGNON.name, ITEMS.TUYAU.name, ITEMS.MIROIR.name];
  const actor = { id: 'p1', username: 'P1' };

  // Case A: replace slot 1 (Tuyau) with dropped die (DE_4_5_6)
  await setupBoard({ player: { position: 1, pieces: 5, inventaire: [...fullInv] } });
  // random: 0 (roll=1 -> case 2 Bleue), 0.1 (< 0.15), 0.30 (index 1 of 4 -> DE_4_5_6), 0.5 (token)
  const landed = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0, 0.1, 0.3, 0.5]) });
  assert.equal(landed.move.kind, 'landed');
  assert.ok(landed.move.dropItem, 'must create pending drop_item choice');
  assert.equal(landed.move.dropItem.type, 'drop_item');
  assert.equal(landed.move.dropItem.itemKey, 'DE_4_5_6');

  let p1 = await Joueur.findByPk('p1');
  assert.equal(p1.pieces, 8, 'blue coins awarded immediately');
  assert.deepEqual(p1.inventaire, fullInv, 'inventory unchanged until player chooses');
  assert.equal(p1.action_en_attente.type, 'drop_item');

  // Cannot start another turn or resolve while enigma is active
  await Plateau.update({ enigme_status: 'active' }, { where: { id: 1 } });
  await assert.rejects(turn.resolveDroppedItem(actor, '1', { now: WEDNESDAY_NOON }), code('LOCKED'));
  await Plateau.update({ enigme_status: 'finished' }, { where: { id: 1 } });

  // Invalid slot rejected
  await assert.rejects(turn.resolveDroppedItem(actor, '9', { now: WEDNESDAY_NOON }), code('SLOT'));

  // Replace slot 1
  const replaced = await turn.resolveDroppedItem(actor, '1', { now: WEDNESDAY_NOON });
  assert.equal(replaced.keptNew, true);
  assert.equal(replaced.discardedName, ITEMS.TUYAU.name);
  assert.equal(replaced.receivedName, ITEMS.DE_4_5_6.name);
  p1 = await Joueur.findByPk('p1');
  assert.deepEqual(p1.inventaire, [ITEMS.CHAMPIGNON.name, ITEMS.DE_4_5_6.name, ITEMS.MIROIR.name]);
  assert.equal(p1.action_en_attente, null);

  // Re-clicking is STALE
  await assert.rejects(turn.resolveDroppedItem(actor, '1', { now: WEDNESDAY_NOON }), code('STALE'));

  // Case B: discard the newly dropped die ('new')
  await setupBoard({ player: { position: 1, pieces: 5, inventaire: [...fullInv] } });
  const landed2 = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0, 0.1, 0.0, 0.5]) });
  assert.equal(landed2.move.dropItem.itemKey, 'DE_0_1_2');
  const keptOld = await turn.resolveDroppedItem(actor, 'new', { now: WEDNESDAY_NOON });
  assert.equal(keptOld.keptNew, false);
  assert.equal(keptOld.discardedName, ITEMS.DE_0_1_2.name);
  p1 = await Joueur.findByPk('p1');
  assert.deepEqual(p1.inventaire, fullInv);
  assert.equal(p1.action_en_attente, null);

  // Case C: 60s timeout discards the dropped die by default and ignores wrong token
  await setupBoard({ player: { position: 1, pieces: 5, inventaire: [...fullInv] } });
  const landed3 = await turn.startTurn(actor, { now: WEDNESDAY_NOON, random: sequence([0, 0.1, 0.8, 0.5]) });
  const token = landed3.move.dropItem.token;
  assert.equal(await turn.expirePending(actor, 'wrong-token', { now: WEDNESDAY_NOON }), null);
  const expired = await turn.expirePending(actor, token, { now: WEDNESDAY_NOON });
  assert.equal(expired.type, 'drop_item');
  assert.equal(expired.keptNew, false);
  p1 = await Joueur.findByPk('p1');
  assert.deepEqual(p1.inventaire, fullInv);
  assert.equal(p1.action_en_attente, null);

  // Pending parser validation
  const validDrop = { type: 'drop_item', case: 2, token: 'abc', itemKey: 'DE_PAIR' };
  assert.deepEqual(parsePending(validDrop, 'mario_party'), validDrop);
  assert.throws(() => parsePending({ ...validDrop, itemKey: 'CHAMPIGNON' }, 'mario_party'), TypeError);
  assert.throws(() => parsePending({ ...validDrop, itemKey: 'UNKNOWN' }, 'mario_party'), TypeError);
  assert.throws(() => parsePending(validDrop, 'ile_defis'), TypeError);
});

test('DICE-02 & DICE-03: formatting of roll breakdown, blue drop event and 4-option select menu in Discord', async () => {
  const header = formatRollHeader('p1', {
    total: 15,
    baseRoll: 7,
    bonusRoll: 8,
    bonusDie: 'gold',
    mushroomBonus: 0,
    limited: false,
    baseDieType: 'normal',
  });
  assert.equal(header, "🎲 **<@p1>** — Lancer de base : **7** | ✨ Dé d'Or : **8** ➔ Déplacement : **15** cases !");

  const withMush = formatRollHeader('p1', {
    total: 18,
    baseRoll: 7,
    bonusRoll: 8,
    bonusDie: 'gold',
    mushroomBonus: 3,
    limited: false,
    baseDieType: 'normal',
  });
  assert.match(withMush, /Lancer de base : \*\*7\*\* \| ✨ Dé d'Or : \*\*8\*\* \| 🍄 Champignon : \*\*\+3\*\* ➔ Déplacement : \*\*18\*\* cases !/);

  assert.match(
    formatLandingEvent({ kind: 'blue_special_die', actorName: 'Alice', item: ITEMS.DE_0_1_2.name }),
    /Alice.*Dé 0-1-2/,
  );

  // renderPending renders a StringSelectMenu with 4 options (3 inventory items + dropped special die)
  const fullInv = [ITEMS.CHAMPIGNON.name, ITEMS.TUYAU.name, ITEMS.MIROIR.name];
  const { plateau, joueur } = await setupBoard({
    player: {
      position: 2,
      inventaire: fullInv,
      action_en_attente: { type: 'drop_item', case: 2, token: 'tok', itemKey: 'DE_IMPAIR' },
    },
  });
  const prompt = marioInteractions.renderPending(joueur, plateau);
  assert.ok(prompt);
  assert.equal(prompt.components.length, 1);
  const menu = prompt.components[0].toJSON().components[0];
  assert.equal(menu.custom_id, ids.dropItem.encode('tok'));
  assert.equal(menu.options.length, 4);
  assert.deepEqual(menu.options.map(o => o.value), ['0', '1', '2', 'new']);

  // PARITY-00: calling applyLanding directly without allowSpecialDiceDrop does not drop special dice
  await setupBoard({ player: { position: 2, pieces: 2, inventaire: [] } });
  const p = await Joueur.findByPk('p1');
  const b = await Plateau.findByPk(1);
  const events = await sequelize.transaction(t => applyLanding({
    joueur: p,
    plateau: b,
    caseArrivee: { id: 2, type: 'Bleue', x: 0, y: 0, name: 'Bleue', next: [3] },
    actor: { id: 'p1', username: 'P1' },
    trap: null,
    chooseStar: async () => 5,
    random: () => 0,
  }, t));
  assert.deepEqual(events, [{ kind: 'blue_coins', actorName: 'P1', amount: 3, playerCoins: 5 }]);
  assert.deepEqual((await Joueur.findByPk('p1')).inventaire, []);
});

test('DICE-02: adminService.updateSeasonEvents toggles enigmaBonusDice & specialDice atomically', async () => {
  await setupBoard();
  const updated = await adminService.updateSeasonEvents({ enigmaBonusDice: false, specialDice: false });
  assert.equal(updated.events.enigmaBonusDice, false);
  assert.equal(updated.events.specialDice, false);
  assert.equal(updated.preset, 'custom');
  const board = await Plateau.findByPk(1);
  assert.equal(board.season_config.events.enigmaBonusDice, false);
  assert.equal(board.season_config.events.specialDice, false);
});

test('DICE-02 & DICE-03: custom planning brackets, /admin give special die, DB rollback, /admin config events & Discord security boundaries', async t => {
  const { handleInteraction } = require('../src/discord/interaction');
  const { createDispatcher } = require('../src/discord/router');
  const adminCommand = require('../src/commands/admin');
  const { Collection } = require('discord.js');
  const { toPersistedPlanning, validatePlanning } = require('../src/domain/schedule');

  // 1. Custom planning: enigma 14h-18h (hints +1, +2, +3)
  const customPlanning = validatePlanning({
    enigma: { days: [1, 2, 3, 4, 5], reminderHour: 12, publishHour: 14, hintOffsets: [1, 2, 3], closeHour: 18 },
  });
  await setupBoard({
    board: { enigme_status: 'active', enigme_gagnants: [], planning: toPersistedPlanning(customPlanning) },
    player: { discord_id: 'p1', pieces: 0 },
    others: [{ discord_id: 'p2', pieces: 0 }],
  });
  // 14h30 Paris (UTC+2 -> 12:30Z) -> gold; 17h30 Paris (UTC+2 -> 15:30Z) -> bracket 3 -> null
  const customGold = await enigma.validateAnswer('p1', new Date('2026-10-07T12:30:00Z'));
  const customNone = await enigma.validateAnswer('p2', new Date('2026-10-07T15:30:00Z'));
  assert.equal(customGold.marioBonusDie, 'gold');
  assert.equal(customNone.marioBonusDie, null);

  // 2. /admin give works with dropOnly special dice
  await adminService.giveItem('p1', ITEMS.DE_PAIR.name);
  assert.deepEqual((await Joueur.findByPk('p1')).inventaire, [ITEMS.DE_PAIR.name]);

  // 3. DB failure inside resolveDroppedItem rolls back inventory and pending action atomically
  const fullInv = [ITEMS.CHAMPIGNON.name, ITEMS.TUYAU.name, ITEMS.MIROIR.name];
  await setupBoard({
    player: {
      position: 2,
      inventaire: [...fullInv],
      action_en_attente: { type: 'drop_item', case: 2, token: 'tok-rb', itemKey: 'DE_4_5_6' },
    },
  });
  Joueur.addHook('beforeUpdate', 'fail-drop-item', () => { throw new Error('Injected drop failure'); });
  try {
    await assert.rejects(turn.resolveDroppedItem({ id: 'p1', username: 'P1' }, '0', { now: WEDNESDAY_NOON }, 'tok-rb'), /Injected/);
  } finally {
    Joueur.removeHook('beforeUpdate', 'fail-drop-item');
  }
  const intact = await Joueur.findByPk('p1');
  assert.deepEqual(intact.inventaire, fullInv);
  assert.equal(intact.action_en_attente.token, 'tok-rb');

  // 4. Discord boundary: non-owner rejected (DISC-04), wrong token rejected (STALE), owner succeeds.
  // The handlers read gameNow(): pin the clock on a weekday, the board is closed on Saturday (bets).
  t.mock.timers.enable({ apis: ['Date'], now: WEDNESDAY_NOON });
  const announcements = [];
  const client = {
    channels: {
      cache: new Map([['test-board', { id: 'test-board', send: async msg => { announcements.push(msg); } }]]),
      fetch: async id => (id === 'test-board' ? { id, send: async msg => { announcements.push(msg); } } : null),
    },
    users: { fetch: async id => ({ id, username: id }) },
  };
  const commands = new Collection([['admin', adminCommand]]);
  const dispatch = createDispatcher(commands);

  const makeSelect = (userId, ownerId, customId, value) => {
    const replies = [];
    const edits = [];
    return {
      replies,
      edits,
      interaction: {
        user: { id: userId, username: userId },
        customId,
        values: [value],
        deferred: false,
        replied: false,
        client,
        message: { interactionMetadata: { user: { id: ownerId } } },
        isRepliable: () => true,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        isMessageComponent: () => true,
        isButton: () => false,
        isStringSelectMenu: () => true,
        deferUpdate: async function () { this.deferred = true; },
        reply: async function (p) { this.replied = true; replies.push(p); },
        followUp: async function (p) { replies.push(p); },
        editReply: async function (p) { edits.push(p); },
      },
    };
  };

  // Non-owner blocked fail-closed (DISC-04)
  const intruder = makeSelect('p2', 'p1', ids.dropItem.encode('tok-rb'), '0');
  await handleInteraction(intruder.interaction, dispatch);
  assert.match(intruder.replies[0].content, /pas pour toi|ne t'appartient|interagir/i);
  assert.equal((await Joueur.findByPk('p1')).action_en_attente.token, 'tok-rb');

  // Wrong token rejected with STALE
  const stale = makeSelect('p1', 'p1', ids.dropItem.encode('wrong-tok'), '0');
  await handleInteraction(stale.interaction, dispatch);
  assert.match(stale.replies[0].content, /actualité|expiré/i);

  // Valid owner selection replaces slot 0
  const valid = makeSelect('p1', 'p1', ids.dropItem.encode('tok-rb'), '0');
  await handleInteraction(valid.interaction, dispatch);
  const after = await Joueur.findByPk('p1');
  assert.deepEqual(after.inventaire, [ITEMS.DE_4_5_6.name, ITEMS.TUYAU.name, ITEMS.MIROIR.name]);
  assert.equal(after.action_en_attente, null);
  assert.ok(announcements.some(msg => String(msg).includes(ITEMS.DE_4_5_6.name)));

  // 5. /admin config events: non-MJ refused (DISC-05), MJ succeeds
  const makeAdminCmd = (userId, bools) => {
    const replies = [];
    const edits = [];
    return {
      replies,
      edits,
      interaction: {
        user: { id: userId, username: userId },
        commandName: 'admin',
        deferred: false,
        replied: false,
        client,
        options: {
          getSubcommandGroup: () => 'config',
          getSubcommand: () => 'events',
          getBoolean: name => (Object.hasOwn(bools, name) ? bools[name] : null),
        },
        isRepliable: () => true,
        isChatInputCommand: () => true,
        isModalSubmit: () => false,
        isMessageComponent: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        deferReply: async function () { this.deferred = true; },
        reply: async function (p) { this.replied = true; replies.push(p); },
        followUp: async function (p) { replies.push(p); },
        editReply: async function (p) { edits.push(p); },
      },
    };
  };

  const nonMj = makeAdminCmd('p1', { de_bonus_enigme: false });
  await handleInteraction(nonMj.interaction, dispatch);
  assert.match(nonMj.replies[0].content, /Maître du Jeu|réservé|autoris/i);
  assert.equal((await Plateau.findByPk(1)).season_config, null);

  const mjEmpty = makeAdminCmd('test-mj', {});
  await handleInteraction(mjEmpty.interaction, dispatch);
  assert.match(mjEmpty.replies[0].content, /au moins une option/i);

  const mjOk = makeAdminCmd('test-mj', { de_bonus_enigme: false, des_speciaux: true });
  await handleInteraction(mjOk.interaction, dispatch);
  assert.match(mjOk.edits[0].content, /Options d'événements mises à jour/);
  assert.equal((await Plateau.findByPk(1)).season_config.events.enigmaBonusDice, false);
  assert.equal((await Plateau.findByPk(1)).season_config.events.specialDice, true);
});

test('DICE-02 (review hardening): Saturday opening expires de_bonus_enigme, active-enigma/mode event toggles are rejected, and late/ghost/sync edge cases hold', async () => {
  // 1. Saturday 10h opening closes Friday turn and expires de_bonus_enigme even when sundayBlackMarket is disabled
  await setupBoard({
    board: {
      tour: 3,
      enigme_status: 'finished',
      season_config: toPersistedSeasonConfig(validateSeasonConfig({ events: { sundayBlackMarket: false } })),
    },
    player: { discord_id: 'p1', a_le_droit_de_jouer: true, de_bonus_enigme: 'gold' },
  });
  const satOpen = await saturday.openSaturdayEvent({ now: new Date('2026-10-10T08:05:00Z') }); // Saturday 10h05 Paris
  assert.equal(satOpen.opened, true);
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, null);
  assert.equal((await Joueur.findByPk('p1')).a_le_droit_de_jouer, false);

  // Toggling saturdayBets while a Saturday event is open is refused (BETS_OPEN)
  await assert.rejects(adminService.updateSeasonEvents({ saturdayBets: false }), code('BETS_OPEN'));

  // 2. Toggling enigmaBonusDice while an enigma is active is refused (ACTIVE)
  await setupBoard({
    board: { enigme_status: 'active', enigme_gagnants: [{ discord_id: 'p1', pieces: 10, tranche: '17h-18h' }] },
    player: { discord_id: 'p1', de_bonus_enigme: null },
  });
  await assert.rejects(adminService.updateSeasonEvents({ enigmaBonusDice: false }), code('ACTIVE'));
  // Other non-enigma flags can still be toggled
  await adminService.updateSeasonEvents({ bowser: false });
  assert.equal((await Plateau.findByPk(1)).season_config.events.bowser, false);

  // finishEnigmaWithDetails syncs missing winner.bonus_de into plateau.enigme_gagnants and uses unified label in closeTexte
  const finished = await enigma.finishEnigmaWithDetails();
  assert.ok(finished);
  assert.equal(finished.plateau.enigme_gagnants[0].bonus_de, 'gold');
  assert.equal((await Joueur.findByPk('p1')).de_bonus_enigme, 'gold');
  const closeMsg = texteFormat.close({
    enigmaId: null,
    titre: null,
    payload: null,
    reponsePrincipale: 'Soleil',
    gagnants: finished.plateau.enigme_gagnants,
    gameMode: 'mario_party',
    planning: DEFAULT_PLANNING,
    roleEnigmeId: null,
    diceLabel: enigma.diceLabel,
  });
  assert.match(closeMsg, /Dé d'Or ✨ \(1-10\)/);

  // 3. Toggling Mario Party events on ile_defis is refused (MODE)
  await setupBoard({ board: { game_mode: 'ile_defis', game_map: 'board_game_island' } });
  await assert.rejects(adminService.updateSeasonEvents({ enigmaBonusDice: false }), code('MODE'));

  // 4. Late validation on ghost, disallowed, or unregistered player never grants or announces marioBonusDie
  await setupBoard({
    board: { enigme_status: 'finished', enigme_gagnants: [] },
    player: { discord_id: 'ghost1', est_fantome: true, a_le_droit_de_jouer: false, a_joue_ce_tour: false },
    others: [{ discord_id: 'disallowed', est_fantome: false, a_le_droit_de_jouer: false, a_joue_ce_tour: false }],
  });
  const lateGhost = await enigma.validateAnswer('ghost1', AT_17H30);
  const lateDisallowed = await enigma.validateAnswer('disallowed', AT_17H30);
  const lateMissing = await enigma.validateAnswer('never-joined', AT_17H30);
  assert.equal(lateGhost.marioBonusDie, null);
  assert.equal(lateDisallowed.marioBonusDie, null);
  assert.equal(lateMissing.marioBonusDie, null);
  assert.equal((await Joueur.findByPk('ghost1')).de_bonus_enigme, null);
  assert.equal((await Joueur.findByPk('disallowed')).de_bonus_enigme, null);
});

test('DICE-03 (review hardening): ghost guard, freed-slot keep option, roll formatting without "! et", and rearmTimers / locked expiry for drop_item', async t => {
  // 1. Format checks: no '! et atterrit', clear Mushroom + special die breakdown, and capped indicator
  const bonusHeader = formatRollHeader('p1', {
    total: 11,
    baseRoll: 3,
    bonusRoll: 8,
    bonusDie: 'gold',
    mushroomBonus: 0,
    limited: true,
    baseDieType: 'normal',
  });
  assert.match(bonusHeader, /plafonné à 3/);
  const fullBonusAnnouncement = formatRollOutcome(bonusHeader, 'atterrit sur la case **12 (Bleue)** !');
  assert.doesNotMatch(fullBonusAnnouncement, /! et /);
  assert.match(fullBonusAnnouncement, /\n➡️ Atterrit sur la case \*\*12 \(Bleue\)\*\* !$/);

  const specialWithMush = formatRollHeader('p1', {
    total: 5,
    baseRoll: 2,
    bonusRoll: 0,
    bonusDie: null,
    mushroomBonus: 3,
    limited: false,
    baseDieType: 'de_0_1_2',
  });
  assert.match(specialWithMush, /\*\*2\*\* \+ \*\*3\*\* 🍄.*avance de \*\*5\*\* cases/);
  assert.match(formatRollOutcome(specialWithMush, 'atterrit sur la case **6 (Bleue)** !'), /5\*\* cases et atterrit/);

  // 2. Ghost cannot resolve drop_item (GHOST)
  await setupBoard({
    player: {
      position: 2,
      est_fantome: true,
      inventaire: [ITEMS.CHAMPIGNON.name, ITEMS.TUYAU.name, ITEMS.MIROIR.name],
      action_en_attente: { type: 'drop_item', case: 2, token: 'tok-ghost', itemKey: 'DE_0_1_2' },
    },
  });
  await assert.rejects(
    turn.resolveDroppedItem({ id: 'p1', username: 'P1' }, '0', { now: WEDNESDAY_NOON }, 'tok-ghost'),
    code('GHOST'),
  );

  // 3. Freed-slot 'keep' option works when inventory has space and refuses with FULL when full
  await setupBoard({
    player: {
      position: 2,
      inventaire: [ITEMS.CHAMPIGNON.name, ITEMS.TUYAU.name, ITEMS.MIROIR.name],
      action_en_attente: { type: 'drop_item', case: 2, token: 'tok-keep', itemKey: 'DE_IMPAIR' },
    },
  });
  await assert.rejects(
    turn.resolveDroppedItem({ id: 'p1', username: 'P1' }, 'keep', { now: WEDNESDAY_NOON }, 'tok-keep'),
    code('FULL'),
  );
  // Admin frees a slot -> prompt offers 'keep' and resolveDroppedItem('keep') appends the die without discarding
  await adminService.removeItem('p1', ITEMS.MIROIR.name);
  const pFree = await Joueur.findByPk('p1');
  const bFree = await Plateau.findByPk(1);
  const promptFree = marioInteractions.renderPending(pFree, bFree);
  const menuFree = promptFree.components[0].toJSON().components[0];
  assert.equal(menuFree.options[0].value, 'keep');

  const kept = await turn.resolveDroppedItem({ id: 'p1', username: 'P1' }, 'keep', { now: WEDNESDAY_NOON }, 'tok-keep');
  assert.equal(kept.keptNew, true);
  assert.equal(kept.discardedName, null);
  assert.equal(kept.receivedName, ITEMS.DE_IMPAIR.name);
  assert.deepEqual((await Joueur.findByPk('p1')).inventaire, [ITEMS.CHAMPIGNON.name, ITEMS.TUYAU.name, ITEMS.DE_IMPAIR.name]);
  const keptMsgs = formatDroppedItemMessages('p1', kept, false);
  assert.match(keptMsgs.privateText, /récupéré/);
  assert.doesNotMatch(keptMsgs.privateText, /jeté/);

  // 4. expirePending defers drop_item while enigma is active or Saturday is closed; rearmTimers skips locked board and expires when open
  const fullInv = [ITEMS.CHAMPIGNON.name, ITEMS.TUYAU.name, ITEMS.MIROIR.name];
  await setupBoard({
    board: { enigme_status: 'active' },
    player: {
      position: 2,
      inventaire: [...fullInv],
      action_en_attente: { type: 'drop_item', case: 2, token: 'tok-lock', itemKey: 'DE_PAIR' },
    },
  });
  assert.equal(await turn.expirePending({ id: 'p1', username: 'P1' }, 'tok-lock', { now: WEDNESDAY_NOON }), null);
  assert.equal((await Joueur.findByPk('p1')).action_en_attente.token, 'tok-lock');

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: WEDNESDAY_NOON });
  const sent = [];
  const fakeClient = {
    channels: { fetch: async () => ({ send: async payload => { sent.push(payload); } }) },
    users: { fetch: async () => ({ username: 'Alice' }), cache: new Map() },
  };
  try {
    // Locked board: rearmTimers does NOT arm a timer
    await marioInteractions.rearmTimers(fakeClient);
    t.mock.timers.tick(PENDING_TIMEOUT_MS + 50);
    await drainGameQueue();
    assert.equal((await Joueur.findByPk('p1')).action_en_attente.token, 'tok-lock');

    // Open board: rearmTimers arms the timer and timeout discards the found die cleanly
    await Plateau.update({ enigme_status: 'finished' }, { where: { id: 1 } });
    await marioInteractions.rearmTimers(fakeClient);
    t.mock.timers.tick(PENDING_TIMEOUT_MS + 50);
    for (let k = 0; k < 200 && (await Joueur.findByPk('p1')).action_en_attente !== null; k++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    await drainGameQueue();
    const afterTimeout = await Joueur.findByPk('p1');
    assert.equal(afterTimeout.action_en_attente, null);
    assert.deepEqual(afterTimeout.inventaire, fullInv);
    assert.ok(sent.some(m => String(m.content ?? m).includes(ITEMS.DE_PAIR.name)));
  } finally {
    clearAllPendingTimers();
  }
});

test.after(async () => {
  clearAllPendingTimers();
  await sequelize.close();
});
