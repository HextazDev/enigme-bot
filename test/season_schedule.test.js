const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');
const { Joueur, Plateau, SeasonSchedule, sequelize } = require('../src/db/models');
const admin = require('../src/services/admin');
const scheduleService = require('../src/services/season-schedule');
const { tickSeasonSchedule, tickSeasonScheduleIfDue, scheduleSeasonAndAnnounce, updateScheduledSeasonAndAnnounce, cancelScheduledSeasonAndAnnounce, RESTART_MAX_DELAY_MS } = require('../src/game/season-schedule');
const { withScheduledLock, drainGameQueue, withGameLock, getLockedUser } = require('../src/game/transaction');
const { parisLocalToUtc, formatParisDateTime } = require('../src/utils/time');
const { DEFAULT_PLANNING, seasonLaunchPreview, theoreticalSeasonEnd } = require('../src/domain/schedule');
const { SEASON_PRESETS } = require('../src/domain/season-config');

const code = expected => error => error.code === expected;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Wednesday 2026-12-02 12:00 Paris (UTC+1).
const NOW = new Date('2026-12-02T11:00:00.000Z');
const IN_3_DAYS = new Date(NOW.getTime() + 3 * DAY);
const TARGET = { modeId: 'mario_party', variantId: 'standard', mapId: 'night_sky' };

function makeClient({ failBoard = false, failAlert = false } = {}) {
  const sent = [];
  const client = {
    sent,
    channels: {
      fetch: async id => {
        if (failBoard && id === config.boardChannelId) return null;
        if (failAlert && id === config.alertChannelId) return null;
        return { send: async msg => { sent.push({ id, msg: typeof msg === 'string' ? msg : msg.content }); } };
      },
    },
    guilds: { fetch: async () => null },
    users: { fetch: async () => null, cache: new Map() },
  };
  return client;
}
const boardMessages = client => client.sent.filter(m => m.id === config.boardChannelId).map(m => m.msg);
const alertMessages = client => client.sent.filter(m => m.id === config.alertChannelId).map(m => m.msg);

function withConfig(t, patch) {
  const previous = {};
  for (const [key, value] of Object.entries(patch)) { previous[key] = config[key]; config[key] = value; }
  t.after(() => Object.assign(config, previous));
}

function silence(t) {
  const logs = { log: [], warn: [], error: [] };
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...args) => logs.log.push(args.join(' '));
  console.warn = (...args) => logs.warn.push(args.join(' '));
  console.error = (...args) => logs.error.push(args);
  t.after(() => Object.assign(console, original));
  return logs;
}

async function freshDb(t, { activeSeason = false } = {}) {
  withConfig(t, { alertChannelId: 'test-alert', roleEnigmeId: 'role-enigme', mjUserId: 'test-mj' });
  await sequelize.sync({ force: true });
  if (activeSeason) await Plateau.create({ id: 1, tour: 4, enigme_status: 'finished', game_mode: 'mario_party', game_map: 'night_sky' });
  else await Plateau.create({ id: 1, tour: 12, enigme_status: 'season_ended' });
}

const scheduleInput = (overrides = {}) => ({ ...TARGET, seasonConfig: 'turbo', startsAt: IN_3_DAYS, ...overrides });

// ---------------------------------------------------------------------------
// Paris local time <-> UTC (DST transitions)
// ---------------------------------------------------------------------------

test('SCHED-07: parisLocalToUtc converts Paris wall time, refuses the spring gap and picks the first autumn occurrence', () => {
  assert.equal(parisLocalToUtc(2026, 12, 7, 9, 5).toISOString(), '2026-12-07T08:05:00.000Z');
  assert.equal(parisLocalToUtc(2026, 7, 1, 9, 0).toISOString(), '2026-07-01T07:00:00.000Z');
  // 2026-03-29 02:30 does not exist in Paris (02:00 -> 03:00).
  assert.equal(parisLocalToUtc(2026, 3, 29, 2, 30), null);
  assert.equal(parisLocalToUtc(2026, 3, 29, 3, 0).toISOString(), '2026-03-29T01:00:00.000Z');
  // 2026-10-25 02:30 happens twice: first occurrence is still summer time (UTC+2).
  assert.equal(parisLocalToUtc(2026, 10, 25, 2, 30).toISOString(), '2026-10-25T00:30:00.000Z');
  // Invalid calendar dates are refused, never rolled over.
  assert.equal(parisLocalToUtc(2026, 2, 30, 9, 0), null);
  assert.equal(parisLocalToUtc(2026, 13, 1, 9, 0), null);
  assert.equal(formatParisDateTime(new Date('2026-12-07T08:05:00.000Z')), 'lundi 07/12/2026 à 9h05');
  assert.equal(formatParisDateTime(new Date('2026-12-07T16:00:00.000Z')), 'lundi 07/12/2026 à 17h');
});

