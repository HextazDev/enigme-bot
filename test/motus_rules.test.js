const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  sequelize,
  Plateau,
  Joueur,
  EnigmaAttempt,
} = require('../src/db/models');
const { migrate } = require('../src/db/migrations');
const {
  normalizeMotusWord,
  evaluateMotusGuess,
  resolveMotusReward,
  DEFAULT_MOTUS_REWARDS,
  motusFormat,
} = require('../src/enigmas/formats/motus');
const { requireEnigmaFormat } = require('../src/enigmas/registry');
const { addEnigmaToBank, finishEnigmaWithDetails, recordGuess } = require('../src/services/enigma');
const { createMotusMagicLinkForPlayer, submitMotusGuess } = require('../src/services/motus');
const { resolveMagicLinkToken, MagicLinkError } = require('../src/services/magic-link');
const { dailyTransition } = require('../src/services/season');
const { triggerEnigmaEnd } = require('../src/game/enigma');
const { createInternalApiServer } = require('../src/api/server');
const { handleInteraction } = require('../src/discord/interaction');
const { createDispatcher } = require('../src/discord/router');
const { Collection } = require('discord.js');
const { setDevClock, resetDevClock } = require('../src/utils/clock');
const config = require('../src/config');

const API_SECRET = 'test-motus-internal-api-secret-32chars';

