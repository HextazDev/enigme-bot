import { Transaction } from 'sequelize';
import { Joueur, Plateau } from '../../db/models';
import { SeasonConfig, homestretchThreshold, resolveEnabledStandardItems } from '../../domain/season-config';
import { compareStarScore } from '../../domain/ranking';
import { Random, pick } from '../../domain/types';
import { getActiveBoardCases } from '../registry';

export interface HomestretchRecipient {
  discordId: string;
  pieces: number;
  /** Item name granted, or null (option off, inventory full or no enabled standard item). */
  item: string | null;
}

/** Facts of the Dernière Ligne Droite entry, committed in the turn transition and announced after commit. */
export interface HomestretchEntry {
  tour: number;
  threshold: number;
  turns: number;
  maxTours: number;
  /** Only the effects enabled in SeasonConfig.homestretch (null / false when off). */
  effects: {
    doubleBlueRed: { blue: number; red: number } | null;
    lastPlaceBonus: { pieces: number; giveRandomItem: boolean } | null;
    blackMarketShop: boolean;
    sameSpaceDuel: boolean;
    /** Boosted stake of the `Duel` spaces, or null when this board has none. */
    duelSpaceStake: number | null;
  };
  recipients: HomestretchRecipient[];
}

const MARKER_KEY = 'homestretch_announced_tour';

/** Active players sharing the worst (étoiles, pièces) score; nobody when fewer than two active players. */
function lastPlacePlayers(players: Joueur[]): Joueur[] {
  const active = players.filter(j => !j.est_fantome);
  if (active.length < 2) return [];
  const worst = active.reduce((min, j) => (compareStarScore(j, min) > 0 ? j : min));
  return active.filter(j => compareStarScore(j, worst) === 0);
}

/**
 * Enter the Dernière Ligne Droite once per season, inside the caller's turn-transition transaction, right after
 * `plateau.tour` was incremented. Idempotent through `plateau.mode_data.homestretch_announced_tour` (reset by
 * startSeason) and late-tolerant: a threshold skipped by `/admin tour` is entered at the next transition.
 * Writes the boosted players; the caller saves `plateau`.
 *
 * `closesSeason`: the caller ends the season right after this transition (no-enigma or black market transition
 * reaching `maxTours`). Nothing is entered then: no turn is left to play and an unannounced boost would only
 * reshuffle the final ranking (AUD-GAME-01, HOME-05).
 */
export async function enterHomestretchIfDue(
  plateau: Plateau,
  players: Joueur[],
  cfg: SeasonConfig,
  random: Random,
  transaction: Transaction,
  closesSeason = false,
): Promise<HomestretchEntry | null> {
  if (plateau.game_mode !== 'mario_party' || closesSeason) return null;
  const threshold = homestretchThreshold(cfg);
  if (threshold === null || plateau.tour < threshold) return null;
  if (typeof plateau.mode_data[MARKER_KEY] === 'number') return null;

  const rules = cfg.homestretch;
  const recipients: HomestretchRecipient[] = [];
  if (rules.lastPlaceBonus.enabled) {
    const items = rules.lastPlaceBonus.giveRandomItem ? resolveEnabledStandardItems(cfg) : [];
    for (const joueur of lastPlacePlayers(players)) {
      joueur.pieces += rules.lastPlaceBonus.pieces;
      let item: string | null = null;
      if (items.length > 0 && joueur.inventaire.length < cfg.economy.inventoryLimit) {
        item = pick(random, items).name;
        joueur.inventaire = [...joueur.inventaire, item];
      }
      await joueur.save({ transaction });
      recipients.push({ discordId: joueur.discord_id, pieces: rules.lastPlaceBonus.pieces, item });
    }
  }
  plateau.mode_data = { ...plateau.mode_data, [MARKER_KEY]: plateau.tour };

  return {
    tour: plateau.tour,
    threshold,
    turns: cfg.season.maxTours - threshold + 1,
    maxTours: cfg.season.maxTours,
    effects: {
      doubleBlueRed: rules.doubleBlueRed ? { blue: cfg.economy.blueCoins * 2, red: cfg.economy.redCoins * 2 } : null,
      lastPlaceBonus: rules.lastPlaceBonus.enabled
        ? { pieces: rules.lastPlaceBonus.pieces, giveRandomItem: rules.lastPlaceBonus.giveRandomItem }
        : null,
      blackMarketShop: rules.blackMarketShop,
      sameSpaceDuel: rules.sameSpaceDuel,
      duelSpaceStake: getActiveBoardCases(plateau).some(c => c.type === 'Duel') ? cfg.duel.homestretchStake : null,
    },
    recipients,
  };
}

/** Public announcement listing only the enabled effects. `nameOf` resolves a Discord id to a display name. */
export function formatHomestretchAnnouncement(entry: HomestretchEntry, nameOf: (discordId: string) => string): string {
  // A late entry (threshold skipped by `/admin tour`) announces the turns actually left, not the configured duration.
  const remaining = entry.maxTours - entry.tour + 1;
  const span = remaining === 1 ? 'le **dernier tour**' : `les **${remaining} derniers tours**`;
  const late = entry.tour > entry.threshold ? `, commencée depuis le tour ${entry.threshold}` : '';
  const lines = [
    '🏁 **DERNIÈRE LIGNE DROITE !** 🏁',
    `Nous entrons dans ${span} de la saison (tour ${entry.tour}/${entry.maxTours}${late}). Tout peut encore basculer !`,
  ];
  const { doubleBlueRed, lastPlaceBonus, blackMarketShop, sameSpaceDuel, duelSpaceStake } = entry.effects;
  if (doubleBlueRed) lines.push(`🔵🔴 Les cases Bleues et Rouges sont doublées : **+${doubleBlueRed.blue}** / **-${doubleBlueRed.red}** pièces.`);
  if (blackMarketShop) lines.push('🛍️ Les objets du **Marché Noir** rejoignent les boutiques jusqu’à la fin de la saison.');
  if (sameSpaceDuel) lines.push('⚔️ Atterrir sur la case d’un autre joueur déclenche un **Duel 1v1** à mise libre !');
  if (duelSpaceStake !== null) lines.push(`⚔️ La mise des cases Duel passe à **${duelSpaceStake} pièces**.`);
  if (lastPlaceBonus) {
    if (entry.recipients.length) {
      const boosted = entry.recipients
        .map(r => `**${nameOf(r.discordId)}** (+${r.pieces} pièces${r.item ? ` et ${r.item}` : ''})`)
        .join(', ');
      lines.push(`🎁 Coup de pouce pour le(s) dernier(s) du classement : ${boosted}.`);
    } else {
      lines.push('🎁 Coup de pouce du dernier : aucun joueur éligible cette fois.');
    }
  }
  return lines.join('\n');
}
