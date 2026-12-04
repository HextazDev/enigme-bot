import { integer, record, strings, validateMarioBonusDie, validatePlayerModeData, parseIslandBoardData } from '../domain/persisted';
import {
  EnigmaConfigOverride,
  EnigmaStatus,
  validateConfigOverride,
  validateDateProgrammee,
  validateEnigmaStatus,
  validateSynonyms,
} from '../enigmas/format-interface';
import { getEnigmaFormat, requireEnigmaFormat } from '../enigmas/registry';
import {
  ArchivedBonusStar,
  ArchivedConfigSummary,
  ArchivedPlayerEntry,
  assertArchivedBonusStars,
  assertArchivedConfigSummary,
  assertArchivedPlayers,
} from '../domain/history';
import { assertPersistedSeasonConfig } from '../domain/season-config';
import { assertPersistedPlanning } from '../domain/schedule';
import { assertPersistedSaturdayState, PersistedSaturdayState } from '../saturday/event-interface';
import { DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import sequelize = require('./database');
import { JsonObject, MarioBonusDie, PendingAction } from '../domain/types';

export class Joueur extends Model<InferAttributes<Joueur>, InferCreationAttributes<Joueur>> {
  declare discord_id: string;
  declare etoiles: CreationOptional<number>;
  declare pieces: CreationOptional<number>;
  declare temp_choix_direction: CreationOptional<number | null>;
  declare position: CreationOptional<number>;
  declare inventaire: CreationOptional<string[]>;
  declare guess_du_jour: CreationOptional<number>;
  declare a_le_droit_de_jouer: CreationOptional<boolean>;
  declare bonus_prochain_lancer: CreationOptional<number>;
  declare de_limite: CreationOptional<boolean>;
  declare type_de: CreationOptional<string>;
  declare de_pipe_valeur: CreationOptional<number>;
  declare de_bonus_enigme: CreationOptional<MarioBonusDie | null>;
  declare auto_remind_guess: CreationOptional<boolean>;
  declare auto_remind_turn: CreationOptional<boolean>;
  declare auto_remind_plateau_open: CreationOptional<boolean>;
  declare boutique_du_jour: CreationOptional<string[]>;
  declare jours_inactifs: CreationOptional<number>;
  declare est_fantome: CreationOptional<boolean>;
  declare fantome_unblock_used: CreationOptional<boolean>;
  declare a_joue_ce_tour: CreationOptional<boolean>;
  declare cases_restantes: CreationOptional<number>;
  declare last_deviner_time: CreationOptional<Date | null>;
  declare pari_coureurId: CreationOptional<number | null>;
  declare pari_montant: CreationOptional<number>;
  declare a_trouve_enigme: CreationOptional<boolean>;
  declare stat_cases_chance: CreationOptional<number>;
  declare stat_cases_malchance: CreationOptional<number>;
  declare stat_cases_avancees: CreationOptional<number>;
  declare stat_enigmes_trouvees: CreationOptional<number>;
  declare stat_objets_utilises: CreationOptional<number>;
  declare mode_data: CreationOptional<JsonObject>;
  declare action_en_attente: CreationOptional<PendingAction | null>;
}

export class Plateau extends Model<InferAttributes<Plateau>, InferCreationAttributes<Plateau>> {
  declare id: CreationOptional<number>;
  declare position_etoile: CreationOptional<number>;
  declare pieges_actifs: CreationOptional<JsonObject[]>;
  declare tour: CreationOptional<number>;
  declare enigme_resolue: CreationOptional<boolean>;
  declare enigme_status: CreationOptional<string>;
  declare enigme_reponse: CreationOptional<string | null>;
  declare enigme_text: CreationOptional<string | null>;
  declare enigme_indice1: CreationOptional<string | null>;
  declare enigme_indice2: CreationOptional<string | null>;
  declare enigme_indice3: CreationOptional<string | null>;
  declare enigme_publiee: CreationOptional<boolean>;
  declare indice1_publie: CreationOptional<boolean>;
  declare indice2_publie: CreationOptional<boolean>;
  declare indice3_publie: CreationOptional<boolean>;
  declare enigme_gagnants: CreationOptional<JsonObject[]>;
  declare enigme_channel_id: CreationOptional<string | null>;
  declare fin_enigme_timestamp: CreationOptional<number | null>;
  declare blocs_caches: CreationOptional<JsonObject>;
  declare game_mode: CreationOptional<string>;
  declare game_variant: CreationOptional<string>;
  declare game_map: CreationOptional<string>;
  declare mode_data: CreationOptional<JsonObject>;
  declare season_config: CreationOptional<JsonObject | null>;
  declare season_started_at: CreationOptional<Date | null>;
  declare planning: CreationOptional<JsonObject | null>;
  declare active_enigme_id: CreationOptional<number | null>;
  declare saturday_state: CreationOptional<PersistedSaturdayState | null>;
}

export class Enigme extends Model<InferAttributes<Enigme>, InferCreationAttributes<Enigme>> {
  declare id: CreationOptional<number>;
  declare titre: string;
  declare type: CreationOptional<string>;
  declare payload: JsonObject;
  declare reponse_principale: string;
  declare synonymes_acceptes: CreationOptional<string[]>;
  declare config_override: CreationOptional<EnigmaConfigOverride | null>;
  declare date_programmee: CreationOptional<string | null>;
  declare statut: CreationOptional<EnigmaStatus>;
  declare auteur_id: CreationOptional<string | null>;
}

export class SeasonArchive extends Model<InferAttributes<SeasonArchive>, InferCreationAttributes<SeasonArchive>> {
  declare id: CreationOptional<number>;
  declare season_number: number;
  declare started_at: CreationOptional<Date | null>;
  declare ended_at: Date;
  declare game_mode: string;
  declare game_variant: string;
  declare game_map: string;
  declare tours_played: number;
  declare winner_discord_id: CreationOptional<string | null>;
  declare podium: CreationOptional<ArchivedPlayerEntry[]>;
  declare rankings: CreationOptional<ArchivedPlayerEntry[]>;
  declare bonus_stars: CreationOptional<ArchivedBonusStar[]>;
  declare config_summary: ArchivedConfigSummary;
}

export const MAGIC_LINK_SCOPES = ['motus', 'quiz_duel', 'blind_test'] as const;
export type MagicLinkScope = (typeof MAGIC_LINK_SCOPES)[number];

export class MagicLinkToken extends Model<InferAttributes<MagicLinkToken>, InferCreationAttributes<MagicLinkToken>> {
  declare id: CreationOptional<number>;
  declare token_hash: string;
  declare discord_id: string;
  declare scope: MagicLinkScope;
  declare target_id: string;
  declare expires_at: Date;
  declare revoked_at: CreationOptional<Date | null>;
  declare used_at: CreationOptional<Date | null>;
  declare created_at: Date;
}

export const QUIZ_QUESTION_STATUSES = ['en_stock', 'archivee'] as const;
export type QuizQuestionStatus = (typeof QUIZ_QUESTION_STATUSES)[number];

export const QUIZ_SESSION_CONTEXT_TYPES = ['saturday_ffa', 'board_duel'] as const;
export type QuizSessionContextType = (typeof QUIZ_SESSION_CONTEXT_TYPES)[number];

export const QUIZ_SESSION_STATUSES = ['open', 'closed', 'cancelled'] as const;
export type QuizSessionStatus = (typeof QUIZ_SESSION_STATUSES)[number];

export interface QuizRunAnswer extends JsonObject {
  questionId: number;
  questionIndex: number;
  selectedIndex: number | null;
  correctIndex: number;
  isCorrect: boolean;
  expired: boolean;
  timeMs: number;
}

export class QuizQuestion extends Model<InferAttributes<QuizQuestion>, InferCreationAttributes<QuizQuestion>> {
  declare id: CreationOptional<number>;
  declare theme: string;
  declare question: string;
  declare choices: [string, string, string, string];
  declare correct_index: number;
  declare statut: CreationOptional<QuizQuestionStatus>;
  declare auteur_id: CreationOptional<string | null>;
  declare created_at: CreationOptional<Date>;
}

export class QuizSession extends Model<InferAttributes<QuizSession>, InferCreationAttributes<QuizSession>> {
  declare id: CreationOptional<number>;
  declare context_type: CreationOptional<QuizSessionContextType>;
  declare context_key: string;
  declare question_ids: number[];
  declare config_snapshot: JsonObject;
  declare status: CreationOptional<QuizSessionStatus>;
  declare created_at: CreationOptional<Date>;
}

export class QuizRun extends Model<InferAttributes<QuizRun>, InferCreationAttributes<QuizRun>> {
  declare id: CreationOptional<number>;
  declare session_id: number;
  declare discord_id: string;
  declare current_index: CreationOptional<number>;
  declare question_started_at: CreationOptional<Date | null>;
  declare answers: CreationOptional<QuizRunAnswer[]>;
  declare score: CreationOptional<number>;
  declare total_time_ms: CreationOptional<number>;
  declare completed: CreationOptional<boolean>;
  /** Per-run secret seed shuffling the display order of choices (anti answer-sharing). Null = original order. */
  declare choice_seed: CreationOptional<string | null>;
}

export const BOARD_DUEL_STATUSES = ['open', 'resolved', 'cancelled'] as const;
export type BoardDuelStatus = (typeof BOARD_DUEL_STATUSES)[number];
/** `dice_1v1` is the instant fallback when the QCM bank cannot feed a `quiz_1v1`. */
export const BOARD_DUEL_MINIGAMES = ['quiz_1v1', 'dice_1v1'] as const;
export type BoardDuelMinigameId = (typeof BOARD_DUEL_MINIGAMES)[number];

/** 1v1 board duel (#74): both stakes are held in escrow in `pot` until the verdict or the end of the turn. */
export class BoardDuel extends Model<InferAttributes<BoardDuel>, InferCreationAttributes<BoardDuel>> {
  declare id: CreationOptional<number>;
  declare tour: number;
  declare challenger_id: string;
  declare opponent_id: string;
  declare minigame_id: BoardDuelMinigameId;
  declare stake: number;
  declare pot: number;
  declare quiz_session_id: CreationOptional<number | null>;
  declare status: CreationOptional<BoardDuelStatus>;
  declare winner_id: CreationOptional<string | null>;
  declare created_at: Date;
  declare resolved_at: CreationOptional<Date | null>;
}

export const SEASON_SCHEDULE_STATUSES = ['programmee', 'lancee', 'annulee', 'echouee'] as const;
export type SeasonScheduleStatus = (typeof SEASON_SCHEDULE_STATUSES)[number];
export const SEASON_SCHEDULE_FAILURES = ['SEASON_ACTIVE', 'OVERDUE', 'INVALID_CONFIG', 'ERROR'] as const;
export type SeasonScheduleFailure = (typeof SEASON_SCHEDULE_FAILURES)[number];

/** Scheduled season launch (#85). History is kept; at most one `programmee` row (partial unique index). */
export class SeasonSchedule extends Model<InferAttributes<SeasonSchedule>, InferCreationAttributes<SeasonSchedule>> {
  declare id: CreationOptional<number>;
  declare statut: CreationOptional<SeasonScheduleStatus>;
  declare starts_at: Date;
  declare game_mode: string;
  declare game_variant: string;
  declare game_map: string;
  declare season_config: JsonObject;
  declare created_by: string;
  declare updated_by: string;
  declare announced_at: CreationOptional<Date | null>;
  declare reminder_sent_at: CreationOptional<Date | null>;
  declare launched_at: CreationOptional<Date | null>;
  declare failure_reason: CreationOptional<SeasonScheduleFailure | null>;
  declare acknowledged_at: CreationOptional<Date | null>;
  declare created_at: CreationOptional<Date>;
  declare updated_at: CreationOptional<Date>;
}

export class EnigmaAttempt extends Model<InferAttributes<EnigmaAttempt>, InferCreationAttributes<EnigmaAttempt>> {
  declare id: CreationOptional<number>;
  declare enigme_id: number;
  declare discord_id: string;
  declare attempts: CreationOptional<string[]>;
  declare solved: CreationOptional<boolean>;
  declare reward_pieces: CreationOptional<number>;
  declare bonus_die: CreationOptional<string | null>;
  declare completed_at: CreationOptional<Date | null>;
  declare created_at: Date;
  declare updated_at: Date;
}

export const ENIGMA_MEDIA_KINDS = ['image', 'audio'] as const;
export type EnigmaMediaKind = (typeof ENIGMA_MEDIA_KINDS)[number];
export const ENIGMA_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const ENIGMA_AUDIO_MIMES = ['audio/mpeg', 'audio/wav'] as const;
export const ENIGMA_MEDIA_MIMES = [...ENIGMA_IMAGE_MIMES, ...ENIGMA_AUDIO_MIMES] as const;
export type EnigmaImageMime = (typeof ENIGMA_IMAGE_MIMES)[number];
export type EnigmaAudioMime = (typeof ENIGMA_AUDIO_MIMES)[number];
export type EnigmaMediaMime = (typeof ENIGMA_MEDIA_MIMES)[number];

/** Kind implied by a stored MIME type (an image row never carries an audio MIME, and vice versa). */
export function enigmaMediaKindOf(mime: EnigmaMediaMime): EnigmaMediaKind {
  return (ENIGMA_AUDIO_MIMES as readonly string[]).includes(mime) ? 'audio' : 'image';
}

/** Registry of uploaded enigma media files (stored on disk as DATA_DIR/uploads/<images|audio>/<id>.<ext>). */
export class EnigmaMedia extends Model<InferAttributes<EnigmaMedia>, InferCreationAttributes<EnigmaMedia>> {
  declare id: string;
  declare kind: EnigmaMediaKind;
  declare mime: EnigmaMediaMime;
  declare size: number;
  declare uploaded_by: string;
  declare created_at: CreationOptional<Date>;
  /** Measured clip length (audio only, migration 018); null for images and clips uploaded before 018. */
  declare duration_ms: CreationOptional<number | null>;
}

export class TourSnapshot extends Model<InferAttributes<TourSnapshot>, InferCreationAttributes<TourSnapshot>> {
  declare id: CreationOptional<number>;
  declare discord_id: CreationOptional<string>;
  declare tour: CreationOptional<number>;
  declare timestamp: CreationOptional<Date>;
  declare temp_choix_direction: CreationOptional<number | null>;
  declare position: CreationOptional<number | null>;
  declare pieces: CreationOptional<number | null>;
  declare etoiles: CreationOptional<number | null>;
  declare inventaire: CreationOptional<string[] | null>;
  declare a_le_droit_de_jouer: CreationOptional<boolean | null>;
  declare a_joue_ce_tour: CreationOptional<boolean | null>;
  declare cases_restantes: CreationOptional<number | null>;
  declare jours_inactifs: CreationOptional<number | null>;
  declare est_fantome: CreationOptional<boolean | null>;
  declare fantome_unblock_used: CreationOptional<boolean | null>;
  declare bonus_prochain_lancer: CreationOptional<number | null>;
  declare de_limite: CreationOptional<boolean | null>;
  declare type_de: CreationOptional<string | null>;
  declare de_pipe_valeur: CreationOptional<number | null>;
  declare de_bonus_enigme: CreationOptional<MarioBonusDie | null>;
  declare plateau_position_etoile: CreationOptional<number | null>;
  declare plateau_pieges_actifs: CreationOptional<JsonObject[] | null>;
  declare plateau_blocs_caches: CreationOptional<JsonObject | null>;
  declare plateau_mode_data: CreationOptional<JsonObject | null>;
  declare mode_data: CreationOptional<JsonObject | null>;
  declare boutique_du_jour: CreationOptional<string[] | null>;
  declare stat_cases_chance: CreationOptional<number | null>;
  declare stat_cases_malchance: CreationOptional<number | null>;
  declare stat_cases_avancees: CreationOptional<number | null>;
  declare stat_objets_utilises: CreationOptional<number | null>;
  declare autres_joueurs_snapshot: CreationOptional<JsonObject[] | null>;
}

Joueur.init({
  discord_id: {
    type: DataTypes.STRING,
    primaryKey: true,
  },
  etoiles: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  pieces: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  temp_choix_direction: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  position: {
    type: DataTypes.INTEGER,
    defaultValue: 1,
  },
  inventaire: {
    type: DataTypes.JSON,
    defaultValue: [],
  },
  guess_du_jour: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  a_le_droit_de_jouer: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  bonus_prochain_lancer: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  de_limite: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  type_de: {
    type: DataTypes.STRING,
    defaultValue: 'normal',
  },
  de_pipe_valeur: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  de_bonus_enigme: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: null,
  },
  auto_remind_guess: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  auto_remind_turn: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  auto_remind_plateau_open: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  boutique_du_jour: {
    type: DataTypes.JSON,
    defaultValue: [],
  },
  jours_inactifs: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  est_fantome: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  fantome_unblock_used: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  a_joue_ce_tour: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  cases_restantes: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  last_deviner_time: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  pari_coureurId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null,
  },
  pari_montant: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  a_trouve_enigme: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  stat_cases_chance: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  stat_cases_malchance: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  stat_cases_avancees: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  stat_enigmes_trouvees: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  stat_objets_utilises: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  mode_data: {
    type: DataTypes.JSON,
    defaultValue: {},
  },
  action_en_attente: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
}, {
  sequelize,
  modelName: 'Joueur',
  tableName: 'joueurs',
  timestamps: false
});

