const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Plateau, Joueur, Enigme, SeasonArchive } = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const { withGameLock, drainGameQueue } = require('../src/game/transaction');
const { flushEndgameDelays, resetEndgameDelays, setEndgameWait } = require('../src/game/endgame');
const { createInternalApiServer } = require('../src/api/server');
const { registerPlaySessionHandler, unregisterPlaySessionHandler } = require('../src/services/magic-link');
const config = require('../src/config');

const API_SECRET = 'test-internal-api-secret-32-chars-ok';

function createFakeClient({ concepteurIds = ['designer-1'] } = {}) {
  const usersMap = new Map([
    ['u1', { id: 'u1', username: 'Lumen', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1/a.png' }],
    ['u2', { id: 'u2', username: 'Brindille', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/2/b.png' }],
    ['ghost1', { id: 'ghost1', username: 'Orage', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/3/c.png' }],
  ]);
  const guild = {
    members: {
      fetch: async id => {
        if (concepteurIds.includes(id)) {
          return {
            id,
            roles: { cache: new Map([[config.roleConcepteurEnigmeId || 'role-concepteur', { id: config.roleConcepteurEnigmeId || 'role-concepteur' }]]) },
          };
        }
        return { id, roles: { cache: new Map() } };
      },
    },
  };
  return {
    isReady: () => true,
    uptime: 3600_000,
    users: {
      cache: usersMap,
      fetch: async id => {
        const found = usersMap.get(id);
        if (!found) throw new Error('Unknown user');
        return found;
      },
    },
    guilds: {
      cache: new Map([['test-guild', guild]]),
      fetch: async () => guild,
    },
    channels: {
      cache: new Map(),
      fetch: async () => null,
    },
  };
}

let server;
let baseUrl;
let prevGuildId;
let prevConcepteurRole;
let prevMjUserId;

async function apiFetch(pathname, options = {}) {
  const { secret = API_SECRET, headers = {}, method = 'GET', body } = options;
  const reqHeaders = { ...headers };
  if (secret !== null) reqHeaders.Authorization = `Bearer ${secret}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
  return { status: res.status, headers: res.headers, json, text };
}

beforeEach(async () => {
  prevGuildId = config.guildId;
  prevConcepteurRole = config.roleConcepteurEnigmeId;
  prevMjUserId = config.mjUserId;
  config.guildId = 'test-guild';
  config.roleConcepteurEnigmeId = 'role-concepteur';
  config.mjUserId = 'test-mj';

  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);
  await Plateau.create({
    id: 1,
    tour: 12,
    enigme_status: 'active',
    enigme_text: 'Je veille toute la nuit sans fermer l’œil.',
    enigme_reponse: 'SUPER_SECRET_ANSWER_PHARE',
    enigme_indice1: 'INDICE_UN_PUBLIE',
    enigme_indice2: 'INDICE_DEUX_SECRET_NON_PUBLIE',
    enigme_indice3: 'INDICE_TROIS_SECRET_NON_PUBLIE',
    enigme_publiee: true,
    indice1_publie: true,
    indice2_publie: false,
    indice3_publie: false,
    enigme_gagnants: [{ discord_id: 'u1', pieces: 10, tranche: '17h-18h' }],
    position_etoile: 42,
    pieges_actifs: [],
    blocs_caches: { etoile: 15, pieces_20: 22 },
    game_mode: 'mario_party',
    game_variant: 'standard',
    game_map: 'night_sky',
    mode_data: {},
  });
  await Joueur.bulkCreate([
    { discord_id: 'u1', etoiles: 5, pieces: 40, position: 18, a_joue_ce_tour: true, a_le_droit_de_jouer: false, inventaire: ['🍄 Champignon'], stat_enigmes_trouvees: 7 },
    { discord_id: 'u2', etoiles: 4, pieces: 65, position: 25, a_joue_ce_tour: false, a_le_droit_de_jouer: true, inventaire: [] },
    { discord_id: 'ghost1', etoiles: 2, pieces: 12, position: 5, est_fantome: true, jours_inactifs: 3, inventaire: [] },
  ]);
  await Enigme.create({
    titre: 'Le phare secret',
    type: 'texte',
    payload: {
      enonce: 'Je veille toute la nuit.',
      indices: ['Bord de mer', 'Bateaux', 'Rayé'],
      autoValidate: true,
    },
    reponse_principale: 'SUPER_SECRET_ANSWER_PHARE',
    synonymes_acceptes: ['SECRET_SYNONYME_TOURELLE'],
    statut: 'active',
    auteur_id: 'test-mj',
  });
  await SeasonArchive.create({
    season_number: 1,
    started_at: new Date('2026-09-01T15:00:00.000Z'),
    ended_at: new Date('2026-10-01T19:00:00.000Z'),
    game_mode: 'mario_party',
    game_variant: 'standard',
    game_map: 'night_sky',
    tours_played: 30,
    winner_discord_id: 'u1',
    podium: [{ discord_id: 'u1', username: 'Lumen', rank: 1, tied: false, etoiles: 9, pieces: 44, position: 30, est_fantome: false, stats: { cases_chance: 2, cases_malchance: 1, cases_avancees: 90, enigmes_trouvees: 12, objets_utilises: 4 } }],
    rankings: [{ discord_id: 'u1', username: 'Lumen', rank: 1, tied: false, etoiles: 9, pieces: 44, position: 30, est_fantome: false, stats: { cases_chance: 2, cases_malchance: 1, cases_avancees: 90, enigmes_trouvees: 12, objets_utilises: 4 } }],
    bonus_stars: [{ id: 'genie', name: 'Étoile du Génie', desc: '12 énigmes trouvées', winners: ['u1'] }],
    config_summary: { preset: 'standard', maxTours: 30, ghostAfterDays: 3, bonusStarsCount: 2, starPrice: 20, inventoryLimit: 3 },
  });

  server = createInternalApiServer({
    secret: API_SECRET,
    client: createFakeClient(),
    now: () => new Date('2026-12-02T17:15:00.000Z'),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  config.guildId = prevGuildId;
  config.roleConcepteurEnigmeId = prevConcepteurRole;
  config.mjUserId = prevMjUserId;
  unregisterPlaySessionHandler('blind_test');
  setEndgameWait(null);
  flushEndgameDelays();
  await drainGameQueue(2000);
  resetEndgameDelays();
  if (server) {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeIdleConnections?.();
    });
    server = null;
  }
});

test('WEB-01: internal API enforces timing-safe Bearer authentication', async () => {
  const noAuth = await apiFetch('/internal/public/season', { secret: null });
  assert.equal(noAuth.status, 401);

  const wrongAuth = await apiFetch('/internal/public/season', { secret: 'wrong-secret' });
  assert.equal(wrongAuth.status, 401);

  const ok = await apiFetch('/internal/public/season');
  assert.equal(ok.status, 200);
});

test('WEB-01: public season, hall-of-fame, and player endpoints never leak secrets or unpublished hints', async () => {
  const res = await apiFetch('/internal/public/season');
  assert.equal(res.status, 200);
  assert.equal(res.json.active, true);
  assert.equal(res.json.tour, 12);
  assert.equal(res.json.rankings.length, 2);
  assert.equal(res.json.ghosts.length, 1);
  assert.equal(res.json.rankings[0].discordId, 'u1');
  assert.equal(res.json.rankings[0].username, 'Lumen');
  assert.equal(res.json.enigma.status, 'active');
  assert.deepEqual(res.json.enigma.publishedHints, [{ index: 1, text: 'INDICE_UN_PUBLIE' }]);

  // Anti-spoil guarantee across the whole payload
  assert.ok(!res.text.includes('SUPER_SECRET_ANSWER_PHARE'));
  assert.ok(!res.text.includes('SECRET_SYNONYME_TOURELLE'));
  assert.ok(!res.text.includes('INDICE_DEUX_SECRET_NON_PUBLIE'));
  assert.ok(!res.text.includes('INDICE_TROIS_SECRET_NON_PUBLIE'));
  assert.ok(!res.text.includes('blocs_caches'));

  const hof = await apiFetch('/internal/public/hall-of-fame');
  assert.equal(hof.status, 200);
  assert.equal(hof.json.totalSeasons, 1);
  assert.equal(hof.json.champions[0].discord_id, 'u1');

  const season1 = await apiFetch('/internal/public/seasons/1');
  assert.equal(season1.status, 200);
  assert.equal(season1.json.season_number, 1);

  const missingSeason = await apiFetch('/internal/public/seasons/99');
  assert.equal(missingSeason.status, 404);

  const player = await apiFetch('/internal/public/players/u1');
  assert.equal(player.status, 200);
  assert.equal(player.json.username, 'Lumen');
  assert.equal(player.json.currentSeason.rank, 1);
  assert.equal(player.json.history.length, 1);

  const missingPlayer = await apiFetch('/internal/public/players/does-not-exist');
  assert.equal(missingPlayer.status, 404);

  const malformedPath = await apiFetch('/internal/public/players/%E0%A4%A');
  assert.equal(malformedPath.status, 400);
  assert.equal(malformedPath.json.error, 'INVALID_PATH');
});

test('WEB-02: RBAC resolves roles and strictly restricts Concepteur vs MJ on admin endpoints', async () => {
  const mjRole = await apiFetch('/internal/auth/role/test-mj');
  assert.equal(mjRole.status, 200);
  assert.equal(mjRole.json.role, 'mj');

  const designerRole = await apiFetch('/internal/auth/role/designer-1');
  assert.equal(designerRole.status, 200);
  assert.equal(designerRole.json.role, 'concepteur');

  const playerRole = await apiFetch('/internal/auth/role/u1');
  assert.equal(playerRole.status, 200);
  assert.equal(playerRole.json.role, 'none');

  const designerHeaders = { 'X-Actor-Id': 'designer-1' };
  const mjHeaders = { 'X-Actor-Id': 'test-mj' };
  const randomHeaders = { 'X-Actor-Id': 'u1' };

  // Random user refused everywhere on /admin/*
  assert.equal((await apiFetch('/internal/admin/supervision', { headers: randomHeaders })).status, 403);
  assert.equal((await apiFetch('/internal/admin/enigmas', { headers: randomHeaders })).status, 403);

  // Concepteur refused on MJ-only endpoints
  assert.equal((await apiFetch('/internal/admin/supervision', { headers: designerHeaders })).status, 403);
  assert.equal((await apiFetch('/internal/admin/config', { headers: designerHeaders })).status, 403);
  assert.equal((await apiFetch('/internal/admin/saturday', { headers: designerHeaders })).status, 403);
  assert.equal((await apiFetch('/internal/admin/actions/reset-cooldown', { method: 'POST', headers: designerHeaders, body: { discordId: 'u1' } })).status, 403);

  // Concepteur CANNOT schedule a date or set statut='planifiee'
  const forbiddenSchedule = await apiFetch('/internal/admin/enigmas', {
    method: 'POST',
    headers: designerHeaders,
    body: {
      titre: 'Triche date',
      type: 'texte',
      payload: { enonce: 'Test', indices: [null, null, null], autoValidate: false },
      reponse_principale: 'abc',
      statut: 'planifiee',
      date_programmee: '2026-12-10',
    },
  });
  assert.equal(forbiddenSchedule.status, 403);

  // Concepteur CAN create a draft / en_stock, auteur_id forced to actorId
  const createdByDesigner = await apiFetch('/internal/admin/enigmas', {
    method: 'POST',
    headers: designerHeaders,
    body: {
      titre: 'Mon brouillon',
      type: 'texte',
      payload: { enonce: 'Qui suis-je ?', indices: ['i1', null, null], autoValidate: true },
      reponse_principale: 'ombre',
      synonymes_acceptes: ['une ombre'],
      statut: 'brouillon',
      auteur_id: 'spoofed-mj',
    },
  });
  assert.equal(createdByDesigner.status, 201);
  assert.equal(createdByDesigner.json.auteur_id, 'designer-1');
  assert.equal(createdByDesigner.json.date_programmee, null);

  // Concepteur only sees their own enigmas in list, never MJ's active secret enigma
  const designerList = await apiFetch('/internal/admin/enigmas', { headers: designerHeaders });
  assert.equal(designerList.status, 200);
  assert.equal(designerList.json.enigmas.length, 1);
  assert.equal(designerList.json.enigmas[0].id, createdByDesigner.json.id);
  assert.ok(!designerList.text.includes('SUPER_SECRET_ANSWER_PHARE'));

  // MJ creates an enigma and schedules it; Concepteur cannot read, edit, or delete MJ's enigma
  const mjCreated = await apiFetch('/internal/admin/enigmas', {
    method: 'POST',
    headers: mjHeaders,
    body: {
      titre: 'Énigme MJ planifiée',
      type: 'texte',
      payload: { enonce: 'Enoncé MJ', indices: ['a', 'b', 'c'], autoValidate: false },
      reponse_principale: 'soleil',
      statut: 'planifiee',
      date_programmee: '2026-12-12',
    },
  });
  assert.equal(mjCreated.status, 201);
  assert.equal(mjCreated.json.statut, 'planifiee');

  assert.equal((await apiFetch(`/internal/admin/enigmas/${mjCreated.json.id}`, { headers: designerHeaders })).status, 403);
  assert.equal((await apiFetch(`/internal/admin/enigmas/${mjCreated.json.id}`, { method: 'DELETE', headers: designerHeaders })).status, 403);

  // MJ supervision, config, and saturday work properly
  const sup = await apiFetch('/internal/admin/supervision', { headers: mjHeaders });
  assert.equal(sup.status, 200);
  assert.equal(sup.json.season.tour, 12);
  assert.equal(sup.json.players.active, 2);
  assert.equal(sup.json.players.ghosts, 1);

  const cfgPut = await apiFetch('/internal/admin/config', {
    method: 'PUT',
    headers: mjHeaders,
    body: {
      seasonConfig: { preset: 'standard', economy: { starPrice: 25 } },
    },
  });
  assert.equal(cfgPut.status, 200);
  assert.equal(cfgPut.json.seasonConfig.economy.starPrice, 25);

  // Case Événement (#75): catalog exposed to the back-office, opt-in list persisted and validated.
  const cfgGet = await apiFetch('/internal/admin/config', { headers: mjHeaders });
  assert.equal(cfgGet.status, 200);
  assert.ok(cfgGet.json.eventSpaceEffects.some(e => e.id === 'revolution' && e.tier === 'homestretch' && e.category === 'chaotic'));
  const eventPut = await apiFetch('/internal/admin/config', {
    method: 'PUT',
    headers: mjHeaders,
    body: { seasonConfig: { ...cfgPut.json.seasonConfig, eventSpace: { enabledEffects: ['revolution', 'coins_5'] } } },
  });
  assert.equal(eventPut.status, 200);
  assert.deepEqual(eventPut.json.seasonConfig.eventSpace.enabledEffects, ['coins_5', 'revolution']);
  const eventBad = await apiFetch('/internal/admin/config', {
    method: 'PUT',
    headers: mjHeaders,
    body: { seasonConfig: { ...cfgPut.json.seasonConfig, eventSpace: { enabledEffects: ['nope'] } } },
  });
  assert.equal(eventBad.status, 400);

  const satPut = await apiFetch('/internal/admin/saturday', {
    method: 'PUT',
    headers: mjHeaders,
    body: {
      rotation: ['yoshi_race'],
      eventConfigs: { yoshi_race: { mode: 'bets', freeBet: 5, maxBet: 40 } },
      override: { eventId: 'yoshi_race', config: { mode: 'event_ranking' } },
    },
  });
  assert.equal(satPut.status, 200);
  assert.equal(satPut.json.nextPlan.source, 'override');
  assert.equal(satPut.json.nextPlan.config.mode, 'event_ranking');
});

test('WEB-02: admin mutations return 409 Conflict when global game lock is busy', async () => {
  let release;
  const blocker = new Promise(resolve => { release = resolve; });
  const lockPromise = withGameLock('other-player', () => blocker);
  try {
    const res = await apiFetch('/internal/admin/config', {
      method: 'PUT',
      headers: { 'X-Actor-Id': 'test-mj' },
      body: { seasonConfig: { preset: 'turbo' } },
    });
    assert.equal(res.status, 409);
  } finally {
    release();
    await lockPromise;
  }
});

test('MAGIC-01: /internal/play endpoints create, resolve, dispatch and return 410 on expired tokens', async () => {
  registerPlaySessionHandler({
    scope: 'blind_test',
    getState: async session => ({ wordLength: 6, player: session.discordId }),
    handleAction: async (session, payload) => ({ accepted: true, guess: payload.word, player: session.discordId }),
  });

  const created = await apiFetch('/internal/play/tokens', {
    method: 'POST',
    body: {
      discordId: 'u1',
      scope: 'blind_test',
      targetId: 'enigma-99',
      expiresAt: '2026-12-02T20:00:00.000Z',
    },
  });
  assert.equal(created.status, 201);
  assert.ok(created.json.token);

  const sessionRes = await apiFetch(`/internal/play/${encodeURIComponent(created.json.token)}`);
  assert.equal(sessionRes.status, 200);
  assert.equal(sessionRes.json.session.discordId, 'u1');
  assert.equal(sessionRes.json.state.wordLength, 6);

  const actionRes = await apiFetch(`/internal/play/${encodeURIComponent(created.json.token)}/action`, {
    method: 'POST',
    body: { word: 'PHARES' },
  });
  assert.equal(actionRes.status, 200);
  assert.equal(actionRes.json.result.accepted, true);

  const badToken = await apiFetch('/internal/play/nonexistent-token');
  assert.equal(badToken.status, 401);
});

test('WEB-02: Concepteur PUT/DELETE enforces atomic ownership & status boundaries inside lock', async () => {
  const designerHeaders = { 'X-Actor-Id': 'designer-1' };
  const mjHeaders = { 'X-Actor-Id': 'test-mj' };

  const created = await apiFetch('/internal/admin/enigmas', {
    method: 'POST',
    headers: designerHeaders,
    body: {
      titre: 'Brouillon éditable',
      type: 'texte',
      payload: { enonce: 'Initial', indices: [null, null, null], autoValidate: true },
      reponse_principale: 'lune',
      statut: 'brouillon',
    },
  });
  assert.equal(created.status, 201);
  const id = created.json.id;

  // Concepteur can update own brouillon -> en_stock
  const promoted = await apiFetch(`/internal/admin/enigmas/${id}`, {
    method: 'PUT',
    headers: designerHeaders,
    body: { titre: 'En stock v2', statut: 'en_stock' },
  });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.json.statut, 'en_stock');
  assert.equal(promoted.json.titre, 'En stock v2');

  // Concepteur CANNOT delete own enigma once en_stock (brouillon only)
  const delStock = await apiFetch(`/internal/admin/enigmas/${id}`, {
    method: 'DELETE',
    headers: designerHeaders,
  });
  assert.equal(delStock.status, 403);

  // Concepteur CANNOT schedule or set statut='planifiee' via PUT
  const scheduleAttempt = await apiFetch(`/internal/admin/enigmas/${id}`, {
    method: 'PUT',
    headers: designerHeaders,
    body: { statut: 'planifiee', date_programmee: '2026-12-20' },
  });
  assert.equal(scheduleAttempt.status, 403);

  // MJ schedules the Concepteur's enigma; Concepteur can no longer edit it
  const mjScheduled = await apiFetch(`/internal/admin/enigmas/${id}`, {
    method: 'PUT',
    headers: mjHeaders,
    body: { statut: 'planifiee', date_programmee: '2026-12-20' },
  });
  assert.equal(mjScheduled.status, 200);

  const editAfterSchedule = await apiFetch(`/internal/admin/enigmas/${id}`, {
    method: 'PUT',
    headers: designerHeaders,
    body: { titre: 'Tentative tardive' },
  });
  assert.equal(editAfterSchedule.status, 403);

  // Concepteur CAN delete their own brouillon
  const draft2 = await apiFetch('/internal/admin/enigmas', {
    method: 'POST',
    headers: designerHeaders,
    body: {
      titre: 'Brouillon à supprimer',
      type: 'texte',
      payload: { enonce: 'Test', indices: [null, null, null], autoValidate: false },
      reponse_principale: 'mer',
      statut: 'brouillon',
    },
  });
  assert.equal(draft2.status, 201);
  const delDraft = await apiFetch(`/internal/admin/enigmas/${draft2.json.id}`, {
    method: 'DELETE',
    headers: designerHeaders,
  });
  assert.equal(delDraft.status, 200);
  assert.equal(delDraft.json.deleted, true);
  assert.equal(await Enigme.findByPk(draft2.json.id), null);
});

test('WEB-02: PUT /internal/admin/config and /saturday roll back atomically on partial failure', async () => {
  const mjHeaders = { 'X-Actor-Id': 'test-mj' };
  // Enigma is currently active, so modifying planning must fail and NOT persist seasonConfig
  const badCombined = await apiFetch('/internal/admin/config', {
    method: 'PUT',
    headers: mjHeaders,
    body: {
      seasonConfig: { preset: 'standard', economy: { starPrice: 35 } },
      planning: { enigma: { publishHour: 18 } },
    },
  });
  assert.equal(badCombined.status, 409);
  const plateauAfterConfig = await Plateau.findByPk(1);
  assert.notEqual(plateauAfterConfig.season_config?.economy?.starPrice, 35);

  // Invalid Saturday override must NOT persist rotation/eventConfigs changes
  const badSat = await apiFetch('/internal/admin/saturday', {
    method: 'PUT',
    headers: mjHeaders,
    body: {
      rotation: ['yoshi_race'],
      eventConfigs: { yoshi_race: { mode: 'bets', freeBet: 7, maxBet: 45 } },
      override: { eventId: 'unknown_event_id' },
    },
  });
  assert.equal(badSat.status, 400);
  const plateauAfterSat = await Plateau.findByPk(1);
  assert.notEqual(plateauAfterSat.season_config?.saturday?.eventConfigs?.yoshi_race?.freeBet, 7);
});

test('WEB-02: POST /internal/admin/actions/end-season enforces MJ role and responds without blocking on reveal delays', async () => {
  const designerRes = await apiFetch('/internal/admin/actions/end-season', {
    method: 'POST',
    headers: { 'X-Actor-Id': 'designer-1' },
    body: {},
  });
  assert.equal(designerRes.status, 403);

  // Simulate a slow bonus-star ceremony (10s) — HTTP endpoint must still return promptly (< 1s)
  setEndgameWait(() => new Promise(resolve => {
    const t = setTimeout(resolve, 10_000);
    t.unref();
  }));

  const startedAt = Date.now();
  const mjRes = await apiFetch('/internal/admin/actions/end-season', {
    method: 'POST',
    headers: { 'X-Actor-Id': 'test-mj' },
    body: {},
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(mjRes.status, 200);
  assert.equal(mjRes.json.success, true);
  assert.equal(mjRes.json.alreadyEnded, false);
  assert.ok(elapsedMs < 2000, `end-season should not block HTTP on reveal delays (took ${elapsedMs}ms)`);

  const board = await Plateau.findByPk(1);
  assert.equal(board.enigme_status, 'season_ended');
  const archives = await SeasonArchive.findAll();
  assert.equal(archives.length, 2);
});

test('WEB-01: GET /internal/public/board-image serves rendered board and 404 without board; enforces JSON size & format limits', async () => {
  const imgRes = await fetch(`${baseUrl}/internal/public/board-image`, {
    headers: { Authorization: `Bearer ${API_SECRET}` },
  });
  assert.equal(imgRes.status, 200);
  assert.match(imgRes.headers.get('content-type') || '', /^image\/(jpeg|png)/);
  const bytes = new Uint8Array(await imgRes.arrayBuffer());
  assert.ok(bytes.length > 100);

  // Oversized JSON body (> 64 KB) rejected with 413
  const bigBody = JSON.stringify({ titre: 'x'.repeat(70 * 1024) });
  const tooLarge = await fetch(`${baseUrl}/internal/admin/enigmas`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_SECRET}`,
      'X-Actor-Id': 'test-mj',
      'Content-Type': 'application/json',
    },
    body: bigBody,
  });
  assert.equal(tooLarge.status, 413);

  // Malformed JSON rejected with 400
  const invalidJson = await fetch(`${baseUrl}/internal/admin/enigmas`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_SECRET}`,
      'X-Actor-Id': 'test-mj',
      'Content-Type': 'application/json',
    },
    body: '{bad json',
  });
  assert.equal(invalidJson.status, 400);

  await Plateau.destroy({ where: {} });
  const missingBoard = await fetch(`${baseUrl}/internal/public/board-image`, {
    headers: { Authorization: `Bearer ${API_SECRET}` },
  });
  assert.equal(missingBoard.status, 404);
});

test('WEB-01: ile_defis on Sunday never reports black_market moment and derives island metadata from map cases', async () => {
  await Plateau.update(
    {
      game_mode: 'ile_defis',
      game_map: 'board_game_island',
      enigme_status: 'finished',
      mode_data: { portails_ouverts: [20], cascade_desactivee: true, gagnants_dragon: [] },
    },
    { where: { id: 1 } },
  );
  await Joueur.update({ position: 35 }, { where: { discord_id: 'u1' } });

  // Sunday 14:00 Paris time (2026-12-06 is a Sunday)
  const sundayServer = createInternalApiServer({
    secret: API_SECRET,
    client: createFakeClient(),
    now: () => new Date('2026-12-06T13:00:00.000Z'),
  });
  await new Promise(resolve => sundayServer.listen(0, '127.0.0.1', resolve));
  try {
    const port = sundayServer.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/internal/public/season`, {
      headers: { Authorization: `Bearer ${API_SECRET}` },
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.moment, 'board');
    assert.equal(json.island.totalCells, 73);
    assert.equal(json.island.portailPlageOuvert, true);
    assert.equal(json.island.portailVolcanOuvert, false);
    assert.equal(json.island.cascadeDesactivee, true);
    const u1 = json.rankings.find(r => r.discordId === 'u1');
    assert.equal(u1.zone, 'Volcan');
  } finally {
    await new Promise(resolve => {
      sundayServer.close(resolve);
      sundayServer.closeIdleConnections?.();
    });
  }
});

async function withSeasonServer(client, run, now = () => new Date('2026-12-02T17:15:00.000Z')) {
  const seasonServer = createInternalApiServer({
    secret: API_SECRET,
    client,
    now,
  });
  await new Promise(resolve => seasonServer.listen(0, '127.0.0.1', resolve));
  const port = seasonServer.address().port;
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
    const buffer = Buffer.from(await res.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buffer.toString('utf8')); } catch { /* binary */ }
    return { status: res.status, headers: res.headers, json, buffer };
  };
  try {
    await run(call);
  } finally {
    await new Promise(resolve => {
      seasonServer.close(resolve);
      seasonServer.closeIdleConnections?.();
    });
  }
}

