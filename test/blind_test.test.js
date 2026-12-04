const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Isolated media storage for this suite (read lazily by src/services/media.ts).
const MEDIA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'enigme-blind-test-'));
process.env.DATA_DIR = MEDIA_DATA_DIR;

const { test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');
const { sequelize, Plateau, Joueur, Enigme, EnigmaMedia, EnigmaAttempt } = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const {
  blindTestFormat,
  matchBlindTestAnswer,
  BLIND_TEST_STAGES,
  DEFAULT_BLIND_TEST_DURATIONS,
  DEFAULT_BLIND_TEST_REWARDS,
} = require('../src/enigmas/formats/blind-test');
const { requireEnigmaFormat } = require('../src/enigmas/registry');
const media = require('../src/services/media');
const { addEnigmaToBank, finishEnigmaWithDetails, recordGuess } = require('../src/services/enigma');
const {
  createBlindTestMagicLinkForPlayer,
  submitBlindTestAction,
  getBlindTestPlayState,
} = require('../src/services/blind-test');
const { resolveMagicLinkToken, MagicLinkError } = require('../src/services/magic-link');
const { dailyTransition } = require('../src/services/season');
const { triggerEnigmaEnd } = require('../src/game/enigma');
const { createInternalApiServer } = require('../src/api/server');
const { SlidingWindowRateLimiter } = require('../src/api/rate-limit');
const { BLIND_TEST_AUDIO_RATE_LIMIT, resetBlindTestAudioRateLimit } = require('../src/api/routes/play-blind-test');
const { handleInteraction } = require('../src/discord/interaction');
const { createDispatcher } = require('../src/discord/router');
const { setDevClock, resetDevClock } = require('../src/utils/clock');
const config = require('../src/config');

const API_SECRET = 'test-blind-test-internal-api-secret';
const AUDIO_ROOT = path.join(MEDIA_DATA_DIR, 'uploads', 'audio');
const PUBLISH = new Date('2026-12-02T16:00:00.000Z'); // Wed 17:00 Paris
const PLAY = new Date('2026-12-02T17:30:00.000Z'); // 18:30 Paris
const CLOSE = new Date('2026-12-02T20:00:00.000Z'); // 21:00 Paris
const PLANNING = {
  enigma: { days: [1, 2, 3, 4, 5], reminderHour: 15, publishHour: 17, hintOffsets: [1, 2, 3], closeHour: 21 },
  bets: { day: 6, reminderHour: 8, openHour: 10, closeHour: 21 },
  blackMarket: { day: 0, openHour: 11 },
};
const code = expected => err => err?.code === expected;

// ---------------------------------------------------------------------------
// Audio fixtures (hand-built, no external encoder)
// ---------------------------------------------------------------------------

/** One MPEG-1 Layer III frame (128 kbps, 44.1 kHz, no padding = 417 bytes). */
function mp3Frame(fill = 0x55) {
  const frame = Buffer.alloc(417, fill);
  frame[0] = 0xff; frame[1] = 0xfb; frame[2] = 0x90; frame[3] = 0x64;
  return frame;
}

/** One MPEG frame from its 4 header bytes; `length` must match the header (bitrate, rate, padding). */
function mpegFrame(header, length, fill = 0x55) {
  const frame = Buffer.alloc(length, fill);
  Buffer.from(header).copy(frame, 0);
  return frame;
}

/** `frames` MPEG-1 Layer III frames of 26.12 ms each (1152 samples at 44.1 kHz). */
function mp3Clip(frames, fill = 0x55) {
  return Buffer.concat(Array.from({ length: frames }, () => mp3Frame(fill)));
}

const MP3_FRAME_MS = 1152 / 44.1;

function syncsafe(size) {
  return Buffer.from([(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
}

function id3v2(text) {
  const body = Buffer.from(`TIT2${text}`, 'latin1');
  return Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([3, 0, 0]), syncsafe(body.length), body]);
}

function id3v1(text) {
  const tag = Buffer.alloc(128, 0);
  tag.write('TAG', 0, 'latin1');
  tag.write(text, 3, 'latin1');
  return tag;
}

function apeTag(text) {
  const item = Buffer.from(`Artist\0${text}`, 'latin1');
  const footer = Buffer.alloc(32, 0);
  footer.write('APETAGEX', 0, 'latin1');
  footer.writeUInt32LE(2000, 8);
  footer.writeUInt32LE(item.length + 32, 12);
  footer.writeUInt32LE(1, 16);
  return Buffer.concat([item, footer]);
}

/** ID3v2.4 tag appended at the end of the stream (footer flag set, closed by a "3DI" footer). */
function id3v24Appended(text) {
  const body = Buffer.from(`TIT2${text}`, 'latin1');
  const header = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([4, 0, 0x10]), syncsafe(body.length)]);
  const footer = Buffer.concat([Buffer.from('3DI', 'latin1'), Buffer.from([4, 0, 0x10]), syncsafe(body.length)]);
  return Buffer.concat([header, body, footer]);
}

function lyrics3v2(text) {
  const content = Buffer.from(`LYRICSBEGINLYR${String(text.length).padStart(5, '0')}${text}`, 'latin1');
  return Buffer.concat([content, Buffer.from(`${String(content.length).padStart(6, '0')}LYRICS200`, 'latin1')]);
}

function lyrics3v1(text) {
  return Buffer.from(`LYRICSBEGIN${text}LYRICSEND`, 'latin1');
}

function mp3WithTags(secret = 'SECRET-TRACK-TITLE') {
  return Buffer.concat([id3v2(secret), mp3Frame(), mp3Frame(), mp3Frame(), apeTag(`${secret}-APE`), id3v1(`${secret}-V1`)]);
}

function riffChunk(type, body) {
  const header = Buffer.alloc(8);
  header.write(type, 0, 'latin1');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

function wavWithInfo(secret = 'SECRET-WAV-ARTIST', { byteRate = 16000, dataBytes = 800 } = {}) {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0); fmt.writeUInt16LE(1, 2); fmt.writeUInt32LE(8000, 4);
  fmt.writeUInt32LE(byteRate, 8); fmt.writeUInt16LE(2, 12); fmt.writeUInt16LE(16, 14);
  const list = riffChunk('LIST', Buffer.concat([Buffer.from('INFO', 'latin1'), riffChunk('IART', Buffer.from(`${secret}\0`, 'latin1'))]));
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), riffChunk('fmt ', fmt), list, riffChunk('data', Buffer.alloc(dataBytes, 1))]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

// ---------------------------------------------------------------------------
// Fixtures & helpers
// ---------------------------------------------------------------------------