test('SCHED-07: parseScheduleStartsAt accepts Paris local or ISO with offset, refuses gaps, seconds and garbage', () => {
  assert.equal(scheduleService.parseScheduleStartsAt('2026-12-07T09:05').toISOString(), '2026-12-07T08:05:00.000Z');
  assert.equal(scheduleService.parseScheduleStartsAt('2026-12-07T08:05:00.000Z').toISOString(), '2026-12-07T08:05:00.000Z');
  assert.equal(scheduleService.parseScheduleStartsAt('2026-12-07T09:05:00+01:00').toISOString(), '2026-12-07T08:05:00.000Z');
  assert.throws(() => scheduleService.parseScheduleStartsAt('2026-03-29T02:30'), code('PARAMS'));
  assert.throws(() => scheduleService.parseScheduleStartsAt('2026-12-07T08:05:30Z'), code('PARAMS'));
  assert.throws(() => scheduleService.parseScheduleStartsAt('demain'), code('PARAMS'));
  assert.throws(() => scheduleService.parseScheduleStartsAt(1765094700000), code('PARAMS'));
});

// ---------------------------------------------------------------------------
// Pure planning helpers
// ---------------------------------------------------------------------------

test('SCHED-08: seasonLaunchPreview gives the first enigma and flags a launch after the day publication', () => {
  // Saturday 10:00 -> next enigma Monday 17:00 (default planning: Mon-Fri 17h).
  const saturday = parisLocalToUtc(2026, 12, 5, 10, 0);
  const preview = seasonLaunchPreview(saturday, DEFAULT_PLANNING);
  assert.equal(preview.firstEnigmaAt.toISOString(), parisLocalToUtc(2026, 12, 7, 17, 0).toISOString());
  assert.equal(preview.firstEnigmaSameDay, false);
  // Monday 09:00 -> same day 17:00.
  const monday = seasonLaunchPreview(parisLocalToUtc(2026, 12, 7, 9, 0), DEFAULT_PLANNING);
  assert.equal(monday.firstEnigmaAt.toISOString(), parisLocalToUtc(2026, 12, 7, 17, 0).toISOString());
  assert.equal(monday.firstEnigmaSameDay, true);
  // Monday 18:00 -> after publication: Tuesday.
  const late = seasonLaunchPreview(parisLocalToUtc(2026, 12, 7, 18, 0), DEFAULT_PLANNING);
  assert.equal(late.firstEnigmaAt.toISOString(), parisLocalToUtc(2026, 12, 8, 17, 0).toISOString());
  assert.equal(late.firstEnigmaSameDay, false);
});

test('SCHED-08: theoreticalSeasonEnd counts the remaining turn transitions (enigma days, and black market when enabled)', () => {
  // Wednesday 12:00, tour 28/30: transitions Wed 17h (29), Thu 17h (30), Fri 17h (end).
  const end = theoreticalSeasonEnd(NOW, 28, 30, DEFAULT_PLANNING, false);
  assert.equal(end.toISOString(), parisLocalToUtc(2026, 12, 4, 17, 0).toISOString());
  // Black market Sunday counts as a turn: tour 29/30 on Friday 18:00 -> Sun 11h (30), Mon 17h (end).
  const friday = parisLocalToUtc(2026, 12, 4, 18, 0);
  assert.equal(theoreticalSeasonEnd(friday, 29, 30, DEFAULT_PLANNING, true).toISOString(), parisLocalToUtc(2026, 12, 7, 17, 0).toISOString());
  assert.equal(theoreticalSeasonEnd(friday, 29, 30, DEFAULT_PLANNING, false).toISOString(), parisLocalToUtc(2026, 12, 8, 17, 0).toISOString());
  // Already at or past maxTours: next transition.
  assert.equal(theoreticalSeasonEnd(NOW, 30, 30, DEFAULT_PLANNING, false).toISOString(), parisLocalToUtc(2026, 12, 2, 17, 0).toISOString());
});

test('SCHED-08: theoreticalSeasonEnd refuses non-finite turns instead of looping forever (AUD-PERF-01)', () => {
  assert.throws(() => theoreticalSeasonEnd(NOW, Number.NaN, 30), TypeError);
  assert.throws(() => theoreticalSeasonEnd(NOW, 3, Number.NaN), TypeError);
  assert.throws(() => theoreticalSeasonEnd(NOW, 3, Number.POSITIVE_INFINITY), TypeError);
});

