import { ITEMS } from './items';
import { MarioBonusDie } from './types';

export const SPECIAL_DICE_FACES = {
  de_0_1_2: [0, 1, 2],
  de_4_5_6: [4, 5, 6],
  de_pair: [2, 4, 6, 8, 10],
  de_impair: [1, 3, 5, 7, 9],
} as const;

export type SpecialDieType = keyof typeof SPECIAL_DICE_FACES;

export function isSpecialDieType(value: string): value is SpecialDieType {
  return Object.hasOwn(SPECIAL_DICE_FACES, value);
}

export const SPECIAL_DIE_LABELS: Record<SpecialDieType, string> = {
  de_0_1_2: ITEMS.DE_0_1_2!.name,
  de_4_5_6: ITEMS.DE_4_5_6!.name,
  de_pair: ITEMS.DE_PAIR!.name,
  de_impair: ITEMS.DE_IMPAIR!.name,
};

export const ACTIVE_DIE_LABELS: Record<string, string> = {
  double: `${ITEMS.DOUBLE_DE!.name} (2-20)`,
  triple: `${ITEMS.DE_TRIPLE!.name} (3-30)`,
  de_0_1_2: `${SPECIAL_DIE_LABELS.de_0_1_2} ({0, 1, 2})`,
  de_4_5_6: `${SPECIAL_DIE_LABELS.de_4_5_6} ({4, 5, 6})`,
  de_pair: `${SPECIAL_DIE_LABELS.de_pair} ({2, 4, 6, 8, 10})`,
  de_impair: `${SPECIAL_DIE_LABELS.de_impair} ({1, 3, 5, 7, 9})`,
};

export const MARIO_BONUS_DIE_META: Record<MarioBonusDie, { label: string; icon: string; max: number }> = {
  gold: { label: "Dé d'Or", icon: '✨', max: 10 },
  silver: { label: "Dé d'Argent", icon: '🥈', max: 6 },
  bronze: { label: 'Dé de Bronze', icon: '🥉', max: 3 },
};

export function isMarioBonusDie(value: unknown): value is MarioBonusDie {
  return value === 'gold' || value === 'silver' || value === 'bronze';
}

export function marioBonusDieLabel(die: MarioBonusDie): string {
  const meta = MARIO_BONUS_DIE_META[die];
  return `${meta.label} ${meta.icon} (1-${meta.max})`;
}