Plateau.init({
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  position_etoile: {
    type: DataTypes.INTEGER,
    defaultValue: 1,
  },
  pieges_actifs: {
    type: DataTypes.JSON,
    defaultValue: [],
  },
  tour: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },
  enigme_resolue: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  enigme_status: {
    type: DataTypes.STRING,
    defaultValue: 'season_ended',
  },
  enigme_reponse: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  enigme_text: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  enigme_indice1: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  enigme_indice2: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  enigme_indice3: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  enigme_publiee: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  indice1_publie: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  indice2_publie: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  indice3_publie: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  enigme_gagnants: {
    type: DataTypes.JSON,
    defaultValue: [],
  },
  enigme_channel_id: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  fin_enigme_timestamp: {
    type: DataTypes.BIGINT,
    allowNull: true,
  },
  blocs_caches: {
    type: DataTypes.JSON,
    defaultValue: {},
  },
  game_mode: {
    type: DataTypes.STRING,
    defaultValue: 'mario_party',
  },
  game_variant: {
    type: DataTypes.STRING,
    defaultValue: 'standard',
  },
  game_map: {
    type: DataTypes.STRING,
    defaultValue: 'night_sky',
  },
  mode_data: {
    type: DataTypes.JSON,
    defaultValue: {},
  },
  season_config: {
    type: DataTypes.JSON,
    allowNull: true,
    defaultValue: null,
  },
  season_started_at: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  planning: {
    type: DataTypes.JSON,
    allowNull: true,
    defaultValue: null,
  },
  active_enigme_id: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null,
  },
  saturday_state: {
    type: DataTypes.JSON,
    allowNull: true,
    defaultValue: null,
  },
}, {
  sequelize,
  modelName: 'Plateau',
  tableName: 'plateau',
  timestamps: false
});