function createFakeClient() {
  const sentEnigmaMessages = [];
  const users = new Map(['u1', 'u2', 'u3', 'ghost1'].map(id => [id, { id, username: `Nom-${id}`, displayAvatarURL: () => null }]));
  const guild = {
    members: {
      fetch: async id => ({ id, roles: { cache: new Map(id.startsWith('designer') ? [['role-concepteur', { id: 'role-concepteur' }]] : []) } }),
    },
  };
  const enigmaChan = { id: 'test-enigma', send: async msg => { sentEnigmaMessages.push(msg); return { id: `m${sentEnigmaMessages.length}` }; } };
  return {
    sentEnigmaMessages,
    isReady: () => true,
    uptime: 1000,
    users: { cache: users, fetch: async id => users.get(id) ?? Promise.reject(new Error('Unknown user')) },
    guilds: { cache: new Map([['test-guild', guild]]), fetch: async () => guild },
    channels: { cache: new Map([['test-enigma', enigmaChan]]), fetch: async id => (id === 'test-enigma' ? enigmaChan : null) },
  };
}

/** `now` is a fixed Date or a function (mutable clock for the rate-limit window). */
async function startApi(now) {
  const server = createInternalApiServer({ secret: API_SECRET, client: createFakeClient(), now: typeof now === 'function' ? now : () => now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const call = async (pathname, { method = 'GET', body, actor } = {}) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        Authorization: `Bearer ${API_SECRET}`,
        ...(actor ? { 'X-Actor-Id': actor } : {}),
        ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined,
    });
    const raw = Buffer.from(await res.arrayBuffer());
    let json = null;
    try { json = JSON.parse(raw.toString('utf8')); } catch { /* binary */ }
    return { status: res.status, headers: res.headers, raw, text: raw.toString('latin1'), json };
  };
  return { server, call, close: () => new Promise(resolve => server.close(resolve)) };
}

async function threeClips() {
  const ids = [];
  for (const fill of [0x11, 0x22, 0x33]) {
    const clip = Buffer.concat([id3v2('SECRET-TRACK-TITLE'), mp3Frame(fill), mp3Frame(fill)]);
    ids.push((await media.storeAudio(clip, 'test-mj')).id);
  }
  return ids;
}

async function activeBlindTest({ answer = 'Bohemian Rhapsody', synonyms = ['Queen Bohemian Rhapsody'], payload = {} } = {}) {
  const clips = await threeClips();
  const row = await addEnigmaToBank({
    titre: 'Blind test rock',
    type: 'blind_test',
    payload: { clips, ...payload },
    reponse_principale: answer,
    synonymes_acceptes: synonyms,
    date_programmee: '2026-12-02',
    statut: 'planifiee',
  });
  const transition = await dailyTransition(PUBLISH);
  assert.equal(transition.enigmaType, 'blind_test');
  return { row, clips };
}

async function sessionFor(discordId, now = PLAY) {
  const issued = await createBlindTestMagicLinkForPlayer(discordId, now);
  assert.equal(issued.kind, 'link');
  return { token: issued.link.token, session: await resolveMagicLinkToken(issued.link.token, now) };
}

let saved;
beforeEach(async () => {
  saved = {
    web: config.webPublicUrl, guild: config.guildId, role: config.roleConcepteurEnigmeId,
    mj: config.mjUserId, audioMax: config.mediaMaxAudioBytes, devMode: config.devMode,
  };
  config.devMode = true; // virtual clock (setDevClock) for the Discord button and 21:00 close
  config.webPublicUrl = 'https://play.enigme.test';
  config.guildId = 'test-guild';
  config.roleConcepteurEnigmeId = 'role-concepteur';
  config.mjUserId = 'test-mj';
  resetDevClock();
  resetBlindTestAudioRateLimit(); // token ids restart at 1 with each fresh database
  fs.rmSync(path.join(MEDIA_DATA_DIR, 'uploads'), { recursive: true, force: true });
  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);
  await Plateau.create({
    id: 1, tour: 4, enigme_status: 'finished', position_etoile: 10, pieges_actifs: [], blocs_caches: {},
    game_mode: 'mario_party', game_variant: 'standard', game_map: 'night_sky', mode_data: {},
  });
  await Joueur.bulkCreate([
    { discord_id: 'u1', pieces: 20, est_fantome: false },
    { discord_id: 'u2', pieces: 15, est_fantome: false },
    { discord_id: 'u3', pieces: 10, est_fantome: false },
    { discord_id: 'ghost1', pieces: 5, est_fantome: true },
  ]);
});

afterEach(() => {
  config.webPublicUrl = saved.web;
  config.guildId = saved.guild;
  config.roleConcepteurEnigmeId = saved.role;
  config.mjUserId = saved.mj;
  config.mediaMaxAudioBytes = saved.audioMax;
  resetDevClock();
  config.devMode = saved.devMode;
});

after(() => fs.rmSync(MEDIA_DATA_DIR, { recursive: true, force: true }));

// ===========================================================================
// BLIND-01: format, payload, answer tolerance, Discord messages
// ===========================================================================

const CLIP_A = '11111111-1111-4111-8111-111111111111';
const CLIP_B = '22222222-2222-4222-8222-222222222222';
const CLIP_C = '33333333-3333-4333-8333-333333333333';

test('BLIND-01: blind_test is a registered web format with defaults 1s/3s/5s and 10/7/4 pieces', () => {
  const format = requireEnigmaFormat('blind_test');
  assert.equal(format, blindTestFormat);
  assert.equal(format.uiMode, 'web');
  assert.equal(BLIND_TEST_STAGES, 3);
  assert.deepEqual([...DEFAULT_BLIND_TEST_DURATIONS], [1, 3, 5]);
  assert.deepEqual([...DEFAULT_BLIND_TEST_REWARDS], [10, 7, 4]);
  assert.deepEqual(format.validatePayload({ clips: [CLIP_A, CLIP_B, CLIP_C] }), {
    clips: [CLIP_A, CLIP_B, CLIP_C], durations: [1, 3, 5], rewardsByStage: [10, 7, 4], participationReward: 0,
  });
  assert.deepEqual(
    format.validatePayload({ clips: [CLIP_A, CLIP_B, CLIP_C], durations: [2, 4, 8], rewardsByStage: [12, 6, 0], participationReward: 1 }),
    { clips: [CLIP_A, CLIP_B, CLIP_C], durations: [2, 4, 8], rewardsByStage: [12, 6, 0], participationReward: 1 },
  );
  assert.deepEqual(format.mediaReferences(format.validatePayload({ clips: [CLIP_A, CLIP_B, CLIP_C] })), [
    { id: CLIP_A, requiresDecoding: false, kind: 'audio', maxDurationSeconds: 1, label: 'palier 1' },
    { id: CLIP_B, requiresDecoding: false, kind: 'audio', maxDurationSeconds: 3, label: 'palier 2' },
    { id: CLIP_C, requiresDecoding: false, kind: 'audio', maxDurationSeconds: 5, label: 'palier 3' },
  ]);
});

