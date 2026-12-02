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
