import type { EventSpaceEffectId } from '../../domain/season-config';

/** Facts captured at the instant of each effect, before subsequent mutations. */
export type LandingEvent =
  | { kind: 'hidden_star'; actorId: string }
  | { kind: 'hidden_twenty'; actorId: string }
  | { kind: 'hidden_ten'; actorId: string }
  | { kind: 'hidden_five'; actorId: string }
  | { kind: 'coin_trap_transfer'; actorName: string; amount: number; playerCoins: number; ownerId: string; ownerCoins: number }
  | { kind: 'coin_trap_loss'; actorName: string; amount: number; playerCoins: number }
  | { kind: 'star_trap_transfer'; actorName: string; playerStars: number; ownerId: string; ownerStars: number }
  | { kind: 'star_trap_loss'; actorName: string; playerStars: number }
  | { kind: 'star_trap_empty'; actorName: string }
  | { kind: 'blue_coins'; actorName: string; amount: number; playerCoins: number }
  | { kind: 'blue_special_die'; actorName: string; item: string }
  | { kind: 'red_coins'; actorName: string; amount: number; playerCoins: number }
  | { kind: 'chance_coins'; actorName: string; amount: number; playerCoins: number }
  | { kind: 'chance_item'; actorName: string; item: string }
  | { kind: 'chance_full'; actorName: string }
  | { kind: 'chance_steal'; actorName: string; amount: number; targetId: string; playerCoins: number; targetCoins: number }
  | { kind: 'chance_no_target'; actorName: string }
  | { kind: 'chance_fill' }
  | { kind: 'unlucky_coins'; actorName: string; amount: number; playerCoins: number }
  | { kind: 'unlucky_item'; actorName: string; item: string }
  | { kind: 'unlucky_empty'; actorName: string }
  | { kind: 'unlucky_die' }
  | { kind: 'unlucky_bowser'; actorName: string }
  | { kind: 'bowser_half'; actorName: string; playerCoins: number }
  | { kind: 'bowser_star'; actorName: string; playerStars: number }
  | { kind: 'bowser_redistribute'; share: number }
  | { kind: 'bowser_inventory' }
  | { kind: 'bowser_gift'; actorName: string; amount: number; targetId: string; playerCoins: number; targetCoins: number }
  | { kind: 'bowser_last'; actorName: string }
  | { kind: 'fate_positions'; actorName: string; targetId: string }
  | { kind: 'fate_no_positions'; actorName: string }
  | { kind: 'fate_lottery'; targetId: string; targetCoins: number }
  | { kind: 'fate_star'; position: number }
  | { kind: 'fate_steal'; thiefId: string; amount: number; victimId: string; thiefCoins: number; victimCoins: number }
  | { kind: 'fate_no_steal' }
  | { kind: 'fate_duel'; targetId: string; actorName: string; playerRoll: number; targetRoll: number }
  | { kind: 'duel_win'; actorName: string; amount: number; playerCoins: number; targetId: string; targetCoins: number }
  | { kind: 'duel_loss'; targetId: string; amount: number; targetCoins: number; actorName: string; playerCoins: number }
  | { kind: 'duel_tie' }
  | { kind: 'duel_no_target' }
  | { kind: 'fate_gift'; actorName: string; amount: number; targetId: string; playerCoins: number; targetCoins: number }
  | { kind: 'fate_no_gift' }
  | { kind: 'fate_coins'; actorName: string; targetId: string; playerCoins: number; targetCoins: number }
  | { kind: 'fate_no_coins' }
  | { kind: 'fate_stars'; actorName: string; targetId: string; playerStars: number; targetStars: number }
  | { kind: 'fate_no_stars' }
  | { kind: 'duel_space'; actorName: string }
  // Case Événement (#75): roulette header, then the drawn effect.
  | { kind: 'event_space_neutral'; actorName: string }
  | { kind: 'event_space_roll'; actorName: string; effectId: EventSpaceEffectId; label: string; homestretch: boolean }
  | { kind: 'event_space_coins'; actorName: string; delta: number; playerCoins: number }
  | { kind: 'event_space_item'; actorName: string; item: string }
  | { kind: 'event_space_item_full'; actorName: string }
  | { kind: 'event_space_item_unavailable'; actorName: string }
  | { kind: 'event_space_item_lost'; actorName: string; item: string }
  | { kind: 'event_space_item_none'; actorName: string }
  | { kind: 'event_space_die'; actorName: string }
  | { kind: 'event_space_steal'; actorName: string; amount: number; targetId: string; playerCoins: number; targetCoins: number }
  | { kind: 'event_space_no_target'; actorName: string }
  | { kind: 'event_space_positions'; actorName: string; targetId: string }
  | { kind: 'event_space_star'; position: number }
  | { kind: 'event_space_lottery'; targetId: string; targetCoins: number }
  | { kind: 'event_space_revolution'; share: number }
  | { kind: 'event_space_gift'; actorName: string; amount: number; targetId: string; playerCoins: number; targetCoins: number }
  | { kind: 'event_space_already_last'; actorName: string }
  | { kind: 'event_space_gift_empty'; actorName: string }
  | { kind: 'event_space_swap_coins'; actorName: string; targetId: string; playerCoins: number; targetCoins: number }
  | { kind: 'event_space_swap_stars'; actorName: string; targetId: string; playerStars: number; targetStars: number }
  | { kind: 'event_space_star_lost'; actorName: string; playerStars: number }
  | { kind: 'event_space_no_star'; actorName: string };
