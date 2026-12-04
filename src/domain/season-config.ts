import { ITEMS } from './items';
import { GameRuleError, Item, JsonObject } from './types';
import { getSaturdayConfigValidator } from '../saturday/config-registry';

export type BuiltinSeasonPresetId = 'standard' | 'turbo' | 'chaos';
export type SeasonPresetId = BuiltinSeasonPresetId | 'custom';
export type BonusStarId = 'chance' | 'malchance' | 'voyageur' | 'paresseux' | 'genie' | 'acheteur';

export const BONUS_STAR_IDS: readonly BonusStarId[] = [
  'chance',
  'malchance',
  'voyageur',
  'paresseux',
  'genie',
  'acheteur',
] as const;

export const BONUS_STAR_LABELS: Record<BonusStarId, string> = {
  chance: 'Étoile de la Chance 🍀',
  malchance: 'Étoile de la Malchance 🌩️',
  voyageur: 'Étoile du Grand Voyageur 🏃',
  paresseux: 'Étoile du Paresseux 🐢',
  genie: 'Étoile du Génie 🧠',
  acheteur: "Étoile de l'Acheteur Compulsif 🎒",
};

export interface ItemRule {
  enabled: boolean;
  price?: number;
  sundayOnly?: boolean;
}

export interface SeasonRules {
  maxTours: number;
  ghostAfterDays: number;
  bonusStarsCount: number;
  enabledBonusStars: BonusStarId[];
}

export interface EconomyRules {
  starPrice: number;
  booStarPrice: number;
  blueCoins: number;
  redCoins: number;
  inventoryLimit: number;
  enigmaRewards: [number, number, number, number];
}

export interface EventRules {
  hiddenBlocks: boolean;
  saturdayBets: boolean;
  sundayBlackMarket: boolean;
  bowser: boolean;
  coupDuSort: boolean;
  miniGames: boolean;
  specialDice: boolean;
  enigmaBonusDice: boolean;
}

export interface LastPlaceBonusRules {
  enabled: boolean;
  pieces: number;
  giveRandomItem: boolean;
}

/** Dernière Ligne Droite (Homestretch): the last `turns` turns of the season, with opt-in effects. `turns: 0` disables it. */
export interface HomestretchRules {
  turns: number;
  doubleBlueRed: boolean;
  lastPlaceBonus: LastPlaceBonusRules;
  blackMarketShop: boolean;
  /** Landing on a space occupied by other active players triggers a 1v1 duel (free stake). */
  sameSpaceDuel: boolean;
}

/** Board duels (#74): stakes of the `Duel` space and question count of the 1v1 quiz. */
export interface DuelRules {
  defaultStake: number;
  homestretchStake: number;
  quizQuestionCount: number;
}

export type EventSpaceEffectId =
  | 'coins_5' | 'coins_10' | 'coins_15' | 'random_item' | 'steal_5'
  | 'lose_5' | 'lose_10' | 'lose_item' | 'limited_die'
  | 'swap_positions' | 'shooting_star' | 'lottery'
  | 'jackpot_30' | 'revolution' | 'gift_to_last' | 'swap_coins' | 'swap_stars' | 'lose_star';

export type EventSpaceCategory = 'positive' | 'negative' | 'chaotic';
/** `always`: in the pool all season long; `homestretch`: only during the Dernière Ligne Droite. */
export type EventSpaceTier = 'always' | 'homestretch';

export interface EventSpaceEffect {
  id: EventSpaceEffectId;
  category: EventSpaceCategory;
  tier: EventSpaceTier;
  label: string;
}

/** Board space type of the `Événement` roulette (#75). */
export const EVENT_SPACE_TYPE = 'Événement';

/** Roulette of the `Événement` space (#75): every effect the MJ can opt into, in display order. */
export const EVENT_SPACE_EFFECTS: readonly EventSpaceEffect[] = [
  { id: 'coins_5', category: 'positive', tier: 'always', label: '+5 pièces' },
  { id: 'coins_10', category: 'positive', tier: 'always', label: '+10 pièces' },
  { id: 'coins_15', category: 'positive', tier: 'always', label: '+15 pièces' },
  { id: 'random_item', category: 'positive', tier: 'always', label: 'Objet aléatoire' },
  { id: 'steal_5', category: 'positive', tier: 'always', label: 'Vol de 5 pièces à un joueur' },
  { id: 'lose_5', category: 'negative', tier: 'always', label: '-5 pièces' },
  { id: 'lose_10', category: 'negative', tier: 'always', label: '-10 pièces' },
  { id: 'lose_item', category: 'negative', tier: 'always', label: 'Perte d’un objet' },
  { id: 'limited_die', category: 'negative', tier: 'always', label: 'Dé limité à 3 au prochain tour' },
  { id: 'swap_positions', category: 'chaotic', tier: 'always', label: 'Échange de positions' },
  { id: 'shooting_star', category: 'chaotic', tier: 'always', label: 'Étoile filante' },
  { id: 'lottery', category: 'chaotic', tier: 'always', label: 'Loterie (20 pièces à un joueur)' },
  { id: 'jackpot_30', category: 'positive', tier: 'homestretch', label: 'Jackpot +30 pièces' },
  { id: 'revolution', category: 'chaotic', tier: 'homestretch', label: 'Révolution des pièces' },
  { id: 'gift_to_last', category: 'negative', tier: 'homestretch', label: 'Don de la moitié de ses pièces au dernier' },
  { id: 'swap_coins', category: 'chaotic', tier: 'homestretch', label: 'Échange de pièces' },
  { id: 'swap_stars', category: 'chaotic', tier: 'homestretch', label: 'Échange d’Étoiles' },
  { id: 'lose_star', category: 'negative', tier: 'homestretch', label: 'Perte d’1 Étoile' },
];

