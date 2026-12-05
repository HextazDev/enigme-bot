// Pure helpers of the back-office season wizard (#85, lot C), loaded straight from web/ via Node's TypeScript
// type stripping (Node >= 22.18, CI runs Node 24). The module has no runtime import, so it loads standalone.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const supported = Boolean(process.features && process.features.typescript);
// Resolved at run time (tests run from the repository root): never pulled into the bot's tsc program.
const modulePath = path.resolve(process.cwd(), 'web/src/lib/season-schedule.ts');
const lib = supported ? require(modulePath) : null;
const skip = supported ? false : 'Node sans type stripping (< 22.18)';

function baseConfig() {
  return {
    preset: 'standard',
    season: { maxTours: 30, ghostAfterDays: 3, bonusStarsCount: 2, enabledBonusStars: ['a', 'b'] },
    economy: { starPrice: 20, booStarPrice: 50, blueCoins: 3, redCoins: 3, inventoryLimit: 3, enigmaRewards: [10, 8, 6, 4] },
    items: { champi: { enabled: true } },
    events: { hiddenBlocks: true },
    saturday: { rotation: ['bets'], eventConfigs: {} },
    homestretch: { turns: 5 },
    duel: { defaultStake: 10 },
    eventSpace: { enabledEffects: ['x'] },
  };
}

test('SCHED-17: isPresetModified ignores the preset tag and detects any deep change', { skip }, () => {
  const preset = baseConfig();
  assert.equal(lib.isPresetModified({ ...structuredClone(preset), preset: 'custom' }, preset), false);
  const changed = structuredClone(preset);
  changed.economy.enigmaRewards[2] = 7;
  assert.equal(lib.isPresetModified(changed, preset), true);
  const item = structuredClone(preset);
  item.items.champi = { enabled: true, price: 5 };
  assert.equal(lib.isPresetModified(item, preset), true);
  const effects = structuredClone(preset);
  effects.eventSpace.enabledEffects = [];
  assert.equal(lib.isPresetModified(effects, preset), true);
});

test('SCHED-17: parisWallTime renders an instant as the Paris wall time of the datetime-local field', { skip }, () => {
  assert.equal(lib.parisWallTime('2026-12-05T09:00:00.000Z'), '2026-12-05T10:00', 'winter UTC+1');
  assert.equal(lib.parisWallTime('2026-07-14T20:30:00.000Z'), '2026-07-14T22:30', 'summer UTC+2');
  assert.equal(lib.parisWallTime('2026-12-31T23:15:00.000Z'), '2027-01-01T00:15', 'day and year roll over, h23');
  assert.equal(lib.parisWallTime('not a date'), '');
});

test('SCHED-17: isWallTime only accepts a minute-precision YYYY-MM-DDTHH:mm value', { skip }, () => {
  assert.equal(lib.isWallTime('2026-12-05T10:00'), true);
  for (const value of ['', '2026-12-05', '2026-12-05T10:00:00', '2026-12-05 10:00', 42, null]) {
    assert.equal(lib.isWallTime(value), false, String(value));
  }
});

test('SCHED-17: formatCountdownDays switches from days to hours to minutes and never goes negative', { skip }, () => {
  const H = 3600_000;
  assert.equal(lib.formatCountdownDays(2 * 24 * H + 14 * H + 59 * 60_000), '2 j 14 h');
  assert.equal(lib.formatCountdownDays(3 * H + 5 * 60_000), '3 h 05 min');
  assert.equal(lib.formatCountdownDays(12 * 60_000 + 30_000), '12 min 30 s');
  assert.equal(lib.formatCountdownDays(-5000), '0 min 00 s');
});

test('SCHED-17: failure and rules labels cover every reason and preset id', { skip }, () => {
  for (const reason of ['SEASON_ACTIVE', 'OVERDUE', 'INVALID_CONFIG', 'ERROR']) {
    assert.ok(lib.scheduleFailureLabel(reason).length > 10, reason);
  }
  assert.equal(lib.publicRulesLabel('custom'), 'Règles personnalisées');
  assert.equal(lib.publicRulesLabel('turbo'), 'Preset Turbo');
});