// ---------------------------------------------------------------------------
// Service: schedule / update / cancel / acknowledge
// ---------------------------------------------------------------------------

test('SCHED-01: scheduleSeason validates bounds, params and config, and allows a single active schedule', async t => {
  await freshDb(t);
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(NOW.getTime() + 4 * MIN) }), 'mj', NOW), code('SCHEDULE_PAST'));
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(NOW.getTime() - DAY) }), 'mj', NOW), code('SCHEDULE_PAST'));
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(NOW.getTime() + 91 * DAY) }), 'mj', NOW), code('SCHEDULE_TOO_FAR'));
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(IN_3_DAYS.getTime() + 1000) }), 'mj', NOW), code('PARAMS'));
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ mapId: 'unknown_map' }), 'mj', NOW), code('PARAMS'));
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ variantId: 'nope' }), 'mj', NOW), code('PARAMS'));
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ seasonConfig: 'bogus' }), 'mj', NOW), code('CONFIG'));
  await assert.rejects(scheduleService.scheduleSeason(scheduleInput({ seasonConfig: { season: { maxTours: -3 } } }), 'mj', NOW), code('CONFIG'));
  assert.equal(await SeasonSchedule.count(), 0);

  const edge = await scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(NOW.getTime() + 5 * MIN) }), 'mj', NOW);
  assert.equal(edge.schedule.statut, 'programmee');
  await scheduleService.cancelScheduledSeason(edge.schedule.id, 'mj', NOW);

  const created = await scheduleService.scheduleSeason(scheduleInput({ seasonConfig: { ...SEASON_PRESETS.turbo, season: { ...SEASON_PRESETS.turbo.season, maxTours: 12 } } }), 'mj', NOW);
  assert.equal(created.schedule.statut, 'programmee');
  assert.equal(created.schedule.startsAt.toISOString(), IN_3_DAYS.toISOString());
  assert.equal(created.schedule.seasonConfig.preset, 'custom');
  assert.equal(created.schedule.seasonConfig.season.maxTours, 12);
  assert.equal(created.schedule.createdBy, 'mj');
  assert.equal(created.notice.kind, 'scheduled');

  await assert.rejects(scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW), code('SCHEDULE_EXISTS'));
  // The partial unique index also guarantees it at the database level.
  await assert.rejects(SeasonSchedule.create({ statut: 'programmee', starts_at: IN_3_DAYS, game_mode: 'mario_party', game_variant: 'standard', game_map: 'night_sky', season_config: SEASON_PRESETS.standard, created_by: 'x', updated_by: 'x' }));
  // Historical rows do not count.
  assert.equal(await SeasonSchedule.count({ where: { statut: 'annulee' } }), 1);
  assert.equal((await scheduleService.getScheduledSeason()).id, created.schedule.id);
});

test('SCHED-04: updateScheduledSeason uses optimistic concurrency and only touches a pending schedule', async t => {
  await freshDb(t);
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  await assert.rejects(
    scheduleService.updateScheduledSeason(schedule.id, scheduleInput({ seasonConfig: 'chaos' }), new Date(schedule.updatedAt.getTime() - 1000), 'mj2', NOW),
    code('SCHEDULE_STALE'),
  );
  const later = new Date(NOW.getTime() + MIN);
  const rulesOnly = await scheduleService.updateScheduledSeason(schedule.id, scheduleInput({ seasonConfig: 'chaos' }), schedule.updatedAt, 'mj2', later);
  assert.equal(rulesOnly.schedule.seasonConfig.preset, 'chaos');
  assert.equal(rulesOnly.schedule.updatedBy, 'mj2');
  assert.equal(rulesOnly.notice, null, 'a rules-only change stays silent');
  // Second tab still holds the old updatedAt.
  await assert.rejects(scheduleService.updateScheduledSeason(schedule.id, scheduleInput(), schedule.updatedAt, 'mj', later), code('SCHEDULE_STALE'));
  const moved = await scheduleService.updateScheduledSeason(schedule.id, scheduleInput({ startsAt: new Date(IN_3_DAYS.getTime() + DAY), seasonConfig: 'chaos' }), rulesOnly.schedule.updatedAt, 'mj', new Date(later.getTime() + MIN));
  assert.equal(moved.notice.kind, 'rescheduled');
  await assert.rejects(scheduleService.updateScheduledSeason(schedule.id, scheduleInput({ startsAt: new Date(NOW.getTime() + 91 * DAY) }), moved.schedule.updatedAt, 'mj', NOW), code('SCHEDULE_TOO_FAR'));
  await assert.rejects(scheduleService.updateScheduledSeason(999, scheduleInput(), moved.schedule.updatedAt, 'mj', NOW), code('SCHEDULE_STALE'));
  // AUD-DATA-01: a missing version token never bypasses the optimistic check.
  for (const missing of [null, undefined, '', 'pas-une-date']) {
    await assert.rejects(scheduleService.updateScheduledSeason(schedule.id, scheduleInput(), missing, 'mj', NOW), code('PARAMS'));
  }
  assert.equal((await scheduleService.getScheduledSeason()).updatedAt.getTime(), moved.schedule.updatedAt.getTime(), 'nothing written');

  const cancelled = await scheduleService.cancelScheduledSeason(schedule.id, 'mj', NOW);
  assert.equal(cancelled.schedule.statut, 'annulee');
  await assert.rejects(scheduleService.updateScheduledSeason(schedule.id, scheduleInput(), cancelled.schedule.updatedAt, 'mj', NOW), code('SCHEDULE_STALE'));
  await assert.rejects(scheduleService.cancelScheduledSeason(schedule.id, 'mj', NOW), code('SCHEDULE_STALE'));
  assert.equal(await scheduleService.getScheduledSeason(), null);
});