/** MJ opt-in list of the `Événement` roulette; homestretch-tier ids only fire during the Dernière Ligne Droite. */
export interface EventSpaceRules {
  enabledEffects: EventSpaceEffectId[];
}

export interface HomestretchInput {
  turns?: number;
  doubleBlueRed?: boolean;
  lastPlaceBonus?: Partial<LastPlaceBonusRules>;
  blackMarketShop?: boolean;
  sameSpaceDuel?: boolean;
}

export interface SaturdaySeasonConfig {
  rotation: string[];
  eventConfigs: Record<string, JsonObject>;
}

export interface SeasonConfig {
  preset: SeasonPresetId;
  season: SeasonRules;
  economy: EconomyRules;
  items: Record<string, ItemRule>;
  events: EventRules;
  saturday: SaturdaySeasonConfig;
  homestretch: HomestretchRules;
  duel: DuelRules;
  eventSpace: EventSpaceRules;
}

export interface SeasonConfigInput {
  preset?: SeasonPresetId;
  season?: Partial<SeasonRules>;
  economy?: Partial<EconomyRules>;
  items?: Record<string, Partial<ItemRule>>;
  events?: Partial<EventRules>;
  saturday?: Partial<SaturdaySeasonConfig>;
  homestretch?: HomestretchInput;
  duel?: Partial<DuelRules>;
  eventSpace?: Partial<EventSpaceRules>;
}

export interface ResolvedItem extends Item {
  key: string;
  enabled: boolean;
  sundayOnly: boolean;
}

const VALID_PRESETS: readonly SeasonPresetId[] = ['standard', 'turbo', 'chaos', 'custom'];
const BUILTIN_PRESETS: readonly BuiltinSeasonPresetId[] = ['standard', 'turbo', 'chaos'];
const ROOT_KEYS = new Set(['preset', 'season', 'economy', 'items', 'events', 'saturday', 'homestretch', 'duel', 'eventSpace']);
const SEASON_KEYS = new Set(['maxTours', 'ghostAfterDays', 'bonusStarsCount', 'enabledBonusStars']);
const ECONOMY_KEYS = new Set(['starPrice', 'booStarPrice', 'blueCoins', 'redCoins', 'inventoryLimit', 'enigmaRewards']);
const EVENT_KEYS = new Set(['hiddenBlocks', 'saturdayBets', 'sundayBlackMarket', 'bowser', 'coupDuSort', 'miniGames', 'specialDice', 'enigmaBonusDice']);
const SATURDAY_KEYS = new Set(['rotation', 'eventConfigs']);
const ITEM_RULE_KEYS = new Set(['enabled', 'price', 'sundayOnly']);
const HOMESTRETCH_KEYS = new Set(['turns', 'doubleBlueRed', 'lastPlaceBonus', 'blackMarketShop', 'sameSpaceDuel']);
const EVENT_SPACE_KEYS = new Set(['enabledEffects']);
const EVENT_SPACE_EFFECT_IDS: ReadonlySet<string> = new Set(EVENT_SPACE_EFFECTS.map(effect => effect.id));
const DUEL_KEYS = new Set(['defaultStake', 'homestretchStake', 'quizQuestionCount']);
export const DUEL_MAX_STAKE = 1000;
/** Same bounds as the Saturday Grand Quiz (`validateQuizDuelConfig`). */
export const DUEL_QUIZ_MIN_QUESTIONS = 3;
export const DUEL_QUIZ_MAX_QUESTIONS = 15;
const LAST_PLACE_BONUS_KEYS = new Set(['enabled', 'pieces', 'giveRandomItem']);
export const HOMESTRETCH_MAX_TURNS = 10;

function defaultItemsMap(): Record<string, ItemRule> {
  const entries: Record<string, ItemRule> = {};
  for (const key of Object.keys(ITEMS)) entries[key] = { enabled: true };
  return entries;
}

