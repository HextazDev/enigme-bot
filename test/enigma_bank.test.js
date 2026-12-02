const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, MessageFlags } = require('discord.js');
const { Enigme, Joueur, Plateau, sequelize } = require('../src/db/models');
const {
  EnigmaFormatRegistry,
  getEnigmaFormat,
  listEnigmaFormats,
  requireEnigmaFormat,
} = require('../src/enigmas/registry');
const { normalizeAnswer, texteFormat } = require('../src/enigmas/formats/texte');
const enigmaService = require('../src/services/enigma');
const seasonService = require('../src/services/season');
const adminService = require('../src/services/admin');
const { handle17hTransition } = require('../src/game/cron');
const { triggerEnigmaEnd } = require('../src/game/enigma');
const { endSeason } = require('../src/game/endgame');
const { getLockedUser } = require('../src/game/transaction');
const devinerCmd = require('../src/commands/deviner');
const adminCmd = require('../src/commands/admin');
const { createDispatcher } = require('../src/discord/router');
const { handleInteraction } = require('../src/discord/interaction');
const config = require('../src/config');

const code = expected => error => error.code === expected;

// Wed 2026-10-07 17:00 Paris (CEST = UTC+2) -> 15:00Z
const WED_17H00 = new Date('2026-10-07T15:00:00Z');
const WED_17H30 = new Date('2026-10-07T15:30:00Z');
const WED_DATE = '2026-10-07';
const THU_DATE = '2026-10-08';

async function setup(board = {}) {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 5, enigme_status: 'finished', ...board });
}

test('ENIG-06: EnigmaFormatRegistry exposes texte format, validates contracts, and rejects duplicates/invalid uiMode', () => {
  assert.equal(getEnigmaFormat('texte'), texteFormat);
  assert.equal(requireEnigmaFormat('texte').uiMode, 'discord');
  assert.equal(getEnigmaFormat('inexistant'), null);
  assert.throws(() => requireEnigmaFormat('inexistant'), code('FORMAT'));
  assert.ok(listEnigmaFormats().some(f => f.id === 'texte'));

  const isolated = new EnigmaFormatRegistry();
  isolated.register(texteFormat);
  assert.throws(() => isolated.register(texteFormat), /déjà enregistré/i);
  assert.throws(
    () => isolated.register({ ...texteFormat, id: 'bad_ui', uiMode: 'hybrid' }),
    /uiMode/i,
  );
  assert.throws(
    () => isolated.register({ ...texteFormat, id: '  ', uiMode: 'web' }),
    /identifiant/i,
  );

  // Register a valid web format on an isolated registry
  const webFormat = {
    id: 'motus_test',
    label: 'Motus Test',
    uiMode: 'web',
    defaultConfig: { enigmaRewards: [10, 7, 4, 2] },
    validatePayload: raw => raw,
    publish: () => 'web publish',
    close: () => 'web close',
  };
  isolated.register(webFormat);
  assert.equal(isolated.require('motus_test').uiMode, 'web');
});

test('ENIG-06: texte format validates payloads strictly', () => {
  const valid = texteFormat.validatePayload({
    enonce: 'Qui est jaune et qui attend ?',
    indices: ['Un prénom', '  ', null],
    autoValidate: true,
  });
  assert.deepEqual(valid, {
    enonce: 'Qui est jaune et qui attend ?',
    indices: ['Un prénom', null, null],
    autoValidate: true,
  });

  for (const invalid of [
    null,
    'string',
    { enonce: '   ', indices: [null, null, null], autoValidate: false },
    { enonce: 'OK', indices: ['un seul'], autoValidate: false },
    { enonce: 'OK', indices: [123, null, null], autoValidate: false },
    { enonce: 'OK', indices: [null, null, null], autoValidate: 'yes' },
    { enonce: 'OK', indices: [null, null, null], autoValidate: false, extra: 1 },
  ]) {
    assert.throws(() => texteFormat.validatePayload(invalid));
  }
});

