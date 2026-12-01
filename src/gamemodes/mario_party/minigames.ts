import { ResolvedItem } from '../../domain/season-config';
import {
  ChestKind,
  MarioMinigamePending,
  PUSH_STAGE_POTS,
  PushYourLuckStage,
  Random,
  at,
  newToken,
  pick,
} from '../../domain/types';

export { PUSH_STAGE_POTS };

export const CHEST_TREASURE_COINS = 15;
export const CHEST_MODEST_COINS = 5;
export const CHEST_PENALTY_SMALL = 5;
export const CHEST_PENALTY_LARGE = 10;
export const CHEST_LARGE_PENALTY_THRESHOLD = 10;
export const CHANCE_MINIGAME_RATE = 0.5;

export const PUSH_STAGE_RATES: Record<PushYourLuckStage, number> = { 1: 0.7, 2: 0.4 };

export type ChestChoice = 0 | 1 | 2;

export interface ChestResolveInput {
  chests: readonly [ChestKind, ChestKind, ChestKind];
  choice: ChestChoice;
  playerCoins: number;
  inventoryLength: number;
  inventoryLimit: number;
  standardItems: readonly ResolvedItem[];
  random: Random;
}

export type ChestResolution =
  | {
    kind: 'tresor_coins';
    choice: ChestChoice;
    chests: readonly [ChestKind, ChestKind, ChestKind];
    coinsDelta: number;
    newCoins: number;
    fallbackFromFull: boolean;
  }
  | {
    kind: 'tresor_item';
    choice: ChestChoice;
    chests: readonly [ChestKind, ChestKind, ChestKind];
    itemName: string;
    coinsDelta: 0;
    newCoins: number;
  }
  | {
    kind: 'modeste';
    choice: ChestChoice;
    chests: readonly [ChestKind, ChestKind, ChestKind];
    coinsDelta: number;
    newCoins: number;
  }
  | {
    kind: 'malus';
    choice: ChestChoice;
    chests: readonly [ChestKind, ChestKind, ChestKind];
    coinsDelta: number;
    loss: number;
    newCoins: number;
  };

export type PushYourLuckResolution =
  | { status: 'secured'; stage: PushYourLuckStage; gained: number }
  | { status: 'advanced'; nextStage: 2; pot: 6 }
  | { status: 'jackpot'; stage: 3; gained: 15 }
  | { status: 'busted'; stage: PushYourLuckStage; lostPot: number; gained: 0 };

/** Verte always triggers a mini-game; Chance triggers one 50% of the time when enabled. */
export function shouldTriggerMinigame(caseType: string, miniGamesEnabled: boolean, random: Random): boolean {
  if (!miniGamesEnabled) return false;
  if (caseType === 'Verte') return true;
  if (caseType === 'Chance') return random() < CHANCE_MINIGAME_RATE;
  return false;
}

/** Fair Fisher-Yates permutation of the 3 chests. */
export function shuffleChests(random: Random): [ChestKind, ChestKind, ChestKind] {
  const items: ChestKind[] = ['tresor', 'modeste', 'malus'];
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const current = at(items, i);
    items[i] = at(items, j);
    items[j] = current;
  }
  return [at(items, 0), at(items, 1), at(items, 2)];
}

/** Pick one of the two interactive mini-games (50/50) and build its persisted pending state. */
export function createMinigamePending(caseId: number, random: Random): MarioMinigamePending {
  if (random() < 0.5) {
    return {
      type: 'coffres',
      case: caseId,
      chests: shuffleChests(random),
      token: newToken(random),
    };
  }
  return {
    type: 'stop_ou_encore',
    case: caseId,
    stage: 1,
    pot: PUSH_STAGE_POTS[1],
    token: newToken(random),
  };
}

/** Resolve the selected chest with floor-at-zero penalty and full-inventory jackpot fallback. */
export function resolveChestOutcome(input: ChestResolveInput): ChestResolution {
  const { chests, choice, playerCoins, inventoryLength, inventoryLimit, standardItems, random } = input;
  const kind = at(chests, choice);
  if (kind === 'tresor') {
    const wantsItem = random() < 0.5;
    if (wantsItem && standardItems.length > 0 && inventoryLength < inventoryLimit) {
      const item = pick(random, standardItems);
      return { kind: 'tresor_item', choice, chests, itemName: item.name, coinsDelta: 0, newCoins: playerCoins };
    }
    return {
      kind: 'tresor_coins',
      choice,
      chests,
      coinsDelta: CHEST_TREASURE_COINS,
      newCoins: playerCoins + CHEST_TREASURE_COINS,
      fallbackFromFull: wantsItem && inventoryLength >= inventoryLimit,
    };
  }
  if (kind === 'modeste') {
    return {
      kind: 'modeste',
      choice,
      chests,
      coinsDelta: CHEST_MODEST_COINS,
      newCoins: playerCoins + CHEST_MODEST_COINS,
    };
  }
  const penalty = playerCoins >= CHEST_LARGE_PENALTY_THRESHOLD ? CHEST_PENALTY_LARGE : CHEST_PENALTY_SMALL;
  const loss = Math.min(penalty, Math.max(0, playerCoins));
  return {
    kind: 'malus',
    choice,
    chests,
    coinsDelta: -loss,
    loss,
    newCoins: Math.max(0, playerCoins - loss),
  };
}

/** Resolve one decision in Push-Your-Luck (stage 1: 3p -> 6p at 70%; stage 2: 6p -> 15p at 40%). */
export function resolvePushYourLuckStep(
  stage: PushYourLuckStage,
  action: 'stop' | 'continue',
  random: Random,
): PushYourLuckResolution {
  const pot = PUSH_STAGE_POTS[stage];
  if (action === 'stop') {
    return { status: 'secured', stage, gained: pot };
  }
  const successRate = PUSH_STAGE_RATES[stage];
  if (random() < successRate) {
    if (stage === 1) return { status: 'advanced', nextStage: 2, pot: PUSH_STAGE_POTS[2] };
    return { status: 'jackpot', stage: 3, gained: PUSH_STAGE_POTS[3] };
  }
  return { status: 'busted', stage, lostPot: pot, gained: 0 };
}
