import { DataTypes, QueryTypes, Sequelize, Transaction } from 'sequelize';
import schema from './schema-v1.json';

type Column = { type: string; primaryKey?: boolean; autoIncrement?: boolean; allowNull?: boolean; defaultValue?: unknown; defaultNow?: boolean };
const types = { STRING: DataTypes.STRING, TEXT: DataTypes.TEXT, INTEGER: DataTypes.INTEGER, BIGINT: DataTypes.BIGINT, BOOLEAN: DataTypes.BOOLEAN, JSON: DataTypes.JSON, DATE: DataTypes.DATE };

function describeTableSilent(db: Sequelize, table: string, transaction: Transaction) {
  const qi = db.getQueryInterface();
  return qi.describeTable(table, { transaction, logging: false } as Parameters<typeof qi.describeTable>[1]);
}

/** Frozen baseline: never derive historical migrations from the current models. */
async function baseline(db: Sequelize, transaction: Transaction): Promise<void> {
  const qi = db.getQueryInterface();
  const existing = await qi.showAllTables({ transaction });
  for (const [table, fields] of Object.entries(schema)) {
    if (existing.includes(table)) {
      const columns = await describeTableSilent(db, table, transaction);
      const missing = Object.keys(fields).filter(name => !(name in columns));
      if (missing.length) throw new Error(`Schéma ${table} incompatible, colonnes manquantes : ${missing.join(', ')}`);
      continue;
    }
    const attributes = Object.fromEntries(Object.entries(fields).map(([name, raw]) => {
      const field = raw as Column;
      const { type, defaultNow, ...options } = field;
      const dataType = types[type as keyof typeof types];
      if (!dataType) throw new Error(`Type inconnu : ${type}`);
      return [name, { ...options, type: dataType, ...(defaultNow ? { defaultValue: DataTypes.NOW } : {}) }];
    }));
    await qi.createTable(table, attributes, { transaction });
  }
}
const migrations = [
  { name: '001-baseline', up: baseline },
  { name: '002-persist-direction', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    for (const table of ['joueurs', 'tour_snapshots']) {
      const columns = await describeTableSilent(db, table, transaction);
      if (!columns.temp_choix_direction) await qi.addColumn(table, 'temp_choix_direction', { type: DataTypes.INTEGER, allowNull: true, defaultValue: null }, { transaction });
    }
    await db.query('CREATE INDEX IF NOT EXISTS snapshot_player_time ON tour_snapshots (discord_id, timestamp)', { transaction });
  } },
  { name: '003-pending-action', up: async (db: Sequelize, transaction: Transaction) => {
    // A pending choice (star, shop, Boo, crossroads, challenge) must survive restarts and reject stale buttons.
    const qi = db.getQueryInterface();
    const columns = await describeTableSilent(db, 'joueurs', transaction);
    if (!columns.action_en_attente) {
      await qi.addColumn('joueurs', 'action_en_attente', { type: DataTypes.JSON, allowNull: true, defaultValue: null }, { transaction });
    }
  } },
  { name: '004-complete-snapshots', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const columns = await describeTableSilent(db, 'tour_snapshots', transaction);
    const additions: Array<[string, Parameters<typeof qi.addColumn>[2]]> = [
      ['mode_data', { type: DataTypes.JSON, allowNull: true, defaultValue: null }],
      ['boutique_du_jour', { type: DataTypes.JSON, allowNull: true, defaultValue: null }],
      ['stat_cases_chance', { type: DataTypes.INTEGER, allowNull: true, defaultValue: null }],
      ['stat_cases_malchance', { type: DataTypes.INTEGER, allowNull: true, defaultValue: null }],
      ['stat_cases_avancees', { type: DataTypes.INTEGER, allowNull: true, defaultValue: null }],
      ['stat_objets_utilises', { type: DataTypes.INTEGER, allowNull: true, defaultValue: null }],
      ['plateau_mode_data', { type: DataTypes.JSON, allowNull: true, defaultValue: null }],
    ];
    for (const [name, spec] of additions) {
      if (!columns[name]) await qi.addColumn('tour_snapshots', name, spec, { transaction });
    }
  } },
  { name: '005-season-config', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const columns = await describeTableSilent(db, 'plateau', transaction);
    if (!columns.season_config) {
      await qi.addColumn('plateau', 'season_config', { type: DataTypes.JSON, allowNull: true, defaultValue: null }, { transaction });
    }
  } },
  { name: '006-season-archives', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const plateauCols = await describeTableSilent(db, 'plateau', transaction);
    if (!plateauCols.season_started_at) {
      await qi.addColumn('plateau', 'season_started_at', { type: DataTypes.DATE, allowNull: true, defaultValue: null }, { transaction });
    }
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('season_archives')) {
      await qi.createTable('season_archives', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        season_number: { type: DataTypes.INTEGER, allowNull: false },
        started_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        ended_at: { type: DataTypes.DATE, allowNull: false },
        game_mode: { type: DataTypes.STRING, allowNull: false },
        game_variant: { type: DataTypes.STRING, allowNull: false },
        game_map: { type: DataTypes.STRING, allowNull: false },
        tours_played: { type: DataTypes.INTEGER, allowNull: false },
        winner_discord_id: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
        podium: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
        rankings: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
        bonus_stars: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
        config_summary: { type: DataTypes.JSON, allowNull: false },
      }, { transaction });
    }
    await db.query('CREATE UNIQUE INDEX IF NOT EXISTS season_archives_season_number ON season_archives (season_number)', { transaction });
  } },
  { name: '007-planning', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const plateauCols = await describeTableSilent(db, 'plateau', transaction);
    if (!plateauCols.planning) {
      await qi.addColumn('plateau', 'planning', { type: DataTypes.JSON, allowNull: true, defaultValue: null }, { transaction });
    }
  } },
  { name: '008-enigma-bank', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const plateauCols = await describeTableSilent(db, 'plateau', transaction);
    if (!plateauCols.active_enigme_id) {
      await qi.addColumn('plateau', 'active_enigme_id', { type: DataTypes.INTEGER, allowNull: true, defaultValue: null }, { transaction });
    }
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('enigmes')) {
      await qi.createTable('enigmes', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        titre: { type: DataTypes.STRING, allowNull: false },
        type: { type: DataTypes.STRING, allowNull: false, defaultValue: 'texte' },
        payload: { type: DataTypes.JSON, allowNull: false },
        reponse_principale: { type: DataTypes.STRING, allowNull: false },
        synonymes_acceptes: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
        config_override: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
        date_programmee: { type: DataTypes.DATEONLY, allowNull: true, defaultValue: null },
        statut: { type: DataTypes.STRING, allowNull: false, defaultValue: 'en_stock' },
        auteur_id: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
      }, { transaction });
    }
    await db.query('CREATE INDEX IF NOT EXISTS enigmes_statut_date ON enigmes (statut, date_programmee)', { transaction });
  } },
  { name: '009-saturday-events', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const plateauCols = await describeTableSilent(db, 'plateau', transaction);
    if (!plateauCols.saturday_state) {
      await qi.addColumn('plateau', 'saturday_state', { type: DataTypes.JSON, allowNull: true, defaultValue: null }, { transaction });
    }
  } },
  { name: '010-remind-plateau-open', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const joueurCols = await describeTableSilent(db, 'joueurs', transaction);
    if (!joueurCols.auto_remind_plateau_open) {
      await qi.addColumn('joueurs', 'auto_remind_plateau_open', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, { transaction });
    }
  } },
  { name: '011-enigma-bonus-die', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    for (const table of ['joueurs', 'tour_snapshots']) {
      const columns = await describeTableSilent(db, table, transaction);
      if (!columns.de_bonus_enigme) {
        await qi.addColumn(table, 'de_bonus_enigme', { type: DataTypes.STRING, allowNull: true, defaultValue: null }, { transaction });
      }
    }
  } },
  { name: '012-magic-link-tokens', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('magic_link_tokens')) {
      await qi.createTable('magic_link_tokens', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        token_hash: { type: DataTypes.STRING, allowNull: false },
        discord_id: { type: DataTypes.STRING, allowNull: false },
        scope: { type: DataTypes.STRING, allowNull: false },
        target_id: { type: DataTypes.STRING, allowNull: false },
        expires_at: { type: DataTypes.DATE, allowNull: false },
        revoked_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        used_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        created_at: { type: DataTypes.DATE, allowNull: false },
      }, { transaction });
    }
    await db.query('CREATE UNIQUE INDEX IF NOT EXISTS magic_link_tokens_hash ON magic_link_tokens (token_hash)', { transaction });
    await db.query('CREATE INDEX IF NOT EXISTS magic_link_tokens_scope_target ON magic_link_tokens (scope, target_id)', { transaction });
    await db.query('CREATE INDEX IF NOT EXISTS magic_link_tokens_expires_at ON magic_link_tokens (expires_at)', { transaction });
  } },
  { name: '013-quiz-duel', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('quiz_questions')) {
      await qi.createTable('quiz_questions', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        theme: { type: DataTypes.STRING, allowNull: false },
        question: { type: DataTypes.TEXT, allowNull: false },
        choices: { type: DataTypes.JSON, allowNull: false },
        correct_index: { type: DataTypes.INTEGER, allowNull: false },
        statut: { type: DataTypes.STRING, allowNull: false, defaultValue: 'en_stock' },
        auteur_id: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
        created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      }, { transaction });
    }
    await db.query('CREATE INDEX IF NOT EXISTS quiz_questions_statut_theme ON quiz_questions (statut, theme)', { transaction });

    if (!existing.includes('quiz_sessions')) {
      await qi.createTable('quiz_sessions', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        context_type: { type: DataTypes.STRING, allowNull: false, defaultValue: 'saturday_ffa' },
        context_key: { type: DataTypes.STRING, allowNull: false },
        question_ids: { type: DataTypes.JSON, allowNull: false },
        config_snapshot: { type: DataTypes.JSON, allowNull: false },
        status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'open' },
        created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      }, { transaction });
    }
    await db.query('CREATE INDEX IF NOT EXISTS quiz_sessions_context_status ON quiz_sessions (context_type, status)', { transaction });

    if (!existing.includes('quiz_runs')) {
      await qi.createTable('quiz_runs', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        session_id: { type: DataTypes.INTEGER, allowNull: false },
        discord_id: { type: DataTypes.STRING, allowNull: false },
        current_index: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        question_started_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        answers: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
        score: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        total_time_ms: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        completed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      }, { transaction });
    }
    await db.query('CREATE UNIQUE INDEX IF NOT EXISTS quiz_runs_session_player ON quiz_runs (session_id, discord_id)', { transaction });
  } },
  { name: '014-quiz-run-choice-seed', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const columns = await describeTableSilent(db, 'quiz_runs', transaction);
    if (!Object.hasOwn(columns, 'choice_seed')) {
      await qi.addColumn('quiz_runs', 'choice_seed', { type: DataTypes.STRING, allowNull: true, defaultValue: null }, { transaction });
    }
  } },
  { name: '015-enigma-attempts', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('enigma_attempts')) {
      await qi.createTable('enigma_attempts', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        enigme_id: { type: DataTypes.INTEGER, allowNull: false },
        discord_id: { type: DataTypes.STRING, allowNull: false },
        attempts: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
        solved: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        reward_pieces: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        bonus_die: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
        completed_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      }, { transaction });
    }
    await db.query('CREATE UNIQUE INDEX IF NOT EXISTS enigma_attempts_enigme_player ON enigma_attempts (enigme_id, discord_id)', { transaction });
    await db.query('CREATE INDEX IF NOT EXISTS enigma_attempts_enigme_id ON enigma_attempts (enigme_id)', { transaction });
  } },
  { name: '016-enigma-media', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('enigma_media')) {
      await qi.createTable('enigma_media', {
        id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        kind: { type: DataTypes.STRING, allowNull: false },
        mime: { type: DataTypes.STRING, allowNull: false },
        size: { type: DataTypes.INTEGER, allowNull: false },
        uploaded_by: { type: DataTypes.STRING, allowNull: false },
        created_at: { type: DataTypes.DATE, allowNull: false },
      }, { transaction });
    }
    await db.query('CREATE INDEX IF NOT EXISTS enigma_media_uploaded_by ON enigma_media (uploaded_by)', { transaction });
  } },
  { name: '017-board-duels', up: async (db: Sequelize, transaction: Transaction) => {
    const qi = db.getQueryInterface();
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('board_duels')) {
      await qi.createTable('board_duels', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        tour: { type: DataTypes.INTEGER, allowNull: false },
        challenger_id: { type: DataTypes.STRING, allowNull: false },
        opponent_id: { type: DataTypes.STRING, allowNull: false },
        minigame_id: { type: DataTypes.STRING, allowNull: false },
        stake: { type: DataTypes.INTEGER, allowNull: false },
        pot: { type: DataTypes.INTEGER, allowNull: false },
        quiz_session_id: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'open' },
        winner_id: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
        created_at: { type: DataTypes.DATE, allowNull: false },
        resolved_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
      }, { transaction });
    }
    await db.query('CREATE INDEX IF NOT EXISTS board_duels_status ON board_duels (status)', { transaction });
    await db.query('CREATE INDEX IF NOT EXISTS board_duels_tour ON board_duels (tour)', { transaction });
  } },
  { name: '018-enigma-media-duration', up: async (db: Sequelize, transaction: Transaction) => {
    // Measured length of blind test clips (#51): null for images and clips uploaded before this migration.
    const columns = await describeTableSilent(db, 'enigma_media', transaction);
    if (!columns.duration_ms) {
      await db.getQueryInterface().addColumn('enigma_media', 'duration_ms', { type: DataTypes.INTEGER, allowNull: true, defaultValue: null }, { transaction });
    }
  } },
  { name: '019-season-schedules', up: async (db: Sequelize, transaction: Transaction) => {
    // Scheduled season launches (#85): history kept, a single `programmee` row enforced by a partial unique index.
    const qi = db.getQueryInterface();
    const existing = await qi.showAllTables({ transaction });
    if (!existing.includes('saisons_programmees')) {
      await qi.createTable('saisons_programmees', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        statut: { type: DataTypes.STRING, allowNull: false, defaultValue: 'programmee' },
        starts_at: { type: DataTypes.DATE, allowNull: false },
        game_mode: { type: DataTypes.STRING, allowNull: false },
        game_variant: { type: DataTypes.STRING, allowNull: false },
        game_map: { type: DataTypes.STRING, allowNull: false },
        season_config: { type: DataTypes.JSON, allowNull: false },
        created_by: { type: DataTypes.STRING, allowNull: false },
        updated_by: { type: DataTypes.STRING, allowNull: false },
        announced_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        reminder_sent_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        launched_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        failure_reason: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
        acknowledged_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      }, { transaction });
    }
    await db.query('CREATE INDEX IF NOT EXISTS saisons_programmees_statut ON saisons_programmees (statut)', { transaction });
    await db.query("CREATE UNIQUE INDEX IF NOT EXISTS saisons_programmees_unique_active ON saisons_programmees (statut) WHERE statut = 'programmee'", { transaction });
  } },
];

export async function migrate(db: Sequelize): Promise<string[]> {
  const options = Reflect.get(db, 'options') as { storage?: string } | undefined;
  if (options?.storage && options.storage !== ':memory:') {
    await db.query('PRAGMA busy_timeout = 5000');
    await db.query('PRAGMA journal_mode = WAL');
  }
  const applied: string[] = [];
  await db.transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY NOT NULL)', { transaction });
    const rows = await db.query<{ name: string }>('SELECT name FROM schema_migrations', { type: QueryTypes.SELECT, transaction });
    const unknown = rows.filter(row => !migrations.some(m => m.name === row.name));
    if (unknown.length) throw new Error('La base utilise une version plus récente du schéma.');
    for (const migration of migrations) {
      if (rows.some(row => row.name === migration.name)) continue;
      await migration.up(db, transaction);
      await db.query('INSERT INTO schema_migrations (name) VALUES ($name)', { bind: { name: migration.name }, transaction });
      applied.push(migration.name);
    }
  });
  return applied;
}
