const test = require('node:test');
const assert = require('node:assert/strict');
const { createCanvas, loadImage } = require('canvas');
const {
  generateBoardImage,
  generateZoomedBoardImage,
  generatePodiumImage,
  renderPodiumCanvas,
  computePodiumRanks,
  zoomedCaseWindow,
  BOARD_IMAGE_EXTENSION,
} = require('../src/utils/canvas');
const { stripEmojis, fitText, formatWinnerNames } = require('../src/utils/podium-primitives');
const { buildPodiumAttachment } = require('../src/discord/channels');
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
  // Ile aux Defis tie on same position + consistent default position=1 + defensive descending sort
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'c', position: 50 },
      { discord_id: 'a', position: 73 },
      { discord_id: 'b', position: 73 },
    ], 'ile_defis').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['a', 1, true], ['b', 1, true], ['c', 3, false]]
  );
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'default_pos' },
      { discord_id: 'pos_1', position: 1 },
    ], 'ile_defis').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['default_pos', 1, true], ['pos_1', 1, true]]
  );
  assert.deepEqual(
    computePodiumRanks([
      { discord_id: 'low', etoiles: 1, pieces: 5 },
      { discord_id: 'high', etoiles: 4, pieces: 10 },
      { discord_id: 'mid', etoiles: 2, pieces: 30 },
    ], 'mario_party').map(r => [r.entry.discord_id, r.rank, r.tied]),
    [['high', 1, false], ['mid', 2, false], ['low', 3, false]]
  );
});

test('CANV-03: stripEmojis, fitText and formatWinnerNames handle flags, skin tones, keycaps and UTF-16 surrogate pairs cleanly', () => {
  assert.equal(stripEmojis('Alex 🇫🇷'), 'Alex');
  assert.equal(stripEmojis('Player 1️⃣'), 'Player 1');
  assert.equal(stripEmojis('Bob 👍🏽'), 'Bob');
  assert.equal(stripEmojis('Étoile de la Chance 🍀'), 'Étoile de la Chance');

  const ctx = createCanvas(300, 60).getContext('2d');
  ctx.font = 'bold 20px "DejaVu Sans", Arial, sans-serif';
  // Surrogate-pair string must never be sliced into a lone surrogate
  const stylized = '𝐀𝐥𝐢𝐜𝐞𝐁𝐨𝐛𝐂𝐡𝐚𝐫𝐥𝐢𝐞';
  const truncated = fitText(ctx, stylized, 60);
  assert.ok(truncated.endsWith('…'));
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(truncated), false, 'fitText must never produce a lone UTF-16 surrogate');
  assert.equal(fitText(ctx, 'Hello', 0), '');

  assert.equal(formatWinnerNames(ctx, ['Alice'], 200), 'Alice');
  assert.equal(formatWinnerNames(ctx, ['Alice', 'Bob'], 200), 'Alice & Bob');
  assert.equal(formatWinnerNames(ctx, ['Alice', 'Bob'], 260, 5), 'Alice, Bob +3');
});