function defaultHomestretch(): HomestretchRules {
  return {
    turns: 5,
    doubleBlueRed: true,
    lastPlaceBonus: { enabled: true, pieces: 10, giveRandomItem: true },
    blackMarketShop: true,
    sameSpaceDuel: true,
  };
}

function defaultDuel(): DuelRules {
  return { defaultStake: 10, homestretchStake: 20, quizQuestionCount: 5 };
}

/** Standard effects on, Dernière Ligne Droite effects opt-in (off). */
function defaultEventSpace(): EventSpaceRules {
  return { enabledEffects: EVENT_SPACE_EFFECTS.filter(effect => effect.tier === 'always').map(effect => effect.id) };
}

function defaultSaturdayConfig(): SaturdaySeasonConfig {
  return {
    rotation: ['yoshi_race'],
    eventConfigs: {},
  };
}

export const DEFAULT_SEASON_CONFIG: SeasonConfig = {
  preset: 'standard',
  season: {
    maxTours: 30,
    ghostAfterDays: 3,
    bonusStarsCount: 2,
    enabledBonusStars: [...BONUS_STAR_IDS],
  },
  economy: {
    starPrice: 20,
    booStarPrice: 50,
    blueCoins: 3,
    redCoins: 3,
    inventoryLimit: 3,
    enigmaRewards: [10, 7, 4, 2],
  },
  items: defaultItemsMap(),
  events: {
    hiddenBlocks: true,
    saturdayBets: true,
    sundayBlackMarket: true,
    bowser: true,
    coupDuSort: true,
    miniGames: true,
    specialDice: true,
    enigmaBonusDice: true,
  },
  saturday: defaultSaturdayConfig(),
  homestretch: defaultHomestretch(),
  duel: defaultDuel(),
  eventSpace: defaultEventSpace(),
};

export const SEASON_PRESETS: Record<BuiltinSeasonPresetId, SeasonConfig> = {
  standard: structuredClone(DEFAULT_SEASON_CONFIG),
  turbo: {
    preset: 'turbo',
    season: {
      maxTours: 15,
      ghostAfterDays: 2,
      bonusStarsCount: 2,
      enabledBonusStars: [...BONUS_STAR_IDS],
    },
    economy: {
      starPrice: 15,
      booStarPrice: 35,
      blueCoins: 5,
      redCoins: 4,
      inventoryLimit: 3,
      enigmaRewards: [14, 10, 6, 3],
    },
    items: {
      ...defaultItemsMap(),
      DOUBLE_DE: { enabled: true, price: 10 },
      DE_TRIPLE: { enabled: true, price: 15 },
      TUYAU_DORE: { enabled: true, price: 20 },
    },
    events: {
      hiddenBlocks: true,
      saturdayBets: true,
      sundayBlackMarket: true,
      bowser: true,
      coupDuSort: true,
      miniGames: true,
      specialDice: true,
      enigmaBonusDice: true,
    },
    saturday: defaultSaturdayConfig(),
    homestretch: defaultHomestretch(),
    duel: defaultDuel(),
    eventSpace: defaultEventSpace(),
  },
  chaos: {
    preset: 'chaos',
    season: {
      maxTours: 25,
      ghostAfterDays: 3,
      bonusStarsCount: 3,
      enabledBonusStars: [...BONUS_STAR_IDS],
    },
    economy: {
      starPrice: 15,
      booStarPrice: 30,
      blueCoins: 4,
      redCoins: 5,
      inventoryLimit: 4,
      enigmaRewards: [12, 9, 6, 3],
    },
    items: {
      ...defaultItemsMap(),
      PIEGE_PIECES: { enabled: true, price: 3 },
      MIROIR: { enabled: true, price: 10 },
      SIFFLET: { enabled: true, price: 10 },
      DE_TRIPLE: { enabled: true, price: 15, sundayOnly: false },
      TUYAU_DORE: { enabled: true, price: 18 },
      PIEGE_ETOILE: { enabled: true, price: 20, sundayOnly: false },
    },
    events: {
      hiddenBlocks: true,
      saturdayBets: true,
      sundayBlackMarket: true,
      bowser: true,
      coupDuSort: true,
      miniGames: true,
      specialDice: true,
      enigmaBonusDice: true,
    },
    saturday: defaultSaturdayConfig(),
    homestretch: defaultHomestretch(),
    duel: defaultDuel(),
    eventSpace: defaultEventSpace(),
  },
};

export interface PresetMeta {
  id: BuiltinSeasonPresetId;
  name: string;
  emoji: string;
  description: string;
}

export const SEASON_PRESET_LIST: readonly PresetMeta[] = [
  {
    id: 'standard',
    name: 'Standard',
    emoji: '⚖️',
    description: '30 tours, étoile à 20 pièces, règles classiques équilibrées.',
  },
  {
    id: 'turbo',
    name: 'Turbo',
    emoji: '⚡',
    description: '15 tours, étoile à 15 pièces, gains accélérés et rythme rapide.',
  },
  {
    id: 'chaos',
    name: 'Chaos',
    emoji: '🔥',
    description: '25 tours, 3 étoiles bonus, inventaire 4, objets agressifs à prix réduits.',
  },
] as const;

