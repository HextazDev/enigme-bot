const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Plateau, Enigme, SeasonSchedule } = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const { drainGameQueue } = require('../src/game/transaction');
const { createInternalApiServer } = require('../src/api/server');
const { SEASON_PRESETS } = require('../src/domain/season-config');
const config = require('../src/config');

const API_SECRET = 'test-internal-api-secret-32-chars-ok';
// Wednesday 2026-12-02 18:15 Paris (UTC+1).
const NOW = new Date('2026-12-02T17:15:00.000Z');
const TARGET = { modeId: 'mario_party', variantId: 'standard', mapId: 'night_sky' };
// Saturday 2026-12-05 10:00 Paris.
const STARTS_AT = '2026-12-05T10:00';
const STARTS_AT_UTC = '2026-12-05T09:00:00.000Z';

const previous = {};

function createClient() {
  const sent = [];
  const guild = {
    members: {
      fetch: async id => ({
        id,
        roles: { cache: id === 'designer-1' ? new Map([['role-concepteur', { id: 'role-concepteur' }]]) : new Map() },
      }),
    },
  };
  return {
    sent,
    isReady: () => true,
    uptime: 1000,
    users: { cache: new Map(), fetch: async () => { throw new Error('Unknown user'); } },
    guilds: { cache: new Map([['test-guild', guild]]), fetch: async () => guild },
    channels: { cache: new Map(), fetch: async id => ({ send: async msg => { sent.push({ id, msg: typeof msg === 'string' ? msg : msg.content }); } }) },
  };
}