test('BLIND-01: payload validation rejects malformed clips, durations and rewards', () => {
  const bad = [
    {},
    { clips: [CLIP_A, CLIP_B] },
    { clips: [CLIP_A, CLIP_B, 'not-a-uuid'] },
    { clips: [CLIP_A, CLIP_A, CLIP_C] },
    { clips: [CLIP_A, CLIP_B, CLIP_C], durations: [3, 3, 5] },
    { clips: [CLIP_A, CLIP_B, CLIP_C], durations: [0, 3, 5] },
    { clips: [CLIP_A, CLIP_B, CLIP_C], durations: [1, 3, 61] },
    { clips: [CLIP_A, CLIP_B, CLIP_C], rewardsByStage: [10, 7] },
    { clips: [CLIP_A, CLIP_B, CLIP_C], rewardsByStage: [10, -1, 4] },
    { clips: [CLIP_A, CLIP_B, CLIP_C], participationReward: 101 },
    { clips: [CLIP_A, CLIP_B, CLIP_C], extra: true },
  ];
  for (const payload of bad) {
    assert.throws(() => blindTestFormat.validatePayload(payload), code('PAYLOAD'), JSON.stringify(payload));
  }
  assert.throws(() => blindTestFormat.validateAnswer('   ', blindTestFormat.validatePayload({ clips: [CLIP_A, CLIP_B, CLIP_C] })), code('PAYLOAD'));
});

test('BLIND-01: answers tolerate accents, case, articles, synonyms and bounded typos only', () => {
  const answers = ['Bohemian Rhapsody', 'Queen', 'Abba'];
  assert.equal(matchBlindTestAnswer('bohémian RHAPSODY', answers), true);
  assert.equal(matchBlindTestAnswer('Bohemian Rapsody', answers), true, 'one typo on a long answer');
  assert.equal(matchBlindTestAnswer('Bohemian Rapsodi', answers), true, 'two typos on a 17-letter answer');
  assert.equal(matchBlindTestAnswer('Bohemain Rapsody', answers), false, 'three typos refused');
  assert.equal(matchBlindTestAnswer('queen', answers), true, 'synonym');
  assert.equal(matchBlindTestAnswer('abbo', answers), false, 'no typo tolerance under 5 letters');
  assert.equal(matchBlindTestAnswer('Le Lac', ['Le Lac']), true);
  assert.equal(matchBlindTestAnswer('lac', ['Le Lac']), true, 'leading article ignored');
  assert.equal(matchBlindTestAnswer('Thriler', ['Thriller']), true, 'one typo from 5 letters');
  assert.equal(matchBlindTestAnswer('', answers), false);
  assert.equal(matchBlindTestAnswer('!!!', answers), false);
});

test('BLIND-01: publish shows the web button and barème without answer nor clip ids; close groups winners by stage', () => {
  const payload = blindTestFormat.validatePayload({ clips: [CLIP_A, CLIP_B, CLIP_C] });
  const published = blindTestFormat.publish({
    enigmaId: 1, titre: 'Rock 70s', tour: 4, maxTours: 30, payload, planning: PLANNING,
    rewards: [10, 7, 4, 2], rolePing: '', configOverride: null,
  });
  assert.equal(published.components[0].components[0].data.custom_id, 'play_enigma_web');
  assert.match(published.components[0].components[0].data.label, /Blind Test/);
  assert.match(published.content, /1 s.*10.*3 s.*7.*5 s.*4/s);
  for (const id of [CLIP_A, CLIP_B, CLIP_C]) assert.ok(!published.content.includes(id));
  assert.equal(blindTestFormat.mediaPlan, undefined, 'audio is never attached on Discord');

  const close = blindTestFormat.close({
    enigmaId: 1, titre: 'Rock 70s', payload, reponsePrincipale: 'Bohemian Rhapsody', gagnants: [],
    attempts: [
      { discord_id: 'u1', attempts: ['bohemian rhapsody'], solved: true, reward_pieces: 10, bonus_die: null, completed_at: PLAY },
      { discord_id: 'u2', attempts: ['', 'wrong', 'bohemian'], solved: true, reward_pieces: 4, bonus_die: null, completed_at: PLAY },
      { discord_id: 'u3', attempts: ['nope', ''], solved: false, reward_pieces: 0, bonus_die: null, completed_at: CLOSE },
    ],
    gameMode: 'mario_party', planning: PLANNING, roleEnigmeId: undefined, diceLabel: d => d,
  });
  const text = typeof close === 'string' ? close : close.content;
  assert.match(text, /\*\*Bohemian Rhapsody\*\*/);
  assert.match(text, /1 s[^\n]*<@u1>[^\n]*\+10/);
  assert.match(text, /5 s[^\n]*<@u2>[^\n]*\+4/);
  assert.match(text, /1 participant/);
  assert.ok(!text.includes('wrong') && !text.includes('nope'), 'guesses never published');
});

// ===========================================================================
// BLIND-02: audio upload sanitization & storage
// ===========================================================================

test('BLIND-02: sanitizeAudio strips ID3v2, APEv2 and ID3v1 tags from MP3 and keeps the frames', async () => {
  const raw = mp3WithTags();
  assert.equal(media.detectAudioMime(raw), 'audio/mpeg');
  const { data, mime } = media.sanitizeAudio(raw);
  assert.equal(mime, 'audio/mpeg');
  assert.equal(data.includes(Buffer.from('SECRET-TRACK-TITLE')), false);
  assert.equal(data.includes(Buffer.from('APETAGEX')), false);
  assert.equal(data.includes(Buffer.from('TAG')), false);
  assert.deepEqual(data, Buffer.concat([mp3Frame(), mp3Frame(), mp3Frame()]));
  // A bare MP3 (no tag, frame sync first) is accepted as is.
  assert.deepEqual(media.sanitizeAudio(mp3Frame()).data, mp3Frame());
});

test('BLIND-02: sanitizeAudio also strips an appended ID3v2.4 tag and Lyrics3 v1/v2 blocks (AUD-SEC-01)', () => {
  const frames = Buffer.concat([mp3Frame(), mp3Frame()]);
  const v2 = Buffer.concat([frames, lyrics3v2('SECRET-LYRICS-V2'), id3v1('SECRET-V1')]);
  assert.deepEqual(media.sanitizeAudio(v2).data, frames);
  const v1 = Buffer.concat([frames, lyrics3v1('SECRET-LYRICS-V1'), id3v1('SECRET-V1')]);
  assert.deepEqual(media.sanitizeAudio(v1).data, frames);
  const appended = Buffer.concat([id3v2('SECRET-FRONT'), frames, id3v24Appended('SECRET-APPENDED'), apeTag('SECRET-APE')]);
  const cleaned = media.sanitizeAudio(appended).data;
  assert.deepEqual(cleaned, frames);
  assert.equal(cleaned.includes(Buffer.from('3DI')), false);
  assert.throws(() => media.sanitizeAudio(Buffer.concat([frames.subarray(0, 4), Buffer.from('000999LYRICS200')])), code('MEDIA_INVALID'),
    'a Lyrics3 size larger than the file is refused');
});