test('SCHED-05: /admin start and startSeason are refused with SCHEDULE_PENDING while a schedule is pending', async t => {
  await freshDb(t);
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  await assert.rejects(admin.assertCanStartSeason(), err => err.code === 'SCHEDULE_PENDING' && /samedi 05\/12\/2026 à 12h/.test(err.message) && /back-office/.test(err.message));
  await assert.rejects(admin.startSeason('mario_party', 'standard', 'night_sky', () => 0), code('SCHEDULE_PENDING'));
  assert.equal((await Plateau.findByPk(1)).enigme_status, 'season_ended');
  await scheduleService.cancelScheduledSeason(schedule.id, 'mj', NOW);
  await admin.assertCanStartSeason();
  await admin.startSeason('mario_party', 'standard', 'night_sky', () => 0);
});

// ---------------------------------------------------------------------------
// Announcements on schedule / update / cancel
// ---------------------------------------------------------------------------

test('SCHED-09: scheduling announces publicly without role ping; reschedule and cancel follow up, rules-only stays silent', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  const created = await scheduleSeasonAndAnnounce(client, scheduleInput(), 'mj', { now: NOW });
  let board = boardMessages(client);
  assert.equal(board.length, 1);
  assert.match(board[0], /📅/);
  assert.match(board[0], /samedi 05\/12\/2026 à 12h/);
  assert.match(board[0], /Mario Party/i);
  assert.match(board[0], /Night Sky/);
  assert.doesNotMatch(board[0], /<@&/);
  assert.ok((await SeasonSchedule.findByPk(created.schedule.id)).announced_at);

  const rulesOnly = await updateScheduledSeasonAndAnnounce(client, created.schedule.id, scheduleInput({ seasonConfig: 'chaos' }), created.schedule.updatedAt, 'mj', { now: NOW });
  assert.equal(boardMessages(client).length, 1);
  await updateScheduledSeasonAndAnnounce(client, created.schedule.id, scheduleInput({ startsAt: new Date(IN_3_DAYS.getTime() + DAY) }), rulesOnly.schedule.updatedAt, 'mj', { now: NOW });
  board = boardMessages(client);
  assert.equal(board.length, 2);
  assert.match(board[1], /dimanche 06\/12\/2026 à 12h/);
  await cancelScheduledSeasonAndAnnounce(client, created.schedule.id, 'mj', { now: NOW });
  board = boardMessages(client);
  assert.equal(board.length, 3);
  assert.match(board[2], /annul|report/i);
});

test('SCHED-09: a failed scheduling announcement is released, and a cancellation before any announcement stays silent', async t => {
  await freshDb(t);
  const logs = silence(t);
  const offline = makeClient({ failBoard: true });
  const created = await scheduleSeasonAndAnnounce(offline, scheduleInput(), 'mj', { now: NOW });
  assert.equal((await SeasonSchedule.findByPk(created.schedule.id)).announced_at, null);
  assert.ok(logs.warn.some(line => line.startsWith('[WARN]')));
  assert.equal(logs.error.length, 0);
  const online = makeClient();
  await cancelScheduledSeasonAndAnnounce(online, created.schedule.id, 'mj', { now: NOW });
  assert.equal(boardMessages(online).length, 0);
});

