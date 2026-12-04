import { FindOptions, Transaction } from 'sequelize';
import { Joueur, Plateau } from '../../db/models';
import { at, pick, Random } from '../../domain/types';
import {
  EVENT_SPACE_TYPE, EventSpaceEffect, SeasonConfig, isHomestretchTurn, resolveEnabledStandardItems, resolveEventSpacePool,
} from '../../domain/season-config';
import { LandingEvent } from './events';

export { EVENT_SPACE_TYPE };

export interface EventSpaceInput {
  joueur: Joueur;
  plateau: Plateau;
  actor: { id: string; username: string };
  seasonConfig: SeasonConfig;
  random: Random;
  chooseStar: (current: number, transaction: Transaction) => Promise<number>;
  /** Loads every player, reusing the active player's instance so unsaved landing rewards are kept. */
  loadPlayers: (options?: FindOptions) => Promise<Joueur[]>;
}

const STEAL_AMOUNT = 5;
const LOTTERY_AMOUNT = 20;
type CoinEffectId = Extract<EventSpaceEffect['id'], 'coins_5' | 'coins_10' | 'coins_15' | 'jackpot_30' | 'lose_5' | 'lose_10'>;
const COIN_DELTAS: Record<CoinEffectId, number> = {
  coins_5: 5, coins_10: 10, coins_15: 15, jackpot_30: 30, lose_5: -5, lose_10: -10,
};

/**
 * Spin the `Événement` roulette (#75) inside the landing transaction: draw one effect from the active pool
 * and apply it. Multi-player effects only involve active (non-ghost) players. The caller saves `joueur`.
 * A positive / negative effect feeds the Chance / Malchance bonus-star stats only when it actually applies;
 * chaotic effects feed neither.
 */