Enigme.init({
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  titre: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  type: {
    type: DataTypes.STRING,
    allowNull: false,
    defaultValue: 'texte',
  },
  payload: {
    type: DataTypes.JSON,
    allowNull: false,
  },
  reponse_principale: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  synonymes_acceptes: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: [],
  },
  config_override: {
    type: DataTypes.JSON,
    allowNull: true,
    defaultValue: null,
  },
  date_programmee: {
    type: DataTypes.DATEONLY,
    allowNull: true,
    defaultValue: null,
    set(value: unknown) {
      this.setDataValue('date_programmee', validateDateProgrammee(value, false));
    },
  },
  statut: {
    type: DataTypes.STRING,
    allowNull: false,
    defaultValue: 'en_stock',
  },
  auteur_id: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: null,
  },
}, {
  sequelize,
  modelName: 'Enigme',
  tableName: 'enigmes',
  timestamps: false,
  indexes: [
    { name: 'enigmes_statut_date', fields: ['statut', 'date_programmee'] },
  ],
});

SeasonArchive.init({
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  season_number: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  started_at: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  ended_at: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  game_mode: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  game_variant: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  game_map: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  tours_played: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  winner_discord_id: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: null,
  },
  podium: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: [],
  },
  rankings: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: [],
  },
  bonus_stars: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: [],
  },
  config_summary: {
    type: DataTypes.JSON,
    allowNull: false,
  },
}, {
  sequelize,
  modelName: 'SeasonArchive',
  tableName: 'season_archives',
  timestamps: false,
  indexes: [
    { unique: true, name: 'season_archives_season_number', fields: ['season_number'] },
  ],
});