function createAnnouncingClient() {
  const sent = [];
  const channel = { send: async payload => { sent.push(payload); return payload; } };
  const client = createFakeClient();
  client.channels = { cache: new Map(), fetch: async () => channel };
  return { client, sent };
}

test('ADM-07: GET /internal/admin/season/options lists registry modes, maps, variants, real presets and active-season lock (MJ only)', async () => {
  await withSeasonServer(createFakeClient(), async call => {
    for (const actor of ['designer-1', 'u1', null]) {
      const denied = await call('/internal/admin/season/options', { actor });
      assert.equal(denied.status, 403, `actor ${actor} must be refused`);
    }

    const res = await call('/internal/admin/season/options');
    assert.equal(res.status, 200);
    const { modes, presets, season } = res.json;
    assert.deepEqual(season, { active: true, tour: 12, maxTours: 30 });

    const mario = modes.find(m => m.id === 'mario_party');
    assert.ok(mario, 'mario_party listed from the registry');
    assert.equal(mario.name, 'Mario Party');
    assert.equal(mario.hasStars, true);
    assert.ok(mario.description.length > 0);
    assert.deepEqual(mario.variants.map(v => v.id), ['standard']);
    const nightSky = mario.maps.find(m => m.id === 'night_sky');
    assert.equal(nightSky.name, 'Night Sky');
    assert.equal(nightSky.cases, 58);

    const island = modes.find(m => m.id === 'ile_defis');
    assert.equal(island.hasStars, false);
    assert.equal(island.maps.find(m => m.id === 'board_game_island').cases, 73);

    assert.deepEqual(presets.map(p => p.id), ['standard', 'turbo', 'chaos']);
    const turbo = presets.find(p => p.id === 'turbo');
    assert.equal(turbo.config.season.maxTours, 15);
    assert.equal(typeof turbo.config.economy.starPrice, 'number');
    assert.equal(typeof turbo.config.season.ghostAfterDays, 'number');

    // No secret leaks in the options payload
    assert.doesNotMatch(JSON.stringify(res.json), /SUPER_SECRET|INDICE_DEUX|SECRET_SYNONYME/);

    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
    const ended = await call('/internal/admin/season/options');
    assert.equal(ended.json.season.active, false);
  });
});