test('ENIG-07: normalizeAnswer and texte evaluateGuess handle case, accents, ligatures, punctuation, articles and synonyms', () => {
  assert.equal(normalizeAnswer('  L’Épée  '), 'epee');
  assert.equal(normalizeAnswer("L'arc-en-ciel !"), 'arc en ciel');
  assert.equal(normalizeAnswer('Un Cœur d’Œuf'), 'coeur d oeuf');
  assert.equal(normalizeAnswer('Les Étoiles...'), 'etoiles');
  assert.equal(normalizeAnswer('Æther'), 'aether');
  assert.equal(normalizeAnswer('le'), 'le'); // article-only does not collapse to empty

  const payloadAuto = { enonce: 'Test', indices: [null, null, null], autoValidate: true };
  const payloadManual = { enonce: 'Test', indices: [null, null, null], autoValidate: false };

  assert.deepEqual(
    texteFormat.evaluateGuess('  LE SOLEIL ! ', { payload: payloadAuto, reponse_principale: 'Soleil', synonymes_acceptes: ['astre du jour'] }),
    { matched: true, autoValidated: true },
  );
  assert.deepEqual(
    texteFormat.evaluateGuess("l'astre du jour", { payload: payloadAuto, reponse_principale: 'Soleil', synonymes_acceptes: ['astre du jour'] }),
    { matched: true, autoValidated: true },
  );
  assert.deepEqual(
    texteFormat.evaluateGuess('la lune', { payload: payloadAuto, reponse_principale: 'Soleil', synonymes_acceptes: ['astre du jour'] }),
    { matched: false, autoValidated: false },
  );
  // Disabled autoValidate never auto-validates even on exact match
  assert.deepEqual(
    texteFormat.evaluateGuess('Soleil', { payload: payloadManual, reponse_principale: 'Soleil', synonymes_acceptes: [] }),
    { matched: false, autoValidated: false },
  );
});