test('BLIND-02: a WAV clip longer than 60 s or without a byte rate is refused (AUD-DATA-01)', () => {
  // 60 s exactly at 100 bytes/s is accepted, one more second is not.
  assert.equal(media.sanitizeAudio(wavWithInfo('x', { byteRate: 100, dataBytes: 6000 })).mime, 'audio/wav');
  assert.throws(() => media.sanitizeAudio(wavWithInfo('x', { byteRate: 100, dataBytes: 6100 })), code('MEDIA_INVALID'));
  assert.throws(() => media.sanitizeAudio(wavWithInfo('x', { byteRate: 0 })), code('MEDIA_INVALID'));
});

test('BLIND-02: sanitizeAudio keeps only fmt/data chunks of a WAV (LIST/INFO dropped, RIFF size rewritten)', () => {
  const { data, mime } = media.sanitizeAudio(wavWithInfo());
  assert.equal(mime, 'audio/wav');
  assert.equal(data.includes(Buffer.from('SECRET-WAV-ARTIST')), false);
  assert.equal(data.includes(Buffer.from('LIST')), false);
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.ok(data.includes(Buffer.from('fmt ')) && data.includes(Buffer.from('data')));
});

test('BLIND-02: foreign, disguised, truncated, tag-only and oversized audio are refused', () => {
  assert.throws(() => media.sanitizeAudio(Buffer.from('OggS\0\x02rest-of-an-ogg-file')), code('MEDIA_TYPE'), 'OGG not accepted yet');
  assert.throws(() => media.sanitizeAudio(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')), code('MEDIA_TYPE'));
  assert.throws(() => media.sanitizeAudio(Buffer.from('#!/bin/sh\nrm -rf /')), code('MEDIA_TYPE'));
  assert.throws(() => media.sanitizeAudio(id3v2('only a tag, no audio')), code('MEDIA_INVALID'));
  const badFrame = mp3Frame(); badFrame[2] = 0xf0; // bitrate index 15 = invalid
  assert.throws(() => media.sanitizeAudio(badFrame), code('MEDIA_TYPE'), 'no valid frame sync = not an MP3');
  assert.throws(() => media.sanitizeAudio(Buffer.concat([id3v2('x'), badFrame])), code('MEDIA_INVALID'), 'tag followed by garbage');
  assert.throws(() => media.sanitizeAudio(wavWithInfo().subarray(0, 60)), code('MEDIA_INVALID'));
  assert.throws(() => media.sanitizeAudio(mp3WithTags(), 100), code('MEDIA_TOO_LARGE'));
  assert.equal(media.maxAudioBytes(), 10 * 1024 * 1024, 'default limit 10 MB');
});

test('BLIND-02: storeAudio writes <uuid>.mp3 under DATA_DIR/uploads/audio and registers an audio media', async () => {
  const stored = await media.storeAudio(mp3WithTags(), 'designer-1');
  assert.equal(stored.mime, 'audio/mpeg');
  const file = path.join(AUDIO_ROOT, `${stored.id}.mp3`);
  assert.ok(fs.existsSync(file));
  assert.equal(fs.readFileSync(file).includes(Buffer.from('SECRET-TRACK-TITLE')), false);
  const row = await EnigmaMedia.findByPk(stored.id);
  assert.equal(row.kind, 'audio');
  assert.equal(row.uploaded_by, 'designer-1');
  const loaded = await media.readMedia(stored.id);
  assert.equal(loaded.mime, 'audio/mpeg');
});

test('BLIND-02: admin upload API accepts MP3/WAV by magic bytes (10 MB), previews them, and refuses OGG', async () => {
  const api = await startApi(PLAY);
  try {
    const up = await api.call('/internal/admin/media', { method: 'POST', body: mp3WithTags(), actor: 'test-mj' });
    assert.equal(up.status, 201);
    assert.equal(up.json.mime, 'audio/mpeg');
    const wav = await api.call('/internal/admin/media', { method: 'POST', body: wavWithInfo(), actor: 'designer-1' });
    assert.equal(wav.status, 201);
    assert.equal(wav.json.mime, 'audio/wav');
    // A 6 MB WAV (34 s of CD audio) exceeds the image cap (5 MB) but not the audio cap (10 MB).
    const big = wavWithInfo('x', { byteRate: 176_400, dataBytes: 6_000_000 });
    assert.ok(big.length > 5 * 1024 * 1024);
    const bigUp = await api.call('/internal/admin/media', { method: 'POST', body: big, actor: 'test-mj' });
    assert.equal(bigUp.status, 201);
    assert.equal(bigUp.json.durationMs, 34_014);
    assert.equal(up.json.durationMs, Math.round(3 * MP3_FRAME_MS), 'the upload answer carries the measured duration');
    const ogg = await api.call('/internal/admin/media', { method: 'POST', body: Buffer.from('OggS\0\x02aaaaaaaaaaaaaaaaaaaaaaa'), actor: 'test-mj' });
    assert.equal(ogg.status, 415);
    const preview = await api.call(`/internal/admin/media/${up.json.id}`, { actor: 'test-mj' });
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('content-type'), 'audio/mpeg');
    assert.equal((await api.call(`/internal/admin/media/${up.json.id}`, { actor: 'designer-2' })).status, 404);
  } finally {
    await api.close();
  }
});

test('BLIND-02: a blind test only accepts audio clips, and texte image layouts refuse audio media', async () => {
  const [audio] = await threeClips();
  const image = (await media.storeImage(require('canvas').createCanvas(8, 8).toBuffer('image/png'), 'test-mj')).id;
  const [a2, a3] = (await threeClips()).slice(1);
  await assert.rejects(
    addEnigmaToBank({ titre: 'x', type: 'blind_test', payload: { clips: [audio, image, a3] }, reponse_principale: 'X', statut: 'en_stock' }),
    code('MEDIA_TYPE'),
  );
  await assert.rejects(
    addEnigmaToBank({ titre: 'y', type: 'texte', payload: { enonce: 'Qui ?', indices: [null, null, null], autoValidate: false, media: { layout: 'image', imageId: a2 } }, reponse_principale: 'X', statut: 'en_stock' }),
    code('MEDIA_TYPE'),
  );
});

test('BLIND-02: the orphan purge also cleans uploads/audio and keeps clips referenced by a blind test', async () => {
  const { clips } = await activeBlindTest();
  const orphan = path.join(AUDIO_ROOT, '44444444-4444-4444-8444-444444444444.mp3');
  fs.writeFileSync(orphan, mp3Frame());
  const old = new Date(Date.now() - 3600_000);
  fs.utimesSync(orphan, old, old);
  const result = await media.purgeOrphanMedia({ retentionDays: 0 });
  assert.equal(result.orphanFilesDeleted, 1);
  assert.equal(fs.existsSync(orphan), false);
  for (const id of clips) assert.ok(fs.existsSync(path.join(AUDIO_ROOT, `${id}.mp3`)), 'referenced clip kept');
  assert.equal(await EnigmaMedia.count(), 3);
});

// ===========================================================================
// BLIND-06: real clip duration, measured at upload and checked against its stage
// ===========================================================================

test('BLIND-06: sanitizeAudio measures MP3 duration by walking frames (CBR, VBR, MPEG-2, Xing/Info frame skipped)', () => {
  assert.equal(media.sanitizeAudio(mp3Clip(38)).durationMs, Math.round(38 * MP3_FRAME_MS));
  // VBR without Xing: each frame has its own bitrate (and length), the duration only depends on the frame count.
  const frame320 = mpegFrame([0xff, 0xfb, 0xe0, 0x64], 1044);
  const vbr = Buffer.concat([mp3Frame(), frame320, mp3Frame(), frame320]);
  assert.equal(media.sanitizeAudio(vbr).durationMs, Math.round(4 * MP3_FRAME_MS));
  // A leading Xing/Info frame is metadata (silent), not audio.
  const info = mp3Frame(); info.write('Info', 4 + 32, 'latin1');
  assert.equal(media.sanitizeAudio(Buffer.concat([info, mp3Clip(10)])).durationMs, Math.round(10 * MP3_FRAME_MS));
  const xing = mp3Frame(); xing.write('Xing', 4 + 32, 'latin1');
  assert.equal(media.sanitizeAudio(Buffer.concat([xing, mp3Clip(10)])).durationMs, Math.round(10 * MP3_FRAME_MS));
  // MPEG-2 Layer III: 576 samples per frame at 22.05 kHz (64 kbps = 208 bytes).
  const mpeg2 = Buffer.concat(Array.from({ length: 5 }, () => mpegFrame([0xff, 0xf3, 0x80, 0x64], 208)));
  assert.equal(media.sanitizeAudio(mpeg2).durationMs, Math.round(5 * 576 / 22.05));
  // Junk between frames does not hide the rest of the stream: the walk resynchronizes on the next frames.
  const junk = Buffer.concat([mp3Clip(5), Buffer.alloc(300, 0x00), mp3Clip(5)]);
  assert.equal(media.sanitizeAudio(junk).durationMs, Math.round(10 * MP3_FRAME_MS));
  // A truncated last frame still counts (fail closed: never underestimate).
  assert.equal(media.sanitizeAudio(Buffer.concat([mp3Clip(3), mp3Frame().subarray(0, 100)])).durationMs, Math.round(4 * MP3_FRAME_MS));
});

test('BLIND-06: WAV duration comes from data size / byte rate; a clip over 60 s is refused in MP3 too', () => {
  assert.equal(media.sanitizeAudio(wavWithInfo('x', { byteRate: 100, dataBytes: 250 })).durationMs, 2500);
  // 60.5 s tolerated (60 s stage + 0.5 s), 61 s refused, in both formats.
  assert.equal(media.sanitizeAudio(wavWithInfo('x', { byteRate: 100, dataBytes: 6050 })).durationMs, 60_500);
  assert.throws(() => media.sanitizeAudio(mp3Clip(2340)), err => err?.code === 'MEDIA_INVALID' && /1:01/.test(err.message),
    '2340 frames = 61.1 s');
  assert.ok(media.sanitizeAudio(mp3Clip(2310)).durationMs <= 60_500, '2310 frames = 60.3 s accepted');
  // Free-format MP3 (bitrate index 0) cannot be measured: refused with a clear message instead of guessing.
  const free = mp3Frame(); free[2] = 0x00;
  assert.throws(() => media.sanitizeAudio(free), err => err?.code === 'MEDIA_INVALID' && /durée/i.test(err.message));
});

test('BLIND-06: storeAudio records duration_ms, images keep it null', async () => {
  const clip = await media.storeAudio(mp3Clip(38), 'test-mj');
  assert.equal(clip.durationMs, Math.round(38 * MP3_FRAME_MS));
  assert.equal((await EnigmaMedia.findByPk(clip.id)).duration_ms, Math.round(38 * MP3_FRAME_MS));
  const image = await media.storeImage(require('canvas').createCanvas(8, 8).toBuffer('image/png'), 'test-mj');
  assert.equal((await EnigmaMedia.findByPk(image.id)).duration_ms, null);
});

async function storeClips(frameCounts) {
  const ids = [];
  for (const [idx, frames] of frameCounts.entries()) ids.push((await media.storeAudio(mp3Clip(frames, 0x11 * (idx + 1)), 'test-mj')).id);
  return ids;
}

test('BLIND-06: a clip longer than its stage + 0.5 s is refused at save (MEDIA_DURATION), shorter clips are accepted', async () => {
  // 1 s stage: 57 frames = 1.489 s accepted, 58 frames = 1.515 s refused.
  const ok = await storeClips([57, 100, 150]);
  await addEnigmaToBank({ titre: 'ok', type: 'blind_test', payload: { clips: ok }, reponse_principale: 'X', statut: 'en_stock' });
  const [tooLong] = await storeClips([58]);
  const [, c2, c3] = await storeClips([1, 100, 150]);
  await assert.rejects(
    addEnigmaToBank({ titre: 'ko', type: 'blind_test', payload: { clips: [tooLong, c2, c3] }, reponse_principale: 'X', statut: 'en_stock' }),
    err => err?.code === 'MEDIA_DURATION' && /palier 1/.test(err.message) && /1,5 s/.test(err.message) && /attendu 1 s/.test(err.message),
  );
  // A much longer clip (52 s, e.g. the wrong file) names its stage and real length.
  const [song] = await storeClips([2000]);
  await assert.rejects(
    addEnigmaToBank({ titre: 'song', type: 'blind_test', payload: { clips: [c2, c3, song], durations: [5, 10, 30] }, reponse_principale: 'X', statut: 'en_stock' }),
    err => err?.code === 'MEDIA_DURATION' && /palier 3/.test(err.message) && /52,2 s/.test(err.message) && /attendu 30 s/.test(err.message),
  );
  // A clip shorter than its stage is the MJ's choice.
  const [short] = await storeClips([10]);
  await addEnigmaToBank({ titre: 'short', type: 'blind_test', payload: { clips: [short, c2, c3], durations: [1, 5, 10] }, reponse_principale: 'X', statut: 'en_stock' });
});

test('BLIND-06: lowering a stage duration on edit re-checks the clips; the API answers 400 MEDIA_DURATION', async () => {
  const clips = await storeClips([30, 100, 180]); // 0.78 s, 2.6 s, 4.7 s
  const row = await addEnigmaToBank({ titre: 'edit', type: 'blind_test', payload: { clips }, reponse_principale: 'X', statut: 'en_stock' });
  const { updateBankEnigma } = require('../src/services/enigma');
  await assert.rejects(
    updateBankEnigma(row.id, { payload: { clips, durations: [1, 2, 5] } }),
    err => err?.code === 'MEDIA_DURATION' && /palier 2/.test(err.message),
  );
  const api = await startApi(PLAY);
  try {
    const res = await api.call(`/internal/admin/enigmas/${row.id}`, { method: 'PUT', body: { payload: { clips, durations: [1, 2, 5] } }, actor: 'test-mj' });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'MEDIA_DURATION');
  } finally {
    await api.close();
  }
});

