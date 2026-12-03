const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MEDIA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'enigme-media-api-'));
process.env.DATA_DIR = MEDIA_DATA_DIR;

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Plateau, Enigme } = require('../src/db/models');
const { withGameLock } = require('../src/game/transaction');
const { createCanvas } = require('canvas');
const { migrate } = require('../src/db/migrations');
const { createInternalApiServer } = require('../src/api/server');
const config = require('../src/config');

const API_SECRET = 'test-internal-api-secret-32-chars-ok';
let server;
let baseUrl;
const saved = {};

function fakeClient() {
  const guild = {
    members: {
      fetch: async id => ({
        id,
        roles: { cache: new Map(id.startsWith('designer') ? [['role-concepteur', { id: 'role-concepteur' }]] : []) },
      }),
    },
  };
  return {
    isReady: () => true,
    users: { cache: new Map(), fetch: async () => { throw new Error('Unknown user'); } },
    guilds: { cache: new Map([['test-guild', guild]]), fetch: async () => guild },
    channels: { cache: new Map(), fetch: async () => null },
  };
}

function png(color = '#ff0000') {
  const canvas = createCanvas(20, 20);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 20, 20);
  return canvas.toBuffer('image/png');
}

async function upload(actor, body, contentType = 'image/png') {
  const res = await fetch(`${baseUrl}/internal/admin/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${API_SECRET}`, 'X-Actor-Id': actor, 'Content-Type': contentType },
    body,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary or empty */ }
  return { status: res.status, json };
}

async function download(actor, id) {
  const res = await fetch(`${baseUrl}/internal/admin/media/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${API_SECRET}`, 'X-Actor-Id': actor },
  });
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
}

before(async () => {
  saved.guildId = config.guildId;
  saved.role = config.roleConcepteurEnigmeId;
  saved.mj = config.mjUserId;
  saved.max = config.mediaMaxImageBytes;
  config.guildId = 'test-guild';
  config.roleConcepteurEnigmeId = 'role-concepteur';
  config.mjUserId = 'test-mj';
  server = createInternalApiServer({ secret: API_SECRET, client: fakeClient() });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  config.guildId = saved.guildId;
  config.roleConcepteurEnigmeId = saved.role;
  config.mjUserId = saved.mj;
  config.mediaMaxImageBytes = saved.max;
  fs.rmSync(MEDIA_DATA_DIR, { recursive: true, force: true });
});

beforeEach(async () => {
  config.mediaMaxImageBytes = saved.max;
  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);
  await Plateau.create({ id: 1, tour: 1, enigme_status: 'finished', pieges_actifs: [] });
});

test('MEDIA-12: POST /internal/admin/media is reserved to the MJ and Concepteurs and returns an opaque id', async () => {
  assert.equal((await upload('u1', png())).status, 403, 'plain player refused');
  const noActor = await fetch(`${baseUrl}/internal/admin/media`, {
    method: 'POST', headers: { Authorization: `Bearer ${API_SECRET}`, 'Content-Type': 'image/png' }, body: png(),
  });
  assert.equal(noActor.status, 403);
  const unauth = await fetch(`${baseUrl}/internal/admin/media`, { method: 'POST', body: png() });
  assert.equal(unauth.status, 401);

  const mj = await upload('test-mj', png());
  assert.equal(mj.status, 201);
  assert.match(mj.json.id, /^[0-9a-f-]{36}$/);
  assert.equal(mj.json.mime, 'image/png');
  assert.equal(Object.hasOwn(mj.json, 'path'), false, 'storage path never returned');

  const designer = await upload('designer-1', png('#00ff00'));
  assert.equal(designer.status, 201);
});

test('MEDIA-12: upload validates magic bytes (not the declared type) and size', async () => {
  const fake = await upload('test-mj', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/png');
  assert.equal(fake.status, 415);
  assert.equal(fake.json.error, 'MEDIA_TYPE');
  config.mediaMaxImageBytes = 64;
  const big = await upload('test-mj', png());
  assert.equal(big.status, 413);
  const empty = await upload('test-mj', Buffer.alloc(0));
  assert.equal(empty.status, 415);
});

test('MEDIA-12: GET /internal/admin/media/:id serves previews to the MJ and to the uploading Concepteur only', async () => {
  const designerUpload = await upload('designer-1', png('#00ff00'));
  const mjUpload = await upload('test-mj', png('#0000ff'));

  const own = await download('designer-1', designerUpload.json.id);
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('content-type'), 'image/png');
  assert.equal(own.headers.get('cache-control'), 'no-store');
  assert.equal(own.body.subarray(1, 4).toString('ascii'), 'PNG');

  assert.equal((await download('test-mj', designerUpload.json.id)).status, 200, 'MJ sees everything');
  assert.equal((await download('designer-2', designerUpload.json.id)).status, 404, 'other concepteur: no oracle');
  assert.equal((await download('designer-1', mjUpload.json.id)).status, 404);
  assert.equal((await download('u1', designerUpload.json.id)).status, 403);
  assert.equal((await download('test-mj', '../../database.sqlite')).status, 404);
  assert.equal((await download('test-mj', '11111111-1111-4111-8111-111111111111')).status, 404);
});

test('MEDIA-12: an oversized streamed body gets a clean 413 (request drained, no connection reset)', async () => {
  config.mediaMaxImageBytes = 64;
  const res = await upload('test-mj', Buffer.alloc(4 * 1024 * 1024, 1), 'application/octet-stream');
  assert.equal(res.status, 413);
  assert.equal(res.json.error, 'MEDIA_TOO_LARGE');
});

test('MEDIA-12: an upload while a game operation holds the lock answers 409 BUSY', async () => {
  let release;
  const held = withGameLock('player-turn', () => new Promise(resolve => { release = resolve; }));
  try {
    const res = await upload('test-mj', png());
    assert.equal(res.status, 409);
    assert.equal(res.json.error, 'BUSY');
  } finally {
    release();
    await held;
  }
});

test('MEDIA-12: a Concepteur previews media the MJ attached to their own proposal, not others', async () => {
  const mjUpload = await upload('test-mj', png('#0000ff'));
  await Enigme.create({
    titre: 'Proposition',
    type: 'texte',
    payload: { enonce: 'Qui ?', indices: [null, null, null], autoValidate: false, media: { layout: 'image', imageId: mjUpload.json.id } },
    reponse_principale: 'Phare',
    synonymes_acceptes: [],
    statut: 'brouillon',
    auteur_id: 'designer-1',
  });
  assert.equal((await download('designer-1', mjUpload.json.id)).status, 200, 'author of the proposal');
  assert.equal((await download('designer-2', mjUpload.json.id)).status, 404, 'other concepteur');
});

test('MEDIA-12: public endpoints never serve media', async () => {
  const res = await fetch(`${baseUrl}/internal/public/media/11111111-1111-4111-8111-111111111111`, {
    headers: { Authorization: `Bearer ${API_SECRET}` },
  });
  assert.equal(res.status, 404);
});
