const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

// Isolated media storage for this suite (read lazily by src/services/media.ts).
const MEDIA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'enigme-media-'));
process.env.DATA_DIR = MEDIA_DATA_DIR;

const test = require('node:test');
const assert = require('node:assert/strict');
const { Enigme, EnigmaMedia, Joueur, Plateau, sequelize } = require('../src/db/models');
const { createCanvas } = require('canvas');
const { texteFormat } = require('../src/enigmas/formats/texte');
const media = require('../src/services/media');
const enigmaService = require('../src/services/enigma');
const seasonService = require('../src/services/season');
const { handle17hTransition, publishHint } = require('../src/game/cron');
const { triggerEnigmaEnd } = require('../src/game/enigma');
const { attachEnigmaMedia, sendEnigmaMessage } = require('../src/game/enigma-media');
const { GameBusyError, getLockedUser, withGameLock } = require('../src/game/transaction');
const { loadImage } = require('canvas');
const config = require('../src/config');

const code = expected => error => error.code === expected;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';
const ID_D = '44444444-4444-4444-8444-444444444444';
const ID_E = '55555555-5555-4555-8555-555555555555';
// Wed 2026-10-07 17:00 Paris (CEST = UTC+2) -> 15:00Z
const WED_17H00 = new Date('2026-10-07T15:00:00Z');

test.after(() => fs.rmSync(MEDIA_DATA_DIR, { recursive: true, force: true }));

function basePayload(extra = {}) {
  return { enonce: 'Qui suis-je ?', indices: [null, null, null], autoValidate: false, ...extra };
}

function solidCanvas(color, width = 40, height = 30) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** PNG with a tEXt chunk carrying private metadata, inserted right after IHDR. */
function pngWithMetadata(color = '#ff0000') {
  const png = solidCanvas(color).toBuffer('image/png');
  const meta = pngChunk('tEXt', Buffer.from('Comment\0GPS-SECRET-LOCATION', 'latin1'));
  return Buffer.concat([png.subarray(0, 33), meta, png.subarray(33)]);
}

/** PNG whose IHDR declares a huge canvas (decompression bomb guard). */
function pngWithHugeDimensions(width = 40000, height = 40000) {
  const png = Buffer.from(solidCanvas('#00ff00').toBuffer('image/png'));
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  png.writeUInt32BE(zlib.crc32(png.subarray(12, 29)) >>> 0, 29);
  return png;
}

/** JPEG with an APP1 Exif segment inserted right after SOI. */
function jpegWithExif() {
  const jpeg = solidCanvas('#0000ff').toBuffer('image/jpeg');
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from('GPS-SECRET-LOCATION', 'latin1')]);
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), header, payload, jpeg.subarray(2)]);
}

function riffChunk(type, data) {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'ascii');
  head.writeUInt32LE(data.length, 4);
  const pad = data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([head, data, pad]);
}

/** Synthetic extended WebP: VP8X (EXIF + XMP flags) + VP8 bitstream + EXIF + XMP chunks. */
function webpWithMetadata() {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x08 | 0x04; // EXIF + XMP flags
  vp8x.writeUIntLE(39, 4, 3); // width - 1
  vp8x.writeUIntLE(29, 7, 3); // height - 1
  const body = Buffer.concat([
    Buffer.from('WEBP', 'ascii'),
    riffChunk('VP8X', vp8x),
    riffChunk('VP8 ', Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x28, 0x00, 0x1e, 0x00, 0x01])),
    riffChunk('EXIF', Buffer.from('GPS-SECRET-LOCATION', 'latin1')),
    riffChunk('XMP ', Buffer.from('<x:xmpmeta>AUTHOR-SECRET</x:xmpmeta>', 'latin1')),
  ]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

async function resetDb(board = {}) {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 5, enigme_status: 'finished', ...board });
}

async function storePng(color, uploadedBy = 'test-mj') {
  return media.storeImage(solidCanvas(color).toBuffer('image/png'), uploadedBy);
}

function captureClient(sent) {
  return {
    channels: {
      fetch: async id => ({
        send: async msg => {
          sent.push({ id, msg, lock: getLockedUser() });
        },
      }),
    },
    users: { fetch: async () => ({ username: 'P1' }) },
  };
}

// ---------------------------------------------------------------------------
// Payload validation (texte format)
// ---------------------------------------------------------------------------

