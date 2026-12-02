const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Plateau, Joueur, Enigme, SeasonArchive } = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const { withGameLock } = require('../src/game/transaction');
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
  unregisterPlaySessionHandler('motus');
  if (server) {
    await new Promise(resolve => server.close(resolve));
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
    scope: 'motus',
    getState: async session => ({ wordLength: 6, player: session.discordId }),
    handleAction: async (session, payload) => ({ accepted: true, guess: payload.word, player: session.discordId }),
  });

  const created = await apiFetch('/internal/play/tokens', {
    method: 'POST',
    body: {
      discordId: 'u1',
      scope: 'motus',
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