// ---------------------------------------------------------------------------
// Minute tick: reminder, launch, failures
// ---------------------------------------------------------------------------

test('SCHED-03: the minute tick is silent when idle and the J-1 reminder pings the role exactly once', async t => {
  await freshDb(t);
  const logs = silence(t);
  const client = makeClient();
  assert.equal((await tickSeasonSchedule(client, NOW)).kind, 'idle');
  assert.equal(logs.log.length, 0, 'idle tick must not log');
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  assert.equal((await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() - DAY - MIN))).kind, 'idle');
  const reminderAt = new Date(IN_3_DAYS.getTime() - DAY);
  assert.equal((await tickSeasonSchedule(client, reminderAt)).kind, 'reminder');
  await drainGameQueue();
  const board = boardMessages(client);
  assert.equal(board.length, 1);
  assert.match(board[0], /<@&role-enigme>/);
  assert.match(board[0], /samedi 05\/12\/2026 à 12h/);
  assert.ok((await SeasonSchedule.findByPk(schedule.id)).reminder_sent_at);
  // Overlapping / later ticks never resend it.
  await Promise.all([tickSeasonSchedule(client, reminderAt), tickSeasonSchedule(client, new Date(reminderAt.getTime() + MIN))]);
  await drainGameQueue();
  assert.equal(boardMessages(client).length, 1);
});

test('SCHED-03: no J-1 reminder for a schedule made less than 24h ahead; a failed reminder is retried once only', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  const soon = new Date(NOW.getTime() + 2 * HOUR);
  await scheduleService.scheduleSeason(scheduleInput({ startsAt: soon }), 'mj', NOW);
  assert.equal((await tickSeasonSchedule(client, new Date(NOW.getTime() + HOUR))).kind, 'idle');
  assert.equal(boardMessages(client).length, 0);
  await SeasonSchedule.update({ statut: 'annulee' }, { where: {} });

  const { schedule } = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  const offline = makeClient({ failBoard: true });
  const reminderAt = new Date(IN_3_DAYS.getTime() - DAY);
  assert.equal((await tickSeasonSchedule(offline, reminderAt)).kind, 'reminder');
  assert.equal((await SeasonSchedule.findByPk(schedule.id)).reminder_sent_at, null, 'released for one retry');
  assert.equal((await tickSeasonSchedule(offline, new Date(reminderAt.getTime() + MIN))).kind, 'reminder');
  assert.ok((await SeasonSchedule.findByPk(schedule.id)).reminder_sent_at, 'second failure gives up');
  assert.equal((await tickSeasonSchedule(client, new Date(reminderAt.getTime() + 2 * MIN))).kind, 'idle');
});

test('SCHED-06: at the scheduled time the season launches atomically and announces after commit', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  await Joueur.create({ discord_id: 'old', pieces: 99, etoiles: 3 });
  const custom = { ...SEASON_PRESETS.turbo, season: { ...SEASON_PRESETS.turbo.season, maxTours: 12 } };
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput({ seasonConfig: custom }), 'mj', NOW);
  // One minute before: only the (due) J-1 reminder, no launch yet.
  assert.equal((await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() - MIN))).kind, 'reminder');
  assert.equal((await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() - MIN))).kind, 'idle');
  const step = await tickSeasonSchedule(client, IN_3_DAYS);
  assert.equal(step.kind, 'launched');
  await drainGameQueue();
  const row = await SeasonSchedule.findByPk(schedule.id);
  assert.equal(row.statut, 'lancee');
  assert.equal(row.launched_at.toISOString(), IN_3_DAYS.toISOString());
  const plateau = await Plateau.findByPk(1);
  assert.equal(plateau.enigme_status, 'finished');
  assert.equal(plateau.tour, 0);
  assert.equal(plateau.game_map, 'night_sky');
  assert.equal(plateau.season_config.preset, 'custom');
  assert.equal(plateau.season_config.season.maxTours, 12);
  assert.equal(new Date(plateau.season_started_at).toISOString(), IN_3_DAYS.toISOString());
  assert.equal(await Joueur.count(), 0);
  const board = boardMessages(client);
  assert.ok(board.some(msg => /UNE NOUVELLE SAISON COMMENCE/.test(msg) && /Règles personnalisées/.test(msg)));
  // Idempotent: a second (overlapping) tick does nothing.
  assert.equal((await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() + MIN))).kind, 'idle');
  assert.equal(await SeasonSchedule.count({ where: { statut: 'lancee' } }), 1);
  // Edit or cancel after the launch: STALE.
  await assert.rejects(scheduleService.cancelScheduledSeason(schedule.id, 'mj', IN_3_DAYS), code('SCHEDULE_STALE'));
});