test('MEDIA-01: texte payload without media is unchanged (no media key added)', () => {
  const payload = texteFormat.validatePayload(basePayload());
  assert.equal(Object.hasOwn(payload, 'media'), false);
  assert.equal(texteFormat.mediaPlan(payload, 'publish'), null);
  assert.deepEqual(texteFormat.mediaReferences(payload), []);
});

test('MEDIA-01: texte payload accepts the three media layouts with strict shapes', () => {
  const image = texteFormat.validatePayload(basePayload({ media: { layout: 'image', imageId: ID_A } }));
  assert.deepEqual(image.media, { layout: 'image', imageId: ID_A });

  const silhouette = texteFormat.validatePayload(basePayload({
    media: { layout: 'silhouette', silhouetteId: ID_A, originalId: ID_B, revealOriginalAtClose: true },
  }));
  assert.deepEqual(silhouette.media, { layout: 'silhouette', silhouetteId: ID_A, originalId: ID_B, revealOriginalAtClose: true });

  const quatre = texteFormat.validatePayload(basePayload({
    media: { layout: 'quatre', imageIds: [ID_A, ID_B, ID_C], progressive: false },
  }));
  assert.deepEqual(quatre.media, { layout: 'quatre', imageIds: [ID_A, ID_B, ID_C], progressive: false });
});

