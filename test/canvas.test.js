const test = require('node:test');
const assert = require('node:assert/strict');
const { createCanvas, loadImage } = require('canvas');
const {
  generateBoardImage,
  generateZoomedBoardImage,
  generatePodiumImage,
  computePodiumRanks,
  zoomedCaseWindow,
  BOARD_IMAGE_EXTENSION,
} = require('../src/utils/canvas');
const { loadRemoteImage } = require('../src/utils/remote-image');
const nightSky = require('../src/gamemodes/mario_party/maps/night_sky/board');

const players = Array.from({ length: 12 }, (_, i) => ({ discord_id: `p${i}`, position: 1 + (i * 4) % 45, etoiles: i % 4, pieces: i * 3, inventaire: [] }));
const mario = { game_mode: 'mario_party', game_map: 'night_sky', game_variant: 'standard', tour: 12, position_etoile: 20, pieges_actifs: [{ position: 7 }] };
const isJpeg = buffer => buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;

test('the Mario board renders a full-size JPEG small enough for fast uploads', async () => {
  const buffer = await generateBoardImage(players, mario, null);
  assert.equal(BOARD_IMAGE_EXTENSION, 'jpg');
  assert.ok(isJpeg(buffer));
  const image = await loadImage(buffer);
  assert.deepEqual([image.width, image.height], [1920, 1080]);
  assert.ok(buffer.length < 1024 * 1024, `${buffer.length} bytes`);
});

test('island zones and the zoomed view render without Discord access', async () => {
  const island = { game_mode: 'ile_defis', game_map: 'board_game_island', game_variant: 'standard', tour: 3, position_etoile: 0 };
  const islanders = [{ discord_id: 'a', position: 40, etoiles: 0, pieces: 0, inventaire: [] }, { discord_id: 'b', position: 2, etoiles: 0, pieces: 0, inventaire: [] }];
  assert.ok(isJpeg(await generateBoardImage(islanders, island, null, 'volcan')));
  assert.ok(isJpeg(await generateZoomedBoardImage(players[0], players, mario, null)));
});

test('CANV-01: zoomedCaseWindow follows the board graph across wrap-around (40 -> 1) instead of arithmetic IDs', () => {
  const { cases, aheadIds } = zoomedCaseWindow(nightSky.BOARD_CASES, 40);
  assert.deepEqual(cases.map(c => c.id), [38, 39, 40, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...aheadIds], [1, 2, 3, 4, 5, 6]);
});

test('CANV-01: island board prefetches off-zone leaderboard players in addition to visible zone players', async () => {
  const island = { game_mode: 'ile_defis', game_map: 'board_game_island', game_variant: 'standard', tour: 3, position_etoile: 0 };
  const islanders = [
    { discord_id: 'leader_volcan', position: 60, etoiles: 0, pieces: 0, inventaire: [] },
    { discord_id: 'plage_player', position: 3, etoiles: 0, pieces: 0, inventaire: [] },
  ];
  const fetched = [];
  const fakeClient = {
    users: {
      cache: new Map(),
      fetch: async id => {
        fetched.push(id);
        return { id, username: `User_${id}`, displayName: `User_${id}`, avatar: null, displayAvatarURL: () => '' };
      },
    },
  };
  await generateBoardImage(islanders, island, fakeClient, 'plage');
  assert.ok(fetched.includes('plage_player'), 'visible zone player fetched');
  assert.ok(fetched.includes('leader_volcan'), 'off-zone leader fetched for sidebar');
});