TourSnapshot.init({
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  discord_id: {
    type: DataTypes.STRING,
    allowNull: false
  },
  tour: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  timestamp: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  // État du joueur
  temp_choix_direction: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  position: DataTypes.INTEGER,
  pieces: DataTypes.INTEGER,
  etoiles: DataTypes.INTEGER,
  inventaire: DataTypes.JSON,
  a_le_droit_de_jouer: DataTypes.BOOLEAN,
  a_joue_ce_tour: DataTypes.BOOLEAN,
  cases_restantes: DataTypes.INTEGER,
  jours_inactifs: DataTypes.INTEGER,
  est_fantome: DataTypes.BOOLEAN,
  fantome_unblock_used: DataTypes.BOOLEAN,
  bonus_prochain_lancer: DataTypes.INTEGER,
  de_limite: DataTypes.BOOLEAN,
  type_de: DataTypes.STRING,
  de_pipe_valeur: DataTypes.INTEGER,
  de_bonus_enigme: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
  // État global affecté
  plateau_position_etoile: DataTypes.INTEGER,
  plateau_pieges_actifs: DataTypes.JSON,
  plateau_blocs_caches: DataTypes.JSON,
  plateau_mode_data: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
  mode_data: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
  boutique_du_jour: { type: DataTypes.JSON, allowNull: true, defaultValue: null },
  stat_cases_chance: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  stat_cases_malchance: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  stat_cases_avancees: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  stat_objets_utilises: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  // Snapshot des autres joueurs (pour les vols/échanges)
  autres_joueurs_snapshot: DataTypes.JSON
}, {
  sequelize,
  modelName: 'TourSnapshot',
  tableName: 'tour_snapshots',
  timestamps: false
});