test('ADM-07: season options keep showing the active-season lock when the stored season_config is corrupted', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const error = t.mock.method(console, 'error', () => {});
  await withSeasonServer(createFakeClient(), async call => {
    await sequelize.query("UPDATE plateau SET season_config = '{\"unknownRoot\":true}' WHERE id = 1");
    const res = await call('/internal/admin/season/options');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.season, { active: true, tour: 12, maxTours: null });
    assert.ok(res.json.modes.length > 0);
  });
  assert.ok(warn.mock.calls.some(c => /\[WARN\]/.test(String(c.arguments[0]))), 'corruption is reported as [WARN]');
  assert.equal(error.mock.calls.length, 0, 'no [ERROR] for a readable lock screen');
});

test('ADM-07: GET /internal/admin/season/maps/:mode/:map/image serves only registered map images (MJ only)', async () => {
  await withSeasonServer(createFakeClient(), async call => {
    const denied = await call('/internal/admin/season/maps/mario_party/night_sky/image', { actor: 'designer-1' });
    assert.equal(denied.status, 403);

    const ok = await call('/internal/admin/season/maps/mario_party/night_sky/image');
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /^image\//);
    assert.ok(ok.buffer.length > 1000);

    for (const path of [
      '/internal/admin/season/maps/mario_party/unknown_map/image',
      '/internal/admin/season/maps/unknown_mode/night_sky/image',
      '/internal/admin/season/maps/mario_party/..%2F..%2Fmode/image',
      '/internal/admin/season/maps/ile_defis/night_sky/image',
    ]) {
      const res = await call(path);
      assert.equal(res.status, 404, `${path} must be 404`);
    }
  });
});