test('CANV-02: loadRemoteImage enforces HTTPS Discord CDN allowlist, image Content-Type, and max byte size', async () => {
  const tinyCanvas = createCanvas(4, 4);
  const pngBuffer = tinyCanvas.toBuffer('image/png');
  const makeResponse = (body, headers = {}, ok = true, status = 200) => ({
    ok, status,
    headers: new Headers(headers),
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  });

  await assert.rejects(loadRemoteImage('http://cdn.discordapp.com/avatars/1/a.png', { fetchFn: async () => assert.fail('must not fetch') }), /non autorisé/);
  await assert.rejects(loadRemoteImage('https://evil.example.com/a.png', { fetchFn: async () => assert.fail('must not fetch') }), /non autorisé/);
  await assert.rejects(
    loadRemoteImage('https://cdn.discordapp.com/avatars/1/a.png', {
      fetchFn: async () => makeResponse(pngBuffer, { 'content-type': 'text/html' }),
    }),
    /Type de contenu image invalide/
  );
  await assert.rejects(
    loadRemoteImage('https://cdn.discordapp.com/avatars/1/a.png', {
      maxBytes: 16,
      fetchFn: async () => makeResponse(pngBuffer, { 'content-type': 'image/png', 'content-length': '999' }),
    }),
    /trop volumineuse/
  );
  await assert.rejects(
    loadRemoteImage('https://cdn.discordapp.com/avatars/1/a.png', {
      maxBytes: 16,
      fetchFn: async () => makeResponse(pngBuffer, { 'content-type': 'image/png' }),
    }),
    /trop volumineuse/
  );

  const img = await loadRemoteImage('https://cdn.discordapp.com/avatars/1/a.png', {
    fetchFn: async () => makeResponse(pngBuffer, { 'content-type': 'image/png' }),
  });
  assert.deepEqual([img.width, img.height], [4, 4]);
});

test('CANV-03: computePodiumRanks computes competition ranks and ties for Mario Party and Ile aux Defis', () => {
  assert.deepEqual(computePodiumRanks([], 'mario_party'), []);
  assert.deepEqual(
    computePodiumRanks([{ discord_id: 'solo', etoiles: 2, pieces: 15 }], 'mario_party').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['solo', 1, false]]
  );
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'a', etoiles: 3, pieces: 45 },
      { discord_id: 'b', etoiles: 3, pieces: 20 },
      { discord_id: 'c', etoiles: 1, pieces: 10 },
    ], 'mario_party').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['a', 1, false], ['b', 2, false], ['c', 3, false]]
  );
  // Perfect tie 1st-2nd (stars AND coins)
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'a', etoiles: 3, pieces: 45 },
      { discord_id: 'b', etoiles: 3, pieces: 45 },
      { discord_id: 'c', etoiles: 1, pieces: 10 },
    ], 'mario_party').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['a', 1, true], ['b', 1, true], ['c', 3, false]]
  );
  // Perfect tie 2nd-3rd
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'a', etoiles: 4, pieces: 10 },
      { discord_id: 'b', etoiles: 2, pieces: 20 },
      { discord_id: 'c', etoiles: 2, pieces: 20 },
    ], 'mario_party').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['a', 1, false], ['b', 2, true], ['c', 2, true]]
  );
  // 3-way tie
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'a', etoiles: 2, pieces: 20 },
      { discord_id: 'b', etoiles: 2, pieces: 20 },
      { discord_id: 'c', etoiles: 2, pieces: 20 },
    ], 'mario_party').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['a', 1, true], ['b', 1, true], ['c', 1, true]]
  );
  // Ile aux Defis tie on same position
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'a', position: 73 },
      { discord_id: 'b', position: 73 },
      { discord_id: 'c', position: 50 },
    ], 'ile_defis').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['a', 1, true], ['b', 1, true], ['c', 3, false]]
  );
});