test('SCHED-06: scheduled launch and failure messages are sent after the lock is released, MJ alert first (AUD-LOCK-01, AUD-CLN-04)', async t => {
  await freshDb(t);
  silence(t);
  const locks = [];
  const client = makeClient();
  const fetch = client.channels.fetch;
  client.channels.fetch = async id => {
    const channel = await fetch(id);
    return channel && { send: async msg => { locks.push(getLockedUser()); return channel.send(msg); } };
  };
  await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  assert.equal((await tickSeasonSchedule(client, IN_3_DAYS)).kind, 'launched');
  await drainGameQueue();
  const launch = boardMessages(client).find(msg => /UNE NOUVELLE SAISON COMMENCE/.test(msg));
  assert.ok(launch);
  assert.match(launch, /lancée automatiquement à l'heure programmée/);
  assert.doesNotMatch(launch, /par un administrateur/);
  assert.ok(locks.length > 0 && locks.every(owner => owner === null), 'Discord sends never hold the global lock');

  // Failure with a previously announced schedule: MJ alert, then the public postponement.
  await Plateau.update({ enigme_status: 'finished' }, { where: { id: 1 } });
  locks.length = 0;
  client.sent.length = 0;
  const later = new Date(IN_3_DAYS.getTime() + DAY);
  await scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(later.getTime() + 3 * DAY) }), 'mj', later);
  assert.equal((await tickSeasonSchedule(client, new Date(later.getTime() + 3 * DAY))).kind, 'failed');
  await drainGameQueue();
  const order = client.sent.map(m => (m.id === config.alertChannelId ? 'alert' : /reporté/.test(m.msg) ? 'postponed' : 'other'));
  assert.deepEqual(order.filter(kind => kind !== 'other'), ['alert', 'postponed']);
  assert.ok(locks.every(owner => owner === null));
});

test('SCHED-06: concurrent ticks and a racing cancel never launch twice nor with a half-modified schedule', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  const results = await Promise.all([
    withScheduledLock('test-tick-a', () => tickSeasonSchedule(client, IN_3_DAYS)),
    withScheduledLock('test-tick-b', () => tickSeasonSchedule(client, IN_3_DAYS)),
    scheduleService.cancelScheduledSeason(schedule.id, 'mj', IN_3_DAYS).then(() => 'cancelled', error => error.constructor.name),
  ]);
  await drainGameQueue();
  // The first tick holds the global lock: the second one queues then rereads `lancee`, the MJ click fails fast.
  assert.deepEqual(results.slice(0, 2).map(r => r.kind), ['launched', 'idle']);
  assert.equal(results[2], 'GameBusyError');
  assert.equal(await SeasonSchedule.count({ where: { statut: 'lancee' } }), 1);
  // Once launched, a late cancel is STALE.
  await assert.rejects(scheduleService.cancelScheduledSeason(schedule.id, 'mj', IN_3_DAYS), code('SCHEDULE_STALE'));
  const row = await SeasonSchedule.findByPk(schedule.id);
  assert.equal(row.statut, 'lancee');
  assert.equal((await Plateau.findByPk(1)).enigme_status, 'finished');
});

test('SCHED-02: an active season at the scheduled time fails the launch (SEASON_ACTIVE), alerts the MJ, never ends the season', async t => {
  await freshDb(t, { activeSeason: true });
  silence(t);
  const client = makeClient();
  await Joueur.create({ discord_id: 'alive', pieces: 50 });
  const { schedule } = await scheduleSeasonAndAnnounce(client, scheduleInput(), 'mj', { now: NOW });
  const step = await tickSeasonSchedule(client, IN_3_DAYS);
  assert.equal(step.kind, 'failed');
  assert.equal(step.reason, 'SEASON_ACTIVE');
  await drainGameQueue();
  const row = await SeasonSchedule.findByPk(schedule.id);
  assert.equal(row.statut, 'echouee');
  assert.equal(row.failure_reason, 'SEASON_ACTIVE');
  const plateau = await Plateau.findByPk(1);
  assert.equal(plateau.tour, 4);
  assert.equal(plateau.enigme_status, 'finished');
  assert.equal(await Joueur.count(), 1);
  const alerts = alertMessages(client);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /<@test-mj>/);
  assert.match(alerts[0], /saison/i);
  const board = boardMessages(client);
  assert.equal(board.length, 2);
  assert.match(board[1], /report/i);
  // The failure is surfaced until acknowledged, and a new schedule can be created meanwhile.
  assert.equal((await scheduleService.getScheduledSeason()).statut, 'echouee');
  const acked = await scheduleService.acknowledgeScheduleFailure(schedule.id, 'mj', IN_3_DAYS);
  assert.ok(acked.acknowledgedAt);
  await assert.rejects(scheduleService.acknowledgeScheduleFailure(schedule.id, 'mj', IN_3_DAYS), code('SCHEDULE_STALE'));
  assert.equal(await scheduleService.getScheduledSeason(), null);
});

