import { BoardCase, GameRuleError, MarioBonusDie, Random, at, pick, randomInt } from '../../domain/types';

export type MarioStop = 'etoile' | 'boutique' | 'boo' | 'intersection';

export const KEY_ITEM_NAME = '🔑 Clé';
export const BLUE_SPECIAL_DIE_DROP_CHANCE = 0.15;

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

export const MARIO_BONUS_DIE_META: Record<MarioBonusDie, { label: string; icon: string; max: number }> = {
  gold: { label: "Dé d'Or", icon: '✨', max: 10 },
  silver: { label: "Dé d'Argent", icon: '🥈', max: 6 },
  bronze: { label: 'Dé de Bronze', icon: '🥉', max: 3 },
};

export function findCase(cases: BoardCase[], id: number): BoardCase {
  const found = cases.find(c => c.id === id);
  if (!found) throw new GameRuleError('BOARD', `Case ${id} absente du plateau.`);
  return found;
}

export interface WalkInput {
  cases: BoardCase[]; position: number; remaining: number; star: number;
  /** Stop already handled on the current case: its choice must not be offered again. */
  resume: MarioStop | null;
  direction: number | null;
  shopOpen: boolean;
}
export interface WalkResult { position: number; remaining: number; stop: MarioStop | null }

/** Move step by step until the dice are spent or a case requires a decision. */
export function walk(input: WalkInput): WalkResult {
  let { position, remaining } = input;
  let resume = input.resume;
  while (remaining > 0) {
    const current = findCase(input.cases, position);
    let next = at(current.next, 0);
    if (current.next.length > 1) {
      if (resume !== 'intersection') return { position, remaining, stop: 'intersection' };
      next = input.direction ?? at(current.next, 0);
      if (!current.next.includes(next)) throw new GameRuleError('DIRECTION', `La direction ${next} ne part pas de la case ${position}.`);
    }
    resume = null;
    position = next;
    remaining -= 1;
    const reached = findCase(input.cases, position);
    if (reached.id === input.star) return { position, remaining, stop: 'etoile' };
    if (reached.type === 'Boutique' && input.shopOpen) return { position, remaining, stop: 'boutique' };
    if (reached.type === 'Boo') return { position, remaining, stop: 'boo' };
  }
  return { position, remaining, stop: null };
}

export interface DiceState { type_de: string; de_pipe_valeur: number; de_limite: boolean; bonus_prochain_lancer: number }
export interface TurnDiceState extends DiceState { de_bonus_enigme?: MarioBonusDie | null }
export interface TurnRollBreakdown {
  total: number;
  baseRoll: number;
  bonusRoll: number;
  bonusDie: MarioBonusDie | null;
  mushroomBonus: number;
  limited: boolean;
  baseDieType: string;
}

function rollBaseDie(state: DiceState, random: Random): number {
  if (state.type_de === 'double') return randomInt(random, 2, 20);
  if (state.type_de === 'triple') return randomInt(random, 3, 30);
  if (state.type_de === 'pipe') return state.de_pipe_valeur;
  if (isSpecialDieType(state.type_de)) return pick(random, SPECIAL_DICE_FACES[state.type_de]);
  return randomInt(random, 1, 10);
}

/** Roll the Mario Party enigma bonus die (Gold 1-10, Silver 1-6, Bronze 1-3). Does not draw random() when null. */
export function rollEnigmaBonusDie(bonus: MarioBonusDie | null | undefined, random: Random): number {
  if (!bonus) return 0;
  return randomInt(random, 1, MARIO_BONUS_DIE_META[bonus].max);
}

/** Roll for the turn with full breakdown (base die + optional enigma bonus die + mushroom) and reset one-shot modifiers. */
export function rollTurnDice(state: TurnDiceState, random: Random): TurnRollBreakdown & { state: Required<TurnDiceState> } {
  let baseRoll = rollBaseDie(state, random);
  if (state.de_limite) baseRoll = Math.min(baseRoll, 3);
  const bonusDie: MarioBonusDie | null = state.de_bonus_enigme ?? null;
  const bonusRoll = rollEnigmaBonusDie(bonusDie, random);
  const mushroomBonus = Math.max(0, state.bonus_prochain_lancer);
  const total = baseRoll + bonusRoll + mushroomBonus;
  return {
    total,
    baseRoll,
    bonusRoll,
    bonusDie,
    mushroomBonus,
    limited: state.de_limite,
    baseDieType: state.type_de,
    state: {
      type_de: 'normal',
      de_pipe_valeur: state.de_pipe_valeur,
      de_limite: false,
      bonus_prochain_lancer: 0,
      de_bonus_enigme: null,
    },
  };
}

/** Roll for the turn. Every one-shot modifier (dice item, limit, mushroom) is consumed. Preserves legacy return shape. */
export function rollDice(state: DiceState, random: Random): { value: number; state: DiceState } {
  let value = rollBaseDie(state, random);
  if (state.de_limite) value = Math.min(value, 3);
  value += Math.max(0, state.bonus_prochain_lancer);
  return { value, state: { type_de: 'normal', de_pipe_valeur: state.de_pipe_valeur, de_limite: false, bonus_prochain_lancer: 0 } };
}


export function starCandidates(cases: BoardCase[], currentStar: number, occupied: number[]): number[] {
  const allowed = cases.filter(c => c.starEligible === true && c.id !== currentStar).map(c => c.id);
  const free = allowed.filter(id => !occupied.includes(id));
  return free.length ? free : allowed;
}
export function teleportCandidates(cases: BoardCase[]): number[] {
  return cases.filter(c => c.teleportEligible === true).map(c => c.id);
}
export function caseBefore(cases: BoardCase[], target: number): number {
  return cases.find(c => c.next.includes(target))?.id ?? 1;
}