MagicLinkToken.init({
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  token_hash: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  discord_id: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  scope: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  target_id: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  expires_at: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  revoked_at: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  used_at: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  created_at: {
    type: DataTypes.DATE,
    allowNull: false,
  },
}, {
  sequelize,
  modelName: 'MagicLinkToken',
  tableName: 'magic_link_tokens',
  timestamps: false,
  indexes: [
    { unique: true, name: 'magic_link_tokens_hash', fields: ['token_hash'] },
    { name: 'magic_link_tokens_scope_target', fields: ['scope', 'target_id'] },
    { name: 'magic_link_tokens_expires_at', fields: ['expires_at'] },
  ],
});

MagicLinkToken.addHook('beforeCreate', token => {
  if (!(token instanceof MagicLinkToken)) return;
  if (!/^[a-f0-9]{64}$/.test(token.token_hash)) {
    throw new TypeError('token_hash doit être un digest SHA-256 hexadécimal.');
  }
  if (!(MAGIC_LINK_SCOPES as readonly string[]).includes(token.scope)) {
    throw new TypeError(`Scope de lien magique invalide : ${String(token.scope)}`);
  }
});

MagicLinkToken.addHook('afterFind', result => {
  for (const token of Array.isArray(result) ? result : [result]) {
    if (!(token instanceof MagicLinkToken)) continue;
    if (Object.hasOwn(token.dataValues, 'scope') && !(MAGIC_LINK_SCOPES as readonly string[]).includes(token.scope)) {
      throw new TypeError(`Scope de lien magique invalide en base : ${String(token.scope)}`);
    }
  }
});

EnigmaAttempt.init({
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  enigme_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  discord_id: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  attempts: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: [],
  },
  solved: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  reward_pieces: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  bonus_die: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: null,
  },
  completed_at: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  created_at: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  updated_at: {
    type: DataTypes.DATE,
    allowNull: false,
  },
}, {
  sequelize,
  modelName: 'EnigmaAttempt',
  tableName: 'enigma_attempts',
  timestamps: false,
  indexes: [
    { unique: true, name: 'enigma_attempts_enigme_player', fields: ['enigme_id', 'discord_id'] },
    { name: 'enigma_attempts_enigme_id', fields: ['enigme_id'] },
  ],
});

function validateEnigmaAttemptWrite(attempt: EnigmaAttempt): void {
  integer(attempt.enigme_id, 'enigme_id', 1);
  if (typeof attempt.discord_id !== 'string' || !attempt.discord_id.trim()) {
    throw new TypeError('discord_id est obligatoire sur EnigmaAttempt.');
  }
  strings(attempt.attempts ?? [], 'attempts');
  integer(attempt.reward_pieces ?? 0, 'reward_pieces', 0);
  if (
    attempt.bonus_die !== null
    && attempt.bonus_die !== undefined
    && attempt.bonus_die !== 'gold'
    && attempt.bonus_die !== 'silver'
    && attempt.bonus_die !== 'bronze'
    && attempt.bonus_die !== 'chocolat'
  ) {
    throw new TypeError(`bonus_die invalide : ${String(attempt.bonus_die)}`);
  }
}

EnigmaAttempt.addHook('beforeCreate', attempt => {
  if (!(attempt instanceof EnigmaAttempt)) return;
  validateEnigmaAttemptWrite(attempt);
});
EnigmaAttempt.addHook('beforeUpdate', attempt => {
  if (!(attempt instanceof EnigmaAttempt)) return;
  validateEnigmaAttemptWrite(attempt);
});
EnigmaAttempt.addHook('afterFind', result => {
  for (const attempt of Array.isArray(result) ? result : [result]) {
    if (!(attempt instanceof EnigmaAttempt)) continue;
    if (Object.hasOwn(attempt.dataValues, 'attempts')) strings(attempt.attempts, 'attempts');
    if (Object.hasOwn(attempt.dataValues, 'reward_pieces')) integer(attempt.reward_pieces, 'reward_pieces', 0);
  }
});

EnigmaMedia.init({
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  kind: { type: DataTypes.STRING, allowNull: false },
  mime: { type: DataTypes.STRING, allowNull: false },
  size: { type: DataTypes.INTEGER, allowNull: false },
  uploaded_by: { type: DataTypes.STRING, allowNull: false },
  created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  duration_ms: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
}, {
  sequelize,
  modelName: 'EnigmaMedia',
  tableName: 'enigma_media',
  timestamps: false,
  indexes: [{ name: 'enigma_media_uploaded_by', fields: ['uploaded_by'] }],
});

function assertEnigmaMediaRow(row: EnigmaMedia, partial = false): void {
  const has = (key: keyof EnigmaMedia) => !partial || Object.hasOwn(row.dataValues, key);
  if (has('kind') && !(ENIGMA_MEDIA_KINDS as readonly string[]).includes(row.kind)) {
    throw new TypeError(`Type de média invalide : ${String(row.kind)}`);
  }
  if (has('mime') && !(ENIGMA_MEDIA_MIMES as readonly string[]).includes(row.mime)) {
    throw new TypeError(`Type MIME de média invalide : ${String(row.mime)}`);
  }
  if (has('kind') && has('mime') && enigmaMediaKindOf(row.mime) !== row.kind) {
    throw new TypeError(`Type MIME ${row.mime} incohérent avec le type de média ${row.kind}`);
  }
  if (has('size')) integer(row.size, 'size', 1);
  if (has('duration_ms') && row.duration_ms !== null && row.duration_ms !== undefined) {
    integer(row.duration_ms, 'duration_ms', 0);
    if (row.kind === 'image') throw new TypeError('Une image ne peut pas avoir de durée.');
  }
}