test('SCHED-02: an unacknowledged failure stays on the banner only until a newer schedule exists, even once launched', async t => {
  await freshDb(t, { activeSeason: true });
  silence(t);
  const client = makeClient();
  await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  assert.equal((await tickSeasonSchedule(client, IN_3_DAYS)).reason, 'SEASON_ACTIVE');
  assert.equal((await scheduleService.getScheduledSeason()).statut, 'echouee');
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  const next = await scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(IN_3_DAYS.getTime() + DAY) }), 'mj', IN_3_DAYS);
  assert.equal((await scheduleService.getScheduledSeason()).id, next.schedule.id);
  assert.equal((await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() + DAY))).kind, 'launched');
  assert.equal(await scheduleService.getScheduledSeason(), null, 'the old failure does not come back after the next launch');
});

test('SCHED-02: the season ending before the scheduled time lets the launch proceed', async t => {
  await freshDb(t, { activeSeason: true });
  silence(t);
  const client = makeClient();
  await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  assert.equal((await tickSeasonSchedule(client, IN_3_DAYS)).kind, 'launched');
});

test('SCHED-10: a removed map or a corrupted stored config fails with INVALID_CONFIG without crashing the tick', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  const first = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  await sequelize.query("UPDATE saisons_programmees SET game_map = 'removed_map' WHERE id = :id", { replacements: { id: first.schedule.id } });
  const step = await tickSeasonSchedule(client, IN_3_DAYS);
  assert.equal(step.kind, 'failed');
  assert.equal(step.reason, 'INVALID_CONFIG');
  assert.equal((await Plateau.findByPk(1)).enigme_status, 'season_ended');

  const second = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  await sequelize.query("UPDATE saisons_programmees SET season_config = '{\"season\":{\"maxTours\":\"x\"}}' WHERE id = :id", { replacements: { id: second.schedule.id } });
  // Reading the pending schedule for display does not throw either.
  const view = await scheduleService.getScheduledSeason();
  assert.equal(view.id, second.schedule.id);
  assert.equal(view.seasonConfig, null);
  const failed = await tickSeasonSchedule(client, IN_3_DAYS);
  assert.equal(failed.reason, 'INVALID_CONFIG');
  assert.equal((await SeasonSchedule.findByPk(second.schedule.id, { attributes: ['id', 'statut', 'failure_reason'] })).failure_reason, 'INVALID_CONFIG');
  await drainGameQueue();
  assert.equal(alertMessages(client).length, 2);
});

test('SCHED-06: an unexpected error during the launch transaction rolls back the reset and fails with ERROR', async t => {
  await freshDb(t);
  const logs = silence(t);
  const client = makeClient();
  await Joueur.create({ discord_id: 'keep', pieces: 7 });
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  Plateau.addHook('beforeUpdate', 'fail-scheduled-start', () => { throw new Error('Injected crash'); });
  let step;
  try { step = await tickSeasonSchedule(client, IN_3_DAYS); }
  finally { Plateau.removeHook('beforeUpdate', 'fail-scheduled-start'); }
  assert.equal(step.kind, 'failed');
  assert.equal(step.reason, 'ERROR');
  assert.equal(await Joueur.count(), 1, 'reset rolled back with the status transition');
  assert.equal((await SeasonSchedule.findByPk(schedule.id)).statut, 'echouee');
  assert.ok(logs.error.length >= 1);
});

