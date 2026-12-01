import { Transaction } from 'sequelize';
import { Joueur, Plateau, sequelize } from '../db/models';
import { GamePlanning, resolvePlanning } from '../domain/schedule';
import { GameRuleError } from '../domain/types';
import { withGameLock } from '../game/transaction';
import { getActiveMode } from '../gamemodes/registry';
import { isSaturdayClosed } from './season';

export type ReminderSettingKey = 'guess' | 'turn' | 'plateau';
export interface PlayerSettingsState {
  joueur: Joueur;
  planning: GamePlanning;
}

const REMINDER_COLUMNS: Record<ReminderSettingKey, 'auto_remind_guess' | 'auto_remind_turn' | 'auto_remind_plateau_open'> = {
  guess: 'auto_remind_guess',
  turn: 'auto_remind_turn',
  plateau: 'auto_remind_plateau_open',
};

function createSeasonPlayer(userId: string, plateau: Plateau, transaction: Transaction): Promise<Joueur> {
  const mode = getActiveMode(plateau);
  const canPlayNow = plateau.enigme_status !== 'active' && (!mode.hasShop || !isSaturdayClosed(plateau));
  return Joueur.create({
    discord_id: userId,
    a_le_droit_de_jouer: canPlayNow,
    mode_data: mode.getInitialPlayerData(plateau.game_variant),
  }, { transaction });
}

/** Load the menu state; registers the player only if a season is currently open. */
export async function loadGameMenu(userId: string) {
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    if (!plateau) throw new GameRuleError('CLOSED', "Aucune partie n'est configurée. Le Maître du Jeu doit lancer `/admin start`.");
    const mode = getActiveMode(plateau);
    let joueur = await Joueur.findByPk(userId, { transaction });
    if (!joueur && plateau.enigme_status !== 'season_ended') {
      joueur = await createSeasonPlayer(userId, plateau, transaction);
    }
    const players = await Joueur.findAll({ transaction });
    return { plateau, mode, joueur, players };
  }));
}

async function resolveSettingsPlayer(userId: string, plateau: Plateau | null, transaction: Transaction): Promise<Joueur> {
  const existing = await Joueur.findByPk(userId, { transaction });
  if (existing) return existing;
  if (!plateau || plateau.enigme_status === 'season_ended') {
    throw new GameRuleError('CLOSED', "Aucune saison n'est en cours. Utilise `/jouer` dès qu'une nouvelle partie commence.");
  }
  return createSeasonPlayer(userId, plateau, transaction);
}

/** Load player settings; registers the player only if a season is currently open. */
export async function loadSettings(userId: string): Promise<PlayerSettingsState> {
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    const joueur = await resolveSettingsPlayer(userId, plateau, transaction);
    return { joueur, planning: resolvePlanning(plateau) };
  }));
}

export async function toggleSetting(userId: string, key: ReminderSettingKey): Promise<PlayerSettingsState> {
  return withGameLock(userId, () => sequelize.transaction(async transaction => {
    const plateau = await Plateau.findByPk(1, { transaction });
    const joueur = await resolveSettingsPlayer(userId, plateau, transaction);
    const column = REMINDER_COLUMNS[key];
    joueur[column] = !joueur[column];
    await joueur.save({ transaction });
    return { joueur, planning: resolvePlanning(plateau) };
  }));
}

export async function getLeaderboard() {
  const plateau = await Plateau.findByPk(1);
  const mode = plateau ? getActiveMode(plateau) : null;
  const order: [string, 'DESC'][] = mode && !mode.hasStars ? [['position', 'DESC']] : [['etoiles', 'DESC'], ['pieces', 'DESC']];
  const players = await Joueur.findAll({ order });
  return { plateau, mode, players };
}