export function isBuiltinPreset(value: string): value is BuiltinSeasonPresetId {
  return (BUILTIN_PRESETS as readonly string[]).includes(value);
}

export function getSeasonPreset(id: BuiltinSeasonPresetId): SeasonConfig {
  return structuredClone(SEASON_PRESETS[id]);
}

function fail(message: string): never {
  throw new GameRuleError('CONFIG', `Configuration de saison invalide : ${message}`);
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} doit être un objet.`);
  return value as Record<string, unknown>;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail(`clé inconnue "${key}" dans ${label}.`);
  }
}

function boundedInt(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(`${label} doit être un entier entre ${min} et ${max}.`);
  }
  return value;
}

function bool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail(`${label} doit être un booléen.`);
  return value;
}

function matchesBuiltinPreset(cfg: SeasonConfig, preset: BuiltinSeasonPresetId): boolean {
  const ref = SEASON_PRESETS[preset];
  if (
    cfg.season.maxTours !== ref.season.maxTours
    || cfg.season.ghostAfterDays !== ref.season.ghostAfterDays
    || cfg.season.bonusStarsCount !== ref.season.bonusStarsCount
    || cfg.season.enabledBonusStars.length !== ref.season.enabledBonusStars.length
    || cfg.season.enabledBonusStars.some((id, idx) => id !== ref.season.enabledBonusStars[idx])
  ) return false;
  if (
    cfg.economy.starPrice !== ref.economy.starPrice
    || cfg.economy.booStarPrice !== ref.economy.booStarPrice
    || cfg.economy.blueCoins !== ref.economy.blueCoins
    || cfg.economy.redCoins !== ref.economy.redCoins
    || cfg.economy.inventoryLimit !== ref.economy.inventoryLimit
    || cfg.economy.enigmaRewards.some((v, idx) => v !== ref.economy.enigmaRewards[idx])
  ) return false;
  if (
    cfg.events.hiddenBlocks !== ref.events.hiddenBlocks
    || cfg.events.saturdayBets !== ref.events.saturdayBets
    || cfg.events.sundayBlackMarket !== ref.events.sundayBlackMarket
    || cfg.events.bowser !== ref.events.bowser
    || cfg.events.coupDuSort !== ref.events.coupDuSort
    || cfg.events.miniGames !== ref.events.miniGames
    || cfg.events.specialDice !== ref.events.specialDice
    || cfg.events.enigmaBonusDice !== ref.events.enigmaBonusDice
  ) return false;
  for (const key of Object.keys(ITEMS)) {
    const a = cfg.items[key];
    const b = ref.items[key];
    if (a?.enabled !== b?.enabled || a?.price !== b?.price || a?.sundayOnly !== b?.sundayOnly) return false;
  }
  if (JSON.stringify(cfg.homestretch) !== JSON.stringify(ref.homestretch)) return false;
  if (JSON.stringify(cfg.duel) !== JSON.stringify(ref.duel)) return false;
  if (JSON.stringify(cfg.eventSpace) !== JSON.stringify(ref.eventSpace)) return false;
  const cfgEventKeys = Object.keys(cfg.saturday.eventConfigs).sort();
  const refEventKeys = Object.keys(ref.saturday.eventConfigs).sort();
  if (
    cfg.saturday.rotation.length !== ref.saturday.rotation.length
    || cfg.saturday.rotation.some((id, idx) => id !== ref.saturday.rotation[idx])
    || cfgEventKeys.length !== refEventKeys.length
    || cfgEventKeys.some((key, idx) => key !== refEventKeys[idx]
      || JSON.stringify(cfg.saturday.eventConfigs[key]) !== JSON.stringify(ref.saturday.eventConfigs[key]))
  ) return false;
  return true;
}

/** Validate and normalize a full or partial SeasonConfig object against strict domain bounds. */
export function validateSeasonConfig(raw: unknown): SeasonConfig {
  const input = asObject(raw, 'season_config');
  assertAllowedKeys(input, ROOT_KEYS, 'season_config');

  let preset: SeasonPresetId = 'custom';
  if (input.preset !== undefined) {
    if (typeof input.preset !== 'string' || !(VALID_PRESETS as readonly string[]).includes(input.preset)) {
      fail(`preset inconnu "${String(input.preset)}".`);
    }
    preset = input.preset as SeasonPresetId;
  } else if (
    input.season === undefined
    && input.economy === undefined
    && input.items === undefined
    && input.events === undefined
    && input.saturday === undefined
    && input.homestretch === undefined
    && input.duel === undefined
    && input.eventSpace === undefined
  ) {
    preset = 'standard';
  }

  const base = isBuiltinPreset(preset) ? getSeasonPreset(preset) : structuredClone(DEFAULT_SEASON_CONFIG);

  // Season section
  const seasonRaw = input.season === undefined ? {} : asObject(input.season, 'season');
  assertAllowedKeys(seasonRaw, SEASON_KEYS, 'season');
  const maxTours = seasonRaw.maxTours === undefined
    ? base.season.maxTours
    : boundedInt(seasonRaw.maxTours, 'season.maxTours', 1, 365);
  const ghostAfterDays = seasonRaw.ghostAfterDays === undefined
    ? base.season.ghostAfterDays
    : boundedInt(seasonRaw.ghostAfterDays, 'season.ghostAfterDays', 1, 30);

  let enabledBonusStars: BonusStarId[] = [...base.season.enabledBonusStars];
  if (seasonRaw.enabledBonusStars !== undefined) {
    if (!Array.isArray(seasonRaw.enabledBonusStars)) fail('season.enabledBonusStars doit être un tableau.');
    const seen = new Set<string>();
    const parsed: BonusStarId[] = [];
    for (const id of seasonRaw.enabledBonusStars) {
      if (typeof id !== 'string' || !(BONUS_STAR_IDS as readonly string[]).includes(id)) {
        fail(`catégorie d'étoile bonus inconnue "${String(id)}".`);
      }
      if (seen.has(id)) fail(`catégorie d'étoile bonus dupliquée "${id}".`);
      seen.add(id);
      parsed.push(id as BonusStarId);
    }
    enabledBonusStars = parsed;
  }

  const bonusStarsCount = seasonRaw.bonusStarsCount === undefined
    ? Math.min(base.season.bonusStarsCount, enabledBonusStars.length)
    : boundedInt(seasonRaw.bonusStarsCount, 'season.bonusStarsCount', 0, BONUS_STAR_IDS.length);
  if (bonusStarsCount > enabledBonusStars.length) {
    fail(`season.bonusStarsCount (${bonusStarsCount}) dépasse le nombre de catégories actives (${enabledBonusStars.length}).`);
  }

  // Economy section
  const economyRaw = input.economy === undefined ? {} : asObject(input.economy, 'economy');
  assertAllowedKeys(economyRaw, ECONOMY_KEYS, 'economy');
  const starPrice = economyRaw.starPrice === undefined ? base.economy.starPrice : boundedInt(economyRaw.starPrice, 'economy.starPrice', 0, 1000);
  const booStarPrice = economyRaw.booStarPrice === undefined ? base.economy.booStarPrice : boundedInt(economyRaw.booStarPrice, 'economy.booStarPrice', 0, 1000);
  const blueCoins = economyRaw.blueCoins === undefined ? base.economy.blueCoins : boundedInt(economyRaw.blueCoins, 'economy.blueCoins', 0, 1000);
  const redCoins = economyRaw.redCoins === undefined ? base.economy.redCoins : boundedInt(economyRaw.redCoins, 'economy.redCoins', 0, 1000);
  const inventoryLimit = economyRaw.inventoryLimit === undefined ? base.economy.inventoryLimit : boundedInt(economyRaw.inventoryLimit, 'economy.inventoryLimit', 1, 5);

  let enigmaRewards: [number, number, number, number] = [...base.economy.enigmaRewards];
  if (economyRaw.enigmaRewards !== undefined) {
    if (!Array.isArray(economyRaw.enigmaRewards) || economyRaw.enigmaRewards.length !== 4) {
      fail('economy.enigmaRewards doit contenir exactement 4 tranches.');
    }
    enigmaRewards = [
      boundedInt(economyRaw.enigmaRewards[0], 'economy.enigmaRewards[0]', 0, 1000),
      boundedInt(economyRaw.enigmaRewards[1], 'economy.enigmaRewards[1]', 0, 1000),
      boundedInt(economyRaw.enigmaRewards[2], 'economy.enigmaRewards[2]', 0, 1000),
      boundedInt(economyRaw.enigmaRewards[3], 'economy.enigmaRewards[3]', 0, 1000),
    ];
  }

  // Events section
  const eventsRaw = input.events === undefined ? {} : asObject(input.events, 'events');
  assertAllowedKeys(eventsRaw, EVENT_KEYS, 'events');
  const events: EventRules = {
    hiddenBlocks: eventsRaw.hiddenBlocks === undefined ? base.events.hiddenBlocks : bool(eventsRaw.hiddenBlocks, 'events.hiddenBlocks'),
    saturdayBets: eventsRaw.saturdayBets === undefined ? base.events.saturdayBets : bool(eventsRaw.saturdayBets, 'events.saturdayBets'),
    sundayBlackMarket: eventsRaw.sundayBlackMarket === undefined ? base.events.sundayBlackMarket : bool(eventsRaw.sundayBlackMarket, 'events.sundayBlackMarket'),
    bowser: eventsRaw.bowser === undefined ? base.events.bowser : bool(eventsRaw.bowser, 'events.bowser'),
    coupDuSort: eventsRaw.coupDuSort === undefined ? base.events.coupDuSort : bool(eventsRaw.coupDuSort, 'events.coupDuSort'),
    miniGames: eventsRaw.miniGames === undefined ? base.events.miniGames : bool(eventsRaw.miniGames, 'events.miniGames'),
    specialDice: eventsRaw.specialDice === undefined ? base.events.specialDice : bool(eventsRaw.specialDice, 'events.specialDice'),
    enigmaBonusDice: eventsRaw.enigmaBonusDice === undefined ? base.events.enigmaBonusDice : bool(eventsRaw.enigmaBonusDice, 'events.enigmaBonusDice'),
  };

  // Items section
  const itemsRaw = input.items === undefined ? {} : asObject(input.items, 'items');
  const items: Record<string, ItemRule> = structuredClone(base.items);
  for (const [key, rawRule] of Object.entries(itemsRaw)) {
    if (!Object.hasOwn(ITEMS, key)) fail(`clé d'objet inconnue "${key}".`);
    const ruleObj = asObject(rawRule, `items.${key}`);
    assertAllowedKeys(ruleObj, ITEM_RULE_KEYS, `items.${key}`);
    const prev = items[key] ?? { enabled: true };
    const next: ItemRule = {
      enabled: ruleObj.enabled === undefined ? prev.enabled : bool(ruleObj.enabled, `items.${key}.enabled`),
    };
    const price = ruleObj.price === undefined ? prev.price : boundedInt(ruleObj.price, `items.${key}.price`, 0, 1000);
    if (price !== undefined) next.price = price;
    const sundayOnly = ruleObj.sundayOnly === undefined ? prev.sundayOnly : bool(ruleObj.sundayOnly, `items.${key}.sundayOnly`);
    if (sundayOnly !== undefined) next.sundayOnly = sundayOnly;
    items[key] = next;
  }

  // Saturday section
  const saturdayRaw = input.saturday === undefined ? {} : asObject(input.saturday, 'saturday');
  assertAllowedKeys(saturdayRaw, SATURDAY_KEYS, 'saturday');
  let rotation: string[] = [...base.saturday.rotation];
  if (saturdayRaw.rotation !== undefined) {
    if (!Array.isArray(saturdayRaw.rotation) || saturdayRaw.rotation.length === 0 || saturdayRaw.rotation.length > 20) {
      fail('saturday.rotation doit contenir entre 1 et 20 identifiants.');
    }
    const parsedRotation: string[] = [];
    for (const entry of saturdayRaw.rotation) {
      if (typeof entry !== 'string' || !entry.trim()) {
        fail('saturday.rotation doit contenir des identifiants valides.');
      }
      const trimmed = entry.trim();
      if (!getSaturdayConfigValidator(trimmed)) {
        fail(`événement du samedi inconnu "${trimmed}" dans saturday.rotation.`);
      }
      parsedRotation.push(trimmed);
    }
    rotation = parsedRotation;
  }

  const eventConfigs: Record<string, JsonObject> = structuredClone(base.saturday.eventConfigs);
  if (saturdayRaw.eventConfigs !== undefined) {
    const configsObj = asObject(saturdayRaw.eventConfigs, 'saturday.eventConfigs');
    for (const [eventId, rawEventCfg] of Object.entries(configsObj)) {
      const validate = getSaturdayConfigValidator(eventId);
      if (!validate) fail(`événement du samedi inconnu "${eventId}" dans saturday.eventConfigs.`);
      eventConfigs[eventId] = validate(rawEventCfg);
    }
  }

  // Homestretch section (absent in historical JSON: base defaults apply)
  const homestretchRaw = input.homestretch === undefined ? {} : asObject(input.homestretch, 'homestretch');
  assertAllowedKeys(homestretchRaw, HOMESTRETCH_KEYS, 'homestretch');
  const bonusRaw = homestretchRaw.lastPlaceBonus === undefined ? {} : asObject(homestretchRaw.lastPlaceBonus, 'homestretch.lastPlaceBonus');
  assertAllowedKeys(bonusRaw, LAST_PLACE_BONUS_KEYS, 'homestretch.lastPlaceBonus');
  const baseBonus = base.homestretch.lastPlaceBonus;
  const homestretch: HomestretchRules = {
    turns: homestretchRaw.turns === undefined ? base.homestretch.turns : boundedInt(homestretchRaw.turns, 'homestretch.turns', 0, HOMESTRETCH_MAX_TURNS),
    doubleBlueRed: homestretchRaw.doubleBlueRed === undefined ? base.homestretch.doubleBlueRed : bool(homestretchRaw.doubleBlueRed, 'homestretch.doubleBlueRed'),
    lastPlaceBonus: {
      enabled: bonusRaw.enabled === undefined ? baseBonus.enabled : bool(bonusRaw.enabled, 'homestretch.lastPlaceBonus.enabled'),
      pieces: bonusRaw.pieces === undefined ? baseBonus.pieces : boundedInt(bonusRaw.pieces, 'homestretch.lastPlaceBonus.pieces', 0, 1000),
      giveRandomItem: bonusRaw.giveRandomItem === undefined ? baseBonus.giveRandomItem : bool(bonusRaw.giveRandomItem, 'homestretch.lastPlaceBonus.giveRandomItem'),
    },
    blackMarketShop: homestretchRaw.blackMarketShop === undefined ? base.homestretch.blackMarketShop : bool(homestretchRaw.blackMarketShop, 'homestretch.blackMarketShop'),
    sameSpaceDuel: homestretchRaw.sameSpaceDuel === undefined ? base.homestretch.sameSpaceDuel : bool(homestretchRaw.sameSpaceDuel, 'homestretch.sameSpaceDuel'),
  };

  // Duel section (absent in historical JSON: base defaults apply)
  const duelRaw = input.duel === undefined ? {} : asObject(input.duel, 'duel');
  assertAllowedKeys(duelRaw, DUEL_KEYS, 'duel');
  const duel: DuelRules = {
    defaultStake: duelRaw.defaultStake === undefined ? base.duel.defaultStake : boundedInt(duelRaw.defaultStake, 'duel.defaultStake', 1, DUEL_MAX_STAKE),
    homestretchStake: duelRaw.homestretchStake === undefined ? base.duel.homestretchStake : boundedInt(duelRaw.homestretchStake, 'duel.homestretchStake', 1, DUEL_MAX_STAKE),
    quizQuestionCount: duelRaw.quizQuestionCount === undefined
      ? base.duel.quizQuestionCount
      : boundedInt(duelRaw.quizQuestionCount, 'duel.quizQuestionCount', DUEL_QUIZ_MIN_QUESTIONS, DUEL_QUIZ_MAX_QUESTIONS),
  };

  // Event space section (absent in historical JSON: base defaults apply)
  const eventSpaceRaw = input.eventSpace === undefined ? {} : asObject(input.eventSpace, 'eventSpace');
  assertAllowedKeys(eventSpaceRaw, EVENT_SPACE_KEYS, 'eventSpace');
  let enabledEffects: EventSpaceEffectId[] = [...base.eventSpace.enabledEffects];
  if (eventSpaceRaw.enabledEffects !== undefined) {
    if (!Array.isArray(eventSpaceRaw.enabledEffects)) fail('eventSpace.enabledEffects doit être un tableau.');
    const seen = new Set<string>();
    for (const id of eventSpaceRaw.enabledEffects) {
      if (typeof id !== 'string' || !EVENT_SPACE_EFFECT_IDS.has(id)) fail(`effet de case Événement inconnu "${String(id)}".`);
      if (seen.has(id)) fail(`effet de case Événement dupliqué "${id}".`);
      seen.add(id);
    }
    // Catalog order, so equal selections compare equal whatever order the client sent.
    enabledEffects = EVENT_SPACE_EFFECTS.filter(effect => seen.has(effect.id)).map(effect => effect.id);
  }

  const normalized: SeasonConfig = {
    preset,
    season: { maxTours, ghostAfterDays, bonusStarsCount, enabledBonusStars },
    economy: { starPrice, booStarPrice, blueCoins, redCoins, inventoryLimit, enigmaRewards },
    items,
    events,
    saturday: { rotation, eventConfigs },
    homestretch,
    duel,
    eventSpace: { enabledEffects },
  };
  if (isBuiltinPreset(preset) && !matchesBuiltinPreset(normalized, preset)) {
    normalized.preset = 'custom';
  }

  // Shop availability invariants (dropOnly special dice are excluded from shops)
  const normalCount = Object.keys(ITEMS).filter(key => {
    const resolved = resolveItemByKey(key, normalized);
    return resolved.enabled && !resolved.sundayOnly && !resolved.dropOnly;
  }).length;
  if (normalCount < 1) {
    fail('au moins un objet doit être activé dans la boutique normale.');
  }
  if (events.sundayBlackMarket) {
    const sundayCount = Object.keys(ITEMS).filter(key => {
      const resolved = resolveItemByKey(key, normalized);
      return resolved.enabled && resolved.sundayOnly && !resolved.dropOnly;
    }).length;
    if (sundayCount < 1) {
      fail('au moins un objet doit être activé dans le Marché Noir tant que events.sundayBlackMarket est actif.');
    }
  }

  return normalized;
}