export async function applyEventSpace(input: EventSpaceInput, transaction: Transaction): Promise<LandingEvent[]> {
  const { joueur, plateau, actor, seasonConfig, random, chooseStar, loadPlayers } = input;
  const actorName = actor.username;
  const homestretch = isHomestretchTurn(seasonConfig, plateau.tour);
  const pool = resolveEventSpacePool(seasonConfig, homestretch);
  if (pool.length === 0) return [{ kind: 'event_space_neutral', actorName }];

  const effect = pick(random, pool);
  const events: LandingEvent[] = [{
    kind: 'event_space_roll', actorName, effectId: effect.id, label: effect.label, homestretch: effect.tier === 'homestretch',
  }];
  const countApplied = () => {
    if (effect.category === 'positive') joueur.stat_cases_chance = (joueur.stat_cases_chance || 0) + 1;
    if (effect.category === 'negative') joueur.stat_cases_malchance = (joueur.stat_cases_malchance || 0) + 1;
  };

  const activePlayers = async () => (await loadPlayers()).filter(p => !p.est_fantome);
  const activeOthers = async () => (await activePlayers()).filter(p => p.discord_id !== joueur.discord_id);

  switch (effect.id) {
    case 'coins_5': case 'coins_10': case 'coins_15': case 'jackpot_30': case 'lose_5': case 'lose_10': {
      const before = joueur.pieces;
      joueur.pieces = Math.max(0, before + COIN_DELTAS[effect.id]);
      const delta = joueur.pieces - before;
      if (delta !== 0) countApplied();
      events.push({ kind: 'event_space_coins', actorName, delta, playerCoins: joueur.pieces });
      break;
    }
    case 'random_item': {
      const standardItems = resolveEnabledStandardItems(seasonConfig);
      if (standardItems.length === 0) {
        events.push({ kind: 'event_space_item_unavailable', actorName });
      } else if (joueur.inventaire.length >= seasonConfig.economy.inventoryLimit) {
        events.push({ kind: 'event_space_item_full', actorName });
      } else {
        const item = pick(random, standardItems);
        joueur.inventaire = [...joueur.inventaire, item.name];
        countApplied();
        events.push({ kind: 'event_space_item', actorName, item: item.name });
      }
      break;
    }
    case 'lose_item': {
      if (joueur.inventaire.length > 0) {
        const inv = [...joueur.inventaire];
        const removed = at(inv.splice(Math.floor(random() * inv.length), 1), 0);
        joueur.inventaire = inv;
        countApplied();
        events.push({ kind: 'event_space_item_lost', actorName, item: removed });
      } else {
        events.push({ kind: 'event_space_item_none', actorName });
      }
      break;
    }
    case 'limited_die':
      // Already limited: the announcement still holds, but nothing new happened to count.
      if (!joueur.de_limite) countApplied();
      joueur.de_limite = true;
      events.push({ kind: 'event_space_die', actorName });
      break;
    case 'steal_5': {
      const targets = (await activeOthers()).filter(p => p.pieces > 0);
      if (targets.length === 0) { events.push({ kind: 'event_space_no_target', actorName }); break; }
      const target = pick(random, targets);
      const amount = Math.min(STEAL_AMOUNT, target.pieces);
      target.pieces -= amount;
      joueur.pieces += amount;
      await target.save({ transaction });
      countApplied();
      events.push({ kind: 'event_space_steal', actorName, amount, targetId: target.discord_id, playerCoins: joueur.pieces, targetCoins: target.pieces });
      break;
    }
    case 'swap_positions': {
      const targets = await activeOthers();
      if (targets.length === 0) { events.push({ kind: 'event_space_no_target', actorName }); break; }
      const target = pick(random, targets);
      [joueur.position, target.position] = [target.position, joueur.position];
      await target.save({ transaction });
      events.push({ kind: 'event_space_positions', actorName, targetId: target.discord_id });
      break;
    }
    case 'shooting_star': {
      plateau.position_etoile = await chooseStar(plateau.position_etoile, transaction);
      await plateau.save({ transaction });
      events.push({ kind: 'event_space_star', position: plateau.position_etoile });
      break;
    }
    case 'lottery': {
      const players = await activePlayers();
      if (players.length === 0) { events.push({ kind: 'event_space_no_target', actorName }); break; }
      const winner = pick(random, players);
      winner.pieces += LOTTERY_AMOUNT;
      if (winner !== joueur) await winner.save({ transaction });
      events.push({ kind: 'event_space_lottery', targetId: winner.discord_id, targetCoins: winner.pieces });
      break;
    }
    case 'revolution': {
      const players = await activePlayers();
      if (players.length === 0) { events.push({ kind: 'event_space_no_target', actorName }); break; }
      // Floor of the even split: the remainder is dropped, as in Bowser's revolution.
      const share = Math.floor(players.reduce((sum, p) => sum + p.pieces, 0) / players.length);
      for (const p of players) {
        p.pieces = share;
        if (p !== joueur) await p.save({ transaction });
      }
      events.push({ kind: 'event_space_revolution', share });
      break;
    }
    case 'gift_to_last': {
      const ranked = (await activePlayers())
        .sort((a, b) => a.etoiles - b.etoiles || a.pieces - b.pieces || a.discord_id.localeCompare(b.discord_id));
      const last = ranked[0];
      if (!last || last === joueur) { events.push({ kind: 'event_space_already_last', actorName }); break; }
      const amount = Math.floor(joueur.pieces / 2);
      if (amount === 0) { events.push({ kind: 'event_space_gift_empty', actorName }); break; }
      joueur.pieces -= amount;
      last.pieces += amount;
      await last.save({ transaction });
      countApplied();
      events.push({ kind: 'event_space_gift', actorName, amount, targetId: last.discord_id, playerCoins: joueur.pieces, targetCoins: last.pieces });
      break;
    }
    case 'swap_coins': {
      const targets = await activeOthers();
      if (targets.length === 0) { events.push({ kind: 'event_space_no_target', actorName }); break; }
      const target = pick(random, targets);
      [joueur.pieces, target.pieces] = [target.pieces, joueur.pieces];
      await target.save({ transaction });
      events.push({ kind: 'event_space_swap_coins', actorName, targetId: target.discord_id, playerCoins: joueur.pieces, targetCoins: target.pieces });
      break;
    }
    case 'swap_stars': {
      const targets = await activeOthers();
      if (targets.length === 0) { events.push({ kind: 'event_space_no_target', actorName }); break; }
      const target = pick(random, targets);
      [joueur.etoiles, target.etoiles] = [target.etoiles, joueur.etoiles];
      await target.save({ transaction });
      events.push({ kind: 'event_space_swap_stars', actorName, targetId: target.discord_id, playerStars: joueur.etoiles, targetStars: target.etoiles });
      break;
    }
    case 'lose_star':
      if (joueur.etoiles > 0) {
        joueur.etoiles -= 1;
        countApplied();
        events.push({ kind: 'event_space_star_lost', actorName, playerStars: joueur.etoiles });
      } else {
        events.push({ kind: 'event_space_no_star', actorName });
      }
      break;
  }
  return events;
}