function createFakeClient() {
  const sentEnigmaMessages = [];
  const usersMap = new Map([
    ['u1', { id: 'u1', username: 'Lumen', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1/a.png' }],
    ['u2', { id: 'u2', username: 'Brindille', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/2/b.png' }],
    ['u3', { id: 'u3', username: 'Kora', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/3/k.png' }],
    ['ghost1', { id: 'ghost1', username: 'Orage', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/4/o.png' }],
  ]);
  const guild = {
    members: {
      fetch: async id => {
        if (id === 'designer-1') {
          return {
            id,
            roles: { cache: new Map([['role-concepteur', { id: 'role-concepteur' }]]) },
          };
        }
        return { id, roles: { cache: new Map() } };
      },
    },
  };
  const enigmaChan = {
    id: 'test-enigma',
    send: async msg => {
      sentEnigmaMessages.push(msg);
      return { id: `msg-${sentEnigmaMessages.length}` };
    },
  };
  return {
    sentEnigmaMessages,
    isReady: () => true,
    uptime: 120_000,
    users: {
      cache: usersMap,
      fetch: async id => {
        const u = usersMap.get(id);
        if (!u) throw new Error('Unknown user');
        return u;
      },
    },
    guilds: {
      cache: new Map([['test-guild', guild]]),
      fetch: async () => guild,
    },
    channels: {
      cache: new Map([['test-enigma', enigmaChan]]),
      fetch: async id => (id === 'test-enigma' ? enigmaChan : null),
    },
  };
}

let prevWebPublicUrl;
let prevGuildId;
let prevConcepteurRole;
let prevMjUserId;
let prevDevMode;

beforeEach(async () => {
  prevWebPublicUrl = config.webPublicUrl;
  prevGuildId = config.guildId;
  prevConcepteurRole = config.roleConcepteurEnigmeId;
  prevMjUserId = config.mjUserId;
  prevDevMode = config.devMode;
  config.webPublicUrl = 'https://play.enigme.test';
  config.guildId = 'test-guild';
  config.roleConcepteurEnigmeId = 'role-concepteur';
  config.mjUserId = 'test-mj';
  config.devMode = true;
  resetDevClock();

  await sequelize.drop();
  await sequelize.query('DROP TABLE IF EXISTS schema_migrations');
  await migrate(sequelize);

  await Plateau.create({
    id: 1,
    tour: 4,
    enigme_status: 'finished',
    position_etoile: 10,
    pieges_actifs: [],
    blocs_caches: {},
    game_mode: 'mario_party',
    game_variant: 'standard',
    game_map: 'night_sky',
    mode_data: {},
  });
  await Joueur.bulkCreate([
    { discord_id: 'u1', pieces: 20, etoiles: 1, est_fantome: false },
    { discord_id: 'u2', pieces: 15, etoiles: 0, est_fantome: false },
    { discord_id: 'u3', pieces: 10, etoiles: 0, est_fantome: false },
    { discord_id: 'ghost1', pieces: 5, etoiles: 0, est_fantome: true },
  ]);
});

afterEach(() => {
  config.webPublicUrl = prevWebPublicUrl;
  config.guildId = prevGuildId;
  config.roleConcepteurEnigmeId = prevConcepteurRole;
  config.mjUserId = prevMjUserId;
  config.devMode = prevDevMode;
  resetDevClock();
});

// =========================================================================
// MOTUS-01: Pure algorithm (double letters, accents, casing, validation)
// =========================================================================

test('MOTUS-01: normalizeMotusWord handles accents, ligatures, casing and rejects non-letters', () => {
  assert.equal(normalizeMotusWord('étoile'), 'ETOILE');
  assert.equal(normalizeMotusWord('  Château  '), 'CHATEAU');
  assert.equal(normalizeMotusWord('cœur'), 'COEUR');
  assert.equal(normalizeMotusWord('ça'), 'CA');
  assert.equal(normalizeMotusWord('AÉROPORT'), 'AEROPORT');
  assert.equal(normalizeMotusWord('mot-1'), null);
  assert.equal(normalizeMotusWord('mot deux'), null);
  assert.equal(normalizeMotusWord('12345'), null);
  assert.equal(normalizeMotusWord(''), null);
});

test('MOTUS-01: evaluateMotusGuess prioritizes exact matches before present and handles double letters', () => {
  // Secret has ONE 'E' at index 0; guess has TWO 'E' (index 0 exact, index 4 extra) -> index 0 correct, index 4 absent
  const res1 = evaluateMotusGuess('ÉTOILE', 'entier');
  // Secret: E T O I L E -> WAIT ETOILE has TWO E's (0 and 5)! Let's test single-E secret:
  assert.equal(res1.normalizedGuess, 'ENTIER');
  // E(0)=E -> correct; N -> absent; T(2)!=O, T at 1 -> present; I(3)=I -> correct; E(4)!=L, E at 5 -> present; R -> absent
  assert.deepEqual(res1.statuses, ['correct', 'absent', 'present', 'correct', 'present', 'absent']);
  assert.equal(res1.solved, false);

  // Secret has ONE 'E' at index 1 ('PERLE' has 2, 'MERCI' has 1 at index 1):
  // Guess 'MELEE' vs secret 'MERCI': M(0) correct, E(1) correct (consumes the only E), L absent, E(3) absent, E(4) absent
  const singleE = evaluateMotusGuess('MERCI', 'MELEE');
  assert.deepEqual(singleE.statuses, ['correct', 'correct', 'absent', 'absent', 'absent']);
  assert.equal(singleE.solved, false);

  // Secret 'ARBRE' (2 R at idx 1, 3): guess 'RARES' -> R(0) present, A(1) present, R(2) present, E(3) present, S(4) absent
  const doubleR = evaluateMotusGuess('ARBRE', 'RARES');
  assert.deepEqual(doubleR.statuses, ['present', 'present', 'present', 'present', 'absent']);

  // Secret 'ARBRE' (2 R): guess 'TRRRR' -> R(1) correct, R(3) correct -> R(2) absent, R(4) absent (all 2 R's used by correct)
  const overR = evaluateMotusGuess('ARBRE', 'TRRRR');
  assert.deepEqual(overR.statuses, ['absent', 'correct', 'absent', 'correct', 'absent']);

  // Exact match with accents and lowercase
  const solved = evaluateMotusGuess('ÉTOILE', 'étoile');
  assert.deepEqual(solved.statuses, ['correct', 'correct', 'correct', 'correct', 'correct', 'correct']);
  assert.equal(solved.solved, true);
});

test('MOTUS-01: evaluateMotusGuess rejects wrong length and non-alphabetic words without penalty', () => {
  assert.throws(
    () => evaluateMotusGuess('ETOILE', 'E'),
    err => err.code === 'MOTUS_LENGTH',
  );
  assert.throws(
    () => evaluateMotusGuess('ETOILE', 'ETOILES'),
    err => err.code === 'MOTUS_LENGTH',
  );
  assert.throws(
    () => evaluateMotusGuess('ETOILE', 'ETO1LE'),
    err => err.code === 'MOTUS_WORD',
  );
});

test('MOTUS-01: format registration, payload validation and reward barème', () => {
  const format = requireEnigmaFormat('motus');
  assert.equal(format.id, 'motus');
  assert.equal(format.uiMode, 'web');

  const valid = motusFormat.validatePayload({});
  assert.equal(valid.maxAttempts, 6);
  assert.equal(valid.revealFirstLetter, true);
  assert.deepEqual(valid.rewardsByAttempt, [...DEFAULT_MOTUS_REWARDS]);
  assert.equal(valid.participationReward, 1);

  assert.equal(resolveMotusReward(valid, true, 1), 10);
  assert.equal(resolveMotusReward(valid, true, 2), 10);
  assert.equal(resolveMotusReward(valid, true, 3), 7);
  assert.equal(resolveMotusReward(valid, true, 4), 7);
  assert.equal(resolveMotusReward(valid, true, 5), 4);
  assert.equal(resolveMotusReward(valid, true, 6), 2);
  assert.equal(resolveMotusReward(valid, false, 6), 1);

  // Rejects invalid maxAttempts / rewards length / unknown keys
  assert.throws(() => motusFormat.validatePayload({ maxAttempts: 1 }), err => err.code === 'PAYLOAD');
  assert.throws(() => motusFormat.validatePayload({ maxAttempts: 11 }), err => err.code === 'PAYLOAD');
  assert.throws(() => motusFormat.validatePayload({ maxAttempts: 5, rewardsByAttempt: [10, 7] }), err => err.code === 'PAYLOAD');
  assert.throws(() => motusFormat.validatePayload({ unknownKey: true }), err => err.code === 'PAYLOAD');

  // Rejects invalid secret words (too short, spaces, numbers)
  assert.throws(() => motusFormat.validateAnswer('AB', valid), err => err.code === 'MOTUS_SECRET');
  assert.throws(() => motusFormat.validateAnswer('DEUX MOTS', valid), err => err.code === 'MOTUS_SECRET');
  assert.equal(motusFormat.validateAnswer('étoile', valid), 'ETOILE');

  // Mirror never leaks the secret word and has no hints
  const mirror = motusFormat.extractMirror(valid);
  assert.deepEqual(mirror.hints, [null, null, null]);
  assert.ok(!mirror.text.includes('ETOILE'));
});

// =========================================================================
// MOTUS-02 & MOTUS-03: Full lifecycle, API anti-spoil, concurrency, Discord
// =========================================================================

test('MOTUS-02: dailyTransition activates Motus, /deviner is blocked, play session resumes & never leaks secret before end', async () => {
  const publishTime = new Date('2026-12-02T16:00:00.000Z'); // 17:00 Paris
  const playTime = new Date('2026-12-02T16:30:00.000Z'); // 17:30 Paris

  const bankRow = await addEnigmaToBank({
    titre: 'Motus spatial',
    type: 'motus',
    payload: {
      maxAttempts: 6,
      revealFirstLetter: true,
      rewardsByAttempt: [10, 10, 7, 7, 4, 2],
      participationReward: 1,
    },
    reponse_principale: 'Comète',
    date_programmee: '2026-12-02',
    statut: 'planifiee',
  });
  assert.equal(bankRow.reponse_principale, 'COMETE');

  const transition = await dailyTransition(publishTime);
  assert.equal(transition.kind, 'enigma');
  assert.equal(transition.enigmaType, 'motus');
  assert.equal(transition.enigmaId, bankRow.id);

  // /deviner must be blocked without cooldown or coin
  await assert.rejects(
    recordGuess('u1', playTime, 'COMETE'),
    err => err.code === 'WEB_ENIGMA',
  );
  const u1Before = await Joueur.findByPk('u1');
  assert.equal(u1Before.pieces, 20);
  assert.equal(u1Before.last_deviner_time, null);

  // Create magic link and check internal API
  const client = createFakeClient();
  const server = createInternalApiServer({
    secret: API_SECRET,
    client,
    now: () => playTime,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const apiFetch = async (pathname, options = {}) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${API_SECRET}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };

  try {
    // Public season endpoint must NOT leak COMETE
    const publicRes = await apiFetch('/internal/public/season');
    assert.equal(publicRes.status, 200);
    assert.equal(publicRes.json.enigma.type, 'motus');
    assert.equal(publicRes.json.enigma.uiMode, 'web');
    assert.ok(!publicRes.text.toUpperCase().includes('COMETE'));

    // Generate personal magic link for u1
    const issued = await createMotusMagicLinkForPlayer('u1', playTime);
    assert.equal(issued.kind, 'link');
    assert.ok(issued.link.url.startsWith('https://play.enigme.test/play/'));

    // GET /internal/play/:token AND /internal/play/:token/motus both return state WITHOUT secret word
    const s1 = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}`);
    assert.equal(s1.status, 200);
    assert.equal(s1.json.handlerReady, true);
    assert.equal(s1.json.state.wordLength, 6);
    assert.equal(s1.json.state.firstLetter, 'C');
    assert.equal(s1.json.state.maxAttempts, 6);
    assert.equal(s1.json.state.completed, false);
    assert.equal(s1.json.state.secretWord, null);
    assert.ok(!s1.text.includes('COMETE'));

    const s1Alias = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}/motus`);
    assert.equal(s1Alias.status, 200);
    assert.equal(s1Alias.json.wordLength, 6);
    assert.ok(!s1Alias.text.includes('COMETE'));

    // Invalid length guess -> 400 without consuming attempt
    const badLen = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}/motus/guess`, {
      method: 'POST',
      body: { word: 'CO' },
    });
    assert.equal(badLen.status, 400);
    assert.equal(badLen.json.error, 'MOTUS_LENGTH');

    // Wrong first letter when revealFirstLetter=true -> 400 without consuming attempt
    const badFirst = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}/motus/guess`, {
      method: 'POST',
      body: { word: 'SOLEIL' },
    });
    assert.equal(badFirst.status, 400);
    assert.equal(badFirst.json.error, 'MOTUS_FIRST_LETTER');

    // Valid wrong guess #1
    const g1 = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}/motus/guess`, {
      method: 'POST',
      body: { word: 'carton' },
    });
    assert.equal(g1.status, 200);
    assert.equal(g1.json.attempts.length, 1);
    assert.equal(g1.json.solved, false);
    assert.equal(g1.json.completed, false);
    assert.equal(g1.json.secretWord, null);
    assert.ok(!g1.text.includes('COMETE'));

    // Duplicate guess rejected without consuming an attempt
    const dup = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}/motus/guess`, {
      method: 'POST',
      body: { word: 'CARTON' },
    });
    assert.equal(dup.status, 400);
    assert.equal(dup.json.error, 'MOTUS_DUPLICATE');

    // Re-opening the same link resumes exactly at 1 attempt
    const resumed = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}`);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.json.state.attempts.length, 1);
    assert.equal(resumed.json.state.attempts[0].word, 'CARTON');

    // Valid wrong guess #2 via /action
    const g2 = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}/action`, {
      method: 'POST',
      body: { word: 'COLERE' },
    });
    assert.equal(g2.status, 200);
    assert.equal(g2.json.result.attempts.length, 2);

    // Winning guess #3 -> 7 pieces (barème 3-4 essais = 7) + Dé d'Or (17:30 -> 17h-18h)
    const g3 = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}/action`, {
      method: 'POST',
      body: { word: 'comète' },
    });
    assert.equal(g3.status, 200);
    assert.equal(g3.json.result.solved, true);
    assert.equal(g3.json.result.completed, true);
    assert.equal(g3.json.result.secretWord, 'COMETE');
    assert.equal(g3.json.result.rewardPieces, 7);
    assert.equal(g3.json.result.bonusDie, 'gold');
    assert.equal(g3.json.result.winnerRank, 1);

    // Verify player balance & stats updated atomically
    const u1After = await Joueur.findByPk('u1');
    assert.equal(u1After.pieces, 27); // 20 + 7
    assert.equal(u1After.a_trouve_enigme, true);
    assert.equal(u1After.stat_enigmes_trouvees, 1);
    assert.equal(u1After.de_bonus_enigme, 'gold');

    // Token is now closed (used_at set) -> re-opening returns 410 USED
    const reopened = await apiFetch(`/internal/play/${encodeURIComponent(issued.link.token)}`);
    assert.equal(reopened.status, 410);
    assert.equal(reopened.json.error, 'USED');
  } finally {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeIdleConnections?.();
    });
  }
});

test('MOTUS-02: concurrent double submission cannot exceed maxAttempts or double-credit coins', async () => {
  const publishTime = new Date('2026-12-02T16:00:00.000Z');
  const playTime = new Date('2026-12-02T16:30:00.000Z');

  await addEnigmaToBank({
    titre: 'Motus 2 essais',
    type: 'motus',
    payload: {
      maxAttempts: 2,
      revealFirstLetter: false,
      rewardsByAttempt: [10, 5],
      participationReward: 1,
    },
    reponse_principale: 'PHARE',
    date_programmee: '2026-12-02',
    statut: 'planifiee',
  });
  await dailyTransition(publishTime);

  const issued1 = await createMotusMagicLinkForPlayer('u1', playTime);
  const session1 = await resolveMagicLinkToken(issued1.link.token, playTime);

  // Two simultaneous winning guesses: one succeeds, the second fails (BUSY or ALREADY/USED) and never pays twice
  const settledWin = await Promise.allSettled([
    submitMotusGuess(session1, 'PHARE', playTime),
    submitMotusGuess(session1, 'PHARE', playTime),
  ]);
  assert.equal(settledWin.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(settledWin.filter(r => r.status === 'rejected').length, 1);
  const u1 = await Joueur.findByPk('u1');
  assert.equal(u1.pieces, 30); // 20 + 10 once!

  // Player u2 exhausts 2 wrong attempts -> gets 1 participation coin and cannot submit a 3rd
  const issued2 = await createMotusMagicLinkForPlayer('u2', playTime);
  const session2 = await resolveMagicLinkToken(issued2.link.token, playTime);
  await submitMotusGuess(session2, 'POMME', playTime);
  const finalFail = await submitMotusGuess(session2, 'POIRE', playTime);
  assert.equal(finalFail.solved, false);
  assert.equal(finalFail.completed, true);
  assert.equal(finalFail.rewardPieces, 1);
  assert.equal(finalFail.secretWord, 'PHARE');

  const u2 = await Joueur.findByPk('u2');
  assert.equal(u2.pieces, 16); // 15 + 1 participation

  await assert.rejects(
    submitMotusGuess(session2, 'PHARE', playTime),
    err => err.code === 'ALREADY' || err instanceof MagicLinkError,
  );
  const attempt2 = await EnigmaAttempt.findOne({ where: { discord_id: 'u2' } });
  assert.equal(attempt2.attempts.length, 2);
});

test('MOTUS-03: Discord play_enigma_web button issues ephemeral 1-click link, blocks ghosts, and 21h close credits partial players & announces spoiler-free recap', async () => {
  const publishTime = new Date('2026-12-02T16:00:00.000Z'); // 17:00 Paris
  const playTime = new Date('2026-12-02T16:45:00.000Z'); // 17:45 Paris
  setDevClock(playTime);

  const bankRow = await addEnigmaToBank({
    titre: 'Motus du soir',
    type: 'motus',
    payload: {
      maxAttempts: 6,
      revealFirstLetter: true,
      rewardsByAttempt: [10, 10, 7, 7, 4, 2],
      participationReward: 1,
    },
    reponse_principale: 'ETOILE',
    date_programmee: '2026-12-02',
    statut: 'planifiee',
  });
  await dailyTransition(publishTime);

  // Check publish message includes play_enigma_web button and no secret
  const plateau = await Plateau.findByPk(1);
  const published = motusFormat.publish({
    enigmaId: bankRow.id,
    titre: bankRow.titre,
    tour: plateau.tour,
    maxTours: 30,
    payload: bankRow.payload,
    planning: {
      enigma: { days: [1, 2, 3, 4, 5], reminderHour: 15, publishHour: 17, hintOffsets: [1, 2, 3], closeHour: 21 },
      bets: { day: 6, reminderHour: 8, openHour: 10, closeHour: 21 },
      blackMarket: { day: 0, openHour: 11 },
    },
    rewards: [10, 7, 4, 2],
    rolePing: '',
    configOverride: null,
  });
  assert.equal(typeof published, 'object');
  assert.ok(!published.content.includes('ETOILE'));
  assert.equal(published.components.length, 1);
  assert.equal(published.components[0].components[0].data.custom_id, 'play_enigma_web');

  // Simulate clicking play_enigma_web button through handleInteraction (public button, no interactionMetadata!)
  const dispatch = createDispatcher(new Collection());
  const makeButtonInteraction = userId => {
    const replies = [];
    const followUps = [];
    let deferred = false;
    return {
      replies,
      followUps,
      user: { id: userId },
      customId: 'play_enigma_web',
      message: { id: 'enigma-msg-1' }, // Public bot message: NO interactionMetadata!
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
      reply: async payload => { replies.push(payload); },
      followUp: async payload => { followUps.push(payload); },
    };
  };

  // Ghost is refused cleanly in ephemeral
  const ghostClick = makeButtonInteraction('ghost1');
  await handleInteraction(ghostClick, dispatch);
  assert.equal(ghostClick.followUps.length, 1);
  assert.match(ghostClick.followUps[0].content, /fantôme/i);

  // Active player u1 receives ephemeral link button
  const u1Click = makeButtonInteraction('u1');
  await handleInteraction(u1Click, dispatch);
  assert.equal(u1Click.followUps.length, 1);
  assert.ok(u1Click.followUps[0].components?.[0]?.components?.[0]?.data?.url?.startsWith('https://play.enigme.test/play/'));

  const firstUrl = u1Click.followUps[0].components[0].components[0].data.url;
  const firstToken = decodeURIComponent(firstUrl.split('/play/')[1]);

  // Re-clicking while in progress revokes previous token and issues a fresh one
  const u1Click2 = makeButtonInteraction('u1');
  await handleInteraction(u1Click2, dispatch);
  const secondUrl = u1Click2.followUps[0].components[0].components[0].data.url;
  const secondToken = decodeURIComponent(secondUrl.split('/play/')[1]);
  assert.notEqual(secondToken, firstToken);
  await assert.rejects(
    resolveMagicLinkToken(firstToken, playTime),
    err => err instanceof MagicLinkError && err.code === 'REVOKED',
  );

  // u1 solves on 2nd attempt (10 pieces)
  const session1 = await resolveMagicLinkToken(secondToken, playTime);
  await submitMotusGuess(session1, 'ENTIER', playTime);
  await submitMotusGuess(session1, 'ETOILE', playTime);

  // Re-clicking after completion does NOT issue a new link, replies with personal recap
  const u1Click3 = makeButtonInteraction('u1');
  await handleInteraction(u1Click3, dispatch);
  assert.equal(u1Click3.followUps.length, 1);
  assert.match(u1Click3.followUps[0].content, /2\/6/);
  assert.equal(u1Click3.followUps[0].components?.length ?? 0, 0);

  // u2 starts and submits 1 partial guess before 21h
  const u2Issued = await createMotusMagicLinkForPlayer('u2', playTime);
  const u2Session = await resolveMagicLinkToken(u2Issued.link.token, playTime);
  await submitMotusGuess(u2Session, 'ECOLES', playTime);

  // 21h closure via triggerEnigmaEnd
  const closeTime = new Date('2026-12-02T20:00:00.000Z');
  setDevClock(closeTime);
  const client = createFakeClient();
  await triggerEnigmaEnd(client);

  // u2 received participation coin (15 + 1 = 16) and magic link was revoked
  const u2After = await Joueur.findByPk('u2');
  assert.equal(u2After.pieces, 16);
  await assert.rejects(
    resolveMagicLinkToken(u2Issued.link.token, closeTime),
    err => err instanceof MagicLinkError && err.code === 'REVOKED',
  );

  // Discord close announcement reveals secret word & spoiler-free emoji recap
  assert.equal(client.sentEnigmaMessages.length, 1);
  const closeMsg = typeof client.sentEnigmaMessages[0] === 'string'
    ? client.sentEnigmaMessages[0]
    : client.sentEnigmaMessages[0].content;
  assert.match(closeMsg, /\*\*ETOILE\*\*/);
  assert.match(closeMsg, /<@u1>.*2\/6/);
  assert.match(closeMsg, /🟥/);
  assert.match(closeMsg, /<@u2>.*X\/6/);
  // Never leaks the player's guessed words in the public recap
  assert.ok(!closeMsg.includes('ENTIER'));
  assert.ok(!closeMsg.includes('ECOLES'));

  // Calling finishEnigmaWithDetails again is idempotent (no double participation coin)
  await finishEnigmaWithDetails();
  const u2AfterSecond = await Joueur.findByPk('u2');
  assert.equal(u2AfterSecond.pieces, 16);
});

test('MOTUS-03: admin API enforces Concepteur vs MJ RBAC when creating/editing Motus enigmas', async () => {
  const client = createFakeClient();
  const now = new Date('2026-12-02T14:00:00.000Z');
  const server = createInternalApiServer({ secret: API_SECRET, client, now: () => now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const apiFetch = async (pathname, options = {}) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${API_SECRET}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };

  try {
    // Concepteur can create Motus in brouillon/en_stock, cannot schedule date
    const forbiddenDate = await apiFetch('/internal/admin/enigmas', {
      method: 'POST',
      headers: { 'X-Actor-Id': 'designer-1' },
      body: {
        titre: 'Motus concepteur',
        type: 'motus',
        payload: { maxAttempts: 6, revealFirstLetter: true, rewardsByAttempt: [10, 10, 7, 7, 4, 2], participationReward: 1 },
        reponse_principale: 'MOUETTE',
        statut: 'planifiee',
        date_programmee: '2026-12-10',
      },
    });
    assert.equal(forbiddenDate.status, 403);

    const created = await apiFetch('/internal/admin/enigmas', {
      method: 'POST',
      headers: { 'X-Actor-Id': 'designer-1' },
      body: {
        titre: 'Motus concepteur',
        type: 'motus',
        payload: { maxAttempts: 5, revealFirstLetter: true, rewardsByAttempt: [10, 8, 6, 4, 2], participationReward: 1 },
        reponse_principale: 'mouette',
        statut: 'brouillon',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.type, 'motus');
    assert.equal(created.json.reponse_principale, 'MOUETTE');
    assert.equal(created.json.payload.maxAttempts, 5);

    // Invalid secret word rejected with 400
    const badWord = await apiFetch('/internal/admin/enigmas', {
      method: 'POST',
      headers: { 'X-Actor-Id': 'test-mj' },
      body: {
        titre: 'Mauvais mot',
        type: 'motus',
        payload: { maxAttempts: 6, revealFirstLetter: true },
        reponse_principale: 'DEUX MOTS',
        statut: 'en_stock',
      },
    });
    assert.equal(badWord.status, 400);

    // Formats list includes motus
    const listRes = await apiFetch('/internal/admin/enigmas', {
      headers: { 'X-Actor-Id': 'test-mj' },
    });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.json.formats.some(f => f.id === 'motus' && f.uiMode === 'web'));
  } finally {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeIdleConnections?.();
    });
  }
});

test('MOTUS-02/03: ile_defis grants bonus die without coins, and ghost / closed-window guesses are rejected (403 / 410)', async () => {
  const publishTime = new Date('2026-12-02T16:00:00.000Z');
  const playTime = new Date('2026-12-02T16:20:00.000Z');

  await Plateau.update(
    { game_mode: 'ile_defis', game_map: 'board_game_island' },
    { where: { id: 1 } },
  );
  await addEnigmaToBank({
    titre: 'Motus île',
    type: 'motus',
    payload: { maxAttempts: 6, revealFirstLetter: true },
    reponse_principale: 'VOLCAN',
    date_programmee: '2026-12-02',
    statut: 'planifiee',
  });
  await dailyTransition(publishTime);

  const issued = await createMotusMagicLinkForPlayer('u1', playTime);
  const session = await resolveMagicLinkToken(issued.link.token, playTime);
  const res = await submitMotusGuess(session, 'VOLCAN', playTime);
  assert.equal(res.solved, true);
  assert.equal(res.rewardPieces, 0);
  assert.equal(res.bonusDie, 'gold');

  const u1 = await Joueur.findByPk('u1');
  assert.equal(u1.pieces, 20); // unchanged in ile_defis
  assert.equal(u1.mode_data.bonus_de, 'gold');

  // Issue a link for u2, then turn u2 into a ghost -> API rejects with 403 GHOST
  const issued2 = await createMotusMagicLinkForPlayer('u2', playTime);
  await Joueur.update({ est_fantome: true }, { where: { discord_id: 'u2' } });

  const client = createFakeClient();
  const server = createInternalApiServer({ secret: API_SECRET, client, now: () => playTime });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const ghostRes = await fetch(`${baseUrl}/internal/play/${encodeURIComponent(issued2.link.token)}/motus/guess`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${API_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'VOLCAN' }),
    });
    assert.equal(ghostRes.status, 403);

    // Un-ghost u2, then close enigma (21h) -> API rejects with 410 REVOKED
    await Joueur.update({ est_fantome: false }, { where: { discord_id: 'u2' } });
    await finishEnigmaWithDetails();
    const closedRes = await fetch(`${baseUrl}/internal/play/${encodeURIComponent(issued2.link.token)}/motus/guess`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${API_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'VOLCAN' }),
    });
    assert.equal(closedRes.status, 410);
  } finally {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeIdleConnections?.();
    });
  }
});
