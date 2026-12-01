const test = require('node:test');
const assert = require('node:assert/strict');
const { ButtonStyle, Collection, MessageFlags } = require('discord.js');
const { Joueur, Plateau, sequelize } = require('../src/db/models');
const { sendDirectMessages } = require('../src/discord/channels');
const { handleInteraction } = require('../src/discord/interaction');
const { createDispatcher } = require('../src/discord/router');
const { triggerEnigmaEnd } = require('../src/game/enigma');
const { PresentationError, drainGameQueue, getLockedUser, withScheduledLock } = require('../src/game/transaction');
const settingsCmd = require('../src/commands/settings');

const dispatch = createDispatcher(new Collection([['settings', settingsCmd]]));

function makeSlashSettings(userId) {
  const calls = [];
  return {
    calls,
    interaction: {
      commandName: 'settings',
      user: { id: userId, username: `user_${userId}` },
      deferred: false,
      replied: false,
      options: { getSubcommand: () => null, getSubcommandGroup: () => null },
      isRepliable: () => true,
      isMessageComponent: () => false,
      isChatInputCommand: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferReply: async function (opts) { calls.push({ type: 'deferReply', opts }); this.deferred = true; },
      reply: async function (opts) { calls.push({ type: 'reply', opts }); this.replied = true; },
      editReply: async function (opts) { calls.push({ type: 'editReply', opts }); this.replied = true; },
      followUp: async opts => { calls.push({ type: 'followUp', opts }); },
    },
  };
}

function makeToggleButton(userId, customId, ownerId = userId) {
  const calls = [];
  return {
    calls,
    interaction: {
      customId,
      user: { id: userId, username: `user_${userId}` },
      deferred: false,
      replied: false,
      message: ownerId === null ? {} : { interactionMetadata: { user: { id: ownerId } } },
      isRepliable: () => true,
      isMessageComponent: () => true,
      isChatInputCommand: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferUpdate: async function () { calls.push({ type: 'deferUpdate' }); this.deferred = true; },
      reply: async function (opts) { calls.push({ type: 'reply', opts }); this.replied = true; },
      editReply: async function (opts) { calls.push({ type: 'editReply', opts }); this.replied = true; },
      followUp: async opts => { calls.push({ type: 'followUp', opts }); },
    },
  };
}

function extractButtons(replyOpts) {
  assert.equal(replyOpts.components?.length, 1, 'settings panel must have 1 action row');
  return replyOpts.components[0].toJSON().components;
}