test('SCHED-17: restoreCustomConfig keeps a stored config with the template shape and drops anything else', { skip }, () => {
  const template = baseConfig();
  const stored = { ...structuredClone(template), preset: 'custom' };
  stored.economy.starPrice = 25;
  assert.deepEqual(lib.restoreCustomConfig(stored, template), stored);
  assert.equal(lib.restoreCustomConfig(null, template), null);
  assert.equal(lib.restoreCustomConfig('standard', template), null);
  assert.equal(lib.restoreCustomConfig({ ...template, extra: 1 }, template), null, 'unknown key');
  const missing = structuredClone(template);
  delete missing.duel;
  assert.equal(lib.restoreCustomConfig(missing, template), null, 'missing section (older draft)');
  assert.equal(lib.restoreCustomConfig({ ...template, economy: [] }, template), null, 'wrong type');
});

test('SCHED-17: scheduleSummary uses registry names and falls back to raw ids for a target removed by a deployment', { skip }, () => {
  const registry = {
    modes: [{ id: 'mario_party', name: 'Mario Party', emoji: '🎲', maps: [{ id: 'night_sky', name: 'Ciel nocturne', cases: 42 }], variants: [{ id: 'standard', name: 'Standard' }] }],
    presets: [{ id: 'standard', name: 'Standard', emoji: '⚖️', config: baseConfig() }],
  };
  const schedule = { modeId: 'mario_party', mapId: 'night_sky', variantId: 'standard', seasonConfig: baseConfig() };
  assert.deepEqual(lib.scheduleSummary(schedule, registry), {
    mode: '🎲 Mario Party', map: 'Ciel nocturne · 42 cases', variant: 'Standard', rules: '⚖️ Standard · 30 tours',
  });
  const custom = { ...schedule, seasonConfig: { ...baseConfig(), preset: 'custom' } };
  assert.equal(lib.scheduleSummary(custom, registry).rules, 'Règles personnalisées · 30 tours');
  assert.equal(lib.scheduleSummary({ ...schedule, seasonConfig: null }, registry).rules, 'Règles illisibles');
  const removed = lib.scheduleSummary({ ...schedule, mapId: 'old_map', variantId: 'gone' }, registry);
  assert.equal(removed.map, 'old_map');
  assert.equal(removed.variant, 'gone');
});

test('SCHED-17: restoreCustomConfig checks nested shapes, not only the top-level sections (AUD-WEB-01)', { skip }, () => {
  const template = baseConfig();
  const tampered = [
    ['eventSpace without enabledEffects', { ...structuredClone(template), eventSpace: {} }],
    ['enigmaRewards not an array', { ...structuredClone(template), economy: { ...template.economy, enigmaRewards: 5 } }],
    ['enigmaRewards holding a string', { ...structuredClone(template), economy: { ...template.economy, enigmaRewards: [10, '8', 6, 4] } }],
    ['empty season', { ...structuredClone(template), season: {} }],
    ['extra key in a fixed section', { ...structuredClone(template), duel: { ...template.duel, extra: 1 } }],
    ['item rule not an object', { ...structuredClone(template), items: { champi: true } }],
    ['saturday event config not an object', { ...structuredClone(template), saturday: { rotation: ['bets'], eventConfigs: { bets: 3 } } }],
    ['number where a boolean is expected', { ...structuredClone(template), events: { hiddenBlocks: 1 } }],
  ];
  for (const [label, raw] of tampered) assert.equal(lib.restoreCustomConfig(raw, template), null, label);

  // Dynamic maps (items, saturday.eventConfigs) may hold keys the preset does not list.
  const extended = { ...structuredClone(template), preset: 'custom' };
  extended.items.etoile = { enabled: false, price: 12 };
  extended.saturday.eventConfigs = { bets: { stake: 5 } };
  extended.eventSpace.enabledEffects = [];
  assert.deepEqual(lib.restoreCustomConfig(extended, template), extended);
});

function draftOptions() {
  return {
    modes: [
      { id: 'mario_party', name: 'Mario Party', emoji: '🎲', maps: [{ id: 'night_sky', name: 'Ciel nocturne', cases: 42 }, { id: 'beach', name: 'Plage', cases: 30 }], variants: [{ id: 'standard', name: 'Standard' }, { id: 'duo', name: 'Duo' }] },
      { id: 'ile_defis', name: 'Île', emoji: '🏝️', maps: [{ id: 'ile', name: 'Île', cases: 20 }], variants: [{ id: 'base', name: 'Base' }] },
    ],
    presets: [
      { id: 'standard', name: 'Standard', emoji: '⚖️', config: baseConfig() },
      { id: 'turbo', name: 'Turbo', emoji: '⚡', config: { ...baseConfig(), preset: 'turbo', season: { ...baseConfig().season, maxTours: 15 } } },
    ],
  };
}

