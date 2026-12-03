import { Transaction } from 'sequelize';
import { Joueur, Plateau } from '../../db/models';
import { SeasonConfig, homestretchThreshold, resolveEnabledStandardItems } from '../../domain/season-config';
import { Random, pick } from '../../domain/types';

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
  };
  recipients: HomestretchRecipient[];
}

const MARKER_KEY = 'homestretch_announced_tour';

/** Active players sharing the worst (étoiles, pièces) score; nobody when fewer than two active players. */
function lastPlacePlayers(players: Joueur[]): Joueur[] {
  const active = players.filter(j => !j.est_fantome);
  if (active.length < 2) return [];
  const worst = active.reduce((min, j) => (j.etoiles < min.etoiles || (j.etoiles === min.etoiles && j.pieces < min.pieces) ? j : min));
  return active.filter(j => j.etoiles === worst.etoiles && j.pieces === worst.pieces);
}

/**
 * Enter the Dernière Ligne Droite once per season, inside the caller's turn-transition transaction, right after
 * `plateau.tour` was incremented. Idempotent through `plateau.mode_data.homestretch_announced_tour` (reset by
 * startSeason) and late-tolerant: a threshold skipped by `/admin tour` is entered at the next transition.
 * Writes the boosted players; the caller saves `plateau`.
 */
export async function enterHomestretchIfDue(
  plateau: Plateau,
  players: Joueur[],
  cfg: SeasonConfig,
  random: Random,
  transaction: Transaction,
): Promise<HomestretchEntry | null> {
  if (plateau.game_mode !== 'mario_party') return null;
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
    },
    recipients,
  };
}

/** Public announcement listing only the enabled effects. `nameOf` resolves a Discord id to a display name. */
export function formatHomestretchAnnouncement(entry: HomestretchEntry, nameOf: (discordId: string) => string): string {
  const remaining = entry.maxTours - entry.tour + 1;
  const lines = [
    '🏁 **DERNIÈRE LIGNE DROITE !** 🏁',
    `Nous entrons dans les **${entry.turns} derniers tours** de la saison (tour ${entry.tour}/${entry.maxTours}, encore ${remaining} tour(s) à jouer). Tout peut encore basculer !`,
  ];
  const { doubleBlueRed, lastPlaceBonus, blackMarketShop } = entry.effects;
  if (doubleBlueRed) lines.push(`🔵🔴 Les cases Bleues et Rouges sont doublées : **+${doubleBlueRed.blue}** / **-${doubleBlueRed.red}** pièces.`);
  if (blackMarketShop) lines.push('🛍️ Les objets du **Marché Noir** rejoignent les boutiques jusqu’à la fin de la saison.');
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