/** Validate stored SQLite JSON in model hooks: throws TypeError (not GameRuleError) so DB corruption is logged as [ERROR]. */
export function assertPersistedSeasonConfig(raw: unknown): void {
  try {
    validateSeasonConfig(raw);
  } catch (error) {
    if (error instanceof GameRuleError) throw new TypeError(error.message);
    throw error;
  }
}

/** Resolve a preset name or partial/full config input into a validated SeasonConfig. */
export function resolvePresetOrConfig(input?: SeasonConfigInput | BuiltinSeasonPresetId | null): SeasonConfig {
  if (input === undefined || input === null) return structuredClone(DEFAULT_SEASON_CONFIG);
  if (typeof input === 'string') {
    if (!isBuiltinPreset(input)) fail(`preset inconnu "${input}".`);
    return getSeasonPreset(input);
  }
  return validateSeasonConfig(input);
}

/** Resolve the effective SeasonConfig for a board (null/absent falls back to DEFAULT_SEASON_CONFIG). */
export function resolveSeasonConfig(plateau?: { season_config?: unknown } | null): SeasonConfig {
  if (!plateau || plateau.season_config === null || plateau.season_config === undefined) {
    return structuredClone(DEFAULT_SEASON_CONFIG);
  }
  return validateSeasonConfig(plateau.season_config);
}