test('BLIND-06: clips uploaded before the migration (duration_ms null) are measured and backfilled at the next save, never blocked when unreadable', async () => {
  const clips = await storeClips([30, 100, 180]);
  await EnigmaMedia.update({ duration_ms: null }, { where: {} });
  await addEnigmaToBank({ titre: 'legacy', type: 'blind_test', payload: { clips }, reponse_principale: 'X', statut: 'en_stock' });
  assert.equal((await EnigmaMedia.findByPk(clips[0])).duration_ms, Math.round(30 * MP3_FRAME_MS), 'backfilled from the stored file');

  // A legacy clip too long for its stage is caught by that measurement.
  const [long] = await storeClips([200]);
  await EnigmaMedia.update({ duration_ms: null }, { where: { id: long } });
  await assert.rejects(
    addEnigmaToBank({ titre: 'legacy-long', type: 'blind_test', payload: { clips: [long, clips[1], clips[2]] }, reponse_principale: 'X', statut: 'en_stock' }),
    code('MEDIA_DURATION'),
  );
  assert.equal((await EnigmaMedia.findByPk(long)).duration_ms, null, 'the refused save rolled back the backfill');

  // File gone from disk: the save is not blocked (measured later, served as a clean 404 meanwhile).
  const [gone] = await storeClips([20]);
  await EnigmaMedia.update({ duration_ms: null }, { where: { id: gone } });
  fs.rmSync(path.join(AUDIO_ROOT, `${gone}.mp3`));
  const warn = console.warn; const warnings = [];
  console.warn = (...args) => warnings.push(args.map(String).join(' '));
  try {
    await addEnigmaToBank({ titre: 'legacy-gone', type: 'blind_test', payload: { clips: [gone, clips[1], clips[2]] }, reponse_principale: 'X', statut: 'en_stock' });
  } finally {
    console.warn = warn;
  }
  assert.ok(warnings.some(w => w.includes(gone) && w.startsWith('[WARN]')));
});