test('DISC-10: /settings has no slash options, renders 3 interactive toggle buttons, and persists toggles atomically', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 2, enigme_status: 'finished' });

  const commandJson = settingsCmd.data.toJSON();
  assert.equal(commandJson.options?.length ?? 0, 0, '/settings should have no slash options');

  // Initial /settings call registers player and shows all 3 options disabled (Secondary / ❌)
  const open = makeSlashSettings('p1');
  await handleInteraction(open.interaction, dispatch);
  assert.equal(open.calls[0].type, 'deferReply');
  assert.equal(open.calls[0].opts?.flags, MessageFlags.Ephemeral);
  const initialReply = open.calls.find(c => c.type === 'editReply');
  assert.ok(initialReply, '/settings must editReply with panel');
  assert.equal(initialReply.opts.embeds?.length, 1);

  const initialButtons = extractButtons(initialReply.opts);
  assert.deepEqual(
    initialButtons.map(b => b.custom_id),
    ['toggle_remind_guess', 'toggle_remind_turn', 'toggle_remind_plateau'],
  );
  for (const btn of initialButtons) {
    assert.equal(btn.style, ButtonStyle.Secondary);
    assert.match(btn.label, /^❌ /);
  }
  assert.match(initialButtons[2].label, /21h/);

  const created = await Joueur.findByPk('p1');
  assert.deepEqual(
    [created.auto_remind_guess, created.auto_remind_turn, created.auto_remind_plateau_open],
    [false, false, false],
  );

  // Toggle each button ON and verify DB + button visual state (Success / ✅)
  const tGuess = makeToggleButton('p1', 'toggle_remind_guess');
  await handleInteraction(tGuess.interaction, dispatch);
  assert.equal(tGuess.calls[0].type, 'deferUpdate');
  const guessReply = tGuess.calls.find(c => c.type === 'editReply');
  const guessButtons = extractButtons(guessReply.opts);
  assert.equal(guessButtons[0].style, ButtonStyle.Success);
  assert.match(guessButtons[0].label, /^✅ /);
  assert.equal(guessButtons[1].style, ButtonStyle.Secondary);
  assert.equal(guessButtons[2].style, ButtonStyle.Secondary);

  const tTurn = makeToggleButton('p1', 'toggle_remind_turn');
  await handleInteraction(tTurn.interaction, dispatch);
  const turnButtons = extractButtons(tTurn.calls.find(c => c.type === 'editReply').opts);
  assert.equal(turnButtons[0].style, ButtonStyle.Success);
  assert.equal(turnButtons[1].style, ButtonStyle.Success);
  assert.match(turnButtons[1].label, /^✅ /);
  assert.equal(turnButtons[2].style, ButtonStyle.Secondary);

  const tPlateau = makeToggleButton('p1', 'toggle_remind_plateau');
  await handleInteraction(tPlateau.interaction, dispatch);
  const plateauButtons = extractButtons(tPlateau.calls.find(c => c.type === 'editReply').opts);
  assert.equal(plateauButtons[2].style, ButtonStyle.Success);
  assert.match(plateauButtons[2].label, /^✅ /);

  let reloaded = await Joueur.findByPk('p1');
  assert.deepEqual(
    [reloaded.auto_remind_guess, reloaded.auto_remind_turn, reloaded.auto_remind_plateau_open],
    [true, true, true],
  );

  // Toggle plateau reminder back OFF
  const tPlateauOff = makeToggleButton('p1', 'toggle_remind_plateau');
  await handleInteraction(tPlateauOff.interaction, dispatch);
  const plateauOffButtons = extractButtons(tPlateauOff.calls.find(c => c.type === 'editReply').opts);
  assert.equal(plateauOffButtons[2].style, ButtonStyle.Secondary);
  assert.match(plateauOffButtons[2].label, /^❌ /);

  reloaded = await Joueur.findByPk('p1');
  assert.equal(reloaded.auto_remind_plateau_open, false);
});