test('ADM-07: POST /internal/admin/season/start refuses non-MJ, active season and invalid params; launches with the shared Discord sequence', async t => {
  const { client, sent } = createAnnouncingClient();
  const prevBoardChannel = config.boardChannelId;
  config.boardChannelId = 'board-channel';
  t.after(() => { config.boardChannelId = prevBoardChannel; });
  await withSeasonServer(client, async call => {
    const params = { modeId: 'mario_party', variantId: 'standard', mapId: 'night_sky', presetId: 'turbo' };

    const designer = await call('/internal/admin/season/start', { method: 'POST', actor: 'designer-1', body: params });
    assert.equal(designer.status, 403);

    // Season in progress: refused by the service guard, players untouched
    const active = await call('/internal/admin/season/start', { method: 'POST', body: params });
    assert.equal(active.status, 409);
    assert.equal(active.json.error, 'SEASON_ACTIVE');
    assert.equal(await Joueur.count(), 3);

    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });

    // `force` is never honoured through the web API
    const forced = await call('/internal/admin/season/start', { method: 'POST', body: { ...params, force: true } });
    assert.equal(forced.status, 400);
    assert.equal(forced.json.error, 'PARAMS');

    for (const bad of [
      { ...params, modeId: 'retired_mode' },
      { ...params, mapId: 'retired_map' },
      { ...params, variantId: 'nope' },
      { ...params, presetId: 'custom' },
      { ...params, mapId: 'board_game_island' },
      { ...params, mapId: 'constructor' },
      { ...params, variantId: '__proto__' },
      {},
    ]) {
      const res = await call('/internal/admin/season/start', { method: 'POST', body: bad });
      assert.equal(res.status, 400, `params ${JSON.stringify(bad)} must be refused`);
      assert.equal(res.json.error, 'PARAMS');
    }
    assert.equal(await Joueur.count(), 3);

    const ok = await call('/internal/admin/season/start', { method: 'POST', body: params });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.modeId, 'mario_party');
    assert.equal(ok.json.mapId, 'night_sky');
    assert.equal(ok.json.preset, 'turbo');
    assert.equal(ok.json.maxTours, 15);
    assert.equal(typeof ok.json.star, 'number');

    const board = await Plateau.findByPk(1);
    assert.equal(board.enigme_status, 'finished');
    assert.equal(board.tour, 0);
    assert.equal(board.game_map, 'night_sky');
    assert.equal(await Joueur.count(), 0);

    await drainGameQueue(2000);
    const announcement = sent.find(p => /UNE NOUVELLE SAISON COMMENCE/.test(String(p)));
    assert.ok(announcement, 'same Discord announcement as /admin start');
    assert.match(String(announcement), /Mario Party/);
    assert.match(String(announcement), /turbo/);

    // Double click: the second launch hits the active-season guard
    const again = await call('/internal/admin/season/start', { method: 'POST', body: params });
    assert.equal(again.status, 409);
    assert.equal(again.json.error, 'SEASON_ACTIVE');
  });
});

test('ADM-07: a back-office launch on Saturday 10h-21h opens the missed bets after the season announcement (background catch-up)', async t => {
  const { client, sent } = createAnnouncingClient();
  const prevBoardChannel = config.boardChannelId;
  config.boardChannelId = 'board-channel';
  t.after(() => { config.boardChannelId = prevBoardChannel; });
  const saturday = new Date('2026-10-10T10:25:00Z'); // Saturday 12:25 Paris
  await withSeasonServer(client, async call => {
    await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
    const before = sent.length;
    const ok = await call('/internal/admin/season/start', {
      method: 'POST',
      body: { modeId: 'mario_party', variantId: 'standard', mapId: 'night_sky', presetId: 'standard' },
    });
    assert.equal(ok.status, 200);
    await drainGameQueue(2000);
    const board = await Plateau.findByPk(1);
    assert.equal(board.mode_data.paris_ouverts, true, 'missed Saturday bets are opened for the new season');
    const published = sent.slice(before);
    assert.match(String(published[0]), /UNE NOUVELLE SAISON COMMENCE/);
    assert.ok(published.slice(1).some(msg => typeof msg === 'object' && msg.components), 'bet buttons posted after the announcement');
  }, () => saturday);
});