async function withServer(run, { client = createClient(), now = NOW } = {}) {
  const server = createInternalApiServer({ secret: API_SECRET, client, now: () => now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const call = async (pathname, { method = 'GET', actor = 'test-mj', body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: {
        Authorization: `Bearer ${API_SECRET}`,
        ...(actor ? { 'X-Actor-Id': actor } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    return { status: res.status, json, text };
  };
  try {
    await run(call, client);
  } finally {
    await drainGameQueue(2000);
    await new Promise(resolve => { server.close(resolve); server.closeIdleConnections?.(); });
  }
}

beforeEach(async () => {
  for (const key of ['guildId', 'roleConcepteurEnigmeId', 'mjUserId', 'boardChannelId', 'alertChannelId']) previous[key] = config[key];
  Object.assign(config, {
    guildId: 'test-guild',
    roleConcepteurEnigmeId: 'role-concepteur',
    mjUserId: 'test-mj',
    boardChannelId: 'test-board',
    alertChannelId: 'test-alert',
  });
  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);
  // Active season, turn 12 of 30.
  await Plateau.create({ id: 1, tour: 12, enigme_status: 'finished', game_mode: 'mario_party', game_variant: 'standard', game_map: 'night_sky', mode_data: {} });
  await Enigme.create({ titre: 'Stock 1', type: 'texte', payload: { enonce: 'A', indices: ['a', 'b', 'c'], autoValidate: true }, reponse_principale: 'SECRET_REPONSE_STOCK', synonymes_acceptes: [], statut: 'en_stock', auteur_id: 'test-mj' });
  await Enigme.create({ titre: 'Brouillon', type: 'texte', payload: { enonce: 'B', indices: ['a', 'b', 'c'], autoValidate: true }, reponse_principale: 'SECRET_REPONSE_BROUILLON', synonymes_acceptes: [], statut: 'brouillon', auteur_id: 'test-mj' });
});

afterEach(() => {
  Object.assign(config, previous);
});

const scheduleBody = (overrides = {}) => ({ ...TARGET, seasonConfig: 'turbo', startsAt: STARTS_AT, ...overrides });

test('SCHED-17: season options serve the rules-editor catalog with base item prices, not the running season overrides', async () => {
  const { ITEMS } = require('../src/domain/items');
  const { EVENT_SPACE_EFFECTS } = require('../src/domain/season-config');
  const key = Object.keys(ITEMS).find(k => typeof ITEMS[k].price === 'number');
  const running = structuredClone(SEASON_PRESETS.standard);
  running.items[key] = { enabled: false, price: ITEMS[key].price + 7 };
  await Plateau.update({ season_config: running }, { where: { id: 1 } });

  await withServer(async call => {
    const options = await call('/internal/admin/season/options');
    assert.equal(options.status, 200, options.text);
    const { catalog } = options.json;
    assert.equal(catalog.items.length, Object.keys(ITEMS).length);
    const item = catalog.items.find(i => i.key === key);
    // The wizard edits a preset: its fallback price is the base one, not the running season's override.
    assert.equal(item.price, ITEMS[key].price);
    assert.equal(item.enabled, true);
    assert.deepEqual(catalog.eventSpaceEffects.map(e => e.id), EVENT_SPACE_EFFECTS.map(e => e.id));
    assert.equal((await call('/internal/admin/season/options', { actor: 'designer-1' })).status, 403);
  });
});

test('SCHED-13: every schedule route is MJ-only (Concepteur, player and anonymous refused, nothing written)', async () => {
  await withServer(async call => {
    const routes = [
      ['POST', '/internal/admin/season/schedule', scheduleBody()],
      ['PUT', '/internal/admin/season/schedule/1', { ...scheduleBody(), updatedAt: NOW.toISOString() }],
      ['DELETE', '/internal/admin/season/schedule/1', undefined],
      ['POST', '/internal/admin/season/schedule/1/ack', {}],
      ['GET', `/internal/admin/season/schedule/preview?startsAt=${STARTS_AT}`, undefined],
    ];
    for (const actor of ['designer-1', 'u1', null]) {
      for (const [method, path, body] of routes) {
        const res = await call(path, { method, actor, body });
        assert.equal(res.status, 403, `${method} ${path} must refuse ${actor}`);
      }
    }
    assert.equal(await SeasonSchedule.count(), 0);
  });
});

test('SCHED-13: POST schedule creates the pending schedule, announces it after commit and exposes it in season options', async () => {
  await withServer(async (call, client) => {
    const created = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    assert.equal(created.status, 201, created.text);
    const { schedule } = created.json;
    assert.equal(schedule.status, 'programmee');
    assert.equal(schedule.startsAt, STARTS_AT_UTC);
    assert.equal(schedule.modeId, 'mario_party');
    assert.equal(schedule.mapId, 'night_sky');
    assert.equal(schedule.seasonConfig.preset, 'turbo');
    assert.equal(schedule.seasonConfig.season.maxTours, SEASON_PRESETS.turbo.season.maxTours);
    assert.equal(typeof schedule.updatedAt, 'string');
    // Saturday 10h: no enigma that day, first one on Monday 17h.
    assert.deepEqual(schedule.preview, { firstEnigmaAt: '2026-12-07T16:00:00.000Z', firstEnigmaSameDay: false });
    assert.equal('createdBy' in schedule, false);

    await drainGameQueue(2000);
    assert.ok(client.sent.some(m => m.id === 'test-board' && /prochaine saison commence/.test(m.msg)), 'public announcement after commit');

    const options = await call('/internal/admin/season/options');
    assert.equal(options.status, 200);
    assert.equal(options.json.schedule.id, schedule.id);
    assert.equal(options.json.schedule.status, 'programmee');
    assert.equal(options.json.enigmaStock, 1, 'en_stock + planifiee only');
    assert.equal(typeof options.json.planningPreview.currentSeasonEnd, 'string');
    assert.ok(new Date(options.json.planningPreview.currentSeasonEnd) > NOW);
    // Game clock of the request (gameNow / /dev horloge), for the back-office countdown (lot C).
    assert.equal(options.json.serverTime, NOW.toISOString());
    assert.doesNotMatch(JSON.stringify(options.json), /SECRET_REPONSE/);

    const again = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody({ startsAt: '2026-12-06T10:00' }) });
    assert.equal(again.status, 409);
    assert.equal(again.json.error, 'SCHEDULE_EXISTS');
    assert.equal(await SeasonSchedule.count(), 1);
  });
});

test('SCHED-13: POST schedule validates the body strictly (whitelist, dates, DST gap, target, config)', async () => {
  await withServer(async call => {
    const cases = [
      [scheduleBody({ force: true }), 400, 'PARAMS'],
      [scheduleBody({ statut: 'lancee' }), 400, 'PARAMS'],
      [scheduleBody({ startsAt: undefined }), 400, 'PARAMS'],
      [scheduleBody({ startsAt: 'demain' }), 400, 'PARAMS'],
      [scheduleBody({ startsAt: '2027-03-28T02:30' }), 400, 'PARAMS'],
      [scheduleBody({ startsAt: '2026-12-02T18:17' }), 400, 'SCHEDULE_PAST'],
      [scheduleBody({ startsAt: '2027-04-01T10:00' }), 400, 'SCHEDULE_TOO_FAR'],
      [scheduleBody({ mapId: 'retired_map' }), 400, 'PARAMS'],
      [scheduleBody({ modeId: 42 }), 400, 'PARAMS'],
      [scheduleBody({ seasonConfig: 'custom' }), 400, null],
      [scheduleBody({ seasonConfig: { season: { maxTours: -3 } } }), 400, null],
      [scheduleBody({ seasonConfig: undefined }), 400, 'PARAMS'],
    ];
    for (const [body, status, error] of cases) {
      const res = await call('/internal/admin/season/schedule', { method: 'POST', body });
      assert.equal(res.status, status, `${JSON.stringify(body)} → ${res.text}`);
      if (error) assert.equal(res.json.error, error, JSON.stringify(body));
    }
    assert.equal(await SeasonSchedule.count(), 0);

    const custom = await call('/internal/admin/season/schedule', {
      method: 'POST',
      body: scheduleBody({ seasonConfig: { ...SEASON_PRESETS.standard, preset: 'custom', season: { ...SEASON_PRESETS.standard.season, maxTours: 12 } } }),
    });
    assert.equal(custom.status, 201, custom.text);
    assert.equal(custom.json.schedule.seasonConfig.preset, 'custom');
    assert.equal(custom.json.schedule.seasonConfig.season.maxTours, 12);
  });
});

test('SCHED-14: PUT schedule needs the version token, refuses a stale one with 409 and returns the new token', async () => {
  await withServer(async call => {
    const created = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    const { id, updatedAt } = created.json.schedule;

    const missing = await call(`/internal/admin/season/schedule/${id}`, { method: 'PUT', body: scheduleBody({ seasonConfig: 'chaos' }) });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.error, 'PARAMS');

    const ok = await call(`/internal/admin/season/schedule/${id}`, { method: 'PUT', body: { ...scheduleBody({ seasonConfig: 'chaos' }), updatedAt } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.schedule.seasonConfig.preset, 'chaos');
    assert.notEqual(ok.json.schedule.updatedAt, updatedAt);

    // Second tab still holds the first token.
    const stale = await call(`/internal/admin/season/schedule/${id}`, { method: 'PUT', body: { ...scheduleBody({ seasonConfig: 'standard' }), updatedAt } });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error, 'SCHEDULE_STALE');
    assert.equal((await SeasonSchedule.findByPk(id)).season_config.preset, 'chaos');

    const unknown = await call('/internal/admin/season/schedule/999', { method: 'PUT', body: { ...scheduleBody(), updatedAt } });
    assert.equal(unknown.status, 409);
    assert.equal(unknown.json.error, 'SCHEDULE_STALE');

    const badId = await call('/internal/admin/season/schedule/abc', { method: 'PUT', body: { ...scheduleBody(), updatedAt } });
    assert.equal(badId.status, 400);
    assert.equal(badId.json.error, 'INVALID_ID');

    const extra = await call(`/internal/admin/season/schedule/${id}`, { method: 'PUT', body: { ...scheduleBody(), updatedAt: ok.json.schedule.updatedAt, statut: 'lancee' } });
    assert.equal(extra.status, 400);
    assert.equal(extra.json.error, 'PARAMS');
  });
});

test('SCHED-14: DELETE cancels the pending schedule once (then 409), announcing it publicly', async () => {
  await withServer(async (call, client) => {
    const created = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    const { id } = created.json.schedule;
    const cancelled = await call(`/internal/admin/season/schedule/${id}`, { method: 'DELETE' });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.json.schedule.status, 'annulee');
    await drainGameQueue(2000);
    assert.ok(client.sent.some(m => /annulé/.test(m.msg)));

    const again = await call(`/internal/admin/season/schedule/${id}`, { method: 'DELETE' });
    assert.equal(again.status, 409);
    assert.equal(again.json.error, 'SCHEDULE_STALE');

    const options = await call('/internal/admin/season/options');
    assert.equal(options.json.schedule, null);
  });
});