test('DISC-10: /settings toggles enforce ownership, reject forged customIds, handle closed seasons, and reflect custom planning', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({
    id: 1,
    tour: 2,
    enigme_status: 'finished',
    planning: {
      enigma: { days: [1, 2, 3, 4], reminderHour: 15, publishHour: 19, hintOffsets: [1, 2, 3], closeHour: 23 },
      bets: { day: 5, reminderHour: 9, openHour: 12, closeHour: 20 },
      blackMarket: { day: 6, openHour: 14 },
    },
  });
  await Joueur.create({ discord_id: 'owner', auto_remind_plateau_open: false });

  // Custom planning hours appear in embed and plateau button
  const open = makeSlashSettings('owner');
  await handleInteraction(open.interaction, dispatch);
  const reply = open.calls.find(c => c.type === 'editReply').opts;
  const embedJson = JSON.stringify(reply.embeds[0].toJSON());
  assert.match(embedJson, /4 heures avant/);
  assert.match(embedJson, /23h/);
  const buttons = extractButtons(reply);
  assert.match(buttons[2].label, /23h/);

  // Another user clicking owner's button is refused at boundary
  const intruder = makeToggleButton('intruder', 'toggle_remind_plateau', 'owner');
  await handleInteraction(intruder.interaction, dispatch);
  assert.equal(intruder.calls[0].type, 'reply');
  assert.equal(intruder.calls[0].opts.flags, MessageFlags.Ephemeral);
  assert.match(intruder.calls[0].opts.content, /pas pour toi/);
  assert.equal((await Joueur.findByPk('owner')).auto_remind_plateau_open, false);

  // Missing owner metadata is refused fail-closed
  const noOwner = makeToggleButton('owner', 'toggle_remind_plateau', null);
  await handleInteraction(noOwner.interaction, dispatch);
  assert.equal(noOwner.calls[0].type, 'reply');
  assert.match(noOwner.calls[0].opts.content, /pas pour toi/);
  assert.equal((await Joueur.findByPk('owner')).auto_remind_plateau_open, false);

  // Forged customId is rejected cleanly with ephemeral GameRuleError (no [ERROR])
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const forged = makeToggleButton('owner', 'toggle_remind_admin', 'owner');
    await handleInteraction(forged.interaction, dispatch);
    const follow = forged.calls.find(c => c.type === 'followUp');
    assert.ok(follow, 'forged customId must return ephemeral error');
    assert.equal(follow.opts.flags, MessageFlags.Ephemeral);
    assert.match(follow.opts.content, /invalide|périmée/i);
    assert.deepEqual(errors, []);
  } finally {
    console.error = origError;
  }

  // Season ended: unregistered user is refused without creating a row; existing player can still toggle off
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  const closedNew = makeSlashSettings('newcomer');
  await handleInteraction(closedNew.interaction, dispatch);
  const closedMsg = closedNew.calls.find(c => c.type === 'followUp');
  assert.ok(closedMsg);
  assert.match(closedMsg.opts.content, /Aucune saison/);
  assert.equal(await Joueur.findByPk('newcomer'), null);

  const closedExisting = makeToggleButton('owner', 'toggle_remind_plateau', 'owner');
  await handleInteraction(closedExisting.interaction, dispatch);
  assert.equal((await Joueur.findByPk('owner')).auto_remind_plateau_open, true);
});

test('CRON-17: triggerEnigmaEnd DMs subscribed active players, skips ghosts & opted-out players, isolates 50007 errors, and is idempotent', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 3, enigme_status: 'active', enigme_reponse: 'soleil' });
  await Joueur.bulkCreate([
    { discord_id: 'p_ok_1', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false },
    { discord_id: 'p_closed_dm', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false },
    { discord_id: 'p_ok_2', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false },
    { discord_id: 'p_opted_out', est_fantome: false, auto_remind_plateau_open: false, a_le_droit_de_jouer: false },
    { discord_id: 'p_ghost', est_fantome: true, auto_remind_plateau_open: true, a_le_droit_de_jouer: false },
  ]);

  const channelMessages = [];
  const sentDms = [];
  const fetchedUsers = [];
  const warnings = [];
  const errors = [];
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = (...args) => warnings.push(args);
  console.error = (...args) => errors.push(args);

  const mockClient = {
    channels: {
      fetch: async () => ({ send: async msg => { channelMessages.push(msg); } }),
    },
    users: {
      fetch: async id => {
        fetchedUsers.push(id);
        return {
          username: `user_${id}`,
          send: async content => {
            if (id === 'p_closed_dm') {
              throw Object.assign(new Error('Cannot send messages to this user'), { code: 50007 });
            }
            sentDms.push({ id, content });
          },
        };
      },
    },
  };

  try {
    await triggerEnigmaEnd(mockClient);

    assert.equal(channelMessages.length, 1, 'public close announcement must be sent once');
    assert.deepEqual(sentDms.map(d => d.id).sort(), ['p_ok_1', 'p_ok_2']);
    for (const dm of sentDms) {
      assert.match(dm.content, /plateau est ouvert/i);
      assert.match(dm.content, /21h/);
      assert.match(dm.content, /\/jouer/);
    }
    assert.equal(fetchedUsers.includes('p_opted_out'), false, 'opted-out player must not be fetched');
    assert.equal(fetchedUsers.includes('p_ghost'), false, 'ghost player must not be fetched');
    assert.ok(warnings.some(w => String(w[0]).includes('p_closed_dm')), '50007 failure must be logged as [WARN]');
    assert.deepEqual(errors, [], '50007 failure must not log [ERROR]');

    // Idempotence: second triggerEnigmaEnd sends nothing
    await triggerEnigmaEnd(mockClient);
    assert.equal(channelMessages.length, 1);
    assert.equal(sentDms.length, 2);
  } finally {
    console.warn = origWarn;
    console.error = origError;
  }
});