/** Convert a validated SeasonConfig to a plain JSON-compatible object for Sequelize storage. */
export function toPersistedSeasonConfig(cfg: SeasonConfig): JsonObject {
  return structuredClone(cfg) as unknown as JsonObject;
}

/** Resolve one item by catalog key with effective price, sundayOnly flag, dynamic description and enabled status. */
export function resolveItemByKey(key: string, cfg: SeasonConfig = DEFAULT_SEASON_CONFIG): ResolvedItem {
  const base = ITEMS[key];
  if (!base) throw new GameRuleError('ITEM', `Objet inconnu : ${key}`);
  const rule = cfg.items[key];
  const description = key === 'TUYAU_DORE'
    ? `TP direct devant l'Étoile (il faut encore ${cfg.economy.starPrice} pièces pour l'acheter).`
    : base.description;
  return {
    ...base,
    key,
    description,
    enabled: rule ? rule.enabled : true,
    price: rule?.price ?? base.price,
    sundayOnly: rule?.sundayOnly ?? Boolean(base.sundayOnly),
  };
}

/** Resolve one item by its lowercase id with effective overrides from SeasonConfig. */
export function resolveItemById(id: string, cfg: SeasonConfig = DEFAULT_SEASON_CONFIG): ResolvedItem | undefined {
  for (const key of Object.keys(ITEMS)) {
    const base = ITEMS[key];
    if (base && base.id === id) return resolveItemByKey(key, cfg);
  }
  return undefined;
}