test('SCHED-14: a failed schedule shows in options until acknowledged; acknowledging twice is refused', async () => {
  await withServer(async call => {
    const failed = await SeasonSchedule.create({
      statut: 'echouee', starts_at: new Date('2026-12-01T09:00:00Z'), ...{ game_mode: 'mario_party', game_variant: 'standard', game_map: 'night_sky' },
      season_config: { ...SEASON_PRESETS.standard, preset: 'standard' }, created_by: 'test-mj', updated_by: 'test-mj',
      failure_reason: 'SEASON_ACTIVE', created_at: NOW, updated_at: NOW,
    });
    const before = await call('/internal/admin/season/options');
    assert.equal(before.json.schedule.status, 'echouee');
    assert.equal(before.json.schedule.failureReason, 'SEASON_ACTIVE');
    assert.equal(before.json.schedule.preview, null, 'no preview for a failed schedule');

    const ack = await call(`/internal/admin/season/schedule/${failed.id}/ack`, { method: 'POST', body: {} });
    assert.equal(ack.status, 200, ack.text);
    assert.equal(typeof ack.json.schedule.acknowledgedAt, 'string');

    const after = await call('/internal/admin/season/options');
    assert.equal(after.json.schedule, null);

    const twice = await call(`/internal/admin/season/schedule/${failed.id}/ack`, { method: 'POST', body: {} });
    assert.equal(twice.status, 409);
  });
});

