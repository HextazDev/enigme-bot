const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Sequelize, QueryTypes } = require('sequelize');
const { migrate } = require('../src/db/migrations');

test('migrations bootstrap once and preserve existing player data', async () => {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  try {
    assert.deepEqual(await migrate(db), ['001-baseline', '002-persist-direction', '003-pending-action', '004-complete-snapshots', '005-season-config', '006-season-archives', '007-planning', '008-enigma-bank', '009-saturday-events', '010-remind-plateau-open', '011-enigma-bonus-die', '012-magic-link-tokens', '013-quiz-duel', '014-quiz-run-choice-seed', '015-enigma-attempts', '016-enigma-media', '017-board-duels', '018-enigma-media-duration', '019-season-schedules']);
    await db.query("INSERT INTO joueurs (discord_id, pieces) VALUES ('test', 42)");
    assert.deepEqual(await migrate(db), []);
    const [row] = await db.query("SELECT pieces, auto_remind_plateau_open, de_bonus_enigme FROM joueurs WHERE discord_id = 'test'", { type: QueryTypes.SELECT });
    assert.equal(row.pieces, 42);
    assert.equal(Boolean(row.auto_remind_plateau_open), false);
    assert.equal(row.de_bonus_enigme, null);
    const columns = await db.getQueryInterface().describeTable('joueurs');
    assert.ok(columns.temp_choix_direction);
    assert.ok(columns.action_en_attente);
    assert.ok(columns.auto_remind_plateau_open);
    assert.ok(columns.de_bonus_enigme);
    const snapCols = await db.getQueryInterface().describeTable('tour_snapshots');
    assert.ok(snapCols.mode_data);
    assert.ok(snapCols.plateau_mode_data);
    assert.ok(snapCols.stat_cases_avancees);
    assert.ok(snapCols.de_bonus_enigme);
    const plateauCols = await db.getQueryInterface().describeTable('plateau');
    assert.ok(plateauCols.season_config);
    assert.ok(plateauCols.season_started_at);
    assert.ok(plateauCols.planning);
    assert.ok(plateauCols.active_enigme_id);
    assert.ok(plateauCols.saturday_state);
    const enigmeCols = await db.getQueryInterface().describeTable('enigmes');
    for (const col of ['id', 'titre', 'type', 'payload', 'reponse_principale', 'synonymes_acceptes', 'config_override', 'date_programmee', 'statut', 'auteur_id']) {
      assert.ok(enigmeCols[col], `missing column enigmes.${col}`);
    }
    const enigmeIndexes = await db.query("PRAGMA index_list('enigmes')", { type: QueryTypes.SELECT });
    assert.ok(enigmeIndexes.some(i => i.name === 'enigmes_statut_date'));
    const magicCols = await db.getQueryInterface().describeTable('magic_link_tokens');
    for (const col of ['id', 'token_hash', 'discord_id', 'scope', 'target_id', 'expires_at', 'revoked_at', 'used_at', 'created_at']) {
      assert.ok(magicCols[col], `missing column magic_link_tokens.${col}`);
    }
    const magicIndexes = await db.query("PRAGMA index_list('magic_link_tokens')", { type: QueryTypes.SELECT });
    assert.ok(magicIndexes.some(i => i.name === 'magic_link_tokens_hash'));
    assert.ok(magicIndexes.some(i => i.name === 'magic_link_tokens_scope_target'));
    assert.ok(magicIndexes.some(i => i.name === 'magic_link_tokens_expires_at'));
    const quizQCols = await db.getQueryInterface().describeTable('quiz_questions');
    for (const col of ['id', 'theme', 'question', 'choices', 'correct_index', 'statut', 'auteur_id', 'created_at']) {
      assert.ok(quizQCols[col], `missing column quiz_questions.${col}`);
    }
    const quizQIndexes = await db.query("PRAGMA index_list('quiz_questions')", { type: QueryTypes.SELECT });
    assert.ok(quizQIndexes.some(i => i.name === 'quiz_questions_statut_theme'));
    const quizSCols = await db.getQueryInterface().describeTable('quiz_sessions');
    for (const col of ['id', 'context_type', 'context_key', 'question_ids', 'config_snapshot', 'status', 'created_at']) {
      assert.ok(quizSCols[col], `missing column quiz_sessions.${col}`);
    }
    const quizSIndexes = await db.query("PRAGMA index_list('quiz_sessions')", { type: QueryTypes.SELECT });
    assert.ok(quizSIndexes.some(i => i.name === 'quiz_sessions_context_status'));
    const quizRCols = await db.getQueryInterface().describeTable('quiz_runs');
    for (const col of ['id', 'session_id', 'discord_id', 'current_index', 'question_started_at', 'answers', 'score', 'total_time_ms', 'completed', 'choice_seed']) {
      assert.ok(quizRCols[col], `missing column quiz_runs.${col}`);
    }
    const quizRIndexes = await db.query("PRAGMA index_list('quiz_runs')", { type: QueryTypes.SELECT });
    assert.ok(quizRIndexes.some(i => i.name === 'quiz_runs_session_player'));
    const attemptCols = await db.getQueryInterface().describeTable('enigma_attempts');
    for (const col of ['id', 'enigme_id', 'discord_id', 'attempts', 'solved', 'reward_pieces', 'bonus_die', 'completed_at', 'created_at', 'updated_at']) {
      assert.ok(attemptCols[col], `missing column enigma_attempts.${col}`);
    }
    const attemptIndexes = await db.query("PRAGMA index_list('enigma_attempts')", { type: QueryTypes.SELECT });
    assert.ok(attemptIndexes.some(i => i.name === 'enigma_attempts_enigme_player'));
    assert.ok(attemptIndexes.some(i => i.name === 'enigma_attempts_enigme_id'));
    const mediaCols = await db.getQueryInterface().describeTable('enigma_media');
    for (const col of ['id', 'kind', 'mime', 'size', 'uploaded_by', 'created_at', 'duration_ms']) {
      assert.ok(mediaCols[col], `missing column enigma_media.${col}`);
    }
    assert.equal(mediaCols.duration_ms.allowNull, true, 'clips uploaded before 018 have no measured duration');
    const duelCols = await db.getQueryInterface().describeTable('board_duels');
    for (const col of ['id', 'tour', 'challenger_id', 'opponent_id', 'minigame_id', 'stake', 'pot', 'quiz_session_id', 'status', 'winner_id', 'created_at', 'resolved_at']) {
      assert.ok(duelCols[col], `missing column board_duels.${col}`);
    }
    assert.equal(duelCols.quiz_session_id.allowNull, true);
    assert.equal(duelCols.winner_id.allowNull, true);
    const duelIndexes = await db.query("PRAGMA index_list('board_duels')", { type: QueryTypes.SELECT });
    assert.ok(duelIndexes.some(i => i.name === 'board_duels_status'));
    assert.ok(duelIndexes.some(i => i.name === 'board_duels_tour'));
    const archiveCols = await db.getQueryInterface().describeTable('season_archives');
    for (const col of ['id', 'season_number', 'started_at', 'ended_at', 'game_mode', 'game_variant', 'game_map', 'tours_played', 'winner_discord_id', 'podium', 'rankings', 'bonus_stars', 'config_summary']) {
      assert.ok(archiveCols[col], `missing column season_archives.${col}`);
    }
    const indexes = await db.query("PRAGMA index_list('season_archives')", { type: QueryTypes.SELECT });
    assert.deepEqual(indexes.map(i => i.name), ['season_archives_season_number']);
    await db.query(
      `INSERT INTO season_archives (season_number, ended_at, game_mode, game_variant, game_map, tours_played, podium, rankings, bonus_stars, config_summary)
       VALUES (1, '2026-10-01T19:00:00.000Z', 'mario_party', 'standard', 'night_sky', 10, '[]', '[]', '[]', '{"preset":"standard","maxTours":30,"ghostAfterDays":3,"bonusStarsCount":2,"starPrice":20,"inventoryLimit":3}')`,
    );
    await assert.rejects(
      db.query(
        `INSERT INTO season_archives (season_number, ended_at, game_mode, game_variant, game_map, tours_played, podium, rankings, bonus_stars, config_summary)
         VALUES (1, '2026-10-02T19:00:00.000Z', 'mario_party', 'standard', 'night_sky', 10, '[]', '[]', '[]', '{"preset":"standard","maxTours":30,"ghostAfterDays":3,"bonusStarsCount":2,"starPrice":20,"inventoryLimit":3}')`,
      ),
    );
  } finally { await db.close(); }
});
test('a valid legacy v1 database is adopted without losing data and newer schema versions are rejected', async () => {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  try {
    await migrate(db);
    await db.query("INSERT INTO joueurs (discord_id, pieces) VALUES ('legacy', 99)");
    await db.query('DROP TABLE schema_migrations');
    const applied = await migrate(db);
    assert.deepEqual(applied, ['001-baseline', '002-persist-direction', '003-pending-action', '004-complete-snapshots', '005-season-config', '006-season-archives', '007-planning', '008-enigma-bank', '009-saturday-events', '010-remind-plateau-open', '011-enigma-bonus-die', '012-magic-link-tokens', '013-quiz-duel', '014-quiz-run-choice-seed', '015-enigma-attempts', '016-enigma-media', '017-board-duels', '018-enigma-media-duration', '019-season-schedules']);
    const [row] = await db.query("SELECT pieces FROM joueurs WHERE discord_id = 'legacy'", { type: QueryTypes.SELECT });
    assert.equal(row.pieces, 99);
    await db.query("INSERT INTO schema_migrations (name) VALUES ('999-future-schema')");
    await assert.rejects(migrate(db), /version plus récente/);
  } finally { await db.close(); }
});
test('an incompatible legacy database is rejected without altering its data', async () => {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  try {
    await db.query('CREATE TABLE joueurs (discord_id TEXT, pieces INTEGER)');
    await db.query("INSERT INTO joueurs VALUES ('old', 17)");
    await assert.rejects(migrate(db), /colonnes manquantes/);
    const [row] = await db.query('SELECT pieces FROM joueurs', { type: QueryTypes.SELECT });
    assert.equal(row.pieces, 17);
    assert.equal((await db.getQueryInterface().showAllTables()).includes('schema_migrations'), false);
  } finally { await db.close(); }
});
test('incremental migration 010-remind-plateau-open defaults existing players to false and is idempotent', async () => {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  try {
    await migrate(db);
    await db.query("INSERT INTO joueurs (discord_id, pieces) VALUES ('pre010', 77)");
    // Roll back to pre-010 state (schema v009)
    await db.query('ALTER TABLE joueurs DROP COLUMN auto_remind_plateau_open');
    await db.query("DELETE FROM schema_migrations WHERE name = '010-remind-plateau-open'");

    const applied = await migrate(db);
    assert.deepEqual(applied, ['010-remind-plateau-open']);

    const [row] = await db.query(
      "SELECT pieces, auto_remind_plateau_open FROM joueurs WHERE discord_id = 'pre010'",
      { type: QueryTypes.SELECT },
    );
    assert.equal(row.pieces, 77);
    assert.equal(Boolean(row.auto_remind_plateau_open), false);

    // Re-running migrate is a no-op
    assert.deepEqual(await migrate(db), []);
  } finally { await db.close(); }
});
test('incremental migration 011-enigma-bonus-die adds nullable de_bonus_enigme to joueurs and tour_snapshots idempotently', async () => {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  try {
    await migrate(db);
    await db.query("INSERT INTO joueurs (discord_id, pieces) VALUES ('pre011', 55)");
    await db.query('ALTER TABLE joueurs DROP COLUMN de_bonus_enigme');
    await db.query('ALTER TABLE tour_snapshots DROP COLUMN de_bonus_enigme');
    await db.query("DELETE FROM schema_migrations WHERE name = '011-enigma-bonus-die'");

    const applied = await migrate(db);
    assert.deepEqual(applied, ['011-enigma-bonus-die']);

    const [row] = await db.query(
      "SELECT pieces, de_bonus_enigme FROM joueurs WHERE discord_id = 'pre011'",
      { type: QueryTypes.SELECT },
    );
    assert.equal(row.pieces, 55);
    assert.equal(row.de_bonus_enigme, null);
    assert.ok((await db.getQueryInterface().describeTable('tour_snapshots')).de_bonus_enigme);
    assert.deepEqual(await migrate(db), []);
  } finally { await db.close(); }
});

test('SCHED-01: migration 019 creates saisons_programmees with a partial unique index on the pending status', async () => {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  try {
    await migrate(db);
    const columns = await db.getQueryInterface().describeTable('saisons_programmees');
    for (const name of ['statut', 'starts_at', 'game_mode', 'game_variant', 'game_map', 'season_config', 'created_by', 'updated_by', 'announced_at', 'reminder_sent_at', 'launched_at', 'failure_reason', 'acknowledged_at', 'created_at', 'updated_at']) {
      assert.ok(columns[name], `column ${name}`);
    }
    const insert = statut => db.query(
      "INSERT INTO saisons_programmees (statut, starts_at, game_mode, game_variant, game_map, season_config, created_by, updated_by, created_at, updated_at) VALUES ($statut, '2026-12-07 08:00:00', 'mario_party', 'standard', 'night_sky', '{}', 'mj', 'mj', '2026-12-01 08:00:00', '2026-12-01 08:00:00')",
      { bind: { statut } },
    );
    await insert('annulee');
    await insert('annulee');
    await insert('programmee');
    await assert.rejects(insert('programmee'), error => error.name === 'SequelizeUniqueConstraintError');
    assert.deepEqual(await migrate(db), []);
  } finally {
    await db.close();
  }
});