test('CRON-17: plateau-open DMs are still delivered when enigma channel is unavailable', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({
    id: 1,
    tour: 3,
    enigme_status: 'active',
    enigme_reponse: 'lune',
    planning: {
      enigma: { days: [1, 2, 3, 4, 5], reminderHour: 15, publishHour: 17, hintOffsets: [1, 2, 3], closeHour: 22 },
      bets: { day: 6, reminderHour: 8, openHour: 10, closeHour: 21 },
      blackMarket: { day: 0, openHour: 11 },
    },
  });
  await Joueur.create({ discord_id: 'p_sub', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false });

  const sentDms = [];
  const mockClient = {
    channels: { fetch: async () => null },
    users: {
      fetch: async id => ({
        username: id,
        send: async content => { sentDms.push({ id, content }); },
      }),
    },
  };

  await triggerEnigmaEnd(mockClient);
  assert.equal((await Plateau.findByPk(1)).enigme_status, 'finished');
  assert.equal((await Joueur.findByPk('p_sub')).a_le_droit_de_jouer, true);
  assert.equal(sentDms.length, 1);
  assert.equal(sentDms[0].id, 'p_sub');
  assert.match(sentDms[0].content, /22h/);
});

test('DISC-10: concurrent toggle button spam is rejected with GameBusyError without double-toggling', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 2, enigme_status: 'finished' });
  await Joueur.create({ discord_id: 'p1', auto_remind_plateau_open: false });

  let markEnteredLock;
  const enteredLock = new Promise(resolve => { markEnteredLock = resolve; });
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });

  const click1 = makeToggleButton('p1', 'toggle_remind_plateau');
  const click2 = makeToggleButton('p1', 'toggle_remind_plateau');

  const p1 = handleInteraction(click1.interaction, async interaction => {
    markEnteredLock();
    await firstGate;
    return dispatch(interaction);
  });

  await enteredLock;
  await handleInteraction(click2.interaction, dispatch);

  const busyReply = click2.calls.find(c => c.type === 'followUp');
  assert.ok(busyReply, 'second concurrent click must receive ephemeral busy message');
  assert.equal(busyReply.opts.flags, MessageFlags.Ephemeral);
  assert.match(busyReply.opts.content, /déjà en cours/i);
  assert.equal(click2.calls.some(c => c.type === 'editReply'), false);

  releaseFirst();
  await p1;

  const firstEdit = click1.calls.find(c => c.type === 'editReply');
  assert.ok(firstEdit);
  assert.equal(extractButtons(firstEdit.opts)[2].style, ButtonStyle.Success);
  assert.equal((await Joueur.findByPk('p1')).auto_remind_plateau_open, true);
});