test('SCHED-14: a corrupted stored schedule config never breaks season options (seasonConfig: null)', async () => {
  await withServer(async call => {
    const created = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    await sequelize.query(`UPDATE saisons_programmees SET season_config = '{"unknownRoot":true}' WHERE id = ${created.json.schedule.id}`);
    const options = await call('/internal/admin/season/options');
    assert.equal(options.status, 200);
    assert.equal(options.json.schedule.id, created.json.schedule.id);
    assert.equal(options.json.schedule.seasonConfig, null);
  });
});

test('SCHED-15: GET schedule preview gives the first enigma, the overlap with the running season and the stock shortfall', async () => {
  await withServer(async call => {
    const res = await call(`/internal/admin/season/schedule/preview?startsAt=${STARTS_AT}&maxTours=15`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.startsAt, STARTS_AT_UTC);
    assert.equal(res.json.firstEnigmaAt, '2026-12-07T16:00:00.000Z');
    assert.equal(res.json.firstEnigmaSameDay, false);
    assert.equal(res.json.overlapsCurrentSeason, true, 'turn 12/30 still running on Saturday');
    assert.equal(typeof res.json.currentSeasonEnd, 'string');
    assert.equal(res.json.enigmaStock, 1);
    assert.equal(res.json.stockShort, true);

    const noTours = await call(`/internal/admin/season/schedule/preview?startsAt=${encodeURIComponent('2026-12-07T08:00:00.000Z')}`);
    assert.equal(noTours.status, 200);
    assert.equal(noTours.json.firstEnigmaSameDay, true);
    assert.equal(noTours.json.stockShort, null);

    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
    const ended = await call(`/internal/admin/season/schedule/preview?startsAt=${STARTS_AT}`);
    assert.equal(ended.json.overlapsCurrentSeason, false);
    assert.equal(ended.json.currentSeasonEnd, null);

    for (const query of ['', '?startsAt=demain', '?startsAt=2027-03-28T02:30', `?startsAt=${STARTS_AT}&maxTours=0`, `?startsAt=${STARTS_AT}&maxTours=abc`, `?startsAt=${STARTS_AT}&foo=1`]) {
      const bad = await call(`/internal/admin/season/schedule/preview${query}`);
      assert.equal(bad.status, 400, `${query} → ${bad.text}`);
      assert.equal(bad.json.error, 'PARAMS');
    }
  });
});