// ===========================================================================
// BLIND-03: progressive play, server-side stage gating, rewards
// ===========================================================================

test('BLIND-03: state never leaks the answer nor clip ids, and audio is served only up to the unlocked stage', async () => {
  await activeBlindTest();
  const api = await startApi(PLAY);
  try {
    const publicRes = await api.call('/internal/public/season');
    assert.equal(publicRes.json.enigma.uiMode, 'web');
    assert.ok(!/bohemian/i.test(publicRes.text));

    const { token } = await sessionFor('u1');
    const t = encodeURIComponent(token);
    const state = await api.call(`/internal/play/${t}`);
    assert.equal(state.status, 200);
    assert.equal(state.json.handlerReady, true);
    assert.equal(state.json.state.currentStage, 1);
    assert.equal(state.json.state.answer, null);
    assert.deepEqual(state.json.state.stages.map(s => [s.durationSeconds, s.reward, s.unlocked]), [[1, 10, true], [3, 7, false], [5, 4, false]]);
    assert.ok(!/bohemian|queen/i.test(state.text));
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-4/.test(state.text), 'no media id in the player state');

    const clip1 = await api.call(`/internal/play/${t}/blind-test/audio/1`);
    assert.equal(clip1.status, 200);
    assert.equal(clip1.headers.get('content-type'), 'audio/mpeg');
    assert.equal(clip1.headers.get('cache-control'), 'no-store');
    assert.equal(clip1.headers.get('content-disposition'), 'inline');
    assert.equal(clip1.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(clip1.raw.includes(Buffer.from('SECRET-TRACK-TITLE')), false);
    assert.equal(clip1.raw[4 + 0x10], 0x11, 'first clip bytes');

    for (const stage of ['2', '3']) {
      const early = await api.call(`/internal/play/${t}/blind-test/audio/${stage}`);
      assert.equal(early.status, 403, `stage ${stage} locked`);
      assert.equal(early.json.error, 'STAGE_LOCKED');
    }
    for (const stage of ['0', '4', 'abc', '1.5']) {
      assert.equal((await api.call(`/internal/play/${t}/blind-test/audio/${stage}`)).status, 400);
    }
    assert.equal((await api.call('/internal/play/not-a-token/blind-test/audio/1')).status, 401);

    const wrong = await api.call(`/internal/play/${t}/action`, { method: 'POST', body: { action: 'guess', stage: 1, answer: 'Stairway to Heaven' } });
    assert.equal(wrong.status, 200);
    assert.equal(wrong.json.result.currentStage, 2);
    assert.equal(wrong.json.result.stages[0].guess, 'Stairway to Heaven');
    assert.equal(wrong.json.result.stages[0].correct, false);
    assert.equal((await api.call(`/internal/play/${t}/blind-test/audio/2`)).status, 200);
    assert.equal((await api.call(`/internal/play/${t}/blind-test/audio/3`)).status, 403);
  } finally {
    await api.close();
  }
});

test('BLIND-03: wrong guess and skip unlock the next stage, duplicates and empty answers consume nothing, solving credits the stage reward once', async () => {
  await activeBlindTest();
  const { session, token } = await sessionFor('u1');
  const s1 = await submitBlindTestAction(session, { action: 'guess', stage: 1, answer: 'Stairway' }, PLAY);
  assert.equal(s1.currentStage, 2);
  await assert.rejects(submitBlindTestAction(session, { action: 'guess', stage: 2, answer: 'stairway' }, PLAY), code('BLIND_DUPLICATE'));
  await assert.rejects(submitBlindTestAction(session, { action: 'guess', stage: 2, answer: '  ?! ' }, PLAY), code('BLIND_EMPTY'));
  await assert.rejects(submitBlindTestAction(session, { action: 'dance', stage: 2 }, PLAY), code('BLIND_ACTION'));
  const s2 = await submitBlindTestAction(session, { action: 'skip', stage: 2 }, PLAY);
  assert.equal(s2.currentStage, 3);
  assert.equal(s2.stages[1].skipped, true);
  const s3 = await submitBlindTestAction(session, { action: 'guess', stage: 3, answer: 'bohemian rapsody' }, PLAY);
  assert.equal(s3.solved, true);
  assert.equal(s3.completed, true);
  assert.equal(s3.solvedStage, 3);
  assert.equal(s3.rewardPieces, 4);
  assert.equal(s3.answer, 'Bohemian Rhapsody', 'answer revealed once the player is done');
  assert.equal((await Joueur.findByPk('u1')).pieces, 24);
  const plateau = await Plateau.findByPk(1);
  assert.deepEqual(plateau.enigme_gagnants.map(g => g.discord_id), ['u1']);
  // The link is consumed: no more state, actions or audio.
  await assert.rejects(resolveMagicLinkToken(token, PLAY), err => err instanceof MagicLinkError && err.code === 'USED');
  await assert.rejects(submitBlindTestAction(session, { action: 'skip', stage: 3 }, PLAY), err => err instanceof MagicLinkError && err.code === 'USED');
  // Clicking the Discord button again gives the personal recap, not a new link.
  const again = await createBlindTestMagicLinkForPlayer('u1', PLAY);
  assert.equal(again.kind, 'already_completed');
  assert.equal(again.solvedStage, 3);
});