test('CRON-17: under withScheduledLock, public close announcement precedes DMs and DMs do not block the game lock', async () => {
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 3, enigme_status: 'active', enigme_reponse: 'soleil' });
  await Joueur.bulkCreate([
    { discord_id: 'p1', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false },
    { discord_id: 'p2', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false },
  ]);

  const events = [];
  let releasePublic;
  const publicGate = new Promise(resolve => { releasePublic = resolve; });
  let markPublicStarted;
  const publicStarted = new Promise(resolve => { markPublicStarted = resolve; });
  let releaseDm;
  const dmGate = new Promise(resolve => { releaseDm = resolve; });
  let markDmStarted;
  const dmStarted = new Promise(resolve => { markDmStarted = resolve; });

  const mockClient = {
    channels: {
      fetch: async () => ({
        send: async () => {
          markPublicStarted();
          await publicGate;
          events.push('public');
        },
      }),
    },
    users: {
      fetch: async id => ({
        username: id,
        send: async () => {
          if (id === 'p1') {
            markDmStarted();
            await dmGate;
          }
          events.push(`dm:${id}`);
        },
      }),
    },
  };

  const closePromise = withScheduledLock('cron:close', () => triggerEnigmaEnd(mockClient));
  await publicStarted;
  assert.deepEqual(events, [], 'no DM must be sent before public announcement completes');

  releasePublic();
  await dmStarted;
  assert.equal(events[0], 'public', 'public close announcement must complete before first DM');
  assert.equal(getLockedUser(), null, 'game lock must already be released while DMs are in flight');

  // An interactive /settings toggle succeeds immediately while DMs are still in flight
  const midToggle = makeToggleButton('p2', 'toggle_remind_guess');
  await handleInteraction(midToggle.interaction, dispatch);
  assert.equal((await Joueur.findByPk('p2')).auto_remind_guess, true);

  releaseDm();
  await closePromise;
  assert.deepEqual(events, ['public', 'dm:p1', 'dm:p2']);
});

test('CRON-17: plateau-open DMs are still delivered when enigma channel.send throws (inside withScheduledLock and direct)', async () => {
  // Case 1: inside withScheduledLock (production cron path)
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 3, enigme_status: 'active', enigme_reponse: 'soleil' });
  await Joueur.create({ discord_id: 'p_cron', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false });

  const cronDms = [];
  const failingClient = dms => ({
    channels: {
      fetch: async () => ({
        send: async () => { throw new Error('Discord 503'); },
      }),
    },
    users: {
      fetch: async id => ({
        username: id,
        send: async content => { dms.push({ id, content }); },
      }),
    },
  });

  await assert.rejects(
    withScheduledLock('cron:close', () => triggerEnigmaEnd(failingClient(cronDms))),
    PresentationError,
  );
  await drainGameQueue();
  assert.equal(cronDms.length, 1);
  assert.equal(cronDms[0].id, 'p_cron');

  // Case 2: direct call outside an outer lock
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 4, enigme_status: 'active', enigme_reponse: 'etoile' });
  await Joueur.create({ discord_id: 'p_direct', est_fantome: false, auto_remind_plateau_open: true, a_le_droit_de_jouer: false });

  const directDms = [];
  await assert.rejects(triggerEnigmaEnd(failingClient(directDms)), /Discord 503/);
  assert.equal(directDms.length, 1);
  assert.equal(directDms[0].id, 'p_direct');
});

test('CRON-17: sendDirectMessages isolates per-recipient timeouts and missing client.users / user.send', async () => {
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  let slowTimer;
  try {
    // Missing client.users logs [WARN] and returns 0
    const none = await sendDirectMessages({}, ['p1'], 'hello', { logPrefix: 'Test délivré', warnLabel: 'Test' });
    assert.equal(none, 0);
    assert.ok(warnings.some(w => String(w[0]).includes('client.users indisponible')));

    // Slow recipient times out without blocking the next recipient; user without send() is warned & skipped
    const sent = [];
    const client = {
      users: {
        fetch: async id => {
          if (id === 'slow') {
            return {
              username: 'slow',
              send: () => new Promise(resolve => { slowTimer = setTimeout(resolve, 5000); }),
            };
          }
          if (id === 'nosend') return { username: 'nosend' };
          return { username: id, send: async msg => { sent.push({ id, msg }); } };
        },
      },
    };
    const delivered = await sendDirectMessages(client, ['slow', 'nosend', 'fast'], 'ping', {
      logPrefix: 'Test délivré',
      warnLabel: 'Test',
      timeoutMs: 25,
    });
    assert.equal(delivered, 1);
    assert.deepEqual(sent, [{ id: 'fast', msg: 'ping' }]);
    assert.ok(warnings.some(w => String(w[0]).includes('slow')));
    assert.ok(warnings.some(w => String(w[0]).includes('nosend')));
  } finally {
    clearTimeout(slowTimer);
    console.warn = origWarn;
  }
});