test('SCHED-11: after a restart, a schedule late by <= 6h launches, beyond it fails as OVERDUE', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  assert.equal(RESTART_MAX_DELAY_MS, 6 * HOUR);
  await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  const late = await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() + 6 * HOUR), { maxDelayMs: RESTART_MAX_DELAY_MS });
  assert.equal(late.kind, 'launched');

  await Plateau.update({ enigme_status: 'season_ended' }, { where: { id: 1 } });
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(IN_3_DAYS.getTime() + 2 * DAY) }), 'mj', IN_3_DAYS);
  const tooLate = await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() + 2 * DAY + 6 * HOUR + MIN), { maxDelayMs: RESTART_MAX_DELAY_MS });
  assert.equal(tooLate.kind, 'failed');
  assert.equal(tooLate.reason, 'OVERDUE');
  assert.equal((await SeasonSchedule.findByPk(schedule.id)).statut, 'echouee');
  assert.equal((await Plateau.findByPk(1)).enigme_status, 'season_ended');
  // Without the restart bound (minute cron, /dev horloge jump), a late schedule still launches.
  const third = await scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(IN_3_DAYS.getTime() + 4 * DAY) }), 'mj', IN_3_DAYS);
  assert.equal((await tickSeasonSchedule(client, new Date(IN_3_DAYS.getTime() + 10 * DAY))).kind, 'launched');
  assert.equal((await SeasonSchedule.findByPk(third.schedule.id)).statut, 'lancee');
});

test('SCHED-12: forced dev steps send the reminder or launch now through the same tick', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  assert.equal((await tickSeasonSchedule(client, NOW, { forceReminder: true })).kind, 'reminder');
  await drainGameQueue();
  assert.match(boardMessages(client)[0], /<@&role-enigme>/);
  assert.equal((await tickSeasonSchedule(client, NOW, { forceLaunch: true })).kind, 'launched');
  assert.equal((await SeasonSchedule.findByPk(schedule.id)).statut, 'lancee');
});

test('SCHED-03: the minute cron entry never takes the global lock while nothing is due', async t => {
  await freshDb(t);
  silence(t);
  const client = makeClient();
  await scheduleService.scheduleSeason(scheduleInput(), 'mj', NOW);
  // A player operation holds the lock: an idle minute must not queue behind it nor make it busy.
  let release;
  const held = withGameLock('player', () => new Promise(resolve => { release = resolve; }));
  assert.equal(getLockedUser(), 'player');
  assert.equal((await tickSeasonScheduleIfDue(client, NOW)).kind, 'idle');
  release();
  await held;
  assert.equal((await tickSeasonScheduleIfDue(client, IN_3_DAYS)).kind, 'launched');
});

test('SCHED-12: /dev etape exposes rappel_saison and lancement_saison, wired to the shared tick', async t => {
  await freshDb(t);
  silence(t);
  const previous = config.devMode;
  config.devMode = true;
  t.after(() => { config.devMode = previous; });
  const dev = require('../src/commands/dev');
  const choices = dev.data.toJSON().options.find(o => o.name === 'etape').options[0].choices.map(c => c.value);
  assert.ok(choices.includes('rappel_saison'));
  assert.ok(choices.includes('lancement_saison'));
  const now = new Date();
  now.setUTCSeconds(0, 0);
  const { schedule } = await scheduleService.scheduleSeason(scheduleInput({ startsAt: new Date(now.getTime() + 3 * DAY) }), 'mj', now);
  const client = makeClient();
  const calls = [];
  const interaction = {
    client, user: { id: 'test-mj' },
    options: { getSubcommand: () => 'etape', getString: () => 'lancement_saison', getInteger: () => null },
    deferred: true, replied: false,
    editReply: async payload => { calls.push(payload); },
  };
  await withGameLock('dev', () => dev.execute(interaction));
  assert.equal((await SeasonSchedule.findByPk(schedule.id)).statut, 'lancee');
  assert.match(JSON.stringify(calls[0]), /lancement_saison/);
});

test('SCHED-05: /admin config voir describes the pending schedule or the unacknowledged failure', () => {
  const { describeScheduledSeason } = require('../src/commands/admin');
  assert.equal(describeScheduledSeason(null), null);
  const base = { id: 1, startsAt: IN_3_DAYS, modeId: 'mario_party', variantId: 'standard', mapId: 'night_sky', seasonConfig: SEASON_PRESETS.turbo };
  assert.match(describeScheduledSeason({ ...base, statut: 'programmee' }), /Saison programmée.*samedi 05\/12\/2026 à 12h.*preset turbo/);
  assert.match(describeScheduledSeason({ ...base, statut: 'programmee', seasonConfig: { ...SEASON_PRESETS.turbo, preset: 'custom' } }), /règles personnalisées/);
  assert.match(describeScheduledSeason({ ...base, statut: 'echouee', failureReason: 'SEASON_ACTIVE' }), /échec.*SEASON_ACTIVE/);
});