test('BLIND-03: first-stage solve pays 10, three misses complete the game with the participation reward', async () => {
  await activeBlindTest({ payload: { participationReward: 1 } });
  const a = await sessionFor('u1');
  const won = await submitBlindTestAction(a.session, { action: 'guess', stage: 1, answer: 'Queen Bohemian Rhapsody' }, PLAY);
  assert.equal(won.solvedStage, 1);
  assert.equal(won.rewardPieces, 10);
  assert.equal((await Joueur.findByPk('u1')).pieces, 30);

  const b = await sessionFor('u2');
  await submitBlindTestAction(b.session, { action: 'guess', stage: 1, answer: 'one' }, PLAY);
  await submitBlindTestAction(b.session, { action: 'guess', stage: 2, answer: 'two' }, PLAY);
  const lost = await submitBlindTestAction(b.session, { action: 'guess', stage: 3, answer: 'three' }, PLAY);
  assert.equal(lost.completed, true);
  assert.equal(lost.solved, false);
  assert.equal(lost.rewardPieces, 1);
  assert.equal(lost.answer, 'Bohemian Rhapsody');
  assert.equal((await Joueur.findByPk('u2')).pieces, 16);

  // Skipping all three stages never earns the participation reward (anti-farming).
  const c = await sessionFor('u3');
  for (let i = 0; i < 3; i += 1) await submitBlindTestAction(c.session, { action: 'skip', stage: i + 1 }, PLAY);
  const row = await EnigmaAttempt.findOne({ where: { discord_id: 'u3' } });
  assert.ok(row.completed_at);
  assert.equal(row.reward_pieces, 0);
  assert.equal((await Joueur.findByPk('u3')).pieces, 10);
});