/** Return all catalog items resolved with effective enabled flag, price, description and channel. */
export function resolveAllItems(cfg: SeasonConfig = DEFAULT_SEASON_CONFIG): ResolvedItem[] {
  return Object.keys(ITEMS).map(key => resolveItemByKey(key, cfg));
}

/** Return enabled standard (non-Sunday, non-pack, non-dropOnly) items eligible for Chance and mini-game rewards. */
export function resolveEnabledStandardItems(cfg: SeasonConfig = DEFAULT_SEASON_CONFIG): ResolvedItem[] {
  return resolveAllItems(cfg).filter(i => i.enabled && !i.sundayOnly && !i.isPack && !i.dropOnly);
}

/** Return enabled drop-only special dice (MP10) eligible for Blue space drops. */
export function resolveEnabledSpecialDice(cfg: SeasonConfig = DEFAULT_SEASON_CONFIG): ResolvedItem[] {
  return resolveAllItems(cfg).filter(i => i.enabled && Boolean(i.dropOnly));
}

/** First turn of the Dernière Ligne Droite (26 for 5 turns out of 30), capped to the season length; null when disabled. */
export function homestretchThreshold(cfg: SeasonConfig): number | null {
  const turns = Math.min(cfg.homestretch.turns, cfg.season.maxTours);
  if (turns <= 0) return null;
  return Math.max(1, cfg.season.maxTours - turns + 1);
}

/** True when `tour` belongs to the Dernière Ligne Droite of this season. */
export function isHomestretchTurn(cfg: SeasonConfig, tour: number): boolean {
  const threshold = homestretchThreshold(cfg);
  return threshold !== null && tour >= threshold;
}

/** Effects the `Événement` roulette can draw now: MJ opt-in, homestretch tier only during the Dernière Ligne Droite. */
export function resolveEventSpacePool(cfg: SeasonConfig, isHomestretch: boolean): EventSpaceEffect[] {
  const enabled = new Set<string>(cfg.eventSpace.enabledEffects);
  return EVENT_SPACE_EFFECTS.filter(effect => enabled.has(effect.id) && (effect.tier === 'always' || isHomestretch));
}
