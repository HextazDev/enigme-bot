const test = require('node:test');
const assert = require('node:assert/strict');
const { isSeasonActive, handle17hTransition, handle15hReminder, handleSaturday8hReminder, handleSaturday10hBets, catchUpSaturdayBets, handleSunday11hBlackMarket, publishHint, resumeAfterRestart, stopRestartTimer, getChannel } = require('../src/game/cron');
const { setEndgameWait } = require('../src/game/endgame');
const { withGameLock, getLockedUser } = require('../src/game/transaction');
const { Plateau, Joueur, sequelize } = require('../src/db/models');

test('Lifecycle & Crons Suite', async (t) => {
  setEndgameWait(async () => {});
  t.after(() => setEndgameWait(null));
  // Sync in-memory or test DB
  await sequelize.sync({ force: true });
  await Plateau.create({ id: 1, tour: 0, enigme_status: 'finished' });

  await t.test('isSeasonActive: returns false if plateau is null or undefined', () => {
    assert.equal(isSeasonActive(null), false);
    assert.equal(isSeasonActive(undefined), false);
  });

  await t.test('isSeasonActive: returns false if season_ended', () => {
    assert.equal(isSeasonActive({ tour: 10, enigme_status: 'season_ended' }), false);
    assert.equal(isSeasonActive({ tour: 30, enigme_status: 'season_ended' }), false);
  });

  await t.test('isSeasonActive: returns false if tour === 0 (waiting to start)', () => {
    assert.equal(isSeasonActive({ tour: 0, enigme_status: 'finished' }), false);
    assert.equal(isSeasonActive({ tour: 0, enigme_status: 'programmee' }), false);
  });

  await t.test('isSeasonActive: returns false if tour >= 30', () => {
    assert.equal(isSeasonActive({ tour: 30, enigme_status: 'active' }), false);
    assert.equal(isSeasonActive({ tour: 31, enigme_status: 'finished' }), false);
  });

  await t.test('isSeasonActive: returns true during an active season (1 <= tour < 30)', () => {
    assert.equal(isSeasonActive({ tour: 1, enigme_status: 'active' }), true);
    assert.equal(isSeasonActive({ tour: 15, enigme_status: 'finished' }), true);
    assert.equal(isSeasonActive({ tour: 29, enigme_status: 'programmee' }), true);
  });

  await t.test('handle17hTransition: does nothing if plateau is null or season_ended (no tour increment, no messages)', async () => {
    let sentMessages = [];
    const mockClient = {
      channels: {
        cache: {
          get: (_id) => ({
            send: async (msg) => { sentMessages.push(msg); }
          })
        }
      },
      users: {
        fetch: async () => ({ username: 'TestUser' })
      }
    };

    // Create a plateau with season_ended at tour 12 (early stop)
    let plateau = await Plateau.findByPk(1);
    if (!plateau) {
      await Plateau.create({ id: 1, tour: 12, enigme_status: 'season_ended' });
    } else {
      await plateau.update({ tour: 12, enigme_status: 'season_ended' });
    }

    await handle17hTransition(mockClient);

    const refreshed = await Plateau.findByPk(1);
    assert.equal(refreshed.tour, 12, 'Tour must not be incremented when season is ended');
    assert.equal(refreshed.enigme_status, 'season_ended', 'Status must not be overwritten to finished');
    assert.equal(sentMessages.length, 0, 'No message should be sent to channel when season is ended');
  });

  await t.test('handle17hTransition: does nothing if tour === 0 and no enigme is programmed', async () => {
    let sentMessages = [];
    const mockClient = {
      channels: {
        cache: {
          get: () => ({
            send: async (msg) => { sentMessages.push(msg); }
          })
        }
      }
    };

    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 0, enigme_status: 'finished', enigme_text: null });

    await handle17hTransition(mockClient);

    const refreshed = await Plateau.findByPk(1);
    assert.equal(refreshed.tour, 0, 'Tour must stay at 0 before first enigme is launched');
    assert.equal(sentMessages.length, 0, 'No spam messages should be sent before season start');
  });

  await t.test('handle17hTransition: starts tour 1 when tour === 0 and enigme is programmee', async () => {
    let sentMessages = [];
    const mockClient = {
      channels: {
        cache: {
          get: (id) => ({
            send: async (msg) => { sentMessages.push({ id, msg }); }
          })
        }
      },
      users: {
        fetch: async () => ({ username: 'TestUser' })
      }
    };

    const plateau = await Plateau.findByPk(1);
    await plateau.update({
      tour: 0,
      enigme_status: 'programmee',
      enigme_text: 'Quelle est la couleur du cheval blanc ?',
      enigme_reponse: 'blanc'
    });

    await handle17hTransition(mockClient);

    const refreshed = await Plateau.findByPk(1);
    assert.equal(refreshed.tour, 1, 'Tour must advance from 0 to 1 on first enigma');
    assert.equal(refreshed.enigme_status, 'active');
    assert.ok(sentMessages.length > 0, 'Should send enigma and lock messages');
  });

  await t.test('handle15hReminder & handleSaturday8hReminder: skip inactive seasons and ile_defis', async () => {
    let dmSent = 0;
    const mockClient = {
      users: {
        fetch: async () => ({
          send: async () => { dmSent += 1; }
        })
      }
    };

    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 0, enigme_status: 'season_ended', game_mode: 'mario_party' });

    await Joueur.create({
      discord_id: '123456789',
      a_le_droit_de_jouer: true,
      auto_remind_turn: true
    });

    await handle15hReminder(mockClient);
    await handleSaturday8hReminder(mockClient);
    assert.equal(dmSent, 0, 'Should not send reminder DMs when season is ended');

    await plateau.update({ tour: 4, enigme_status: 'finished', game_mode: 'ile_defis' });
    await handleSaturday8hReminder(mockClient);
    assert.equal(dmSent, 0, 'Saturday 8h reminder must skip ile_defis');

    await plateau.update({ tour: 4, enigme_status: 'finished', game_mode: 'mario_party' });
    await handleSaturday8hReminder(mockClient);
    assert.equal(dmSent, 1, 'Saturday 8h reminder sends DM in active mario_party');
  });

  await t.test('handleSaturday10hBets: does not open bets if season is ended or mode is ile_defis', async () => {
    let betsOpened = false;
    const mockClient = {
      channels: {
        cache: {
          get: () => ({
            send: async () => { betsOpened = true; }
          })
        }
      }
    };

    const plateau = await Plateau.findByPk(1);
    // Case 1: season_ended
    await plateau.update({ tour: 5, enigme_status: 'season_ended', game_mode: 'mario_party' });
    await handleSaturday10hBets(mockClient);
    assert.equal(betsOpened, false, 'Should not open bets if season_ended');

    // Case 2: ile_defis (no bets in this mode)
    await plateau.update({ tour: 5, enigme_status: 'finished', game_mode: 'ile_defis' });
    await handleSaturday10hBets(mockClient);
    assert.equal(betsOpened, false, 'Should not open bets in ile_defis');
  });

  await t.test('BET-01: catchUpSaturdayBets opens missed bets on Saturday 10h-21h once without re-running ghost rules', async () => {
    const messages = [];
    const mockClient = {
      channels: {
        fetch: async () => ({ send: async msg => { messages.push(msg); } })
      }
    };
    const sat0959 = new Date('2026-10-10T07:59:00Z');
    const sat1225 = new Date('2026-10-10T10:25:00Z');
    const sat2100 = new Date('2026-10-10T19:00:00Z');
    const wedNoon = new Date('2026-10-07T10:00:00Z');

    const plateau = await Plateau.findByPk(1);
    await Joueur.destroy({ where: {} });
    await Joueur.create({ discord_id: 'lazy_sat', jours_inactifs: 1, a_joue_ce_tour: false, a_le_droit_de_jouer: true });

    // Outside window: before 10h, at 21h, or weekday
    await plateau.update({ tour: 0, enigme_status: 'finished', game_mode: 'mario_party', mode_data: {} });
    assert.equal(await catchUpSaturdayBets(mockClient, sat0959), false);
    assert.equal(await catchUpSaturdayBets(mockClient, sat2100), false);
    assert.equal(await catchUpSaturdayBets(mockClient, wedNoon), false);
    assert.equal(messages.length, 0);

    // season_ended or ile_defis -> skipped
    await plateau.update({ tour: 5, enigme_status: 'season_ended', game_mode: 'mario_party', mode_data: {} });
    assert.equal(await catchUpSaturdayBets(mockClient, sat1225), false);
    await plateau.update({ tour: 5, enigme_status: 'finished', game_mode: 'ile_defis', mode_data: {} });
    assert.equal(await catchUpSaturdayBets(mockClient, sat1225), false);
    assert.equal(messages.length, 0);

    // Saturday 12:25, tour 0 after /admin start -> opens bets and applies ghost rules once
    await plateau.update({ tour: 0, enigme_status: 'finished', game_mode: 'mario_party', mode_data: {} });
    assert.equal(await catchUpSaturdayBets(mockClient, sat1225), true);
    assert.equal((await Plateau.findByPk(1)).mode_data.paris_ouverts, true);
    assert.equal(messages.length, 1);
    assert.equal((await Joueur.findByPk('lazy_sat')).jours_inactifs, 2);

    // Re-running catch-up or manual openBets is a no-op (no duplicate message, no second ghost increment)
    assert.equal(await catchUpSaturdayBets(mockClient, sat1225), false);
    assert.equal(await handleSaturday10hBets(mockClient, true), false);
    assert.equal(messages.length, 1);
    assert.equal((await Joueur.findByPk('lazy_sat')).jours_inactifs, 2);
    await Joueur.destroy({ where: {} });
  });

  await t.test('BET-01: resumeAfterRestart closes an overdue Friday enigma before opening Saturday bets and isolates Discord failures', async () => {
    const messages = [];
    const mockClient = {
      channels: {
        fetch: async id => ({ send: async msg => { messages.push({ id, msg }); } })
      }
    };
    const fri2100 = Date.parse('2026-10-09T19:00:00Z'); // Fri 21:00 CEST
    const sat1100 = new Date('2026-10-10T09:00:00Z');   // Sat 11:00 CEST
    const sat1400 = new Date('2026-10-10T12:00:00Z');   // Sat 14:00 CEST

    const plateau = await Plateau.findByPk(1);
    await Joueur.destroy({ where: {} });
    await Joueur.create({ discord_id: 'fri_player', jours_inactifs: 0, a_joue_ce_tour: false, a_le_droit_de_jouer: false });

    // 1. Overdue Friday enigma + Saturday 11:00 restart: enigma closes first, then bets open and players stay locked
    await plateau.update({
      tour: 5,
      enigme_status: 'active',
      enigme_reponse: 'soleil',
      enigme_gagnants: [],
      fin_enigme_timestamp: fri2100,
      game_mode: 'mario_party',
      mode_data: {},
      saturday_state: null,
    });
    await resumeAfterRestart(mockClient, sat1100);
    const afterRestart = await Plateau.findByPk(1);
    const player = await Joueur.findByPk('fri_player');
    assert.equal(afterRestart.enigme_status, 'finished');
    assert.equal(afterRestart.mode_data.paris_ouverts, true);
    assert.equal(player.a_le_droit_de_jouer, false, 'bets catch-up must lock players after finishEnigma');
    assert.equal(player.jours_inactifs, 1);
    assert.equal(messages.length, 2);
    assert.match(String(messages[0].msg), /FIN DE L'ÉNIGME/);
    assert.equal(typeof messages[1].msg, 'object');
    assert.match(messages[1].msg.content, /PARIS DU SAMEDI SONT OUVERTS/);

    // 2. Second restart at Saturday 14:00 is a no-op (no duplicate announcement, no second ghost increment)
    await resumeAfterRestart(mockClient, sat1400);
    assert.equal(messages.length, 2);
    assert.equal((await Joueur.findByPk('fri_player')).jours_inactifs, 1);

    // 3. Non-expired active enigma on Saturday does NOT open bets over the active enigma
    messages.length = 0;
    await Plateau.update({
      tour: 5,
      enigme_status: 'active',
      fin_enigme_timestamp: sat1100.getTime() + 3_600_000,
      mode_data: {},
      saturday_state: null,
    }, { where: { id: 1 } });
    try {
      await resumeAfterRestart(mockClient, sat1100);
      assert.equal((await Plateau.findByPk(1)).mode_data.paris_ouverts, undefined);
      assert.equal(messages.length, 0);
    } finally {
      stopRestartTimer();
    }

    // 4. Transient Discord failure during Saturday bet catch-up does not throw out of resumeAfterRestart
    const failingClient = {
      channels: {
        fetch: async () => ({ send: async () => { throw new Error('Discord 503'); } })
      }
    };
    await Plateau.update({ tour: 5, enigme_status: 'finished', fin_enigme_timestamp: null, mode_data: {}, saturday_state: null }, { where: { id: 1 } });
    await assert.doesNotReject(resumeAfterRestart(failingClient, sat1100));
    assert.equal((await Plateau.findByPk(1)).mode_data.paris_ouverts, true);

    // 5. ile_defis restart completes without deadlock and never opens bets
    await Plateau.update({ tour: 5, enigme_status: 'finished', game_mode: 'ile_defis', game_map: 'board_game_island', mode_data: {}, saturday_state: null }, { where: { id: 1 } });
    await assert.doesNotReject(resumeAfterRestart(mockClient, sat1100));
    assert.equal((await Plateau.findByPk(1)).mode_data.paris_ouverts, undefined);
    await Joueur.destroy({ where: {} });
  });

  await t.test('handleSunday11hBlackMarket: does not open black market if season is ended or mode is ile_defis', async () => {
    let bmOpened = false;
    const mockClient = {
      channels: {
        cache: {
          get: () => ({
            send: async () => { bmOpened = true; }
          })
        }
      }
    };

    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 5, enigme_status: 'season_ended', game_mode: 'mario_party' });
    await handleSunday11hBlackMarket(mockClient);
    assert.equal(bmOpened, false, 'Should not open black market if season_ended');

    await plateau.update({ tour: 5, enigme_status: 'finished', game_mode: 'ile_defis' });
    await handleSunday11hBlackMarket(mockClient);
    assert.equal(bmOpened, false, 'Should not open black market in ile_defis');
  });

  await t.test('handle17hTransition: in active season without enigma, leaves plateau open and sends no lock message', async () => {
    let messages = [];
    const mockClient = {
      channels: {
        cache: {
          get: () => ({
            send: async (msg) => { messages.push(msg); }
          })
        }
      }
    };

    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 5, enigme_status: 'finished', enigme_text: null, game_mode: 'mario_party' });
    let p = await Joueur.findByPk('player_active_1');
    if (!p) {
      await Joueur.create({ discord_id: 'player_active_1', a_le_droit_de_jouer: true });
    }

    await handle17hTransition(mockClient);

    const refreshed = await Plateau.findByPk(1);
    assert.equal(refreshed.tour, 6, 'Tour increments by 1');
    assert.equal(refreshed.enigme_status, 'finished', 'Plateau remains open');
    assert.equal(messages.length, 1, 'Only one warning message is sent, no locking message');
    assert.ok(messages[0].includes('reste ouvert'), 'Message says board remains open');
    assert.ok(!messages[0].includes('verrouillé jusqu\'à 21h'), 'No lock mention');
  });

  await t.test('handle17hTransition: on final turn without enigma, closes season directly without claiming board stays open', async () => {
    let messages = [];
    const mockClient = {
      channels: {
        cache: { get: () => ({ send: async (msg) => { messages.push(msg); } }) }
      },
      guilds: { fetch: async () => null }
    };
    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 29, enigme_status: 'finished', enigme_text: null, game_mode: 'mario_party' });
    await handle17hTransition(mockClient);
    assert.equal((await Plateau.findByPk(1)).enigme_status, 'season_ended');
    assert.ok(!messages.some(m => String(m).includes('reste ouvert')), 'Must not announce board remains open when season ends');
  });

  await t.test('publishHint: sends outside the global game lock and unclaims on Discord failure for retry', async () => {
    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 5, enigme_status: 'active', enigme_indice1: 'Un indice', indice1_publie: false });

    // Failure case: channel send throws -> hint is unclaimed so it can be retried
    const failingClient = { channels: { fetch: async () => ({ send: async () => { throw new Error('discord down'); } }) } };
    await withGameLock('cron-test', () => publishHint(failingClient, 1), true);
    assert.equal((await Plateau.findByPk(1)).indice1_publie, false);

    // Success case: channel send runs with no game lock held
    let lockDuringSend = 'not-checked';
    const sent = [];
    const okClient = { channels: { fetch: async () => ({ send: async (msg) => { lockDuringSend = getLockedUser(); sent.push(msg); } }) } };
    await withGameLock('cron-test', () => publishHint(okClient, 1), true);
    assert.equal(lockDuringSend, null, 'Discord send must run after releasing the game lock');
    assert.equal(sent.length, 1);
    assert.equal((await Plateau.findByPk(1)).indice1_publie, true);

    // Second call is a no-op
    await withGameLock('cron-test', () => publishHint(okClient, 1), true);
    assert.equal(sent.length, 1);
  });

  await t.test('endSeason: centralizes season_ended status and locks players', async () => {
    const { endSeason } = require('../src/game/endgame');
    const mockClient = {
      channels: {
        cache: {
          get: () => ({
            send: async () => {}
          })
        }
      },
      guilds: {
        fetch: async () => null
      }
    };

    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 29, enigme_status: 'finished' });

    let player = await Joueur.findByPk('123456789');
    if (!player) {
      await Joueur.create({ discord_id: '123456789', a_le_droit_de_jouer: true });
    } else {
      await player.update({ a_le_droit_de_jouer: true });
    }

    await endSeason(mockClient);

    const refreshed = await Plateau.findByPk(1);
    assert.equal(refreshed.enigme_status, 'season_ended');

    const refreshedPlayer = await Joueur.findByPk('123456789');
    assert.equal(refreshedPlayer.a_le_droit_de_jouer, false, 'Players must be locked on season end');
  });

  await t.test('handle17hTransition: resets a_le_droit_de_jouer for non-ghost players and preserves false for ghost players (CRON-01/CRON-02)', async () => {
    await Joueur.destroy({ where: {} });
    await Joueur.create({
      discord_id: 'active_player',
      a_le_droit_de_jouer: false,
      est_fantome: false,
      a_joue_ce_tour: true
    });
    await Joueur.create({
      discord_id: 'ghost_player',
      a_le_droit_de_jouer: false,
      est_fantome: true,
      a_joue_ce_tour: false
    });

    const plateau = await Plateau.findByPk(1);
    await plateau.update({ tour: 5, enigme_status: 'finished', enigme_text: null });

    const mockClient = {
      channels: {
        cache: {
          get: () => ({ send: async () => {} })
        }
      }
    };

    await handle17hTransition(mockClient);

    const refreshedActive = await Joueur.findByPk('active_player');
    const refreshedGhost = await Joueur.findByPk('ghost_player');

    assert.equal(refreshedActive.a_le_droit_de_jouer, true, 'Non-ghost active player must regain right to play');
    assert.equal(refreshedGhost.a_le_droit_de_jouer, false, 'Ghost player must not regain right to play');
  });

  await t.test('getChannel: fetches channel via client.channels.fetch or falls back to cache (DISC-01)', async () => {
    let fetchCalledWith = null;
    const fetchedChannel = { id: 'chan_fetch', send: async () => {} };
    const cachedChannel = { id: 'chan_cache', send: async () => {} };

    // Case 1: channels.fetch succeeds
    const clientWithFetch = {
      channels: {
        fetch: async (id) => {
          fetchCalledWith = id;
          return fetchedChannel;
        },
        cache: {
          get: () => cachedChannel
        }
      }
    };
    const res1 = await getChannel(clientWithFetch, 'chan_123');
    assert.equal(fetchCalledWith, 'chan_123');
    assert.equal(res1, fetchedChannel, 'Should prioritize fetch over cache');

    // Case 2: channels.fetch rejects/fails, fallback to cache
    const clientWithFetchError = {
      channels: {
        fetch: async () => {
          throw new Error('DiscordAPIError: Unknown Channel');
        },
        cache: {
          get: (id) => (id === 'chan_cached' ? cachedChannel : null)
        }
      }
    };
    const res2 = await getChannel(clientWithFetchError, 'chan_cached');
    assert.equal(res2, cachedChannel, 'Should fallback to cache if fetch fails');

    // Case 3: only cache exists (no channels.fetch)
    const clientOnlyCache = {
      channels: {
        cache: {
          get: (id) => (id === 'chan_cached' ? cachedChannel : null)
        }
      }
    };
    const res3 = await getChannel(clientOnlyCache, 'chan_cached');
    assert.equal(res3, cachedChannel, 'Should use cache when fetch is not a function');

    // Case 4: client or channels is null/undefined
    assert.equal(await getChannel(null, 'chan_id'), null);
    assert.equal(await getChannel({}, 'chan_id'), null);
  });
});

test.after(() => sequelize.close());

