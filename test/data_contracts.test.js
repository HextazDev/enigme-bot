const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePending, parseIslandBoardData } = require('../src/domain/persisted');
const { ids, selectedValue } = require('../src/discord/custom-ids');

test('pending JSON validates mode, kind and payload without rewriting the stored format', () => {
  const mario = { type: 'boo', case: 52, token: 'choice' };
  assert.deepEqual(parsePending(mario, 'mario_party'), mario);
  const gate = { type: 'portail', case: 14, token: 'gate', target: 16 };
  assert.deepEqual(parsePending(gate, 'ile_defis'), gate);
  assert.throws(() => parsePending(mario, 'ile_defis'), /attente/);
  for (const invalid of [{}, { ...mario, type: 'unknown' }, { ...mario, token: 42 }, { ...gate, target: '16' }]) {
    assert.throws(() => parsePending(invalid, 'ile_defis'), /attente/);
  }
  assert.equal(parsePending(null, 'mario_party'), null);
});

test('old empty island data is valid, malformed known fields are rejected instead of silently erased', () => {
  assert.deepEqual(parseIslandBoardData({}), { portails_ouverts: [], cascade_desactivee: false, gagnants_dragon: [] });
  assert.throws(() => parseIslandBoardData({ portails_ouverts: [16, '17'] }), /portails/);
  assert.throws(() => parseIslandBoardData({ cascade_desactivee: 'false' }), /cascade/);
});

test('custom ids round-trip keys with underscores and accept legacy proposal suffixes', () => {
  const item = { key: 'DE_PIPE', index: 2 };
  assert.deepEqual(ids.use.decode(ids.use.encode(item)), item);
  const specialDie = { key: 'DE_0_1_2', index: 0 };
  assert.deepEqual(ids.use.decode(ids.use.encode(specialDie)), specialDie);
  assert.equal(ids.dropItem.decode(ids.dropItem.encode('tok123')), 'tok123');
  assert.throws(() => ids.dropItem.decode('drop_item_choice_bad!tok'), /Action/);
  assert.deepEqual(ids.judge.decode('reponse_good_123456_un_mot_avec_tirets'), { action: 'good', userId: '123456' });
  assert.throws(() => ids.use.decode('use_DE_PIPE_NaN'), /Action/);
  assert.throws(() => ids.adminConfirm.decode('admin_start_confirm::mario_party'), /Action/);
  assert.throws(() => selectedValue([]), /sélection/);
  assert.equal(ids.chest.decode(ids.chest.encode(0)), 0);
  assert.equal(ids.chest.decode('chest_3'), 2);
  assert.throws(() => ids.chest.decode('chest_4'), /Action/);
  assert.equal(ids.pushStop.decode(ids.pushStop.encode(2)), 2);
  assert.equal(ids.pushContinue.decode(ids.pushContinue.encode(1)), 1);
  assert.throws(() => ids.pushContinue.decode('minigame_continue_3'), /Action/);
});

test('pending JSON validates Mario mini-game and drop_item payloads strictly and rejects tampered fields', () => {
  const chests = { type: 'coffres', case: 17, token: 'tok', chests: ['tresor', 'modeste', 'malus'] };
  assert.deepEqual(parsePending(chests, 'mario_party'), chests);
  assert.throws(() => parsePending({ ...chests, chests: ['tresor', 'tresor', 'malus'] }, 'mario_party'), /Coffres/);
  assert.throws(() => parsePending({ ...chests, chests: ['tresor', 'modeste'] }, 'mario_party'), /Coffres/);
  assert.throws(() => parsePending(chests, 'ile_defis'), /attente/);

  const push1 = { type: 'stop_ou_encore', case: 3, token: 'tok', stage: 1, pot: 3 };
  const push2 = { type: 'stop_ou_encore', case: 3, token: 'tok', stage: 2, pot: 6 };
  assert.deepEqual(parsePending(push1, 'mario_party'), push1);
  assert.deepEqual(parsePending(push2, 'mario_party'), push2);
  assert.throws(() => parsePending({ ...push1, pot: 999 }, 'mario_party'), /Stop-ou-Encore/);
  assert.throws(() => parsePending({ ...push1, stage: 3, pot: 15 }, 'mario_party'), /Stop-ou-Encore/);

  const drop = { type: 'drop_item', case: 2, token: 'tok', itemKey: 'DE_0_1_2' };
  assert.deepEqual(parsePending(drop, 'mario_party'), drop);
  assert.throws(() => parsePending({ ...drop, itemKey: 'CHAMPIGNON' }, 'mario_party'), /Objet trouvé/);
  assert.throws(() => parsePending(drop, 'ile_defis'), /attente/);
});