test('CANV-03: generatePodiumImage renders 1200x800 JPEG under 2s for 0..3 players, ties, 0..6+ bonus stars, ile_defis and avatar fallbacks', async () => {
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

  // 0, 1, and 2 players must never crash and must visibly differ from the 3-player + bonus render
  const emptyBuf = await generatePodiumImage([], [], null, { mode: 'mario_party', maxTours: 15 });
  const noBonusBuf = await generatePodiumImage(top3, [], null, { mode: 'mario_party', maxTours: 30 });
  assert.notDeepEqual(emptyBuf, noBonusBuf, '3-player podium must visually differ from 0-player podium');
  assert.notDeepEqual(noBonusBuf, fullBuffer, 'bonus stars section must visibly alter the rendered image');

  for (const slice of [top3.slice(0, 1), top3.slice(0, 2)]) {
    const buf = await generatePodiumImage(slice, [], null, { mode: 'mario_party', maxTours: 15 });
    assert.ok(isJpeg(buf));
    const img = await loadImage(buf);
    assert.deepEqual([img.width, img.height], [1200, 800]);
  }

  // Ties (2-way and 3-way) + >6 bonus stars (capped to 6 cards) + unknown runtime id
  const tied3 = [
    { discord_id: 't1', etoiles: 3, pieces: 40 },
    { discord_id: 't2', etoiles: 3, pieces: 40 },
    { discord_id: 't3', etoiles: 3, pieces: 40 },
  ];
  const bonus8 = [
    { id: 'chance', name: 'Étoile de la Chance 🍀', desc: 'Chance', winners: ['t1'] },
    { id: 'malchance', name: 'Étoile de la Malchance 🌩️', desc: 'Malchance', winners: [] },
    { id: 'voyageur', name: 'Étoile du Grand Voyageur 🏃', desc: 'Voyageur', winners: ['t2', 't3'] },
    { id: 'paresseux', name: 'Étoile du Paresseux 🐢', desc: 'Paresseux', winners: ['t1', 't2', 't3', 't4', 't5'] },
    { id: 'genie', name: 'Étoile du Génie 🧠', desc: 'Génie', winners: ['t2'] },
    { id: 'acheteur', name: "Étoile de l'Acheteur Compulsif 🎒", desc: 'Acheteur', winners: ['t3'] },
    { id: 'unknown_runtime_id', name: 'Étoile Mystère', desc: 'Inconnue', winners: ['t1'] },
    { name: 'Étoile Sans ID', desc: 'Sans ID', winners: ['t2'] },
  ];
  const tiedBuf = await generatePodiumImage(tied3, bonus8, null, { mode: 'mario_party', maxTours: 25 });
  assert.ok(isJpeg(tiedBuf));
  const tiedImg = await loadImage(tiedBuf);
  assert.deepEqual([tiedImg.width, tiedImg.height], [1200, 800]);

  // Ile aux Defis mode with 1 and 5 dragon winners (plural heading + +N formatting)
  const ileBuf = await generatePodiumImage(
    [
      { discord_id: 'd1', position: 73 },
      { discord_id: 'd2', position: 58 },
    ],
    [],
    null,
    { mode: 'ile_defis', dragonWinners: ['d1', 'd2', 'd3', 'd4', 'd5'] }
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

test('CANV-03: renderPodiumCanvas draws real avatar pixels, bounds prefetch to displayed winners, and honors timeout budgets', async () => {
  // Build a solid magenta 64x64 avatar Image to prove drawAvatarCircle clips & draws real images
  const avCanvas = createCanvas(64, 64);
  const avCtx = avCanvas.getContext('2d');
  avCtx.fillStyle = '#FF00FF';
  avCtx.fillRect(0, 0, 64, 64);
  const magentaAvatar = await loadImage(avCanvas.toBuffer('image/png'));

  const encodeJpeg = canvas => new Promise((resolve, reject) => canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), 'image/jpeg', { quality: 0.92 }));

  const loadedIds = [];
  const withAvatarBuf = await renderPodiumCanvas(
    [{ discord_id: 'champ', etoiles: 5, pieces: 80 }],
    [{
      id: 'chance',
      name: 'Étoile de la Chance 🍀',
      desc: 'Chance',
      winners: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8', 'w9', 'w10'],
    }],
    async id => {
      loadedIds.push(id);
      return { username: id === 'champ' ? '𝐀𝐥𝐢𝐜𝐞 🇫🇷' : `User_${id}`, avatar: id === 'champ' ? magentaAvatar : null };
    },
    encodeJpeg,
    { mode: 'mario_party', maxTours: 30 }
  );

  // Only champ + first 3 bonus winners must be prefetched (never w4..w10)
  assert.deepEqual(loadedIds.sort(), ['champ', 'w1', 'w2', 'w3']);

  // Verify the 1st-place avatar center (cx=600, baseY=546 -> stepTop=371 -> avatarY=271) contains magenta pixels
  const renderedImg = await loadImage(withAvatarBuf);
  const inspectCanvas = createCanvas(renderedImg.width, renderedImg.height);
  const inspectCtx = inspectCanvas.getContext('2d');
  inspectCtx.drawImage(renderedImg, 0, 0);
  const [r, g, b] = inspectCtx.getImageData(600, 271, 1, 1).data;
  assert.ok(r > 200 && g < 60 && b > 200, `Expected magenta avatar pixels at (600,271), got rgb(${r},${g},${b})`);

  // Dragon section prefetch is also bounded to 4 displayed avatars
  const dragonLoaded = [];
  await renderPodiumCanvas(
    [{ discord_id: 'd1', position: 73 }],
    [],
    async id => { dragonLoaded.push(id); return { username: id, avatar: null }; },
    encodeJpeg,
    { mode: 'ile_defis', dragonWinners: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'] }
  );
  assert.deepEqual(dragonLoaded.sort(), ['d1', 'd2', 'd3', 'd4']);

  // Avatar timeout budget: a stalled resolver does not stall rendering and fast avatars are kept
  const pendingTimers = [];
  const slowResolve = () => new Promise(resolve => {
    pendingTimers.push(setTimeout(() => resolve({ username: 'Late', avatar: null }), 5000));
  });
  try {
    const slowStart = Date.now();
    const timedOutBuf = await renderPodiumCanvas(
      [
        { discord_id: 'fast', etoiles: 3, pieces: 20 },
        { discord_id: 'hanging', etoiles: 2, pieces: 10 },
      ],
      [],
      id => (id === 'fast'
        ? Promise.resolve({ username: 'FastUser', avatar: magentaAvatar })
        : slowResolve()),
      encodeJpeg,
      { mode: 'mario_party', avatarTimeoutMs: 40 }
    );
    assert.ok(isJpeg(timedOutBuf));
    assert.ok(Date.now() - slowStart < 500, 'Hanging avatar resolver must respect avatarTimeoutMs');

    // buildPodiumAttachment global render timeout falls back gracefully to null
    const attStart = Date.now();
    const timedOutAttachment = await buildPodiumAttachment(
      [{ discord_id: 'p1', etoiles: 1, pieces: 1 }],
      [],
      null,
      { mode: 'mario_party' },
      () => new Promise(resolve => {
        pendingTimers.push(setTimeout(() => resolve(Buffer.alloc(0)), 5000));
      }),
      40
    );
    assert.equal(timedOutAttachment, null);
    assert.ok(Date.now() - attStart < 500, 'buildPodiumAttachment must honor its render timeout');
  } finally {
    for (const timer of pendingTimers) clearTimeout(timer);
  }
});

