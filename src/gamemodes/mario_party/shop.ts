import { Transaction } from 'sequelize';
import { Joueur } from '../../db/models';
import {
  DEFAULT_SEASON_CONFIG,
  ResolvedItem,
  SeasonConfig,
  resolveItemById,
  resolveItemByKey,
} from '../../domain/season-config';
import { GameRuleError, Item, Random, pick } from '../../domain/types';
import { ITEMS, itemByKey } from './items';

export const TIERS: Record<1 | 2 | 3, string[]> = {
  1: ['CHAMPIGNON', 'PIEGE_PIECES'],
  2: ['TUYAU', 'DE_PIPE', 'DOUBLE_DE', 'CLE'],
  3: ['MIROIR', 'SIFFLET'],
};
export const SUNDAY_ITEMS = ['DE_TRIPLE', 'TUYAU_DORE', 'PIEGE_ETOILE', 'PACK_PROMO_1', 'PACK_PROMO_2'];

export function itemById(id: string, seasonConfig: SeasonConfig = DEFAULT_SEASON_CONFIG): Item | undefined {
  return resolveItemById(id, seasonConfig);
}

function tierFor(roll: number, tier1: number, tier2: number): 1 | 2 | 3 {
  // Same floating-point sums as the historical thresholds (0.6 + 0.3 is not exactly 0.9).
  return roll < tier1 ? 1 : roll < tier1 + tier2 ? 2 : 3;
}

function buildNormalTiers(seasonConfig: SeasonConfig): { tiers: Record<1 | 2 | 3, string[]>; all: string[] } {
  const knownTierKeys = new Set([...TIERS[1], ...TIERS[2], ...TIERS[3]]);
  const isEnabledNormal = (key: string) => {
    const resolved = resolveItemByKey(key, seasonConfig);
    return resolved.enabled && !resolved.sundayOnly && !resolved.dropOnly;
  };
  const t1 = TIERS[1].filter(isEnabledNormal);
  const t2 = TIERS[2].filter(isEnabledNormal);
  const extraNormal = Object.keys(ITEMS).filter(key => !knownTierKeys.has(key) && isEnabledNormal(key));
  const t3 = [...TIERS[3].filter(isEnabledNormal), ...extraNormal];
  return { tiers: { 1: t1, 2: t2, 3: t3 }, all: [...t1, ...t2, ...t3] };
}

function buildSundayPool(seasonConfig: SeasonConfig): string[] {
  const knownSunday = new Set(SUNDAY_ITEMS);
  const isEnabledSunday = (key: string) => {
    const resolved = resolveItemByKey(key, seasonConfig);
    return resolved.enabled && resolved.sundayOnly && !resolved.dropOnly;
  };
  const base = SUNDAY_ITEMS.filter(isEnabledSunday);
  const extra = Object.keys(ITEMS).filter(key => !knownSunday.has(key) && isEnabledSunday(key));
  return [...base, ...extra];
}

/**
 * Today's offer is drawn once per player and kept until the 17h reset. Saved by the caller.
 * `includeBlackMarket` (Dernière Ligne Droite) adds the enabled black market items to the rare tier of a normal day.
 */