test('SCHED-15: the preview stock deducts the turns the running season still has to play, even without overlap', async () => {
  await withServer(async call => {
    // Turn 29/30: the running season ends on Friday, before the Saturday launch, but still consumes one enigma.
    await Plateau.update({ tour: 29 }, { where: { id: 1 } });
    for (let i = 0; i < 14; i++) {
      await Enigme.create({ titre: `Stock+${i}`, type: 'texte', payload: { enonce: 'C', indices: ['a', 'b', 'c'], autoValidate: true }, reponse_principale: `SECRET_${i}`, synonymes_acceptes: [], statut: 'en_stock', auteur_id: 'test-mj' });
    }
    const res = await call(`/internal/admin/season/schedule/preview?startsAt=${STARTS_AT}&maxTours=15`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.overlapsCurrentSeason, false);
    assert.equal(res.json.enigmaStock, 15);
    assert.equal(res.json.enigmaStockForSeason, 14);
    assert.equal(res.json.stockShort, true, '15 in stock, 1 still owed to the running season: 14 < 15');

    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
    const ended = await call(`/internal/admin/season/schedule/preview?startsAt=${STARTS_AT}&maxTours=15`);
    assert.equal(ended.json.enigmaStockForSeason, 15);
    assert.equal(ended.json.stockShort, false);
  });
});

test('SCHED-15: an unreadable planning keeps season options on screen and refuses the preview with 409 PLANNING', async () => {
  await withServer(async call => {
    const created = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    assert.equal(created.status, 201, created.text);
    await sequelize.query("UPDATE plateau SET planning = '{\"enigma\":{\"days\":[]}}' WHERE id = 1");

    const options = await call('/internal/admin/season/options');
    assert.equal(options.status, 200, options.text);
    assert.equal(options.json.season.active, true);
    assert.equal(options.json.planningPreview.currentSeasonEnd, null);
    assert.equal(options.json.schedule.id, created.json.schedule.id);
    assert.equal(options.json.schedule.preview, null);

    const preview = await call(`/internal/admin/season/schedule/preview?startsAt=${STARTS_AT}`);
    assert.equal(preview.status, 409, preview.text);
    assert.equal(preview.json.error, 'PLANNING');
  });
});

test('SCHED-13: without a Discord client the MJ can still create, move and cancel a schedule (announcement skipped)', async () => {
  await withServer(async call => {
    const created = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    assert.equal(created.status, 201, created.text);
    await drainGameQueue(2000);
    const afterCreate = await call('/internal/admin/season/options');
    assert.equal(afterCreate.json.schedule.announcedAt, null, 'unpublished announcement claim released');

    const moved = await call(`/internal/admin/season/schedule/${created.json.schedule.id}`, {
      method: 'PUT',
      body: { ...scheduleBody({ startsAt: '2026-12-06T10:00' }), updatedAt: afterCreate.json.schedule.updatedAt },
    });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.json.schedule.startsAt, '2026-12-06T09:00:00.000Z');
    // The released claim runs in the background under the global lock: let it finish (else the next call is BUSY).
    await drainGameQueue(2000);

    const cancelled = await call(`/internal/admin/season/schedule/${created.json.schedule.id}`, { method: 'DELETE' });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.json.schedule.status, 'annulee');
    assert.equal(await SeasonSchedule.count({ where: { statut: 'programmee' } }), 0);
  }, { client: null });
});