test('MEDIA-01: texte payload rejects malformed media', () => {
  const bad = [
    'nope',
    [],
    { layout: 'son', imageId: ID_A },
    { layout: 'image', imageId: ID_A, extra: true },
    { layout: 'image', imageId: '../../etc/passwd' },
    { layout: 'image', imageId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
    { layout: 'silhouette', silhouetteId: ID_A, originalId: ID_A, revealOriginalAtClose: true },
    { layout: 'silhouette', silhouetteId: ID_A, originalId: ID_B, revealOriginalAtClose: 'oui' },
    { layout: 'silhouette', silhouetteId: ID_A, revealOriginalAtClose: true },
    { layout: 'quatre', imageIds: [ID_A], progressive: true },
    { layout: 'quatre', imageIds: [ID_A, ID_B, ID_C, ID_D, ID_E], progressive: true },
    { layout: 'quatre', imageIds: [ID_A, ID_A], progressive: true },
    { layout: 'quatre', imageIds: [ID_A, ID_B] },
    { layout: 'quatre', imageIds: 'abc', progressive: true },
  ];
  for (const value of bad) {
    assert.throws(() => texteFormat.validatePayload(basePayload({ media: value })), code('PAYLOAD'), JSON.stringify(value));
  }
});

test('MEDIA-02: mediaPlan publishes files at 17:00 and the silhouette original only at close when enabled', () => {
  const image = texteFormat.validatePayload(basePayload({ media: { layout: 'image', imageId: ID_A } }));
  assert.deepEqual(texteFormat.mediaPlan(image, 'publish'), { kind: 'files', images: [{ id: ID_A, name: 'enigme' }] });
  for (const stage of ['hint1', 'hint2', 'hint3', 'close']) assert.equal(texteFormat.mediaPlan(image, stage), null);

  const reveal = texteFormat.validatePayload(basePayload({
    media: { layout: 'silhouette', silhouetteId: ID_A, originalId: ID_B, revealOriginalAtClose: true },
  }));
  assert.deepEqual(texteFormat.mediaPlan(reveal, 'publish'), { kind: 'files', images: [{ id: ID_A, name: 'enigme' }] });
  for (const stage of ['hint1', 'hint2', 'hint3']) assert.equal(texteFormat.mediaPlan(reveal, stage), null);
  assert.deepEqual(texteFormat.mediaPlan(reveal, 'close'), { kind: 'files', images: [{ id: ID_B, name: 'reponse' }] });

  const secret = texteFormat.validatePayload(basePayload({
    media: { layout: 'silhouette', silhouetteId: ID_A, originalId: ID_B, revealOriginalAtClose: false },
  }));
  assert.equal(texteFormat.mediaPlan(secret, 'close'), null, 'original never published when the option is off');
  assert.ok(!JSON.stringify(texteFormat.mediaPlan(secret, 'publish')).includes(ID_B));
});

test('MEDIA-03: mediaPlan reveals one more grid image per hint, and nothing past the image count', () => {
  const four = texteFormat.validatePayload(basePayload({
    media: { layout: 'quatre', imageIds: [ID_A, ID_B, ID_C, ID_D], progressive: true },
  }));
  assert.deepEqual(texteFormat.mediaPlan(four, 'publish'), { kind: 'grid', imageIds: [ID_A, ID_B, ID_C, ID_D], revealed: 1, name: 'grille-enigme' });
  assert.equal(texteFormat.mediaPlan(four, 'hint1').revealed, 2);
  assert.equal(texteFormat.mediaPlan(four, 'hint2').revealed, 3);
  assert.equal(texteFormat.mediaPlan(four, 'hint3').revealed, 4);
  assert.equal(texteFormat.mediaPlan(four, 'hint3').name, 'grille-indice-3');
  assert.equal(texteFormat.mediaPlan(four, 'close'), null);

  const two = texteFormat.validatePayload(basePayload({ media: { layout: 'quatre', imageIds: [ID_A, ID_B], progressive: true } }));
  assert.equal(texteFormat.mediaPlan(two, 'hint1').revealed, 2);
  assert.equal(texteFormat.mediaPlan(two, 'hint2'), null);
  assert.equal(texteFormat.mediaPlan(two, 'hint3'), null);

  const flat = texteFormat.validatePayload(basePayload({ media: { layout: 'quatre', imageIds: [ID_A, ID_B, ID_C], progressive: false } }));
  assert.equal(texteFormat.mediaPlan(flat, 'publish').revealed, 3);
  for (const stage of ['hint1', 'hint2', 'hint3']) assert.equal(texteFormat.mediaPlan(flat, stage), null);
});

test('MEDIA-04: mediaReferences flags grid images as requiring server-side decoding and expects images', () => {
  const silhouette = texteFormat.validatePayload(basePayload({
    media: { layout: 'silhouette', silhouetteId: ID_A, originalId: ID_B, revealOriginalAtClose: true },
  }));
  assert.deepEqual(texteFormat.mediaReferences(silhouette), [
    { id: ID_A, requiresDecoding: false, kind: 'image' },
    { id: ID_B, requiresDecoding: false, kind: 'image' },
  ]);
  const quatre = texteFormat.validatePayload(basePayload({ media: { layout: 'quatre', imageIds: [ID_A, ID_B], progressive: true } }));
  assert.deepEqual(texteFormat.mediaReferences(quatre), [
    { id: ID_A, requiresDecoding: true, kind: 'image' },
    { id: ID_B, requiresDecoding: true, kind: 'image' },
  ]);
});

// ---------------------------------------------------------------------------
// Secure storage (src/services/media.ts)
// ---------------------------------------------------------------------------

test('MEDIA-05: detectImageMime trusts magic bytes only', () => {
  assert.equal(media.detectImageMime(solidCanvas('#fff').toBuffer('image/png')), 'image/png');
  assert.equal(media.detectImageMime(solidCanvas('#fff').toBuffer('image/jpeg')), 'image/jpeg');
  assert.equal(media.detectImageMime(webpWithMetadata()), 'image/webp');
  assert.equal(media.detectImageMime(Buffer.from('GIF89a........')), null);
  assert.equal(media.detectImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(media.detectImageMime(Buffer.alloc(0)), null);
});

test('MEDIA-05: storeImage writes <uuid>.<ext> under DATA_DIR/uploads/images, registers it and strips PNG metadata', async () => {
  await resetDb();
  const stored = await media.storeImage(pngWithMetadata(), 'designer-1');
  assert.match(stored.id, UUID_RE);
  assert.equal(stored.mime, 'image/png');
  const file = path.join(MEDIA_DATA_DIR, 'uploads', 'images', `${stored.id}.png`);
  assert.ok(fs.existsSync(file));
  const bytes = fs.readFileSync(file);
  assert.equal(stored.size, bytes.length);
  assert.equal(bytes.includes(Buffer.from('GPS-SECRET-LOCATION')), false, 'PNG text metadata must be removed');
  assert.equal(bytes.includes(Buffer.from('tEXt')), false);
  const row = await EnigmaMedia.findByPk(stored.id);
  assert.equal(row.kind, 'image');
  assert.equal(row.mime, 'image/png');
  assert.equal(row.uploaded_by, 'designer-1');
  assert.equal(row.size, bytes.length);
});

test('MEDIA-05: storeImage strips JPEG EXIF and WebP EXIF/XMP chunks', async () => {
  await resetDb();
  const jpeg = await media.storeImage(jpegWithExif(), 'test-mj');
  assert.equal(jpeg.mime, 'image/jpeg');
  const jpegBytes = fs.readFileSync(path.join(MEDIA_DATA_DIR, 'uploads', 'images', `${jpeg.id}.jpg`));
  assert.equal(jpegBytes.includes(Buffer.from('Exif')), false);
  assert.equal(jpegBytes.includes(Buffer.from('GPS-SECRET-LOCATION')), false);

  const webp = await media.storeImage(webpWithMetadata(), 'test-mj');
  assert.equal(webp.mime, 'image/webp');
  const webpBytes = fs.readFileSync(path.join(MEDIA_DATA_DIR, 'uploads', 'images', `${webp.id}.webp`));
  assert.equal(webpBytes.includes(Buffer.from('GPS-SECRET-LOCATION')), false);
  assert.equal(webpBytes.includes(Buffer.from('AUTHOR-SECRET')), false);
  assert.equal(webpBytes.readUInt32LE(4), webpBytes.length - 8, 'RIFF size rewritten');
  assert.equal(webpBytes.subarray(12, 16).toString('ascii'), 'VP8X');
  assert.equal(webpBytes[20] & 0x0c, 0, 'EXIF/XMP flags cleared');
  assert.ok(webpBytes.includes(Buffer.from('VP8 ')), 'bitstream kept');
});

test('MEDIA-05: storeImage rejects foreign types, oversize, truncated files and decompression bombs without writing anything', async () => {
  await resetDb();
  const dir = path.join(MEDIA_DATA_DIR, 'uploads', 'images');
  const before = fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
  await assert.rejects(() => media.storeImage(Buffer.from('GIF89a....'), 'test-mj'), code('MEDIA_TYPE'));
  await assert.rejects(() => media.storeImage(Buffer.from('#!/bin/sh\nrm -rf /'), 'test-mj'), code('MEDIA_TYPE'));
  await assert.rejects(
    () => media.storeImage(solidCanvas('#fff', 200, 200).toBuffer('image/png'), 'test-mj', { maxBytes: 100 }),
    code('MEDIA_TOO_LARGE'),
  );
  const png = solidCanvas('#fff').toBuffer('image/png');
  await assert.rejects(() => media.storeImage(png.subarray(0, 40), 'test-mj'), code('MEDIA_INVALID'));
  await assert.rejects(() => media.storeImage(pngWithHugeDimensions(), 'test-mj'), code('MEDIA_INVALID'));
  // 5000×5000 = 25 MP: each side is fine but the pixel budget (24 MP) is exceeded.
  assert.equal(media.MAX_IMAGE_PIXELS, 24_000_000);
  await assert.rejects(() => media.storeImage(pngWithHugeDimensions(5000, 5000), 'test-mj'), code('MEDIA_INVALID'));
  const riffOnly = Buffer.from('RIFF\x04\x00\x00\x00WEBP', 'latin1');
  await assert.rejects(() => media.storeImage(riffOnly, 'test-mj'), code('MEDIA_INVALID'));
  const after = fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
  assert.equal(after, before);
  assert.equal(await EnigmaMedia.count(), 0);
});

test('MEDIA-05: default max size is 5 MB and configurable', () => {
  assert.equal(media.DEFAULT_MAX_IMAGE_BYTES, 5 * 1024 * 1024);
  assert.equal(media.maxImageBytes(), config.mediaMaxImageBytes);
});

test('MEDIA-05: storeImage registers the file under the game lock and cleans up when the lock is busy', async () => {
  await resetDb();
  const dir = path.join(MEDIA_DATA_DIR, 'uploads', 'images');
  const before = fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
  let release;
  const held = withGameLock('player-turn', () => new Promise(resolve => { release = resolve; }));
  try {
    await assert.rejects(() => storePng('#abcdef'), error => error instanceof GameBusyError);
  } finally {
    release();
    await held;
  }
  assert.equal(await EnigmaMedia.count(), 0, 'no row written while another operation holds the lock');
  assert.equal(fs.existsSync(dir) ? fs.readdirSync(dir).length : 0, before, 'no orphan file left behind');
  // The lock is free again: the upload succeeds.
  assert.match((await storePng('#abcdef')).id, UUID_RE);
});

test('MEDIA-05: PNG and JPEG are downscaled to the stored max side, keeping the aspect ratio', async () => {
  await resetDb();
  assert.equal(media.MAX_STORED_IMAGE_SIDE, 2048);
  for (const mime of ['image/png', 'image/jpeg']) {
    const stored = await media.storeImage(solidCanvas('#336699', 3000, 1200).toBuffer(mime), 'test-mj');
    const image = await loadImage((await media.readMedia(stored.id)).data);
    assert.equal(image.width, 2048, mime);
    assert.equal(image.height, Math.round(1200 * 2048 / 3000), mime);
  }
  const small = await media.storeImage(solidCanvas('#336699', 300, 200).toBuffer('image/png'), 'test-mj');
  const smallImage = await loadImage((await media.readMedia(small.id)).data);
  assert.deepEqual([smallImage.width, smallImage.height], [300, 200], 'small images are never upscaled');
});

test('MEDIA-05: a sanitized image heavier than the Discord attachment cap is refused', async () => {
  await resetDb();
  const canvas = createCanvas(2048, 2048);
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(2048, 2048);
  // Incompressible noise: the re-encoded PNG stays far above the cap.
  require('node:crypto').randomFillSync(pixels.data);
  for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255;
  ctx.putImageData(pixels, 0, 0);
  const noise = canvas.toBuffer('image/png');
  assert.ok(noise.length > media.MAX_STORED_IMAGE_BYTES, 'fixture is heavier than the cap');
  await assert.rejects(
    () => media.storeImage(noise, 'test-mj', { maxBytes: 64 * 1024 * 1024 }),
    code('MEDIA_TOO_LARGE'),
  );
  assert.equal(await EnigmaMedia.count(), 0);
});

test('MEDIA-05: WebP keeps only allow-listed chunks (unknown chunks are dropped)', () => {
  const base = webpWithMetadata();
  const smuggled = riffChunk('ZZZZ', Buffer.from('SMUGGLED-PAYLOAD', 'latin1'));
  const iccp = riffChunk('ICCP', Buffer.from('icc-profile', 'latin1'));
  const body = Buffer.concat([base.subarray(8), smuggled, iccp]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  const cleaned = media.stripWebpMetadata(Buffer.concat([head, body]));
  assert.ok(!cleaned.includes(Buffer.from('SMUGGLED-PAYLOAD')), 'unknown chunk removed');
  assert.ok(cleaned.includes(Buffer.from('icc-profile')), 'colour profile kept');
  assert.ok(cleaned.includes(Buffer.from('VP8 ')), 'bitstream kept');
  assert.equal(cleaned.readUInt32LE(4) + 8, cleaned.length, 'RIFF size rewritten');
});

test('MEDIA-06: media paths are confined to the uploads directory', () => {
  const root = path.join(MEDIA_DATA_DIR, 'uploads', 'images');
  assert.equal(media.mediaFilePath(ID_A, 'image/png'), path.join(root, `${ID_A}.png`));
  for (const id of ['../../etc/passwd', `${ID_A}/../../x`, '', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', 'x'.repeat(36)]) {
    assert.throws(() => media.mediaFilePath(id, 'image/png'), code('MEDIA_ID'), id);
  }
});

test('MEDIA-06: readMedia returns null (with a warning) for unknown ids or a missing file', async () => {
  await resetDb();
  assert.equal(await media.readMedia(ID_A), null);
  const stored = await storePng('#123456');
  const ok = await media.readMedia(stored.id);
  assert.equal(ok.mime, 'image/png');
  assert.ok(Buffer.isBuffer(ok.data));
  fs.unlinkSync(media.mediaFilePath(stored.id, 'image/png'));
  assert.equal(await media.readMedia(stored.id), null);
  assert.equal(await media.readMedia('../../etc/passwd'), null);
});

// ---------------------------------------------------------------------------
// Reference checks when saving an enigma
// ---------------------------------------------------------------------------

test('MEDIA-07: bank enigma referencing media must point to registered files owned by the concepteur', async () => {
  await resetDb();
  const mine = await storePng('#ff0000', 'designer-1');
  const theirs = await storePng('#00ff00', 'designer-2');
  const designer = { role: 'concepteur', discordId: 'designer-1' };
  const base = { titre: 'Silhouette', type: 'texte', reponse_principale: 'Phare', statut: 'brouillon', auteur_id: 'designer-1' };

  await assert.rejects(() => enigmaService.addEnigmaToBank({
    ...base, payload: basePayload({ media: { layout: 'image', imageId: ID_A } }), mediaActor: designer,
  }), code('MEDIA_MISSING'));

  await assert.rejects(() => enigmaService.addEnigmaToBank({
    ...base,
    payload: basePayload({ media: { layout: 'silhouette', silhouetteId: mine.id, originalId: theirs.id, revealOriginalAtClose: true } }),
    mediaActor: designer,
  }), code('FORBIDDEN'));

  const created = await enigmaService.addEnigmaToBank({
    ...base, payload: basePayload({ media: { layout: 'image', imageId: mine.id } }), mediaActor: designer,
  });
  assert.equal(created.payload.media.imageId, mine.id);

  // The MJ may reference any registered file.
  const mjCreated = await enigmaService.addEnigmaToBank({
    ...base,
    statut: 'en_stock',
    payload: basePayload({ media: { layout: 'image', imageId: theirs.id } }),
    mediaActor: { role: 'mj', discordId: 'test-mj' },
  });
  assert.equal(mjCreated.payload.media.imageId, theirs.id);
});

test('MEDIA-07: updates keep already-attached media and reject undecodable grid images', async () => {
  await resetDb();
  const mjImage = await storePng('#ff0000', 'test-mj');
  const designerImage = await storePng('#00ff00', 'designer-1');
  const webp = await media.storeImage(webpWithMetadata(), 'designer-1');
  const row = await Enigme.create({
    titre: 'Proposition',
    type: 'texte',
    payload: basePayload({ media: { layout: 'image', imageId: mjImage.id } }),
    reponse_principale: 'Phare',
    synonymes_acceptes: [],
    statut: 'brouillon',
    auteur_id: 'designer-1',
  });
  const designer = { role: 'concepteur', discordId: 'designer-1' };

  // Already attached by the MJ: the concepteur can still save their proposal.
  const kept = await enigmaService.updateBankEnigma(row.id, { titre: 'Proposition v2' }, designer);
  assert.equal(kept.titre, 'Proposition v2');

  await assert.rejects(() => enigmaService.updateBankEnigma(row.id, {
    payload: basePayload({ media: { layout: 'quatre', imageIds: [designerImage.id, webp.id], progressive: true } }),
  }, designer), code('MEDIA_TYPE'));

  const updated = await enigmaService.updateBankEnigma(row.id, {
    payload: basePayload({ media: { layout: 'quatre', imageIds: [mjImage.id, designerImage.id], progressive: true } }),
  }, designer);
  assert.deepEqual(updated.payload.media.imageIds, [mjImage.id, designerImage.id]);
});

// ---------------------------------------------------------------------------
// Discord publication: 17:00, hints, 21:00
// ---------------------------------------------------------------------------

test('MEDIA-08: 17:00 publication attaches the image with a neutral file name', async () => {
  await resetDb({ tour: 4 });
  await Joueur.create({ discord_id: 'p1', a_joue_ce_tour: true });
  const image = await storePng('#ff0000');
  await Enigme.create({
    titre: 'Image',
    type: 'texte',
    payload: basePayload({ media: { layout: 'image', imageId: image.id } }),
    reponse_principale: 'Rouge',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });
  const sent = [];
  await handle17hTransition(captureClient(sent), WED_17H00);
  const published = sent.find(s => s.id === 'test-enigma');
  assert.ok(published, 'enigma published');
  assert.equal(published.lock, null, 'Discord send after the transaction');
  assert.match(published.msg.content, /ÉNIGME DU JOUR/);
  assert.equal(published.msg.files.length, 1);
  assert.equal(published.msg.files[0].name, 'enigme.png');
  assert.ok(!JSON.stringify(published.msg.files.map(f => f.name)).includes(image.id), 'opaque id never exposed');
});

test('MEDIA-08: an enigma without media still publishes as plain text', async () => {
  await resetDb({ tour: 4 });
  await Joueur.create({ discord_id: 'p1', a_joue_ce_tour: true });
  await Enigme.create({
    titre: 'Texte', type: 'texte', payload: basePayload(), reponse_principale: 'X', synonymes_acceptes: [], statut: 'en_stock',
  });
  const sent = [];
  await handle17hTransition(captureClient(sent), WED_17H00);
  const published = sent.find(s => s.id === 'test-enigma');
  assert.equal(typeof published.msg, 'string');
});

test('MEDIA-09: a missing file at publication publishes without it, warns and alerts the MJ', async () => {
  await resetDb();
  const prevAlert = config.alertChannelId;
  config.alertChannelId = 'alert-chan';
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
  try {
    const sent = [];
    const message = await attachEnigmaMedia(
      captureClient(sent),
      'Énoncé',
      { kind: 'files', images: [{ id: ID_A, name: 'enigme' }] },
      'publication',
    );
    assert.equal(message, 'Énoncé', 'message unchanged when no file could be attached');
    assert.ok(warnings.some(w => w.includes('[WARN]') && w.includes('publication')));
    const alert = sent.find(s => s.id === 'alert-chan');
    assert.ok(alert, 'MJ alerted');
    assert.match(String(alert.msg), /<@test-mj>/);
  } finally {
    console.warn = origWarn;
    config.alertChannelId = prevAlert;
  }
});

async function activeGridEnigma({ imageCount = 4, progressive = true, hints = [null, null, null] } = {}) {
  await resetDb();
  const colors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00'];
  const ids = [];
  for (let i = 0; i < imageCount; i++) ids.push((await storePng(colors[i])).id);
  const enigme = await Enigme.create({
    titre: '4 images',
    type: 'texte',
    payload: basePayload({ indices: hints, media: { layout: 'quatre', imageIds: ids, progressive } }),
    reponse_principale: 'Couleurs',
    synonymes_acceptes: [],
    statut: 'active',
  });
  await Plateau.update({
    enigme_status: 'active',
    active_enigme_id: enigme.id,
    enigme_reponse: 'Couleurs',
    enigme_indice1: hints[0],
    enigme_indice2: hints[1],
    enigme_indice3: hints[2],
    indice1_publie: false,
    indice2_publie: false,
    indice3_publie: false,
    enigme_gagnants: [],
  }, { where: { id: 1 } });
  return { enigme, ids };
}

test('MEDIA-10: a hint without text is published when it reveals a grid image', async () => {
  await activeGridEnigma({ hints: [null, 'Pense au drapeau', null] });
  const sent = [];
  await publishHint(captureClient(sent), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].lock, null);
  assert.match(sent[0].msg.content, /Indice 1/);
  assert.match(sent[0].msg.content, /image/i);
  assert.equal(sent[0].msg.files.length, 1);
  assert.equal(sent[0].msg.files[0].name, 'grille-indice-1.png');
  assert.equal((await Plateau.findByPk(1)).indice1_publie, true);

  await publishHint(captureClient(sent), 2);
  assert.equal(sent.length, 2);
  assert.match(sent[1].msg.content, /Pense au drapeau/);
  assert.equal(sent[1].msg.files[0].name, 'grille-indice-2.png');

  // Already published: no double publication (restart / retry).
  await publishHint(captureClient(sent), 1);
  assert.equal(sent.length, 2);
});

test('MEDIA-10: hints past the image count reveal nothing; an empty one is not published', async () => {
  await activeGridEnigma({ imageCount: 2, hints: [null, 'Texte seul', null] });
  const sent = [];
  await publishHint(captureClient(sent), 1);
  assert.equal(sent[0].msg.files[0].name, 'grille-indice-1.png');
  await publishHint(captureClient(sent), 2);
  assert.equal(typeof sent[1].msg, 'string', 'text-only hint keeps the legacy format');
  assert.match(sent[1].msg, /Texte seul/);
  await publishHint(captureClient(sent), 3);
  assert.equal(sent.length, 2, 'empty hint without reveal is never published');
  assert.equal((await Plateau.findByPk(1)).indice3_publie, false);
});

test('MEDIA-10: a failed hint delivery releases the claim, including image-only hints', async () => {
  await activeGridEnigma();
  const failing = { channels: { fetch: async () => ({ send: async () => { throw new Error('discord down'); } }) } };
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    await publishHint(failing, 1);
  } finally {
    console.warn = origWarn;
  }
  assert.equal((await Plateau.findByPk(1)).indice1_publie, false);
  const claimed = await seasonService.claimHintDetails(1);
  assert.equal(claimed.text, null);
  assert.equal(claimed.media.kind, 'grid');
  assert.equal(claimed.media.revealed, 2);
});

function rejectingFilesClient(sent, error) {
  return {
    channels: {
      fetch: async id => ({
        send: async msg => {
          if (typeof msg === 'object' && msg.files?.length) throw error;
          sent.push({ id, msg, lock: getLockedUser() });
        },
      }),
    },
    users: { fetch: async () => ({ username: 'P1' }) },
  };
}

function discordError(status, code) {
  return Object.assign(new Error('Request entity too large'), { status, code });
}

test('MEDIA-09: an attachment refused by Discord (4xx) is republished without files and alerts the MJ', async () => {
  await resetDb();
  const image = await storePng('#ff0000');
  const prevAlert = config.alertChannelId;
  config.alertChannelId = 'alert-chan';
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const sent = [];
    const client = rejectingFilesClient(sent, discordError(413, 40005));
    const channel = await client.channels.fetch('test-enigma');
    await sendEnigmaMessage(client, channel, 'Énoncé', { kind: 'files', images: [{ id: image.id, name: 'enigme' }] }, 'publication');
    const published = sent.find(s => s.id === 'test-enigma');
    assert.equal(published.msg, 'Énoncé', 'text published without the refused file');
    assert.ok(sent.some(s => s.id === 'alert-chan'), 'MJ alerted');
  } finally {
    console.warn = origWarn;
    config.alertChannelId = prevAlert;
  }
});

test('MEDIA-09: a network failure is not retried without files (no duplicate, caller decides)', async () => {
  await resetDb();
  const image = await storePng('#ff0000');
  const sent = [];
  const client = rejectingFilesClient(sent, new Error('ECONNRESET'));
  const channel = await client.channels.fetch('test-enigma');
  await assert.rejects(
    () => sendEnigmaMessage(client, channel, 'Énoncé', { kind: 'files', images: [{ id: image.id, name: 'enigme' }] }, 'publication'),
    /ECONNRESET/,
  );
  assert.equal(sent.length, 0);
});

test('MEDIA-09: 17:00 publication still goes out when Discord refuses the image', async () => {
  await resetDb({ tour: 4 });
  await Joueur.create({ discord_id: 'p1', a_joue_ce_tour: true });
  const image = await storePng('#ff0000');
  await Enigme.create({
    titre: 'Image',
    type: 'texte',
    payload: basePayload({ media: { layout: 'image', imageId: image.id } }),
    reponse_principale: 'Rouge',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const sent = [];
    await handle17hTransition(rejectingFilesClient(sent, discordError(413, 40005)), WED_17H00);
    const published = sent.find(s => s.id === 'test-enigma' && /ÉNIGME DU JOUR/.test(typeof s.msg === 'string' ? s.msg : s.msg.content));
    assert.ok(published, 'enigma text published without the image');
  } finally {
    console.warn = origWarn;
  }
});

test('MEDIA-11: the silhouette original is attached at close only when enabled', async () => {
  for (const reveal of [true, false]) {
    await resetDb();
    const silhouette = await storePng('#000000');
    const original = await storePng('#ff00ff');
    const enigme = await Enigme.create({
      titre: 'Silhouette',
      type: 'texte',
      payload: basePayload({ media: { layout: 'silhouette', silhouetteId: silhouette.id, originalId: original.id, revealOriginalAtClose: reveal } }),
      reponse_principale: 'Phare',
      synonymes_acceptes: [],
      statut: 'active',
    });
    await Plateau.update({
      enigme_status: 'active', active_enigme_id: enigme.id, enigme_reponse: 'Phare', enigme_gagnants: [],
    }, { where: { id: 1 } });
    const sent = [];
    await triggerEnigmaEnd(captureClient(sent));
    const closing = sent.find(s => s.id === 'test-enigma');
    if (reveal) {
      assert.match(closing.msg.content, /FIN DE L'ÉNIGME.*Phare/);
      assert.equal(closing.msg.files.length, 1);
      assert.equal(closing.msg.files[0].name, 'reponse.png');
    } else {
      assert.equal(typeof closing.msg, 'string', 'no attachment when the option is off');
    }
  }
});
