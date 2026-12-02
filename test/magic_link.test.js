const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Plateau, Joueur, MagicLinkToken } = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const {
  createMagicLinkToken,
  resolveMagicLinkToken,
  consumeMagicLinkToken,
  revokeMagicLinks,
  hashMagicToken,
  MagicLinkError,
} = require('../src/services/magic-link');
const { finishEnigmaWithDetails } = require('../src/services/enigma');
const { closeSaturdayEvent } = require('../src/services/saturday');
const { startSeason } = require('../src/services/admin');
const { endSeason } = require('../src/game/endgame');

beforeEach(async () => {
  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);
  await Plateau.create({
    id: 1,
    tour: 5,
    enigme_status: 'active',
    enigme_text: 'Enigme test',
    enigme_reponse: 'phare',
    position_etoile: 10,
    pieges_actifs: [],
    blocs_caches: {},
    mode_data: {},
  });
  await Joueur.create({ discord_id: 'u1', pieces: 10, etoiles: 1, est_fantome: false });
  await Joueur.create({ discord_id: 'ghost1', pieces: 5, etoiles: 0, est_fantome: true });
});

test('createMagicLinkToken stores only SHA-256 hash and builds public play URL', async () => {
  const now = new Date('2026-12-02T17:00:00.000Z');
  const expiresAt = new Date('2026-12-02T20:00:00.000Z');
  const created = await createMagicLinkToken({
    discordId: 'u1',
    scope: 'motus',
    targetId: 'enigma-42',
    expiresAt,
    now,
    publicBaseUrl: 'https://play.example.test/',
  });

  assert.ok(created.token.length >= 40);
  assert.equal(created.url, `https://play.example.test/play/${created.token}`);
  assert.equal(created.scope, 'motus');
  assert.equal(created.targetId, 'enigma-42');

  const stored = await MagicLinkToken.findByPk(created.id);
  assert.ok(stored);
  assert.notEqual(stored.token_hash, created.token);
  assert.equal(stored.token_hash, hashMagicToken(created.token));

  const resolved = await resolveMagicLinkToken(created.token, new Date('2026-12-02T18:00:00.000Z'));
  assert.equal(resolved.discordId, 'u1');
  assert.equal(resolved.scope, 'motus');
  assert.equal(resolved.targetId, 'enigma-42');
});

test('resolveMagicLinkToken rejects unknown, expired, revoked, used, ghost and ended-season tokens', async () => {
  const now = new Date('2026-12-02T17:00:00.000Z');
  const expiresAt = new Date('2026-12-02T20:00:00.000Z');

  await assert.rejects(
    resolveMagicLinkToken('definitely-not-a-valid-token', now),
    err => err instanceof MagicLinkError && err.code === 'INVALID' && err.statusCode === 401,
  );

  const created = await createMagicLinkToken({
    discordId: 'u1',
    scope: 'blind_test',
    targetId: 'bt-1',
    expiresAt,
    now,
  });

  await assert.rejects(
    resolveMagicLinkToken(created.token, new Date('2026-12-02T20:00:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'EXPIRED' && err.statusCode === 410 && err.scope === 'blind_test',
  );

  const consumed = await consumeMagicLinkToken(created.token, new Date('2026-12-02T18:30:00.000Z'));
  assert.equal(consumed.discordId, 'u1');

  await assert.rejects(
    resolveMagicLinkToken(created.token, new Date('2026-12-02T18:31:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'USED' && err.statusCode === 410 && err.scope === 'blind_test',
  );

  const revocable = await createMagicLinkToken({
    discordId: 'u1',
    scope: 'quiz_duel',
    targetId: 'sat-2026-12-05',
    expiresAt,
    now,
  });
  const count = await revokeMagicLinks({ scope: 'quiz_duel', targetId: 'sat-2026-12-05' }, now);
  assert.equal(count, 1);
  await assert.rejects(
    resolveMagicLinkToken(revocable.token, new Date('2026-12-02T18:00:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'REVOKED' && err.statusCode === 410 && err.scope === 'quiz_duel',
  );

  const ghostTok = await createMagicLinkToken({
    discordId: 'ghost1',
    scope: 'motus',
    targetId: 'enigma-42',
    expiresAt,
    now,
  });
  await assert.rejects(
    resolveMagicLinkToken(ghostTok.token, new Date('2026-12-02T18:00:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'GHOST' && err.statusCode === 403,
  );
});

test('finishEnigmaWithDetails revokes active enigma magic links (motus & blind_test) but preserves quiz_duel', async () => {
  const now = new Date('2026-12-02T17:00:00.000Z');
  const expiresAt = new Date('2026-12-02T23:00:00.000Z');
  const motus = await createMagicLinkToken({ discordId: 'u1', scope: 'motus', targetId: 'e1', expiresAt, now });
  const bt = await createMagicLinkToken({ discordId: 'u1', scope: 'blind_test', targetId: 'e1', expiresAt, now });
  const quiz = await createMagicLinkToken({ discordId: 'u1', scope: 'quiz_duel', targetId: 's1', expiresAt, now });

  await finishEnigmaWithDetails();

  await assert.rejects(
    resolveMagicLinkToken(motus.token, new Date('2026-12-02T18:00:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'REVOKED' && err.statusCode === 410,
  );
  await assert.rejects(
    resolveMagicLinkToken(bt.token, new Date('2026-12-02T18:00:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'REVOKED' && err.statusCode === 410,
  );
  const stillValid = await resolveMagicLinkToken(quiz.token, new Date('2026-12-02T18:00:00.000Z'));
  assert.equal(stillValid.scope, 'quiz_duel');
});

test('closeSaturdayEvent revokes quiz_duel magic links atomically', async () => {
  const now = new Date('2026-12-05T10:00:00.000Z');
  const expiresAt = new Date('2026-12-05T23:00:00.000Z');
  await Plateau.update(
    { enigme_status: 'finished', mode_data: { paris_ouverts: true } },
    { where: { id: 1 } },
  );
  const quiz = await createMagicLinkToken({ discordId: 'u1', scope: 'quiz_duel', targetId: '2026-12-05', expiresAt, now });

  await closeSaturdayEvent({ now: new Date('2026-12-05T20:00:00.000Z'), random: () => 0.1 });

  await assert.rejects(
    resolveMagicLinkToken(quiz.token, new Date('2026-12-05T20:05:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'REVOKED' && err.statusCode === 410,
  );
});

test('endSeason and startSeason revoke all magic links', async () => {
  const now = new Date('2026-12-02T17:00:00.000Z');
  const expiresAt = new Date('2026-12-03T17:00:00.000Z');
  const tok = await createMagicLinkToken({ discordId: 'u1', scope: 'motus', targetId: 'e1', expiresAt, now });

  const fakeClient = { channels: { cache: new Map(), fetch: async () => null }, users: { cache: new Map() } };
  await endSeason(fakeClient, () => 0.5, { wait: async () => {}, now });

  await assert.rejects(
    resolveMagicLinkToken(tok.token, new Date('2026-12-02T18:00:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'REVOKED' && err.statusCode === 410,
  );

  // Even after a new season starts, old tokens stay revoked
  await startSeason('mario_party', 'standard', 'night_sky', () => 0.1, 'standard', now);
  await assert.rejects(
    resolveMagicLinkToken(tok.token, new Date('2026-12-02T18:00:00.000Z')),
    err => err instanceof MagicLinkError && err.code === 'REVOKED' && err.statusCode === 410,
  );
});