test('SCHED-05: the immediate back-office launch is refused with 409 SCHEDULE_PENDING while a schedule is pending', async () => {
  await withServer(async call => {
    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
    await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    const res = await call('/internal/admin/season/start', { method: 'POST', body: { ...TARGET, presetId: 'turbo' } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'SCHEDULE_PENDING');
    assert.equal((await Plateau.findByPk(1)).enigme_status, 'season_ended');
  });
});

test('ADM-07: the immediate back-office launch accepts a custom seasonConfig (object or builtin preset id)', async () => {
  await withServer(async call => {
    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
    const both = await call('/internal/admin/season/start', { method: 'POST', body: { ...TARGET, presetId: 'turbo', seasonConfig: 'chaos' } });
    assert.equal(both.status, 400, 'presetId and seasonConfig are exclusive');
    const res = await call('/internal/admin/season/start', {
      method: 'POST',
      body: { ...TARGET, seasonConfig: { ...SEASON_PRESETS.standard, preset: 'custom', season: { ...SEASON_PRESETS.standard.season, maxTours: 9 } } },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.preset, 'custom');
    assert.equal(res.json.maxTours, 9);
  });
});

test('SCHED-16: public season exposes nextSeason with registry names only (anti-spoil), active or not', async () => {
  await withServer(async call => {
    const none = await call('/internal/public/season', { actor: null });
    assert.equal(none.status, 200);
    assert.equal(none.json.nextSeason, null);

    await call('/internal/admin/season/schedule', {
      method: 'POST',
      body: scheduleBody({ seasonConfig: { ...SEASON_PRESETS.chaos, preset: 'custom', season: { ...SEASON_PRESETS.chaos.season, maxTours: 7 } } }),
    });
    const active = await call('/internal/public/season', { actor: null });
    assert.equal(active.json.active, true);
    assert.deepEqual(active.json.nextSeason, {
      startsAt: STARTS_AT_UTC,
      mode: { id: 'mario_party', name: 'Mario Party', emoji: active.json.nextSeason.mode.emoji },
      map: { id: 'night_sky', name: 'Night Sky' },
      rules: 'custom',
    });
    assert.doesNotMatch(JSON.stringify(active.json.nextSeason), /maxTours|economy|seasonConfig/);

    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
    const inactive = await call('/internal/public/season', { actor: null });
    assert.equal(inactive.json.active, false);
    assert.equal(inactive.json.nextSeason.rules, 'custom');

    // A stored target the tick would fail is not advertised.
    await SeasonSchedule.update({ game_map: 'retired_map' }, { where: { statut: 'programmee' } });
    const retired = await call('/internal/public/season', { actor: null });
    assert.equal(retired.json.nextSeason, null);
  });
});

test('SCHED-16: public nextSeason shows the builtin preset id and hides an unreadable config', async () => {
  await withServer(async call => {
    const created = await call('/internal/admin/season/schedule', { method: 'POST', body: scheduleBody() });
    const res = await call('/internal/public/season', { actor: null });
    assert.equal(res.json.nextSeason.rules, 'turbo');
    await sequelize.query(`UPDATE saisons_programmees SET season_config = '{"unknownRoot":true}' WHERE id = ${created.json.schedule.id}`);
    const corrupted = await call('/internal/public/season', { actor: null });
    assert.equal(corrupted.status, 200);
    assert.equal(corrupted.json.nextSeason, null);
  });
});