EnigmaMedia.addHook('beforeCreate', row => {
  if (row instanceof EnigmaMedia) assertEnigmaMediaRow(row);
});
EnigmaMedia.addHook('beforeUpdate', row => {
  if (row instanceof EnigmaMedia) assertEnigmaMediaRow(row, true);
});
EnigmaMedia.addHook('afterFind', result => {
  for (const row of Array.isArray(result) ? result : [result]) {
    if (row instanceof EnigmaMedia) assertEnigmaMediaRow(row, true);
  }
});

export { sequelize };

/** SQLite JSON is untrusted even when the TypeScript model has a precise type. */
Joueur.addHook('afterFind', result => {
  for (const joueur of Array.isArray(result) ? result : [result]) {
    if (!(joueur instanceof Joueur)) continue;
    if (Object.hasOwn(joueur.dataValues, 'inventaire')) strings(joueur.inventaire, 'inventaire');
    if (Object.hasOwn(joueur.dataValues, 'boutique_du_jour')) strings(joueur.boutique_du_jour, 'boutique');
    if (Object.hasOwn(joueur.dataValues, 'mode_data')) validatePlayerModeData(joueur.mode_data);
    if (Object.hasOwn(joueur.dataValues, 'de_bonus_enigme')) validateMarioBonusDie(joueur.de_bonus_enigme);
  }
});
Plateau.addHook('afterFind', result => {
  for (const plateau of Array.isArray(result) ? result : [result]) {
    if (!(plateau instanceof Plateau)) continue;
    if (Object.hasOwn(plateau.dataValues, 'season_config') && plateau.season_config !== null && plateau.season_config !== undefined) {
      assertPersistedSeasonConfig(plateau.season_config);
    }
    if (Object.hasOwn(plateau.dataValues, 'planning') && plateau.planning !== null && plateau.planning !== undefined) {
      assertPersistedPlanning(plateau.planning);
    }
    if (Object.hasOwn(plateau.dataValues, 'saturday_state') && plateau.saturday_state !== null && plateau.saturday_state !== undefined) {
      assertPersistedSaturdayState(plateau.saturday_state);
    }
    if (!Object.hasOwn(plateau.dataValues, 'mode_data')) continue;
    const data = record(plateau.mode_data, 'données plateau');
    if (plateau.game_mode === 'ile_defis') parseIslandBoardData(data);
    else if (data.paris_ouverts !== undefined && typeof data.paris_ouverts !== 'boolean') throw new TypeError('État des paris invalide');
    if (data.marche_noir_date !== undefined && typeof data.marche_noir_date !== 'string') throw new TypeError('Date Marché Noir invalide');
    if (data.duel_bank_alert_tour !== undefined) integer(data.duel_bank_alert_tour, 'duel_bank_alert_tour', 0);
    if (data.propositions_jugees !== undefined) strings(data.propositions_jugees, 'propositions jugées');
    if (data.last_winner_id !== undefined && data.last_winner_id !== null && typeof data.last_winner_id !== 'string') throw new TypeError('Vainqueur précédent invalide');
  }
});
SeasonArchive.addHook('beforeCreate', archive => {
  if (!(archive instanceof SeasonArchive)) return;
  integer(archive.season_number, 'season_number', 1);
  integer(archive.tours_played, 'tours_played', 0);
  assertArchivedPlayers(archive.podium, 'podium');
  assertArchivedPlayers(archive.rankings, 'rankings');
  assertArchivedBonusStars(archive.bonus_stars, 'bonus_stars');
  assertArchivedConfigSummary(archive.config_summary, 'config_summary');
});
SeasonArchive.addHook('beforeUpdate', () => {
  throw new Error('SeasonArchive est immuable et ne peut pas être modifié.');
});
SeasonArchive.addHook('beforeBulkUpdate', () => {
  throw new Error('SeasonArchive est immuable et ne peut pas être modifié.');
});
SeasonArchive.addHook('afterFind', result => {
  for (const archive of Array.isArray(result) ? result : [result]) {
    if (!(archive instanceof SeasonArchive)) continue;
    if (Object.hasOwn(archive.dataValues, 'podium')) assertArchivedPlayers(archive.podium, 'podium');
    if (Object.hasOwn(archive.dataValues, 'rankings')) assertArchivedPlayers(archive.rankings, 'rankings');
    if (Object.hasOwn(archive.dataValues, 'bonus_stars')) assertArchivedBonusStars(archive.bonus_stars, 'bonus_stars');
    if (Object.hasOwn(archive.dataValues, 'config_summary')) assertArchivedConfigSummary(archive.config_summary, 'config_summary');
  }
});

function validateEnigmeWrite(enigme: Enigme): void {
  if (typeof enigme.titre !== 'string' || !enigme.titre.trim()) {
    throw new TypeError("Le titre de l'énigme est obligatoire.");
  }
  if (typeof enigme.reponse_principale !== 'string' || !enigme.reponse_principale.trim()) {
    throw new TypeError("La réponse principale de l'énigme est obligatoire.");
  }
  enigme.titre = enigme.titre.trim();
  enigme.reponse_principale = enigme.reponse_principale.trim();
  enigme.statut = validateEnigmaStatus(enigme.statut, false);
  enigme.date_programmee = validateDateProgrammee(enigme.date_programmee, false);
  enigme.synonymes_acceptes = validateSynonyms(enigme.synonymes_acceptes ?? [], false);
  enigme.config_override = validateConfigOverride(enigme.config_override ?? null, false);
  const format = requireEnigmaFormat(enigme.type);
  enigme.payload = format.validatePayload(enigme.payload);
  if (format.validateAnswer) {
    enigme.reponse_principale = format.validateAnswer(enigme.reponse_principale, enigme.payload);
  }
}