test('ENIG-08: Enigme model rejects invalid statuses, dates, payloads and config_override', async () => {
  await setup();
  const base = {
    titre: 'Test',
    type: 'texte',
    payload: { enonce: 'Énoncé', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'réponse',
    synonymes_acceptes: [],
    statut: 'en_stock',
  };
  await assert.rejects(Enigme.create({ ...base, statut: 'inconnu' }));
  await assert.rejects(Enigme.create({ ...base, date_programmee: '2026-02-30' }));
  await assert.rejects(Enigme.create({ ...base, date_programmee: '07/10/2026' }));
  await assert.rejects(Enigme.create({ ...base, payload: { enonce: '', indices: [null, null, null], autoValidate: false } }));
  await assert.rejects(Enigme.create({ ...base, config_override: { enigmaRewards: [10, 5] } }));
  await assert.rejects(Enigme.create({ ...base, config_override: { unknownKey: true } }));

  const valid = await Enigme.create({ ...base, config_override: { enigmaRewards: [15, 10, 5, 2] }, date_programmee: WED_DATE, statut: 'planifiee' });
  assert.equal(valid.id > 0, true);
});

test('ENIG-08: dailyTransition prefers planifiee for today Paris date over en_stock and other dates', async () => {
  await setup({ tour: 5 });
  await Joueur.create({ discord_id: 'p1', a_joue_ce_tour: true });
  const stock1 = await Enigme.create({
    titre: 'En stock',
    type: 'texte',
    payload: { enonce: 'Question stock', indices: ['s1', null, null], autoValidate: false },
    reponse_principale: 'stock',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });
  const tomorrow = await Enigme.create({
    titre: 'Demain',
    type: 'texte',
    payload: { enonce: 'Question demain', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'demain',
    synonymes_acceptes: [],
    statut: 'planifiee',
    date_programmee: THU_DATE,
  });
  const today = await Enigme.create({
    titre: 'Du jour',
    type: 'texte',
    payload: { enonce: 'Question du jour', indices: ['h1', 'h2', null], autoValidate: true },
    reponse_principale: 'jour',
    synonymes_acceptes: ['journée'],
    statut: 'planifiee',
    date_programmee: WED_DATE,
  });

  const result = await seasonService.dailyTransition(WED_17H00, () => 0);
  assert.equal(result.kind, 'enigma');
  assert.equal(result.enigmaId, today.id);
  assert.equal(result.text, 'Question du jour');
  // 2 remaining available (stock1 + tomorrow) <= 3 default threshold
  assert.deepEqual(result.lowStock, { remaining: 2, threshold: 3 });

  const plateau = await Plateau.findByPk(1);
  assert.equal(plateau.active_enigme_id, today.id);
  assert.equal(plateau.enigme_text, 'Question du jour');
  assert.equal(plateau.enigme_indice1, 'h1');
  assert.equal(plateau.enigme_indice2, 'h2');
  assert.equal(plateau.enigme_indice3, null);
  assert.equal((await Enigme.findByPk(today.id)).statut, 'active');
  assert.equal((await Enigme.findByPk(stock1.id)).statut, 'en_stock');
  assert.equal((await Enigme.findByPk(tomorrow.id)).statut, 'planifiee');

  // finishEnigma marks active Enigme as terminee
  await enigmaService.finishEnigma();
  assert.equal((await Enigme.findByPk(today.id)).statut, 'terminee');
});

test('ENIG-08: dailyTransition falls back deterministically to en_stock when none planifiee for today, and respects tour === 0 guard', async () => {
  await setup({ tour: 0 });
  const s1 = await Enigme.create({
    titre: 'Stock 1',
    type: 'texte',
    payload: { enonce: 'Q1', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'r1',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });
  const s2 = await Enigme.create({
    titre: 'Stock 2',
    type: 'texte',
    payload: { enonce: 'Q2', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'r2',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });

  // tour === 0 with only en_stock -> skip (does not auto-launch unstarted season)
  const skipped = await seasonService.dailyTransition(WED_17H00, () => 0.9);
  assert.equal(skipped.kind, 'skip');
  assert.equal((await Enigme.findByPk(s1.id)).statut, 'en_stock');
  assert.equal((await Enigme.findByPk(s2.id)).statut, 'en_stock');

  // Active season (tour 3) -> deterministic pick with random = 0.9 chooses s2
  await Plateau.update({ tour: 3 }, { where: { id: 1 } });
  const picked = await seasonService.dailyTransition(WED_17H00, () => 0.9);
  assert.equal(picked.kind, 'enigma');
  assert.equal(picked.enigmaId, s2.id);
  assert.equal(picked.text, 'Q2');
  assert.deepEqual(picked.lowStock, { remaining: 1, threshold: 3 });
  assert.equal((await Enigme.findByPk(s2.id)).statut, 'active');
  assert.equal((await Enigme.findByPk(s1.id)).statut, 'en_stock');

  // tour === 0 with a planifiee for today DOES launch tour 1
  await setup({ tour: 0 });
  const planned = await Enigme.create({
    titre: 'Lancement',
    type: 'texte',
    payload: { enonce: 'Go !', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'go',
    synonymes_acceptes: [],
    statut: 'planifiee',
    date_programmee: WED_DATE,
  });
  const launched = await seasonService.dailyTransition(WED_17H00, () => 0);
  assert.equal(launched.kind, 'enigma');
  assert.equal(launched.tour, 1);
  assert.equal(launched.enigmaId, planned.id);
});

test('ENIG-08: handle17hTransition sends low-stock alert to ALERT_CHANNEL_ID outside game lock with role mention, and none above threshold', async () => {
  await setup({ tour: 4 });
  await Joueur.create({ discord_id: 'p1', a_joue_ce_tour: true });

  const origAlert = config.alertChannelId;
  const origRole = config.roleConcepteurEnigmeId;
  const origThreshold = config.seuilStockAlerte;
  config.alertChannelId = 'alert-chan';
  config.roleConcepteurEnigmeId = 'role-concept';
  config.seuilStockAlerte = 2;

  try {
    // 1. Empty stock -> CRON-01 fallback + alert with remaining === 0 outside game lock
    const sent = [];
    let lockDuringAlert = 'not-checked';
    const client = {
      channels: {
        fetch: async id => ({
          send: async payload => {
            if (id === 'alert-chan') lockDuringAlert = getLockedUser();
            sent.push({ id, payload });
          },
        }),
      },
      users: { fetch: async () => ({ username: 'P1' }) },
    };

    await handle17hTransition(client);
    const alertMsg = sent.find(m => m.id === 'alert-chan');
    assert.ok(alertMsg, 'Low stock alert must be sent to ALERT_CHANNEL_ID');
    assert.equal(lockDuringAlert, null, 'Alert must be sent after releasing game lock');
    assert.match(String(alertMsg.payload), /<@&role-concept>/);
    assert.match(String(alertMsg.payload), /0/);

    // 2. Stock > threshold (4 in stock, 1 picked -> 3 remaining > threshold 2) -> NO alert
    sent.length = 0;
    for (let i = 1; i <= 4; i++) {
      await Enigme.create({
        titre: `Stock ${i}`,
        type: 'texte',
        payload: { enonce: `Énoncé ${i}`, indices: [null, null, null], autoValidate: false },
        reponse_principale: `rep${i}`,
        synonymes_acceptes: [],
        statut: 'en_stock',
      });
    }
    await handle17hTransition(client);
    assert.equal(sent.some(m => m.id === 'alert-chan'), false, 'No alert when remaining stock exceeds threshold');
    assert.ok(sent.some(m => m.id === 'test-enigma'), 'Enigma published in enigma channel');
  } finally {
    config.alertChannelId = origAlert;
    config.roleConcepteurEnigmeId = origRole;
    config.seuilStockAlerte = origThreshold;
  }
});

test('ENIG-07: /deviner auto-validates normalized answers & synonyms atomically with config_override, falls back to MJ on mismatch, and never leaks secret answer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WED_17H30 });
  await setup({ tour: 3, enigme_status: 'active', enigme_text: 'Qui brille ?', enigme_reponse: 'Le Soleil' });
  const enigme = await Enigme.create({
    titre: 'Brille',
    type: 'texte',
    payload: { enonce: 'Qui brille ?', indices: ['Chaud', null, null], autoValidate: true },
    reponse_principale: 'Le Soleil',
    synonymes_acceptes: ['astre solaire'],
    config_override: { enigmaRewards: [15, 11, 6, 3] },
    statut: 'active',
  });
  await Plateau.update({ active_enigme_id: enigme.id }, { where: { id: 1 } });
  await Joueur.create({ discord_id: 'p1', pieces: 0 });
  await Joueur.create({ discord_id: 'p2', pieces: 0 });

  const publicMsgs = [];
  const mjDms = [];
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));

  const mockClient = {
    channels: { fetch: async id => ({ send: async msg => publicMsgs.push({ id, msg }) }) },
    users: {
      fetch: async id => ({
        send: async payload => mjDms.push({ id, payload }),
      }),
    },
  };

  try {
    // 1. p1 submits normalized synonym -> auto-validated (+1 participation coin + 15 override reward = 16), no MJ DM
    const p1Replies = [];
    await devinerCmd.execute({
      user: { id: 'p1' },
      client: mockClient,
      options: { getString: () => "L'Astre Solaire !" },
      editReply: async payload => p1Replies.push(payload),
    });

    const p1 = await Joueur.findByPk('p1');
    assert.equal(p1.a_trouve_enigme, true);
    assert.equal(p1.stat_enigmes_trouvees, 1);
    assert.equal(p1.pieces, 16, '1 participation coin + 15 config_override reward');
    assert.equal(mjDms.length, 0, 'Auto-validated guess must not DM MJ');
    assert.equal(publicMsgs.length, 1);
    assert.match(String(publicMsgs[0].msg), /<@p1>.*a trouvé l'énigme/i);
    assert.doesNotMatch(String(publicMsgs[0].msg), /Soleil|astre solaire/i, 'Public announcement must not leak answer');
    assert.match(String(p1Replies[0].content ?? p1Replies[0]), /\+15 pièces/);

    // 2. p2 submits wrong answer -> falls back to MJ DM
    const p2Replies = [];
    await devinerCmd.execute({
      user: { id: 'p2' },
      client: mockClient,
      options: { getString: () => 'La Lune' },
      editReply: async payload => p2Replies.push(payload),
    });
    assert.equal(mjDms.length, 1, 'Non-matching guess must be forwarded to MJ');
    assert.equal((await Joueur.findByPk('p2')).a_trouve_enigme, false);
    assert.equal((await Joueur.findByPk('p2')).pieces, 1, 'Only participation coin');

    // Privacy: secret answer / synonyms / hints never logged
    const allLogs = logs.join('\n');
    assert.doesNotMatch(allLogs, /Le Soleil|astre solaire|Chaud/i);
  } finally {
    console.log = origLog;
  }
});

test('ENIG-07: auto-validation on ile_defis grants bonus die instead of coins', async () => {
  await setup({
    tour: 3,
    enigme_status: 'active',
    game_mode: 'ile_defis',
    game_map: 'board_game_island',
    enigme_text: 'Île ?',
    enigme_reponse: 'Trésor',
  });
  const enigme = await Enigme.create({
    titre: 'Île',
    type: 'texte',
    payload: { enonce: 'Île ?', indices: [null, null, null], autoValidate: true },
    reponse_principale: 'Trésor',
    synonymes_acceptes: [],
    statut: 'active',
  });
  await Plateau.update({ active_enigme_id: enigme.id }, { where: { id: 1 } });
  await Joueur.create({ discord_id: 'island_p1', pieces: 0 });

  const guess = await enigmaService.recordGuess('island_p1', WED_17H30, 'le tresor');
  assert.ok(guess.autoValidated);
  assert.equal(guess.autoValidated.ileDice, 'gold');
  const p = await Joueur.findByPk('island_p1');
  assert.equal(p.a_trouve_enigme, true);
  assert.equal(p.mode_data.bonus_de, 'gold');
});

test('ENIG-06: /deviner rejects guesses when active enigma uses web uiMode without consuming cooldown', async () => {
  await setup({ tour: 3, enigme_status: 'active', enigme_text: 'Web' });
  const { registerEnigmaFormat, unregisterEnigmaFormat } = require('../src/enigmas/registry');
  registerEnigmaFormat({
    id: 'test_web_only',
    label: 'Web Only',
    uiMode: 'web',
    defaultConfig: {},
    validatePayload: raw => raw,
    publish: () => 'web',
    close: () => 'close',
  });
  try {
    const enigme = await Enigme.create({
      titre: 'Web Challenge',
      type: 'test_web_only',
      payload: { url: 'https://example.test' },
      reponse_principale: 'secret',
      synonymes_acceptes: [],
      statut: 'active',
    });
    await Plateau.update({ active_enigme_id: enigme.id }, { where: { id: 1 } });
    await Joueur.create({ discord_id: 'p1', pieces: 0 });

    await assert.rejects(enigmaService.recordGuess('p1', WED_17H30, 'secret'), code('WEB_ENIGMA'));
    const p1 = await Joueur.findByPk('p1');
    assert.equal(p1.pieces, 0);
    assert.equal(p1.last_deviner_time, null);
  } finally {
    unregisterEnigmaFormat('test_web_only');
  }
});

test('ENIG-08: programEnigma creates a planifiee texte entry in enigmes, startSeason preserves bank, and endSeason closes active enigma', async () => {
  await setup({ tour: 2, enigme_status: 'finished' });
  const stock = await Enigme.create({
    titre: 'En réserve',
    type: 'texte',
    payload: { enonce: 'Réserve', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'res',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });

  // Program via legacy API (Wednesday 14h -> today 2026-10-07 17h)
  const wed14h = new Date('2026-10-07T12:00:00Z');
  await enigmaService.programEnigma(
    { text: 'Mon titre\nTexte de énigme', answer: 'soleil', hints: ['i1', null, null], synonyms: ['astre'], autoValidate: true },
    wed14h,
  );
  const plateau = await Plateau.findByPk(1);
  assert.ok(plateau.active_enigme_id, 'active_enigme_id must link the programmed Enigme');
  const linked = await Enigme.findByPk(plateau.active_enigme_id);
  assert.equal(linked.type, 'texte');
  assert.equal(linked.statut, 'planifiee');
  assert.equal(linked.date_programmee, WED_DATE);
  assert.deepEqual(linked.synonymes_acceptes, ['astre']);
  assert.equal(linked.payload.autoValidate, true);

  // Reprogramming before publication updates the same planned entry cleanly (no orphan duplicate)
  await enigmaService.programEnigma(
    { text: 'Titre V2\nTexte V2', answer: 'lune', hints: [null, null, null] },
    wed14h,
  );
  const allPlanned = await Enigme.findAll({ where: { statut: 'planifiee' } });
  assert.equal(allPlanned.length, 1);
  assert.equal(allPlanned[0].reponse_principale, 'lune');

  // Activate then endSeason -> marks active Enigme as terminee
  await seasonService.dailyTransition(WED_17H00);
  assert.equal((await Enigme.findByPk(allPlanned[0].id)).statut, 'active');
  const mockClient = {
    channels: { fetch: async () => ({ send: async () => {} }) },
    guilds: { fetch: async () => null },
  };
  await endSeason(mockClient, () => 0, { wait: async () => {} });
  assert.equal((await Enigme.findByPk(allPlanned[0].id)).statut, 'terminee');
  assert.equal((await Plateau.findByPk(1)).active_enigme_id, null);

  // startSeason preserves the bank (en_stock still intact)
  await adminService.startSeason('mario_party', 'standard', 'night_sky', () => 0);
  assert.equal((await Plateau.findByPk(1)).active_enigme_id, null);
  assert.equal((await Enigme.findByPk(stock.id)).statut, 'en_stock');
});

test('ENIG-08: /admin banque is strictly restricted to MJ and manages stock safely in ephemeral replies', async () => {
  await setup({ tour: 2, enigme_status: 'finished' });
  const dispatch = createDispatcher(new Collection([['admin', adminCmd]]));
  const makeCmd = (userId, subcommand, opts = {}) => {
    const calls = [];
    return {
      calls,
      commandName: 'admin',
      client: { channels: { fetch: async () => ({ send: async () => {} }) } },
      deferred: false,
      replied: false,
      user: { id: userId, username: 'User' },
      options: {
        getSubcommandGroup: () => 'banque',
        getSubcommand: () => subcommand,
        getString: name => opts[name] ?? null,
        getBoolean: name => opts[name] ?? null,
        getInteger: name => opts[name] ?? null,
      },
      isRepliable: () => true,
      isMessageComponent: () => false,
      isChatInputCommand: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferReply: async function (payload) { this.deferred = true; calls.push(['defer', payload]); },
      reply: async function (payload) { this.replied = true; calls.push(['reply', payload]); },
      editReply: async payload => { calls.push(['edit', payload]); },
      followUp: async payload => { calls.push(['follow', payload]); },
    };
  };

  // Non-MJ refused at boundary
  const intruder = makeCmd('not-mj', 'voir');
  await handleInteraction(intruder, dispatch);
  assert.equal(intruder.calls[0][0], 'reply');
  assert.equal(intruder.calls[0][1].flags, MessageFlags.Ephemeral);
  assert.match(intruder.calls[0][1].content, /Maître du Jeu/);

  // MJ adds to bank -> ephemeral
  const added = await enigmaService.addEnigmaToBank({
    titre: 'Ma question',
    type: 'texte',
    payload: { enonce: 'Combien font 2+2 ?', indices: ['Pair', null, null], autoValidate: true },
    reponse_principale: '4',
    synonymes_acceptes: ['quatre'],
    statut: 'en_stock',
    auteur_id: config.mjUserId,
  });
  assert.equal(added.statut, 'en_stock');

  // MJ views bank -> ephemeral reply with stock count
  const mjView = makeCmd(config.mjUserId, 'voir');
  await handleInteraction(mjView, dispatch);
  assert.equal(mjView.calls[0][0], 'defer');
  assert.equal(mjView.calls[0][1].flags, MessageFlags.Ephemeral, '/admin banque voir must be ephemeral');
  const embed = mjView.calls.find(([k]) => k === 'edit')[1].embeds[0].toJSON();
  assert.match(JSON.stringify(embed), /Ma question/);
  // Must NOT expose secret answer in overview list
  assert.doesNotMatch(JSON.stringify(embed), /quatre/);

  // MJ deletes entry from bank
  const mjDel = makeCmd(config.mjUserId, 'supprimer', { id: added.id });
  await handleInteraction(mjDel, dispatch);
  assert.equal(await Enigme.findByPk(added.id), null);
});

test('ENIG-08: triggerEnigmaEnd formats closing message via EnigmaFormatRegistry and transitions active enigma to terminee', async () => {
  await setup({ tour: 5, enigme_status: 'active', enigme_reponse: 'Le Phénix', enigme_gagnants: [] });
  const enigme = await Enigme.create({
    titre: 'Oiseau de feu',
    type: 'texte',
    payload: { enonce: 'Qui renaît ?', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'Le Phénix',
    synonymes_acceptes: [],
    statut: 'active',
  });
  await Plateau.update({ active_enigme_id: enigme.id }, { where: { id: 1 } });

  const sent = [];
  const client = { channels: { fetch: async () => ({ send: async msg => sent.push(msg) }) } };
  await triggerEnigmaEnd(client);
  assert.equal(sent.length, 1);
  assert.match(String(sent[0]), /FIN DE L'ÉNIGME.*Le Phénix/);
  assert.equal((await Enigme.findByPk(enigme.id)).statut, 'terminee');
});

test('ENIG-07/ENIG-08: deleteEnigmaFromBank refuses active enigma, late validateAnswer honors config_override, and /admin banque ajouter works ephemerally', async () => {
  await setup({ tour: 4, enigme_status: 'finished', enigme_reponse: 'Dragon' });
  const active = await Enigme.create({
    titre: 'En cours',
    type: 'texte',
    payload: { enonce: 'Question active', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'Dragon',
    synonymes_acceptes: [],
    config_override: { enigmaRewards: [18, 12, 6, 3] },
    statut: 'active',
  });
  await Plateau.update({ active_enigme_id: active.id }, { where: { id: 1 } });
  await Joueur.create({ discord_id: 'late_p', pieces: 0 });

  // Deleting active enigma is refused
  await assert.rejects(enigmaService.deleteEnigmaFromBank(active.id), code('ACTIVE'));

  // Late MJ validation (after 21h, status finished) still honors config_override.enigmaRewards
  const late = await enigmaService.validateAnswer('late_p', WED_17H30);
  assert.equal(late.late, true);
  assert.equal(late.pieces, 18);
  assert.equal((await Joueur.findByPk('late_p')).pieces, 18);

  // /admin banque ajouter creates a planifiee entry ephemerally
  const dispatch = createDispatcher(new Collection([['admin', adminCmd]]));
  const calls = [];
  const addCmd = {
    calls,
    commandName: 'admin',
    client: { channels: { fetch: async () => ({ send: async () => {} }) } },
    deferred: false,
    replied: false,
    user: { id: config.mjUserId, username: 'MJ' },
    options: {
      getSubcommandGroup: () => 'banque',
      getSubcommand: () => 'ajouter',
      getString: name => ({
        titre: 'Énigme planifiée',
        enonce: 'Quel métal fond dans la main ?',
        reponse: 'Gallium',
        synonymes: 'le gallium; Ga',
        date: THU_DATE,
      }[name] ?? null),
      getBoolean: name => (name === 'auto_valider' ? true : false),
      getInteger: () => null,
    },
    isRepliable: () => true,
    isMessageComponent: () => false,
    isChatInputCommand: () => true,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    deferReply: async function (payload) { this.deferred = true; calls.push(['defer', payload]); },
    reply: async function (payload) { this.replied = true; calls.push(['reply', payload]); },
    editReply: async payload => { calls.push(['edit', payload]); },
    followUp: async payload => { calls.push(['follow', payload]); },
  };
  await handleInteraction(addCmd, dispatch);
  assert.equal(calls[0][1].flags, MessageFlags.Ephemeral);
  const created = await Enigme.findOne({ where: { titre: 'Énigme planifiée' } });
  assert.ok(created);
  assert.equal(created.statut, 'planifiee');
  assert.equal(created.date_programmee, THU_DATE);
  assert.deepEqual(created.synonymes_acceptes, ['le gallium', 'Ga']);
  assert.equal(created.payload.autoValidate, true);

  // Config validation rejects negative SEUIL_STOCK_ALERTE and accepts 0
  const saved = {
    token: config.token,
    clientId: config.clientId,
    guildId: config.guildId,
    seuilStockAlerte: config.seuilStockAlerte,
  };
  try {
    config.token = 't';
    config.clientId = 'c';
    config.guildId = 'g';
    config.seuilStockAlerte = 0;
    assert.doesNotThrow(() => config.validateConfig());
    config.seuilStockAlerte = -1;
    assert.throws(() => config.validateConfig(), /SEUIL_STOCK_ALERTE/);
  } finally {
    Object.assign(config, saved);
  }
});

test('ENIG-08 (regression): startSeason closes active enigma, skipEnigma unschedules programmee enigma, and dailyTransition skips when already active', async () => {
  await setup({ tour: 3, enigme_status: 'finished' });
  await Joueur.create({ discord_id: 'p1', a_joue_ce_tour: true });
  const stock1 = await Enigme.create({
    titre: 'Enigme 1',
    type: 'texte',
    payload: { enonce: 'Q1 ?', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'r1',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });
  const stock2 = await Enigme.create({
    titre: 'Enigme 2',
    type: 'texte',
    payload: { enonce: 'Q2 ?', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'r2',
    synonymes_acceptes: [],
    statut: 'en_stock',
  });

  // Activate stock1
  const first = await seasonService.dailyTransition(WED_17H00, () => 0);
  assert.equal(first.kind, 'enigma');
  assert.equal(first.enigmaId, stock1.id);

  // Re-triggering dailyTransition while active must skip without orphaning stock1 or consuming stock2
  const dup = await seasonService.dailyTransition(WED_17H00, () => 0);
  assert.equal(dup.kind, 'skip');
  assert.equal((await Enigme.findByPk(stock1.id)).statut, 'active');
  assert.equal((await Enigme.findByPk(stock2.id)).statut, 'en_stock');

  // Forced dev startSeason while an enigma is active transitions it to terminee so it is never stuck active
  const previousDevMode = config.devMode;
  config.devMode = true;
  try {
    await adminService.startSeason('mario_party', 'standard', 'night_sky', () => 0, undefined, undefined, { force: true });
  } finally {
    config.devMode = previousDevMode;
  }
  assert.equal((await Enigme.findByPk(stock1.id)).statut, 'terminee');
  assert.equal((await Plateau.findByPk(1)).active_enigme_id, null);
  await enigmaService.deleteEnigmaFromBank(stock1.id);
  assert.equal(await Enigme.findByPk(stock1.id), null);

  // programEnigma mirrors trimmed text/hints, and skipEnigma restores linked planifiee back to en_stock
  const programmed = await enigmaService.programEnigma({
    text: '  Question avec espaces  ',
    answer: '  rep  ',
    hints: ['  h1  ', '   ', null],
  }, new Date('2026-10-07T12:00:00Z'));
  const boardBeforeSkip = await Plateau.findByPk(1);
  assert.equal(boardBeforeSkip.enigme_text, 'Question avec espaces');
  assert.equal(boardBeforeSkip.enigme_indice1, 'h1');
  assert.equal(boardBeforeSkip.enigme_indice2, null);

  await adminService.skipEnigma();
  const boardAfterSkip = await Plateau.findByPk(1);
  assert.equal(boardAfterSkip.active_enigme_id, null);
  assert.equal(boardAfterSkip.enigme_status, 'finished');
  const restored = await Enigme.findByPk(programmed.enigmaId);
  assert.equal(restored.statut, 'en_stock');
  assert.equal(restored.date_programmee, null);
});

test('ENIG-08 (regression): expired planifiee do not inflate stock, future planifiee sort before en_stock, and no_enigma reports reserveEmpty accurately', async () => {
  await setup({ tour: 4, enigme_status: 'finished' });
  await Joueur.create({ discord_id: 'p1', a_joue_ce_tour: true });

  // 1 expired planifiee (yesterday) + 4 future planifiee (> default threshold 3), 0 en_stock
  await Enigme.create({
    titre: 'Expirée',
    type: 'texte',
    payload: { enonce: 'Old', indices: [null, null, null], autoValidate: false },
    reponse_principale: 'old',
    synonymes_acceptes: [],
    statut: 'planifiee',
    date_programmee: '2026-10-06',
  });
  for (let i = 1; i <= 4; i++) {
    await Enigme.create({
      titre: `Future ${i}`,
      type: 'texte',
      payload: { enonce: `F${i}`, indices: [null, null, null], autoValidate: false },
      reponse_principale: `f${i}`,
      synonymes_acceptes: [],
      statut: 'planifiee',
      date_programmee: `2026-10-1${i}`,
    });
  }

  // dailyTransition on WED_17H00 has neither today's planifiee nor en_stock -> no_enigma with reserveEmpty: true & honest remaining: 4
  const noEnigma = await seasonService.dailyTransition(WED_17H00, () => 0);
  assert.equal(noEnigma.kind, 'no_enigma');
  assert.deepEqual(noEnigma.lowStock, { remaining: 4, threshold: 3, reserveEmpty: true });

  // Add 16 en_stock entries: getEnigmaBankSummary must still put the 4 upcoming planifiee FIRST (not buried by SQLite NULLS FIRST)
  for (let i = 1; i <= 16; i++) {
    await Enigme.create({
      titre: `Stock #${i}`,
      type: 'texte',
      payload: { enonce: `S${i}`, indices: [null, null, null], autoValidate: false },
      reponse_principale: `s${i}`,
      synonymes_acceptes: [],
      statut: 'en_stock',
    });
  }

  const summary = await enigmaService.getEnigmaBankSummary(3, WED_17H00);
  assert.equal(summary.planifiees, 4);
  assert.equal(summary.expiredPlanifiees, 1);
  assert.equal(summary.enStock, 16);
  assert.equal(summary.available, 20);
  assert.equal(summary.upcoming.length, 15);
  assert.deepEqual(
    summary.upcoming.slice(0, 4).map(item => item.statut),
    ['planifiee', 'planifiee', 'planifiee', 'planifiee'],
  );
  assert.equal(summary.upcoming[0].date_programmee, '2026-10-11');
  assert.equal(summary.upcoming[4].statut, 'en_stock');
});

test('ENIG-06/ENIG-07 (regression): corrupted payload throws TypeError in afterFind, enonce > 1500 chars rejected, and auto-validation isolates channel failure from player reply', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WED_17H30 });
  await setup({ tour: 3, enigme_status: 'active', enigme_text: 'Q ?', enigme_reponse: 'Soleil' });

  // Overlong enonce rejected before DB persistence (protects Discord 2000-char limit)
  assert.throws(
    () => texteFormat.validatePayload({ enonce: 'a'.repeat(1501), indices: [null, null, null], autoValidate: false }),
    code('PAYLOAD'),
  );

  // Corrupted payload in SQLite triggers TypeError (not GameRuleError) on afterFind
  await sequelize.query(
    "INSERT INTO enigmes (titre, type, payload, reponse_principale, synonymes_acceptes, statut) VALUES ('Corrupt', 'texte', '{\"bad\":true}', 'rep', '[]', 'brouillon')",
  );
  await assert.rejects(
    Enigme.findOne({ where: { titre: 'Corrupt' } }),
    err => err instanceof TypeError,
  );
  await sequelize.query("DELETE FROM enigmes WHERE titre = 'Corrupt'");

  // Auto-validation with failing enigmaChannel.send still delivers player's editReply under handleInteraction
  const enigme = await Enigme.create({
    titre: 'Auto',
    type: 'texte',
    payload: { enonce: 'Q ?', indices: [null, null, null], autoValidate: true },
    reponse_principale: 'Soleil',
    synonymes_acceptes: [],
    statut: 'active',
  });
  await Plateau.update({ active_enigme_id: enigme.id }, { where: { id: 1 } });
  await Joueur.create({ discord_id: 'p_auto', pieces: 0 });

  const calls = [];
  const interaction = {
    commandName: 'deviner',
    user: { id: 'p_auto', username: 'AutoPlayer' },
    client: {
      channels: { fetch: async () => ({ send: async () => { throw new Error('Discord channel down'); } }) },
      users: { fetch: async () => ({ send: async () => {} }) },
    },
    deferred: false,
    replied: false,
    options: { getString: () => 'soleil', getSubcommandGroup: () => null, getSubcommand: () => null },
    isRepliable: () => true,
    isMessageComponent: () => false,
    isChatInputCommand: () => true,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    deferReply: async function (payload) { this.deferred = true; calls.push(['defer', payload]); },
    reply: async function (payload) { this.replied = true; calls.push(['reply', payload]); },
    editReply: async payload => { calls.push(['edit', payload]); },
    followUp: async payload => { calls.push(['follow', payload]); },
  };
  const dispatch = createDispatcher(new Collection([['deviner', devinerCmd]]));
  await handleInteraction(interaction, dispatch);

  const edited = calls.find(([kind]) => kind === 'edit');
  assert.ok(edited, 'Player editReply must still be delivered even if public channel.send fails');
  assert.match(String(edited[1].content ?? edited[1]), /validée automatiquement/i);
  assert.equal((await Joueur.findByPk('p_auto')).a_trouve_enigme, true);
});

test.after(() => sequelize.close());