test('BLIND-03: concurrent submissions are serialized (no double credit, no stage overflow)', async () => {
  await activeBlindTest();
  const { session } = await sessionFor('u1');
  const results = await Promise.allSettled([
    submitBlindTestAction(session, { action: 'guess', stage: 1, answer: 'Bohemian Rhapsody' }, PLAY),
    submitBlindTestAction(session, { action: 'guess', stage: 1, answer: 'Bohemian Rhapsody!' }, PLAY),
    submitBlindTestAction(session, { action: 'skip', stage: 1 }, PLAY),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, 'only the first action on stage 1 is applied');
  assert.ok(results.some(r => r.status === 'fulfilled' && r.value.solved));
  assert.equal((await Joueur.findByPk('u1')).pieces, 30);
  const row = await EnigmaAttempt.findOne({ where: { discord_id: 'u1' } });
  assert.ok(row.attempts.length <= BLIND_TEST_STAGES);
});

test('BLIND-03: an action aimed at a stage already played is refused STALE (double tap, second tab — AUD-LOCK-01)', async () => {
  await activeBlindTest();
  const { session } = await sessionFor('u1');
  // Parallel double tap: the second one is refused (lock busy, or STALE once the first has committed).
  const results = await Promise.allSettled([
    submitBlindTestAction(session, { action: 'skip', stage: 1 }, PLAY),
    submitBlindTestAction(session, { action: 'skip', stage: 1 }, PLAY),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  // Replayed after the first one committed (slow network, second tab): STALE, stage 2 untouched.
  await assert.rejects(submitBlindTestAction(session, { action: 'skip', stage: 1 }, PLAY), code('STALE'));
  let row = await EnigmaAttempt.findOne({ where: { discord_id: 'u1' } });
  assert.deepEqual(row.attempts, [''], 'stage 2 is still to play');

  // A guess sent for the old stage does not consume stage 2 either.
  await assert.rejects(submitBlindTestAction(session, { action: 'guess', stage: 1, answer: 'Stairway' }, PLAY), code('STALE'));
  // Missing, non-integer or out-of-range stage: malformed action, nothing consumed.
  for (const stage of [undefined, '2', 2.5, 0, 4]) {
    await assert.rejects(submitBlindTestAction(session, { action: 'skip', stage }, PLAY), code('BLIND_ACTION'));
  }
  row = await EnigmaAttempt.findOne({ where: { discord_id: 'u1' } });
  assert.equal(row.attempts.length, 1);
  assert.equal((await submitBlindTestAction(session, { action: 'skip', stage: 2 }, PLAY)).currentStage, 3);
});

test('BLIND-03: the internal API answers 400 STALE for an outdated stage (same contract as the quiz)', async () => {
  await activeBlindTest();
  const api = await startApi(PLAY);
  try {
    const { token } = await sessionFor('u1');
    const t = encodeURIComponent(token);
    assert.equal((await api.call(`/internal/play/${t}/action`, { method: 'POST', body: { action: 'skip', stage: 1 } })).status, 200);
    const stale = await api.call(`/internal/play/${t}/action`, { method: 'POST', body: { action: 'skip', stage: 1 } });
    assert.equal(stale.status, 400);
    assert.equal(stale.json.error, 'STALE');
  } finally {
    await api.close();
  }
});

test('BLIND-03: ghosts, ile_defis (bonus die, no coins), closed enigma and wrong scope are handled', async () => {
  await activeBlindTest();
  await assert.rejects(createBlindTestMagicLinkForPlayer('ghost1', PLAY), code('GHOST'));
  // /deviner stays blocked for a web enigma.
  await assert.rejects(recordGuess('u2', PLAY, 'Bohemian Rhapsody'), code('WEB_ENIGMA'));

  await Plateau.update({ game_mode: 'ile_defis', mode_data: {} }, { where: { id: 1 } });
  const { session } = await sessionFor('u1');
  const won = await submitBlindTestAction(session, { action: 'guess', stage: 1, answer: 'Bohemian Rhapsody' }, PLAY);
  assert.equal(won.rewardPieces, 0);
  assert.ok(won.bonusDie, 'ile_defis grants the bracket die');
  assert.equal((await Joueur.findByPk('u1')).pieces, 20);

  const u2 = await sessionFor('u2');
  await finishEnigmaWithDetails(CLOSE);
  await assert.rejects(resolveMagicLinkToken(u2.token, CLOSE), err => err.code === 'REVOKED');
  await assert.rejects(getBlindTestPlayState({ ...u2.session, scope: 'motus' }, PLAY), err => err.code === 'SCOPE');
});

test('BLIND-05: SlidingWindowRateLimiter counts per key over a sliding window, survives clock jumps and stays bounded', () => {
  const limiter = new SlidingWindowRateLimiter({ limit: 3, windowMs: 1000, maxKeys: 2 });
  const t0 = 1_000_000;
  assert.deepEqual([1, 2, 3, 4].map(i => limiter.hit('a', t0 + i)), [true, true, true, false]);
  assert.equal(limiter.hit('b', t0 + 5), true, 'keys are independent');
  assert.equal(limiter.hit('a', t0 + 1001), true, 'the oldest hit left the window');
  assert.equal(limiter.hit('a', t0 + 1001), false, 'refused hits are not recorded, accepted ones are');
  // A clock moved backwards (dev clock) must not lock a key out for the size of the jump.
  assert.equal(limiter.hit('a', t0 - 60_000), true);
  // Bounded memory: a third key evicts the least recently used one.
  limiter.hit('c', t0 + 2000);
  assert.equal(limiter.size, 2);
  assert.ok(!limiter.has('b'));
  limiter.clear();
  assert.equal(limiter.size, 0);
});

test('BLIND-05: clips are streamed with their exact length, a large WAV arrives intact, a missing file is a clean 404 (AUD-PERF-01)', async () => {
  const { clips } = await activeBlindTest();
  // Swap stage 1 for a ~2 MB WAV (20 s at 100 000 bytes/s).
  const big = await media.storeAudio(wavWithInfo('x', { byteRate: 100_000, dataBytes: 2_000_000 }), 'test-mj');
  const enigme = await Enigme.findOne({ where: { type: 'blind_test' } });
  await enigme.update({ payload: { ...enigme.payload, clips: [big.id, clips[1], clips[2]] } });
  const api = await startApi(PLAY);
  try {
    const { token } = await sessionFor('u1');
    const t = encodeURIComponent(token);
    // Proof of streaming: reading a clip whole (fs.readFile) is forbidden during the request.
    const fsp = require('node:fs/promises');
    const originalReadFile = fsp.readFile;
    fsp.readFile = async (file, ...rest) => {
      if (String(file).startsWith(AUDIO_ROOT)) throw new Error('clip buffered with readFile instead of streamed');
      return originalReadFile(file, ...rest);
    };
    let clip;
    try {
      clip = await api.call(`/internal/play/${t}/blind-test/audio/1`);
    } finally {
      fsp.readFile = originalReadFile;
    }
    assert.equal(clip.status, 200);
    assert.equal(clip.headers.get('content-type'), 'audio/wav');
    assert.equal(Number(clip.headers.get('content-length')), big.size);
    assert.deepEqual(clip.raw, fs.readFileSync(path.join(AUDIO_ROOT, `${big.id}.wav`)));

    fs.rmSync(path.join(AUDIO_ROOT, `${big.id}.wav`));
    const missing = await api.call(`/internal/play/${t}/blind-test/audio/1`);
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'NOT_FOUND');
  } finally {
    await api.close();
  }
});

test('BLIND-05: clip requests are limited per magic link (429 RATE_LIMITED), per token and over a sliding minute', async () => {
  await activeBlindTest();
  let clock = PLAY;
  const api = await startApi(() => clock);
  try {
    const a = encodeURIComponent((await sessionFor('u1')).token);
    const b = encodeURIComponent((await sessionFor('u2')).token);
    assert.equal(BLIND_TEST_AUDIO_RATE_LIMIT.limit, 30);
    for (let i = 0; i < BLIND_TEST_AUDIO_RATE_LIMIT.limit; i += 1) {
      assert.equal((await api.call(`/internal/play/${a}/blind-test/audio/1`)).status, 200);
    }
    const limited = await api.call(`/internal/play/${a}/blind-test/audio/1`);
    assert.equal(limited.status, 429);
    assert.equal(limited.json.error, 'RATE_LIMITED');
    // Locked stages count too: probing them cannot bypass the limit.
    assert.equal((await api.call(`/internal/play/${a}/blind-test/audio/3`)).status, 429);
    assert.equal((await api.call(`/internal/play/${b}/blind-test/audio/1`)).status, 200, 'other links unaffected');
    clock = new Date(PLAY.getTime() + BLIND_TEST_AUDIO_RATE_LIMIT.windowMs + 1);
    assert.equal((await api.call(`/internal/play/${a}/blind-test/audio/1`)).status, 200, 'window elapsed');
  } finally {
    await api.close();
  }
});

// ===========================================================================
// BLIND-04: Discord button dispatch & 21:00 close
// ===========================================================================

function buttonInteraction(userId) {
  const followUps = [];
  let deferred = false;
  return {
    followUps,
    user: { id: userId },
    customId: 'play_enigma_web',
    message: { id: 'enigma-msg' },
    isRepliable: () => true,
    isChatInputCommand: () => false,
    isCommand: () => false,
    isModalSubmit: () => false,
    isMessageComponent: () => true,
    isButton: () => true,
    isStringSelectMenu: () => false,
    get deferred() { return deferred; },
    replied: false,
    deferUpdate: async () => { deferred = true; },
    reply: async () => {},
    followUp: async payload => { followUps.push(payload); },
  };
}

test('BLIND-04: the play_enigma_web button issues a blind test link when the active enigma is a blind test', async () => {
  await activeBlindTest();
  setDevClock(PLAY);
  const dispatch = createDispatcher(new Collection());
  const click = buttonInteraction('u1');
  await handleInteraction(click, dispatch);
  assert.equal(click.followUps.length, 1);
  assert.match(click.followUps[0].content, /Blind Test/);
  const url = click.followUps[0].components[0].components[0].data.url;
  assert.ok(url.startsWith('https://play.enigme.test/play/'));
  const session = await resolveMagicLinkToken(decodeURIComponent(url.split('/play/')[1]), PLAY);
  assert.equal(session.scope, 'blind_test');

  const ghost = buttonInteraction('ghost1');
  await handleInteraction(ghost, dispatch);
  assert.match(ghost.followUps[0].content, /fantôme/i);
});

test('BLIND-04: 21:00 close pays participation to unfinished players who guessed, revokes links and announces winners by stage', async () => {
  await activeBlindTest({ payload: { participationReward: 2 } });
  const a = await sessionFor('u1');
  await submitBlindTestAction(a.session, { action: 'guess', stage: 1, answer: 'Bohemian Rhapsody' }, PLAY);
  const b = await sessionFor('u2');
  await submitBlindTestAction(b.session, { action: 'guess', stage: 1, answer: 'Wrong Song' }, PLAY);
  const c = await sessionFor('u3');
  await submitBlindTestAction(c.session, { action: 'skip', stage: 1 }, PLAY);

  setDevClock(CLOSE);
  const client = createFakeClient();
  await triggerEnigmaEnd(client);

  assert.equal((await Joueur.findByPk('u2')).pieces, 17, 'unfinished player who guessed gets participation');
  assert.equal((await Joueur.findByPk('u3')).pieces, 10, 'skip-only player gets nothing');
  await assert.rejects(resolveMagicLinkToken(b.token, CLOSE), err => err.code === 'REVOKED');
  const msg = client.sentEnigmaMessages.map(m => (typeof m === 'string' ? m : m.content)).join('\n');
  assert.match(msg, /FIN DU BLIND TEST/);
  assert.match(msg, /\*\*Bohemian Rhapsody\*\*/);
  assert.match(msg, /1 s[^\n]*<@u1>/);
  assert.ok(!msg.includes('Wrong Song'));

  await finishEnigmaWithDetails(CLOSE);
  assert.equal((await Joueur.findByPk('u2')).pieces, 17, 'idempotent');
});