Enigme.addHook('beforeCreate', enigme => {
  if (!(enigme instanceof Enigme)) return;
  validateEnigmeWrite(enigme);
});
Enigme.addHook('beforeUpdate', enigme => {
  if (!(enigme instanceof Enigme)) return;
  validateEnigmeWrite(enigme);
});
Enigme.addHook('afterFind', result => {
  for (const enigme of Array.isArray(result) ? result : [result]) {
    if (!(enigme instanceof Enigme)) continue;
    if (Object.hasOwn(enigme.dataValues, 'statut')) validateEnigmaStatus(enigme.statut, true);
    if (Object.hasOwn(enigme.dataValues, 'date_programmee')) validateDateProgrammee(enigme.date_programmee, true);
    if (Object.hasOwn(enigme.dataValues, 'synonymes_acceptes')) validateSynonyms(enigme.synonymes_acceptes, true);
    if (Object.hasOwn(enigme.dataValues, 'config_override')) validateConfigOverride(enigme.config_override, true);
    if (Object.hasOwn(enigme.dataValues, 'payload') && Object.hasOwn(enigme.dataValues, 'type')) {
      const format = getEnigmaFormat(enigme.type);
      if (format) {
        try {
          format.validatePayload(enigme.payload);
        } catch (error) {
          throw error instanceof TypeError
            ? error
            : new TypeError(error instanceof Error ? error.message : 'Payload énigme invalide.');
        }
      } else {
        record(enigme.payload, 'payload énigme');
      }
    }
  }
});

QuizQuestion.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  theme: { type: DataTypes.STRING, allowNull: false },
  question: { type: DataTypes.TEXT, allowNull: false },
  choices: { type: DataTypes.JSON, allowNull: false },
  correct_index: { type: DataTypes.INTEGER, allowNull: false },
  statut: { type: DataTypes.STRING, allowNull: false, defaultValue: 'en_stock' },
  auteur_id: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
  created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  sequelize,
  modelName: 'QuizQuestion',
  tableName: 'quiz_questions',
  timestamps: false,
  indexes: [
    { name: 'quiz_questions_statut_theme', fields: ['statut', 'theme'] },
  ],
});

QuizSession.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  context_type: { type: DataTypes.STRING, allowNull: false, defaultValue: 'saturday_ffa' },
  context_key: { type: DataTypes.STRING, allowNull: false },
  question_ids: { type: DataTypes.JSON, allowNull: false },
  config_snapshot: { type: DataTypes.JSON, allowNull: false },
  status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'open' },
  created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  sequelize,
  modelName: 'QuizSession',
  tableName: 'quiz_sessions',
  timestamps: false,
  indexes: [
    { name: 'quiz_sessions_context_status', fields: ['context_type', 'status'] },
  ],
});

QuizRun.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  session_id: { type: DataTypes.INTEGER, allowNull: false },
  discord_id: { type: DataTypes.STRING, allowNull: false },
  current_index: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  question_started_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
  answers: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
  score: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  total_time_ms: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  completed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  choice_seed: { type: DataTypes.STRING, allowNull: true, defaultValue: null },
}, {
  sequelize,
  modelName: 'QuizRun',
  tableName: 'quiz_runs',
  timestamps: false,
  indexes: [
    { unique: true, name: 'quiz_runs_session_player', fields: ['session_id', 'discord_id'] },
  ],
});

function validateQuizChoices(raw: unknown): [string, string, string, string] {
  if (!Array.isArray(raw) || raw.length !== 4) {
    throw new TypeError('choices doit contenir exactement 4 réponses.');
  }
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > 200) {
      throw new TypeError('Chaque choix de quiz doit être une chaîne non vide (200 caractères max).');
    }
    normalized.push(item.trim());
  }
  return normalized as [string, string, string, string];
}

function validateQuizQuestionWrite(row: QuizQuestion): void {
  if (typeof row.theme !== 'string' || !row.theme.trim() || row.theme.trim().length > 60) {
    throw new TypeError('Le thème du quiz est obligatoire (60 caractères max).');
  }
  if (typeof row.question !== 'string' || !row.question.trim() || row.question.trim().length > 500) {
    throw new TypeError('L’intitulé de la question est obligatoire (500 caractères max).');
  }
  row.theme = row.theme.trim();
  row.question = row.question.trim();
  row.choices = validateQuizChoices(row.choices);
  if (typeof row.correct_index !== 'number' || !Number.isSafeInteger(row.correct_index) || row.correct_index < 0 || row.correct_index > 3) {
    throw new TypeError('correct_index doit être un entier entre 0 et 3.');
  }
  if (!(QUIZ_QUESTION_STATUSES as readonly string[]).includes(row.statut)) {
    throw new TypeError(`Statut de question QCM invalide : ${String(row.statut)}`);
  }
}

QuizQuestion.addHook('beforeCreate', row => {
  if (!(row instanceof QuizQuestion)) return;
  validateQuizQuestionWrite(row);
});
QuizQuestion.addHook('beforeUpdate', row => {
  if (!(row instanceof QuizQuestion)) return;
  validateQuizQuestionWrite(row);
});
QuizQuestion.addHook('afterFind', result => {
  for (const row of Array.isArray(result) ? result : [result]) {
    if (!(row instanceof QuizQuestion)) continue;
    if (Object.hasOwn(row.dataValues, 'choices')) validateQuizChoices(row.choices);
    if (Object.hasOwn(row.dataValues, 'statut') && !(QUIZ_QUESTION_STATUSES as readonly string[]).includes(row.statut)) {
      throw new TypeError(`Statut de question QCM invalide en base : ${String(row.statut)}`);
    }
    if (Object.hasOwn(row.dataValues, 'correct_index')) {
      integer(row.correct_index, 'correct_index', 0);
      if (row.correct_index > 3) throw new TypeError('correct_index hors bornes (0..3).');
    }
  }
});