test('CANV-03: generatePodiumImage renders 1200x800 JPEG under 2s for 0..3 players, ties, 0..6 bonus stars, ile_defis and avatar fallbacks', async () => {
  const top3 = [
    { discord_id: 'u1', etoiles: 4, pieces: 52 },
    { discord_id: 'u2', etoiles: 3, pieces: 31 },
    { discord_id: 'u3', etoiles: 2, pieces: 18 },
  ];
  const bonus2 = [
    { id: 'chance', name: 'Étoile de la Chance 🍀', desc: 'Le plus de cases Chance', winners: ['u1'] },
    { id: 'genie', name: 'Étoile du Génie 🧠', desc: "Le plus d'énigmes", winners: ['u2', 'u3'] },
  ];

  const started = Date.now();
  const fullBuffer = await generatePodiumImage(top3, bonus2, null, { mode: 'mario_party', maxTours: 30 });
  const elapsedMs = Date.now() - started;
  assert.ok(isJpeg(fullBuffer), 'podium image must be a valid JPEG');
  const fullImg = await loadImage(fullBuffer);
  assert.deepEqual([fullImg.width, fullImg.height], [1200, 800]);
  assert.ok(elapsedMs < 2000, `podium render took ${elapsedMs}ms, expected < 2000ms`);
  assert.ok(fullBuffer.length < 1024 * 1024, `${fullBuffer.length} bytes`);

  // 0, 1, and 2 players must never crash
  for (const slice of [top3.slice(0, 0), top3.slice(0, 1), top3.slice(0, 2)]) {
    const buf = await generatePodiumImage(slice, [], null, { mode: 'mario_party', maxTours: 15 });
    assert.ok(isJpeg(buf));
    const img = await loadImage(buf);
    assert.deepEqual([img.width, img.height], [1200, 800]);
  }

  // Ties (2-way and 3-way) + 6 bonus stars (including empty winner list)
  const tied3 = [
    { discord_id: 't1', etoiles: 3, pieces: 40 },
    { discord_id: 't2', etoiles: 3, pieces: 40 },
    { discord_id: 't3', etoiles: 3, pieces: 40 },
  ];
  const bonus6 = [
    { id: 'chance', name: 'Étoile de la Chance 🍀', desc: 'Chance', winners: ['t1'] },
    { id: 'malchance', name: 'Étoile de la Malchance 🌩️', desc: 'Malchance', winners: [] },
    { id: 'voyageur', name: 'Étoile du Grand Voyageur 🏃', desc: 'Voyageur', winners: ['t2', 't3'] },
    { id: 'paresseux', name: 'Étoile du Paresseux 🐢', desc: 'Paresseux', winners: ['t1', 't2', 't3'] },
    { id: 'genie', name: 'Étoile du Génie 🧠', desc: 'Génie', winners: ['t2'] },
    { id: 'acheteur', name: "Étoile de l'Acheteur Compulsif 🎒", desc: 'Acheteur', winners: ['t3'] },
  ];
  const tiedBuf = await generatePodiumImage(tied3, bonus6, null, { mode: 'mario_party', maxTours: 25 });
  assert.ok(isJpeg(tiedBuf));
  const tiedImg = await loadImage(tiedBuf);
  assert.deepEqual([tiedImg.width, tiedImg.height], [1200, 800]);

  // Ile aux Defis mode with dragon winners
  const ileBuf = await generatePodiumImage(
    [
      { discord_id: 'd1', position: 73 },
      { discord_id: 'd2', position: 58 },
    ],
    [],
    null,
    { mode: 'ile_defis', dragonWinners: ['d1'] }
  );
  assert.ok(isJpeg(ileBuf));
  const ileImg = await loadImage(ileBuf);
  assert.deepEqual([ileImg.width, ileImg.height], [1200, 800]);

  // Prefetches podium players + bonus winners and gracefully falls back when avatar URL fails or user fetch rejects
  const fetchedIds = [];
  const fakeClient = {
    users: {
      cache: new Map(),
      fetch: async id => {
        fetchedIds.push(id);
        if (id === 'missing_user') throw new Error('404 Unknown User');
        return {
          id,
          username: `Player_${id}`,
          displayName: `Display_${id}`,
          avatar: 'hash_404',
          // Invalid host triggers loadRemoteImage rejection -> clean fallback to circular initials
          displayAvatarURL: () => 'https://invalid.example.test/404.png',
        };
      },
    },
  };
  const fallbackBuf = await generatePodiumImage(
    [
      { discord_id: 'ok_user', etoiles: 2, pieces: 10 },
      { discord_id: 'missing_user', etoiles: 1, pieces: 5 },
    ],
    [{ id: 'genie', name: 'Étoile du Génie 🧠', desc: 'Énigmes', winners: ['bonus_only_user'] }],
    fakeClient,
    { mode: 'mario_party', maxTours: 30 }
  );
  assert.ok(isJpeg(fallbackBuf));
  assert.ok(fetchedIds.includes('ok_user'));
  assert.ok(fetchedIds.includes('missing_user'));
  assert.ok(fetchedIds.includes('bonus_only_user'));
});