export async function prepareShop(
  joueur: Joueur,
  transaction: Transaction,
  random: Random,
  isSunday: boolean,
  seasonConfig: SeasonConfig = DEFAULT_SEASON_CONFIG,
  includeBlackMarket = false,
): Promise<Item[]> {
  if (joueur.boutique_du_jour.length) {
    return joueur.boutique_du_jour
      .map(id => resolveItemById(id, seasonConfig))
      .filter((item): item is ResolvedItem => !!item && item.enabled);
  }
  const sundayPool = isSunday ? buildSundayPool(seasonConfig) : [];
  const normal = isSunday ? { tiers: { 1: [], 2: [], 3: [] } as Record<1 | 2 | 3, string[]>, all: [] as string[] } : buildNormalTiers(seasonConfig);
  if (!isSunday && includeBlackMarket) {
    const extras = buildSundayPool(seasonConfig).filter(key => !normal.all.includes(key));
    normal.tiers[3] = [...normal.tiers[3], ...extras];
    normal.all = [...normal.all, ...extras];
  }
  const eligible = isSunday ? sundayPool : normal.all;
  if (!eligible.length) {
    joueur.boutique_du_jour = [];
    return [];
  }
  const ranking = await Joueur.findAll({ order: [['etoiles', 'DESC'], ['pieces', 'DESC']], transaction });
  const lowerHalf = ranking.findIndex(j => j.discord_id === joueur.discord_id) >= Math.floor(ranking.length / 2);
  // Players in the lower half of the ranking see rare items more often.
  const [tier1, tier2] = lowerHalf ? [0.45, 0.30] : [0.60, 0.30];
  const offer: Item[] = [];
  for (let slot = 0; slot < 3; slot++) {
    // The tier is drawn once per slot; a duplicate only redraws the item inside that tier.
    let pool: string[];
    if (isSunday) {
      pool = sundayPool;
    } else {
      const tierPool = normal.tiers[tierFor(random(), tier1, tier2)];
      pool = tierPool.length ? tierPool : normal.all;
    }
    let item: Item;
    let attempts = 0;
    do {
      item = resolveItemByKey(pick(random, pool), seasonConfig);
      attempts++;
    } while (offer.some(o => o.id === item.id) && attempts < 5);
    offer.push(item);
  }
  joueur.boutique_du_jour = offer.map(item => item.id);
  return offer;
}

export type Purchase = { kind: 'bought'; item: Item; droppedItem?: string } | { kind: 'needs_replacement'; item: Item };

/** Validate and apply a purchase on the loaded player. Saved by the caller inside its transaction. */
export function applyPurchase(
  joueur: Joueur,
  itemId: string,
  replaceIndex?: number,
  seasonConfig: SeasonConfig = DEFAULT_SEASON_CONFIG,
): Purchase {
  const item = resolveItemById(itemId, seasonConfig);
  if (!item || !item.enabled || !joueur.boutique_du_jour.includes(itemId)) {
    throw new GameRuleError('STALE_SHOP', "Cet objet n'est plus proposé dans ta boutique.");
  }
  if (!Array.isArray(joueur.inventaire) || !joueur.inventaire.every(value => typeof value === 'string')) {
    throw new GameRuleError('INVENTORY', 'Inventaire invalide.');
  }
  if (joueur.pieces < item.price) throw new GameRuleError('FUNDS', "Tu n'as pas assez de pièces.");
  const additions = item.isPack ? (item.contents ?? []).map(key => itemByKey(key).name) : [item.name];
  const inventory = [...joueur.inventaire];
  const inventoryLimit = seasonConfig.economy.inventoryLimit;
  let droppedItem: string | undefined;
  if (replaceIndex !== undefined) {
    if (item.isPack || !Number.isInteger(replaceIndex) || replaceIndex < 0 || replaceIndex >= inventory.length) {
      throw new GameRuleError('SLOT', "L'objet à remplacer n'existe plus.");
    }
    // The purchase takes the dropped item's slot: slot order matters for random item losses.
    droppedItem = inventory.splice(replaceIndex, 1, item.name)[0];
  } else if (inventory.length + additions.length > inventoryLimit) {
    if (!item.isPack) return { kind: 'needs_replacement', item };
    throw new GameRuleError('FULL', `Ton inventaire est trop plein (il te faut ${additions.length} place(s) libre(s)).`);
  } else inventory.push(...additions);
  joueur.pieces -= item.price;
  joueur.inventaire = inventory;
  joueur.boutique_du_jour = joueur.boutique_du_jour.filter(id => id !== itemId);
  return { kind: 'bought', item, droppedItem };
}