BoardDuel.init({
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
}, {
  sequelize,
  modelName: 'BoardDuel',
  tableName: 'board_duels',
  timestamps: false,
  indexes: [
    { name: 'board_duels_status', fields: ['status'] },
    { name: 'board_duels_tour', fields: ['tour'] },
  ],
});

SeasonSchedule.init({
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
  created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updated_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  sequelize,
  modelName: 'SeasonSchedule',
  tableName: 'saisons_programmees',
  // `created_at` / `updated_at` follow the game clock (gameNow), written explicitly by the service.
  timestamps: false,
  indexes: [
    { name: 'saisons_programmees_statut', fields: ['statut'] },
    { name: 'saisons_programmees_unique_active', unique: true, fields: ['statut'], where: { statut: 'programmee' } },
  ],
});

function assertSeasonSchedule(row: SeasonSchedule, where: string): void {
  if (Object.hasOwn(row.dataValues, 'statut') && !(SEASON_SCHEDULE_STATUSES as readonly string[]).includes(row.statut)) {
    throw new TypeError(`statut de programmation invalide${where} : ${String(row.statut)}`);
  }
  if (Object.hasOwn(row.dataValues, 'failure_reason') && row.failure_reason !== null && row.failure_reason !== undefined
    && !(SEASON_SCHEDULE_FAILURES as readonly string[]).includes(row.failure_reason)) {
    throw new TypeError(`raison d'échec de programmation invalide${where} : ${String(row.failure_reason)}`);
  }
}
SeasonSchedule.addHook('beforeSave', row => {
  if (!(row instanceof SeasonSchedule)) return;
  assertSeasonSchedule(row, '');
  if (Object.hasOwn(row.dataValues, 'season_config')) assertPersistedSeasonConfig(row.season_config);
});
// `season_config` is deliberately NOT validated on read: the tick must mark a corrupted row `INVALID_CONFIG` (CFG-01)
// instead of crashing, so readers validate it explicitly with resolveSeasonConfig.
SeasonSchedule.addHook('afterFind', result => {
  for (const row of Array.isArray(result) ? result : [result]) {
    if (row instanceof SeasonSchedule) assertSeasonSchedule(row, ' en base');
  }
});

function assertBoardDuel(row: BoardDuel, where: string): void {
  if (Object.hasOwn(row.dataValues, 'status') && !(BOARD_DUEL_STATUSES as readonly string[]).includes(row.status)) {
    throw new TypeError(`status de duel invalide${where} : ${String(row.status)}`);
  }
  if (Object.hasOwn(row.dataValues, 'minigame_id') && !(BOARD_DUEL_MINIGAMES as readonly string[]).includes(row.minigame_id)) {
    throw new TypeError(`mini-jeu de duel invalide${where} : ${String(row.minigame_id)}`);
  }
  if (Object.hasOwn(row.dataValues, 'stake')) integer(row.stake, 'board_duels.stake', 1);
  if (Object.hasOwn(row.dataValues, 'pot')) integer(row.pot, 'board_duels.pot', 0);
  if (Object.hasOwn(row.dataValues, 'challenger_id') && Object.hasOwn(row.dataValues, 'opponent_id') && row.challenger_id === row.opponent_id) {
    throw new TypeError(`duel contre soi-même${where}`);
  }
}
BoardDuel.addHook('beforeSave', row => {
  if (row instanceof BoardDuel) assertBoardDuel(row, '');
});
BoardDuel.addHook('afterFind', result => {
  for (const row of Array.isArray(result) ? result : [result]) {
    if (row instanceof BoardDuel) assertBoardDuel(row, ' en base');
  }
});

function assertQuizQuestionIds(raw: unknown): void {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TypeError('question_ids doit être un tableau non vide.');
  }
  for (const id of raw) {
    integer(id, 'question_ids[]', 1);
  }
}

QuizSession.addHook('beforeCreate', row => {
  if (!(row instanceof QuizSession)) return;
  if (!(QUIZ_SESSION_CONTEXT_TYPES as readonly string[]).includes(row.context_type)) {
    throw new TypeError(`context_type de session quiz invalide : ${String(row.context_type)}`);
  }
  if (!(QUIZ_SESSION_STATUSES as readonly string[]).includes(row.status)) {
    throw new TypeError(`status de session quiz invalide : ${String(row.status)}`);
  }
  assertQuizQuestionIds(row.question_ids);
  record(row.config_snapshot, 'config_snapshot');
});
QuizSession.addHook('afterFind', result => {
  for (const row of Array.isArray(result) ? result : [result]) {
    if (!(row instanceof QuizSession)) continue;
    if (Object.hasOwn(row.dataValues, 'context_type') && !(QUIZ_SESSION_CONTEXT_TYPES as readonly string[]).includes(row.context_type)) {
      throw new TypeError(`context_type de session quiz invalide en base : ${String(row.context_type)}`);
    }
    if (Object.hasOwn(row.dataValues, 'status') && !(QUIZ_SESSION_STATUSES as readonly string[]).includes(row.status)) {
      throw new TypeError(`status de session quiz invalide en base : ${String(row.status)}`);
    }
    if (Object.hasOwn(row.dataValues, 'question_ids')) assertQuizQuestionIds(row.question_ids);
    if (Object.hasOwn(row.dataValues, 'config_snapshot')) record(row.config_snapshot, 'config_snapshot');
  }
});

QuizRun.addHook('afterFind', result => {
  for (const row of Array.isArray(result) ? result : [result]) {
    if (!(row instanceof QuizRun)) continue;
    if (Object.hasOwn(row.dataValues, 'answers')) {
      if (!Array.isArray(row.answers)) throw new TypeError('quiz_runs.answers doit être un tableau.');
      for (const entry of row.answers) {
        record(entry, 'quiz_runs.answers[]');
      }
    }
  }
});