test('SCHED-17: parseStoredDraft drops unknown ids, malformed fields and unreadable JSON (AUD-TEST-01)', { skip }, () => {
  const options = draftOptions();
  assert.equal(lib.parseStoredDraft(null, options), null);
  assert.equal(lib.parseStoredDraft('{not json', options), null);
  assert.equal(lib.parseStoredDraft(JSON.stringify({ modeId: 'removed_mode' }), options), null, 'mode removed by a deployment');

  const draft = lib.parseStoredDraft(JSON.stringify({
    step: 9, modeId: 'mario_party', variantId: 'gone', mapId: 'beach', presetId: 'turbo',
    customConfig: { economy: [] }, launchMode: 'schedule', startsAt: '2026-12-05 10:00', editing: { id: -1, updatedAt: 'x' },
  }), options);
  assert.deepEqual(draft, {
    step: 0, modeId: 'mario_party', variantId: 'standard', mapId: 'beach', presetId: 'turbo',
    customConfig: null, launchMode: 'schedule', startsAt: '', editing: null,
  });

  const valid = lib.parseStoredDraft(JSON.stringify({
    step: 3, modeId: 'ile_defis', presetId: 'standard', launchMode: 'now', startsAt: '2026-12-05T10:00', editing: { id: 4, updatedAt: '2026-12-01T00:00:00.000Z' },
  }), options);
  assert.equal(valid.step, 3);
  assert.equal(valid.mapId, 'ile');
  assert.equal(valid.startsAt, '2026-12-05T10:00');
  assert.deepEqual(valid.editing, { id: 4, updatedAt: '2026-12-01T00:00:00.000Z' });
});

test('SCHED-17: draftFromSchedule picks the base preset, keeps only a real customisation and reports replaced targets (AUD-WEB-02)', { skip }, () => {
  const options = draftOptions();
  const schedule = {
    id: 7, modeId: 'mario_party', mapId: 'beach', variantId: 'duo', startsAt: '2026-12-05T09:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z', seasonConfig: { ...baseConfig(), preset: 'turbo', season: { ...baseConfig().season, maxTours: 15 } },
  };
  const same = lib.draftFromSchedule(schedule, options);
  assert.equal(same.draft.presetId, 'turbo');
  assert.equal(same.draft.customConfig, null, 'identical to its preset: sent back as the preset id');
  assert.equal(same.draft.startsAt, '2026-12-05T10:00');
  assert.equal(same.draft.launchMode, 'schedule');
  assert.equal(same.draft.step, 3);
  assert.deepEqual(same.draft.editing, { id: 7, updatedAt: '2026-12-01T10:00:00.000Z' });
  assert.deepEqual(same.replaced, []);

  const customConfig = { ...baseConfig(), preset: 'custom', season: { ...baseConfig().season, maxTours: 15 } };
  customConfig.economy.starPrice = 99;
  const custom = lib.draftFromSchedule({ ...schedule, seasonConfig: customConfig }, options);
  assert.equal(custom.draft.presetId, 'turbo', 'closest preset by length');
  assert.deepEqual(custom.draft.customConfig, customConfig);

  const gone = lib.draftFromSchedule({ ...schedule, mapId: 'old_map', variantId: 'old_variant' }, options);
  assert.equal(gone.draft.mapId, 'night_sky');
  assert.equal(gone.draft.variantId, 'standard');
  assert.equal(gone.replaced.length, 2);
  assert.match(gone.replaced.join(' | '), /old_map.*Ciel nocturne/);
  assert.match(gone.replaced.join(' | '), /old_variant.*Standard/);

  const removedMode = lib.draftFromSchedule({ ...schedule, modeId: 'old_mode' }, options);
  assert.equal(removedMode.draft.modeId, 'mario_party');
  assert.match(removedMode.replaced[0], /old_mode.*Mario Party/);
});
